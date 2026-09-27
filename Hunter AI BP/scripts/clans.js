import { EntityDamageCause, ItemStack, world } from "@minecraft/server";
import { breakBlock, craftAnim, holdStill, swing } from "./actions.js";
import { AIR, HARD, HAZARD, PASS, SOLID, WATER, classify, isLog } from "./blocks.js";
import { CFG } from "./config.js";
import { applyGoal } from "./items.js";
import { allSessions, engageRunner, rtForEntityId, runtimeOf, say } from "./sessions.js";
import { inv, invAdd, invTake } from "./session.js";
import { travelTo } from "./travel.js";
import { gatherTick, workTick } from "./work.js";
import { alive, blockIdAt, center, dist, distH, dlog, face, now, sound } from "./util.js";
/**
 * Clans of Player bots.
 *
 *  - A clan has one Chief. Up to CFG.CLAN_MAX clans, CFG.CLAN_SIZE members each (the chief included).
 *  - The chief walks up to Player bots that aren't in a clan and asks them to join: 50/50 they say
 *    yes. Chiefs never ask other chiefs.
 *  - Everyone gets a job: guards (max 2, never more than 30 blocks from the chief, defend it with
 *    their life), builders (underground bunker, a mine, castle walls, corner towers and a keep),
 *    miners (coal, iron, diamonds → smelted and stored in the clan chest; the clan makes its armor
 *    from it) and an assassin (1, or 2 in a big clan: sneaks into an enemy base to kill their chief;
 *    if it hits anybody else there, that clan hunts it down).
 *  - Iron in the clan chest becomes iron golem guards (max CFG.CLAN_GOLEMS) that go after enemy clan
 *    members.
 *  - With everyone in full armor, the chief leads a raid on an enemy base; everyone stays within
 *    20 blocks of the chief on the way.
 *  - Respawns work as usual (3 lives) — but once the chief dies, nobody in that clan respawns again.
 */
const CLANS_DP = "hunter:clans_v2";
export const CLAN_NAMES = ["§cRed Wolves", "§9Blue Sharks", "§aGreen Vipers", "§eGold Lions", "§5Purple Ravens", "§6Orange Foxes",
    "§bIce Bears", "§dPink Panthers", "§2Forest Owls", "§8Iron Crows"];
export const ROLE_LABEL = { chief: "Chief", guard: "Guard", builder: "Builder", miner: "Miner", assassin: "Assassin" };
/** The order jobs are handed out as people join (after the chief). */
const ROLE_ORDER = ["builder", "guard", "miner", "guard", "assassin", "builder", "miner", "builder", "assassin"];
const STAGES = ["bunker", "mine", "walls", "towers", "keep"];
const STAGE_LABEL = { bunker: "an underground bunker", mine: "a mine", walls: "the castle walls", towers: "the corner towers", keep: "the keep" };
const STONE_BUILD = ["minecraft:cobblestone", "minecraft:stone_bricks", "minecraft:cobbled_deepslate", "minecraft:stone", "minecraft:blackstone",
    "minecraft:andesite", "minecraft:diorite", "minecraft:granite", "minecraft:tuff", "minecraft:deepslate", "minecraft:mossy_cobblestone"];
const ORES_TO_STORE = ["minecraft:iron_ingot", "minecraft:raw_iron", "minecraft:coal", "minecraft:diamond", "minecraft:raw_gold", "minecraft:gold_ingot",
    "minecraft:emerald", "minecraft:lapis_lazuli", "minecraft:redstone"];
const ARMOR_COST = { helmet: 5, chest: 8, legs: 7, feet: 4 };
const clans = new Map();
let loaded = false;
let dirty = false;
export function clanName(c) {
    return (CLAN_NAMES[c % CLAN_NAMES.length] ?? "§fClan " + c) + "§r";
}
function load() {
    if (loaded)
        return;
    loaded = true;
    try {
        const raw = world.getDynamicProperty(CLANS_DP);
        if (typeof raw === "string")
            for (const c of JSON.parse(raw))
                clans.set(c.id, c);
    }
    catch {
        /* start fresh */
    }
}
function save() {
    if (!dirty)
        return;
    dirty = false;
    try {
        world.setDynamicProperty(CLANS_DP, JSON.stringify([...clans.values()]));
    }
    catch {
        /* ignore */
    }
}
function mark() {
    dirty = true;
}
function players() {
    return [...allSessions()].filter((x) => x.kind === "player" && x.run && !x.retired);
}
export function clanOf(s) {
    load();
    return s.clan === undefined ? undefined : clans.get(s.clan);
}
export function membersOf(c) {
    return players().filter((x) => x.clan === c.id);
}
function entityOf(s) {
    const rt = runtimeOf(s.id);
    return rt && alive(rt.e) ? rt.e : undefined;
}
function chiefOf(c) {
    return [...allSessions()].find((x) => x.id === c.chief);
}
function task(rt, label) {
    if (rt.runner)
        rt.runner.task = label;
}
function ironReady(s) {
    return s.gear.pickaxe >= 3 && s.gear.sword >= 3;
}
function fullArmor(s, tier) {
    const g = s.gear;
    return Math.min(g.helmet, g.chest, g.legs, g.feet) >= tier;
}
// ---------------------------------------------------------------- world tick (every 2 seconds)
export function clanWorldTick(t) {
    load();
    const ps = players();
    // clans that no longer exist: members are free again
    for (const s of ps) {
        if (s.clan !== undefined && !clans.has(s.clan)) {
            s.clan = undefined;
            s.clanRole = undefined;
        }
    }
    for (const c of [...clans.values()]) {
        const members = ps.filter((x) => x.clan === c.id);
        if (members.length === 0) {
            clans.delete(c.id);
            say(`§7${clanName(c.id)}§7 is gone — nobody is left.`);
            mark();
            continue;
        }
        if (!c.fallen && !members.some((x) => x.id === c.chief)) {
            // (the chief was removed some other way than dying)
            fallClan(c, undefined);
        }
        golemTick(c, t);
        raidTick(c, t);
    }
    foundClans(ps);
    if (t % 200 === 0)
        mark(); // (keeps base progress saved)
    save();
}
/** New chiefs: while there are unclanned Players around and room for more clans. */
function foundClans(ps) {
    if (clans.size >= CFG.CLAN_MAX)
        return;
    const free = ps.filter((x) => x.clan === undefined);
    const open = [...clans.values()].filter((c) => !c.fallen && membersOf(c).length < CFG.CLAN_SIZE).length;
    if (free.length < 2 + 3 * open)
        return;
    // the best-geared one leads
    free.sort((a, b) => gearScore(b) - gearScore(a) || Math.random() - 0.5);
    const chief = free[0];
    let id = 0;
    while (clans.has(id))
        id++;
    const c = { id, chief: chief.id, founded: now(), stage: 0, i: 0, golems: [], declined: {}, lastRaid: now() };
    clans.set(id, c);
    chief.clan = id;
    chief.clanRole = "chief";
    chief.mate = undefined;
    chief.teamRole = undefined;
    say(`§e${chief.name}§7 founded ${clanName(id)}§7 and is its §6Chief`);
    mark();
}
function gearScore(s) {
    const g = s.gear;
    return g.sword + g.pickaxe + g.helmet + g.chest + g.legs + g.feet;
}
/** Which job the next member gets. */
function nextRole(c) {
    const have = {};
    for (const m of membersOf(c))
        if (m.clanRole && m.clanRole !== "chief")
            have[m.clanRole] = (have[m.clanRole] ?? 0) + 1;
    for (const r of ROLE_ORDER) {
        if ((have[r] ?? 0) > 0)
            have[r]--;
        else
            return r;
    }
    return "builder";
}
function join(c, s) {
    s.clan = c.id;
    s.clanRole = nextRole(c);
    // (a clan member drops its old duo partner: the clan is its team now)
    for (const x of allSessions())
        if (x.mate === s.id) {
            x.mate = undefined;
            x.teamRole = undefined;
        }
    s.mate = undefined;
    s.teamRole = undefined;
    const n = membersOf(c).length;
    say(`§b${s.name}§7 joined ${clanName(c.id)}§7 as a §f${ROLE_LABEL[s.clanRole]}§7 (${n}/${CFG.CLAN_SIZE})`);
    mark();
}
// ---------------------------------------------------------------- deaths
/** Called when a Player bot dies (before its lives are counted). */
export function onClanDeath(s) {
    load();
    const c = clanOf(s);
    if (!c || s.clanRole !== "chief" || c.fallen)
        return;
    fallClan(c, s);
}
function fallClan(c, chief) {
    c.fallen = true;
    c.raid = undefined;
    // nobody in this clan respawns any more (the chief included)
    for (const m of membersOf(c))
        m.lives = m.respawnAt !== undefined ? 0 : Math.min(m.lives ?? 3, 1);
    if (chief)
        chief.lives = 1;
    say(`§4${chief?.name ?? "The chief"} has fallen — ${clanName(c.id)}§4 can't respawn any more!`);
    mark();
}
// ---------------------------------------------------------------- per bot
/** Being asked to join (stands still and listens). True while talking. */
export function clanTalk(rt) {
    const T = rt.talk;
    if (!T)
        return false;
    if (now() > T.until) {
        rt.talk = undefined;
        return false;
    }
    const other = runtimeOf(T.with);
    holdStill(rt);
    if (other && alive(other.e)) {
        try {
            face(rt.e, other.e.getHeadLocation());
        }
        catch {
            /* ignore */
        }
    }
    task(rt, "talking with a clan chief");
    return true;
}
/** One tick of clan life. True when the clan job took care of this tick. */
export function clanTask(rt) {
    const s = rt.s;
    const c = clanOf(s);
    if (!c)
        return false;
    const t = now();
    if (t % 100 === s.id.length % 100)
        decorate(rt, c);
    // raid: everyone marches with the chief (within 20 blocks)
    if (c.raid && s.clanRole !== "chief" && s.clanRole !== "assassin" && raidFollow(rt, c))
        return true;
    // iron armor (and a diamond sword) out of the clan chest
    if (armorFromChest(rt, c))
        return true;
    switch (s.clanRole) {
        case "chief":
            return chiefTask(rt, c);
        case "guard":
            return guardTask(rt, c);
        case "builder":
            return builderTask(rt, c);
        case "miner":
            return minerTask(rt, c);
        case "assassin":
            return assassinTask(rt, c);
    }
    return false;
}
/** Clan tag and job over its head (an assassin on a mission shows nothing). */
function decorate(rt, c) {
    const s = rt.s;
    let tag = `${clanName(c.id)} ${s.name}§7 (${ROLE_LABEL[s.clanRole] ?? "Member"})`;
    if (s.clanRole === "assassin" && rt.sneaking)
        tag = "";
    try {
        if (rt.e.nameTag !== tag)
            rt.e.nameTag = tag;
    }
    catch {
        /* ignore */
    }
}
/** Where a clan member lives: the clan keep (for the night, storing loot, restocking after a death). */
export function clanHome(s) {
    const c = clanOf(s);
    if (!c?.base || !c.chest)
        return undefined;
    const B = c.base;
    return { x: B.x - 3, y: B.y - 1, z: B.z - 3, dim: B.dim, built: true, chest: c.chest };
}
/** Clan members don't go off on long trips: they hang around the base (or the chief). */
export function clanIdle(rt) {
    const s = rt.s;
    const c = clanOf(s);
    if (!c)
        return false;
    const B = c.base;
    if (!B || B.dim !== rt.e.dimension.id) {
        const ch = chiefOf(c);
        const ce = ch && ch.id !== s.id ? entityOf(ch) : undefined;
        if (ce && ce.dimension.id === rt.e.dimension.id && distH(ce.location, rt.e.location) > 12) {
            task(rt, `heading to ${ch.name}`);
            travelTo(rt, ce.location, "clan-chief", { r: 8, dy: 6 });
            return true;
        }
        holdStill(rt);
        return true;
    }
    const d = distH(rt.e.location, B);
    if (d > 12) {
        task(rt, "heading back to the clan base");
        travelTo(rt, B, "clan-base", { r: 8, dy: 6 });
        return true;
    }
    task(rt, "at the clan base");
    holdStill(rt);
    return true;
}
// ---------------------------------------------------------------- the chief
function chiefTask(rt, c) {
    const s = rt.s;
    if (!c.base)
        pickBase(rt, c);
    if (c.raid)
        return raidLead(rt, c);
    if (recruitTask(rt, c))
        return true;
    return false;
}
/** Candidates: Player bots with no clan (so never another chief), close by, not asked lately. */
function recruitTask(rt, c) {
    const s = rt.s;
    const t = now();
    if (c.fallen || membersOf(c).length >= CFG.CLAN_SIZE) {
        rt.recruit = undefined;
        return false;
    }
    let R = rt.recruit;
    if (R) {
        const other = [...allSessions()].find((x) => x.id === R.sid);
        const oe = other ? entityOf(other) : undefined;
        if (!other || !oe || other.clan !== undefined || oe.dimension.id !== rt.e.dimension.id || t - R.since > 1200) {
            rt.recruit = undefined;
            return false;
        }
        const d = dist(rt.e.location, oe.location);
        if (!R.talking) {
            if (d > 3) {
                task(rt, `walking over to ${other.name}`);
                travelTo(rt, oe.location, `recruit:${R.sid}`, { r: 2.5, dy: 2 });
                return true;
            }
            // start talking: both stop and face each other
            R.talking = t;
            const ort = runtimeOf(other.id);
            if (ort)
                ort.talk = { with: s.id, until: t + 70 };
            say(`<${s.name}> hey ${other.name}, want to join ${clanName(c.id)}§r?`);
        }
        holdStill(rt);
        try {
            face(rt.e, oe.getHeadLocation());
        }
        catch {
            /* ignore */
        }
        task(rt, `talking with ${other.name}`);
        if (t - R.talking < 50)
            return true;
        // 50/50
        if (Math.random() < CFG.CLAN_ACCEPT) {
            say(`<${other.name}> sure, I'm in`);
            join(c, other);
            sound(rt.e.dimension, "random.levelup", rt.e.location, 0.5, 1.3);
        }
        else {
            say(`<${other.name}> nah, I'm good`);
            c.declined[other.id] = t + CFG.CLAN_ASK_AGAIN;
            mark();
        }
        rt.recruit = undefined;
        return true;
    }
    if (t % 20 !== 0)
        return false;
    let best;
    let bd = CFG.CLAN_RECRUIT_RANGE;
    for (const x of players()) {
        if (x.clan !== undefined || x.id === s.id || (c.declined[x.id] ?? 0) > t)
            continue;
        const xrt = runtimeOf(x.id);
        if (!xrt || !alive(xrt.e) || xrt.e.dimension.id !== rt.e.dimension.id || xrt.talk)
            continue;
        // (another chief already on its way to this one)
        if ([...allSessions()].some((o) => o.id !== s.id && runtimeOf(o.id)?.recruit?.sid === x.id))
            continue;
        const d = dist(xrt.e.location, rt.e.location);
        if (d < bd) {
            bd = d;
            best = x;
        }
    }
    if (!best)
        return false;
    rt.recruit = { sid: best.id, since: t };
    dlog(`${s.name} goes to ask ${best.name} to join`);
    return true;
}
/** The base: next to the chief's house if it has one, else where the chief is. Chest + table go down now. */
function pickBase(rt, c) {
    const s = rt.s;
    const dim = rt.e.dimension;
    if (dim.id !== "minecraft:overworld" || !rt.e.isOnGround)
        return;
    let cx = Math.floor(rt.e.location.x);
    let cz = Math.floor(rt.e.location.z);
    if (s.home?.built && s.home.dim === dim.id) {
        // (the castle goes around the house: the keep sits 10 blocks east of it)
        cx = s.home.x + 3 + 10;
        cz = s.home.z + 3;
    }
    const gy = groundY(dim, cx, cz, Math.floor(rt.e.location.y));
    if (gy === undefined)
        return;
    c.base = { x: cx, y: gy + 1, z: cz, dim: dim.id };
    c.stage = 0;
    c.i = 0;
    // the clan chest and a crafting table (inside where the keep goes up)
    const chest = { x: cx + 2, y: gy + 1, z: cz + 2 };
    const table = { x: cx + 2, y: gy + 1, z: cz + 1 };
    try {
        dim.getBlock(chest)?.setType("minecraft:chest");
        dim.getBlock(table)?.setType("minecraft:crafting_table");
        c.chest = chest;
        c.table = table;
    }
    catch {
        /* ignore */
    }
    say(`<${s.name}> this is where ${clanName(c.id)}§r builds its castle`);
    mark();
}
// ---------------------------------------------------------------- guards
function guardTask(rt, c) {
    const s = rt.s;
    const ch = chiefOf(c);
    const ce = ch ? entityOf(ch) : undefined;
    if (!ce || ce.dimension.id !== rt.e.dimension.id)
        return false;
    const d = distH(rt.e.location, ce.location);
    // never more than 30 blocks from the chief (it starts back well before that)
    if (d > CFG.GUARD_RANGE - 6 || (rt.guardBack && d > 8)) {
        rt.guardBack = true;
        task(rt, `guarding ${ch.name}`);
        travelTo(rt, ce.location, `guard:${Math.floor(ce.location.x / 4)},${Math.floor(ce.location.z / 4)}`, { r: 6, dy: 6 });
        return true;
    }
    rt.guardBack = false;
    // anyone coming at the chief — assassins too, sneaking or not
    const threat = enemyNear(c, ce.location, ce.dimension.id, 16, true);
    if (threat) {
        engageRunner(rt, threat);
        return false;
    }
    if (!ironReady(s))
        return false; // (gears up right here next to the chief)
    task(rt, `guarding ${ch.name}`);
    if (d > 4) {
        travelTo(rt, ce.location, "guard-near", { r: 3, dy: 3 });
        return true;
    }
    holdStill(rt);
    try {
        face(rt.e, ce.getHeadLocation());
    }
    catch {
        /* ignore */
    }
    return true;
}
/** The closest enemy clan member near a spot (assassins only if `seeAssassins` or they've been caught). */
function enemyNear(c, at, dimId, r, seeAssassins = false) {
    let best;
    let bd = r;
    for (const x of players()) {
        if (x.clan === undefined || x.clan === c.id)
            continue;
        if (x.clanRole === "assassin" && !seeAssassins && !((c.caught?.[x.id] ?? 0) > now()))
            continue;
        const e = entityOf(x);
        if (!e || e.dimension.id !== dimId)
            continue;
        try {
            const d = dist(e.location, at);
            if (d < bd) {
                bd = d;
                best = e;
            }
        }
        catch {
            /* ignore */
        }
    }
    return best;
}
/**
 * Clan war: the enemy clan member this bot should go after right now (or undefined).
 * Around its own base it defends (24 blocks), on a raid it fights everyone near (32), otherwise
 * only people who come close (10). Assassins only go for their target.
 */
export function clanEnemy(rt) {
    const s = rt.s;
    const c = clanOf(s);
    if (!c || s.clanRole === "assassin")
        return undefined;
    let r = 10;
    if (c.raid?.phase === "fight")
        r = 32;
    else if (c.base && c.base.dim === rt.e.dimension.id && distH(rt.e.location, c.base) < 40)
        r = 24;
    let best;
    let bd = r;
    for (const x of players()) {
        if (x.clan === undefined || x.clan === c.id)
            continue;
        if (x.clanRole === "assassin" && !((c.caught?.[x.id] ?? 0) > now()))
            continue; // (sneaking: nobody's noticed it yet)
        const e = entityOf(x);
        if (!e || e.dimension.id !== rt.e.dimension.id)
            continue;
        const d = dist(e.location, rt.e.location);
        if (d < bd) {
            bd = d;
            best = e;
        }
    }
    return best;
}
/**
 * Someone hit a clan member. The chief's guards (and anyone close) go for the attacker; an assassin
 * that hit anybody but the chief is caught: that whole clan hunts it down.
 */
export function onClanHurt(rt, src) {
    const s = rt.s;
    const c = clanOf(s);
    if (!c || !src)
        return;
    let srt;
    let isPlayer = false;
    try {
        srt = rtForEntityId(src.id);
        isPlayer = src.typeId === "minecraft:player";
    }
    catch {
        return;
    }
    const t = now();
    if (srt?.s.clan === c.id)
        return; // (friendly fire)
    if (!srt && !isPlayer)
        return; // (mobs and golems are dealt with elsewhere)
    // it hits back
    try {
        engageRunner(rt, src);
    }
    catch {
        /* ignore */
    }
    if (srt?.s.clanRole === "assassin") {
        srt.sneaking = false;
        try {
            srt.e.removeEffect("invisibility");
        }
        catch {
            /* ignore */
        }
        if (s.clanRole !== "chief") {
            c.caught = c.caught ?? {};
            if (!((c.caught[srt.s.id] ?? 0) > t))
                say(`§c${clanName(c.id)}§c caught an assassin: ${srt.s.name}!`);
            c.caught[srt.s.id] = t + 2400;
        }
    }
    // everyone of the clan close by jumps in (the guards always, when it's the chief)
    for (const m of membersOf(c)) {
        if (m.id === s.id)
            continue;
        const mrt = runtimeOf(m.id);
        if (!mrt || !alive(mrt.e) || mrt.e.dimension.id !== rt.e.dimension.id)
            continue;
        const d = dist(mrt.e.location, rt.e.location);
        const guardingChief = s.clanRole === "chief" && m.clanRole === "guard";
        const caught = srt?.s.clanRole === "assassin" && s.clanRole !== "chief";
        if (d <= 24 || (guardingChief && d <= 48) || (caught && d <= 64))
            engageRunner(mrt, src);
    }
}
// ---------------------------------------------------------------- builders
function builderTask(rt, c) {
    const s = rt.s;
    const B = c.base;
    if (!B || B.dim !== rt.e.dimension.id || s.gear.pickaxe < 1)
        return false; // (gears up first)
    if (c.stage >= STAGES.length)
        return false; // castle done: back to normal life around it
    const t = now();
    const dim = rt.e.dimension;
    const stage = STAGES[c.stage];
    const ops = stageOps(c, stage);
    // skip what's already done
    let checks = 0;
    let cell;
    let op;
    while (c.i < ops.length && checks++ < 60) {
        op = ops[c.i];
        cell = opCell(c, dim, op);
        if (!cell || opDone(dim, op, cell)) {
            c.i++;
            cell = undefined;
            continue;
        }
        break;
    }
    if (c.i >= ops.length) {
        if (stage === "mine") {
            const last = ops[ops.length - 1];
            c.mineBottom = { x: B.x + last.x, y: B.y + last.y, z: B.z + last.z };
        }
        say(`§7${clanName(c.id)}§7 finished ${STAGE_LABEL[stage]}`);
        c.stage++;
        c.i = 0;
        mark();
        return true;
    }
    if (!cell)
        return true; // (still checking — next tick)
    task(rt, `building ${STAGE_LABEL[stage]} (${Math.round((c.i / ops.length) * 100)}%)`);
    // material first
    if (op.kind === "place" && !hasMaterial(s, op.item)) {
        if (op.item !== "stone") {
            c.i++; // (a torch it doesn't have: skip it)
            return true;
        }
        if (takeFromChest(rt, c, (id) => STONE_BUILD.includes(id), 64))
            return true;
        task(rt, "mining stone for the castle");
        workTick(rt, { t: "gather", res: "stone", count: 48 }, undefined);
        return true;
    }
    // close enough to reach it?
    const eye = rt.e.getHeadLocation();
    const reach = op.kind === "dig" ? 5 : CFG.BUILD_REACH;
    if (dist(eye, center(cell)) > reach) {
        const to = op.g ? { x: cell.x + 0.5, y: cell.y - op.y + 1, z: cell.z + 0.5 } : { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 };
        const st = travelTo(rt, to, `build:${c.stage}:${Math.floor(c.i / 8)}`, { r: op.kind === "dig" ? 2 : 3, dy: op.kind === "dig" ? 2 : 8 });
        if (st === "failed") {
            rt.buildFails = (rt.buildFails ?? 0) + 1;
            if (rt.buildFails > 6) {
                c.i++; // (can't get to that one: skip it)
                rt.buildFails = 0;
            }
        }
        return true;
    }
    rt.buildFails = 0;
    holdStill(rt);
    if (t % 2 !== 0)
        return true;
    // never into the cells it stands in
    const fp = rt.e.location;
    if (op.kind === "place" && Math.floor(fp.x) === cell.x && Math.floor(fp.z) === cell.z && Math.abs(Math.floor(fp.y) - cell.y) <= 1) {
        travelTo(rt, { x: cell.x + 2.5, y: fp.y, z: cell.z + 0.5 }, "build-step", { r: 1, dy: 3 });
        return true;
    }
    face(rt.e, center(cell));
    swing(rt);
    if (op.kind === "dig") {
        breakBlock(rt, cell, blockIdAt(dim, cell));
    }
    else {
        const item = op.item === "stone" ? takeStone(s) : op.item;
        if (!item)
            return true;
        if (op.item !== "stone")
            invTake(s, item, 1);
        try {
            dim.getBlock(cell)?.setType(item);
            rt.handHold = { item, until: t + 6 };
            sound(dim, item === "minecraft:torch" ? "dig.wood" : "dig.stone", center(cell), 0.7, 1);
        }
        catch {
            if (op.item === "stone")
                invAdd(s, item, 1);
        }
    }
    c.i++;
    return true;
}
function hasMaterial(s, item) {
    if (item === "stone")
        return STONE_BUILD.some((id) => inv(s, id) > 0);
    return inv(s, item) > 0;
}
function takeStone(s) {
    for (const id of STONE_BUILD)
        if (invTake(s, id, 1))
            return id;
    return undefined;
}
/** Ground height under a column (skipping trees and the castle's own stone), near the base height. */
function groundY(dim, x, z, near) {
    let top;
    try {
        top = dim.getTopmostBlock({ x, z });
    }
    catch {
        top = undefined;
    }
    if (!top)
        return undefined;
    let y = top.y;
    for (let k = 0; k < 48; k++, y--) {
        const id = blockIdAt(dim, { x, y, z });
        if (id === "")
            return undefined;
        const c = classify(id);
        if (c !== SOLID && c !== HARD)
            continue;
        if (isLog(id) || id.includes("leaves") || id === "minecraft:cobblestone" || id === "minecraft:stone_bricks" ||
            id === "minecraft:torch" || id === "minecraft:mossy_cobblestone")
            continue;
        break;
    }
    return Math.max(near - 6, Math.min(near + 6, y));
}
const groundCache = new Map();
function opCell(c, dim, op) {
    const B = c.base;
    const x = B.x + op.x;
    const z = B.z + op.z;
    if (!op.g)
        return { x, y: B.y + op.y, z };
    const k = `${c.id}:${x},${z}`;
    let gy = groundCache.get(k);
    if (gy === undefined) {
        gy = groundY(dim, x, z, B.y - 1);
        if (gy === undefined)
            return undefined;
        if (groundCache.size > 4000)
            groundCache.clear();
        groundCache.set(k, gy);
    }
    return { x, y: gy + op.y, z };
}
function opDone(dim, op, cell) {
    const id = blockIdAt(dim, cell);
    if (id === "")
        return false; // (not loaded: try again later)
    const k = classify(id);
    if (op.kind === "dig")
        return k === AIR || k === PASS || k === WATER || k === HARD || k === HAZARD; // (never digs into lava / bedrock)
    if (op.fill)
        return k === SOLID || k === HARD;
    if (op.item === "minecraft:torch")
        return id === "minecraft:torch" || k !== AIR;
    // a wall block: anything solid that isn't a tree already counts
    return (k === SOLID || k === HARD) && !isLog(id) && !id.includes("leaves");
}
const opsCache = new Map();
/** Every block of one building stage, relative to the base centre. g: height from the ground there. */
function stageOps(c, stage) {
    const key = `${c.id}:${stage}:${c.base.y}`;
    let ops = opsCache.get(key);
    if (ops)
        return ops;
    ops = [];
    const R = CFG.CASTLE_RADIUS;
    const dig = (x, y, z) => ops.push({ kind: "dig", x, y, z });
    const put = (x, y, z, item = "stone", g = false, fill = false) => ops.push({ kind: "place", x, y, z, item, g, fill });
    switch (stage) {
        case "bunker": {
            // a staircase down (2 wide) from inside the walls, then a 8 × 6 room 10 blocks under the base
            for (let k = 0; k <= 9; k++)
                for (const x of [6, 7])
                    for (let dy = 2; dy >= 0; dy--)
                        dig(x, -1 - k + dy, -3 + k);
            const fy = -11;
            for (let x = 3; x <= 10; x++)
                for (let z = 7; z <= 12; z++)
                    for (let dy = 2; dy >= 0; dy--)
                        dig(x, fy + dy, z);
            for (const [x, z] of [[3, 7], [10, 7], [3, 12], [10, 12]])
                put(x, fy, z, "minecraft:torch");
            break;
        }
        case "mine": {
            // another staircase from the bunker down toward diamond level, then long 2 × 2 tunnels
            const fy = -11;
            const minY = -54 - c.base.y;
            let y = fy;
            let x = 11;
            for (let k = 0; k < 40 && y - 1 > minY; k++) {
                y--;
                for (const z of [9, 10])
                    for (let dy = 2; dy >= 0; dy--)
                        dig(x, y + dy, z);
                x++;
            }
            for (let dz = 1; dz <= 20; dz++)
                for (const zz of [9 - dz, 10 + dz])
                    for (const xx of [x - 1, x])
                        for (let dy = 1; dy >= 0; dy--)
                            dig(xx, y + dy, zz);
            for (let dx = 1; dx <= 20; dx++)
                for (const z of [9, 10])
                    for (let dy = 1; dy >= 0; dy--)
                        dig(x + dx, y + dy, z);
            break;
        }
        case "walls": {
            // a square curtain wall, 5 high with battlements, a 3-wide gate on the north side
            for (let y = 1; y <= 5; y++) {
                for (let i = -R; i <= R; i++) {
                    for (const [x, z] of [[i, -R], [i, R], [-R, i], [R, i]]) {
                        if ((x === -R || x === R) && (z === -R || z === R) && (i !== -R && i !== R))
                            continue;
                        if (z === -R && Math.abs(x) <= 1 && y <= 4)
                            continue; // the gate
                        put(x, y, z, "stone", true);
                    }
                }
            }
            for (let i = -R; i <= R; i += 2)
                for (const [x, z] of [[i, -R], [i, R], [-R, i], [R, i]])
                    if (!(z === -R && Math.abs(x) <= 1))
                        put(x, 6, z, "stone", true);
            break;
        }
        case "towers": {
            // a round-ish tower on every corner, 9 high
            for (const [cx, cz] of [[-R, -R], [R, -R], [-R, R], [R, R]]) {
                for (let y = 1; y <= 9; y++)
                    for (let dx = -1; dx <= 1; dx++)
                        for (let dz = -1; dz <= 1; dz++)
                            if (dx !== 0 || dz !== 0)
                                put(cx + dx, y, cz + dz, "stone", true);
                for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]])
                    put(cx + dx, 10, cz + dz, "stone", true);
            }
            break;
        }
        case "keep": {
            // clear the inside, a stone floor, 6 high walls with a door and windows, a roof, battlements
            const K = 4;
            for (let x = -K + 1; x <= K - 1; x++)
                for (let z = -K + 1; z <= K - 1; z++)
                    for (let y = 5; y >= 0; y--)
                        if (!(y === 0 && x === 2 && (z === 2 || z === 1)))
                            dig(x, y, z);
            for (let x = -K; x <= K; x++)
                for (let z = -K; z <= K; z++)
                    put(x, -1, z, "stone", false, true);
            for (let y = 0; y <= 5; y++) {
                for (let x = -K; x <= K; x++) {
                    for (let z = -K; z <= K; z++) {
                        if (Math.abs(x) !== K && Math.abs(z) !== K)
                            continue;
                        if (x === 0 && z === -K && y <= 1)
                            continue; // door
                        if (y === 2 && ((Math.abs(x) === K && z === 0) || (x === 0 && z === K)))
                            continue; // windows
                        put(x, y, z);
                    }
                }
            }
            for (let x = -K; x <= K; x++)
                for (let z = -K; z <= K; z++)
                    put(x, 6, z);
            for (let x = -K; x <= K; x++)
                for (let z = -K; z <= K; z++)
                    if ((Math.abs(x) === K || Math.abs(z) === K) && (x + z) % 2 === 0)
                        put(x, 7, z);
            for (const [x, z] of [[-3, -3], [-3, 3], [3, -3]])
                put(x, 0, z, "minecraft:torch");
            break;
        }
    }
    opsCache.set(key, ops);
    return ops;
}
// ---------------------------------------------------------------- the clan chest
function chestOf(rt, c) {
    if (!c.chest || c.base?.dim !== rt.e.dimension.id)
        return undefined;
    try {
        const b = rt.e.dimension.getBlock(c.chest);
        if (!b || b.typeId !== "minecraft:chest") {
            // (it got broken: a new one goes down in the same spot)
            b?.setType("minecraft:chest");
        }
        return rt.e.dimension.getBlock(c.chest)?.getComponent("minecraft:inventory")?.container;
    }
    catch {
        return undefined;
    }
}
function chestCount(con, pred) {
    let n = 0;
    for (let i = 0; i < con.size; i++) {
        const it = con.getItem(i);
        if (it && pred(it.typeId))
            n += it.amount;
    }
    return n;
}
function chestTake(con, pred, max) {
    const got = {};
    let left = max;
    for (let i = 0; i < con.size && left > 0; i++) {
        const it = con.getItem(i);
        if (!it || !pred(it.typeId))
            continue;
        const k = Math.min(left, it.amount);
        got[it.typeId] = (got[it.typeId] ?? 0) + k;
        left -= k;
        try {
            if (k >= it.amount)
                con.setItem(i, undefined);
            else {
                it.amount -= k;
                con.setItem(i, it);
            }
        }
        catch {
            /* ignore */
        }
    }
    return got;
}
function chestPut(con, id, n) {
    let left = n;
    while (left > 0) {
        const k = Math.min(64, left);
        let rest;
        try {
            rest = con.addItem(new ItemStack(id, k));
        }
        catch {
            return n - left;
        }
        const moved = k - (rest?.amount ?? 0);
        if (moved <= 0)
            break;
        left -= moved;
    }
    return n - left;
}
/** Walk to the clan chest. True once it's standing at it. */
function atChest(rt, c, label) {
    if (!c.chest || c.base?.dim !== rt.e.dimension.id)
        return false;
    if (dist(rt.e.location, center(c.chest)) <= 3.5)
        return true;
    task(rt, label);
    travelTo(rt, { x: c.chest.x + 0.5, y: c.chest.y, z: c.chest.z - 1.5 }, "clan-chest", { r: 2, dy: 2 });
    return false;
}
/** Get some of something out of the clan chest (if there's any). True while it's busy doing that. */
function takeFromChest(rt, c, pred, max) {
    const t = now();
    if (t < (rt.chestEmptyUntil ?? 0))
        return false;
    const con0 = chestOf(rt, c);
    if (!con0 || chestCount(con0, pred) <= 0) {
        rt.chestEmptyUntil = t + 600;
        return false;
    }
    if (!atChest(rt, c, "getting stone from the clan chest"))
        return true;
    const con = chestOf(rt, c);
    if (!con)
        return false;
    const got = chestTake(con, pred, max);
    for (const [id, n] of Object.entries(got))
        invAdd(rt.s, id, n);
    sound(rt.e.dimension, "random.chestopen", center(c.chest), 0.7, 1);
    return true;
}
/** Iron armor pieces (and a diamond sword) from what the miners brought home. */
function armorFromChest(rt, c) {
    const s = rt.s;
    const g = s.gear;
    const t = now();
    if (t < (rt.armorCheckAt ?? 0) || !c.chest || c.base?.dim !== rt.e.dimension.id)
        return false;
    if (distH(rt.e.location, c.base) > 64) {
        rt.armorCheckAt = t + 200;
        return false;
    }
    const slot = ["chest", "legs", "helmet", "feet"].find((k) => g[k] < 3);
    const wantDiamondSword = g.sword < 4;
    if (!slot && !wantDiamondSword) {
        rt.armorCheckAt = t + 1200;
        return false;
    }
    const con = chestOf(rt, c);
    if (!con)
        return false;
    const ingots = chestCount(con, (id) => id === "minecraft:iron_ingot");
    const diamonds = chestCount(con, (id) => id === "minecraft:diamond");
    const doArmor = slot && ingots >= ARMOR_COST[slot];
    const doSword = !doArmor && wantDiamondSword && diamonds >= 2;
    if (!doArmor && !doSword) {
        rt.armorCheckAt = t + 400;
        return false;
    }
    if (!atChest(rt, c, "going to make armor at the clan chest"))
        return true;
    if (doArmor) {
        chestTake(con, (id) => id === "minecraft:iron_ingot", ARMOR_COST[slot]);
        applyGoal({ kind: "armor", slot, tier: 3 }, g);
        sound(rt.e.dimension, "armor.equip_iron", rt.e.location, 0.9, 1);
        dlog(`${s.name} made iron ${slot} from the clan chest`);
    }
    else {
        chestTake(con, (id) => id === "minecraft:diamond", 2);
        applyGoal({ kind: "tool", slot: "sword", tier: 4 }, g);
        sound(rt.e.dimension, "random.anvil_use", rt.e.location, 0.6, 1.2);
        dlog(`${s.name} made a diamond sword from the clan chest`);
    }
    craftAnim(rt);
    swing(rt);
    holdStill(rt);
    rt.armorCheckAt = t + 40;
    return true;
}
// ---------------------------------------------------------------- miners
function minerTask(rt, c) {
    const s = rt.s;
    const t = now();
    if (!ironReady(s))
        return false; // (its own iron tools first)
    const M = (rt.mine = rt.mine ?? { since: t });
    const raw = inv(s, "minecraft:raw_iron") + inv(s, "minecraft:iron_ingot");
    const coal = inv(s, "minecraft:coal");
    const dia = inv(s, "minecraft:diamond");
    // bag full (or been out a while): home to smelt and store it
    if (c.chest && (raw >= 16 || dia >= 3 || coal >= 24 || (t - M.since > 6000 && raw + dia + coal > 0))) {
        if (!atChest(rt, c, "taking ores to the clan chest"))
            return true;
        depositOres(rt, c);
        rt.mine = { since: t };
        return true;
    }
    // down the clan mine if it has one
    const B = c.base;
    if (B && c.stage > STAGES.indexOf("mine") && B.dim === rt.e.dimension.id && rt.e.location.y > B.y - 20 && t - (M.downAt ?? -9999) > 2400) {
        const bottom = c.mineBottom ?? { x: B.x + 30, y: Math.max(-50, B.y - 40), z: B.z + 9 };
        task(rt, "heading down the clan mine");
        const st = travelTo(rt, bottom, "clan-mine", { r: 6, dy: 8 });
        if (st === "moving")
            return true;
        M.downAt = t;
    }
    // coal to smelt with, iron, diamonds
    let res = "iron";
    if (coal < Math.ceil(raw / 8) + 2)
        res = "coal";
    else if (s.gear.pickaxe >= 3 && raw >= 8 && dia < 3)
        res = "diamond";
    task(rt, `mining ${res} for the clan`);
    gatherTick(rt, res, res === "diamond" ? 1 : 4, undefined, true);
    return true;
}
/** Smelt the raw iron (1 coal per 8, at the clan base) and put the ores in the chest. */
function depositOres(rt, c) {
    const s = rt.s;
    const con = chestOf(rt, c);
    if (!con)
        return;
    const raw = inv(s, "minecraft:raw_iron");
    if (raw > 0) {
        const fuel = Math.ceil(raw / 8);
        const n = inv(s, "minecraft:coal") >= fuel ? raw : Math.min(raw, inv(s, "minecraft:coal") * 8);
        if (n > 0) {
            invTake(s, "minecraft:raw_iron", n);
            invTake(s, "minecraft:coal", Math.ceil(n / 8));
            invAdd(s, "minecraft:iron_ingot", n);
            sound(rt.e.dimension, "block.furnace.lit", rt.e.location, 0.8, 1);
        }
    }
    let stored = 0;
    for (const id of ORES_TO_STORE) {
        const keep = id === "minecraft:coal" ? 4 : 0;
        const n = inv(s, id) - keep;
        if (n <= 0)
            continue;
        const moved = chestPut(con, id, n);
        invTake(s, id, moved);
        stored += moved;
    }
    if (stored > 0) {
        swing(rt);
        sound(rt.e.dimension, "random.chestopen", center(c.chest), 0.8, 1);
        dlog(`${s.name} stored ${stored} ores in the clan chest`);
    }
}
// ---------------------------------------------------------------- the assassin
function assassinTask(rt, c) {
    const s = rt.s;
    const t = now();
    if (!ironReady(s))
        return false;
    // the enemy chief closest to it
    let target;
    let bd = 600;
    for (const o of clans.values()) {
        if (o.id === c.id)
            continue;
        const ch = chiefOf(o);
        const ce = ch && ch.clan === o.id ? entityOf(ch) : undefined;
        if (!ce || ce.dimension.id !== rt.e.dimension.id)
            continue;
        const d = dist(ce.location, rt.e.location);
        if (d < bd) {
            bd = d;
            target = ce;
        }
    }
    if (!target) {
        rt.sneaking = false;
        return false;
    }
    // sneaking in: nobody sees it coming (until it's caught)
    const caught = [...clans.values()].some((o) => (o.caught?.[s.id] ?? 0) > t);
    rt.sneaking = !caught && bd < 64;
    if (rt.sneaking) {
        try {
            rt.e.addEffect("invisibility", 60, { showParticles: false });
        }
        catch {
            /* ignore */
        }
    }
    if (t % 100 === 0)
        decorate(rt, c);
    if (bd <= 5) {
        // strike: the chief (its guards will be on it now)
        engageRunner(rt, target);
        task(rt, "going for the kill");
        return false;
    }
    task(rt, rt.sneaking ? "sneaking into an enemy base" : "on its way to an enemy base");
    travelTo(rt, target.location, `assassin:${Math.floor(target.location.x / 4)},${Math.floor(target.location.z / 4)}`, { r: 3, dy: 3 });
    return true;
}
// ---------------------------------------------------------------- golem guards
function golemTick(c, t) {
    if (!c.base || c.fallen)
        return;
    c.golems = (c.golems ?? []).filter((id) => alive(world.getEntity(id)));
    let dim;
    try {
        dim = world.getDimension(c.base.dim);
    }
    catch {
        return;
    }
    // iron in the chest → a new golem guard
    if (c.golems.length < CFG.CLAN_GOLEMS && c.chest && t % 200 === 0) {
        try {
            const con = dim.getBlock(c.chest)?.getComponent("minecraft:inventory")?.container;
            if (con) {
                const iron = chestCount(con, (id) => id === "minecraft:iron_ingot") + 9 * chestCount(con, (id) => id === "minecraft:iron_block");
                if (iron >= CFG.CLAN_GOLEM_IRON) {
                    let need = CFG.CLAN_GOLEM_IRON;
                    const blocks = chestTake(con, (id) => id === "minecraft:iron_block", Math.floor(need / 9));
                    need -= 9 * (blocks["minecraft:iron_block"] ?? 0);
                    if (need > 0)
                        chestTake(con, (id) => id === "minecraft:iron_ingot", need);
                    const g = dim.spawnEntity("minecraft:iron_golem", { x: c.base.x + 0.5, y: c.base.y, z: c.base.z - 7 + 0.5 });
                    g.addTag("clan_golem");
                    g.addTag(`clan_${c.id}`);
                    g.nameTag = `${clanName(c.id)} Guard`;
                    c.golems.push(g.id);
                    say(`§7${clanName(c.id)}§7 built an iron golem guard (${c.golems.length}/${CFG.CLAN_GOLEMS})`);
                    mark();
                }
            }
        }
        catch {
            /* ignore */
        }
    }
    for (const id of c.golems) {
        const g = world.getEntity(id);
        if (!g)
            continue;
        const enemy = enemyNear(c, g.location, g.dimension.id, 20);
        if (enemy) {
            // point it at them: a golem goes for whatever hurts it (a scratch, healed right back)
            if (t - (c.provokedAt?.[id] ?? -999) >= 80) {
                c.provokedAt = c.provokedAt ?? {};
                c.provokedAt[id] = t;
                try {
                    g.applyDamage(1, { cause: EntityDamageCause.entityAttack, damagingEntity: enemy });
                    const h = g.getComponent("minecraft:health");
                    if (h)
                        h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + 1));
                }
                catch {
                    /* ignore */
                }
            }
            // (and if it's right on them, a golem slam)
            if (dist(g.location, enemy.location) <= 2.6) {
                try {
                    enemy.applyDamage(7 + Math.floor(Math.random() * 8), { cause: EntityDamageCause.entityAttack, damagingEntity: g });
                    enemy.applyImpulse({ x: 0, y: 0.5, z: 0 });
                }
                catch {
                    /* ignore */
                }
            }
        }
        else if (distH(g.location, c.base) > 28) {
            // wandered off: back to the base
            try {
                g.teleport({ x: c.base.x + 0.5, y: c.base.y, z: c.base.z - 7 + 0.5 });
            }
            catch {
                /* ignore */
            }
        }
    }
}
/** Its own clan's golem guard (never a target for that clan). */
export function ownClanGolem(s, g) {
    try {
        return s.clan !== undefined && g.hasTag(`clan_${s.clan}`);
    }
    catch {
        return false;
    }
}
// ---------------------------------------------------------------- raids
/** Everyone ready: at least 3 of them, and every member in a full set of armor. */
function raidReady(c) {
    const ms = membersOf(c);
    if (ms.length < 3 || c.fallen || !c.base)
        return false;
    return ms.every((m) => m.respawnAt === undefined && fullArmor(m, CFG.CLAN_RAID_ARMOR));
}
function raidTick(c, t) {
    if (c.raid || c.fallen || t - (c.lastRaid ?? 0) < CFG.CLAN_RAID_EVERY || t % 200 !== 0)
        return;
    if (!raidReady(c))
        return;
    // the closest enemy base
    let target;
    let bd = Number.POSITIVE_INFINITY;
    for (const o of clans.values()) {
        if (o.id === c.id || !o.base || o.base.dim !== c.base.dim)
            continue;
        const d = distH(o.base, c.base);
        if (d < bd) {
            bd = d;
            target = o;
        }
    }
    if (!target)
        return;
    c.raid = { target: target.id, phase: "rally", since: t };
    const ch = chiefOf(c);
    say(`§c${ch?.name ?? "The chief"} is gathering ${clanName(c.id)}§c to raid ${clanName(target.id)}§c!`);
    mark();
}
/** The chief's side of a raid: gather everyone, march over, fight, come home. */
function raidLead(rt, c) {
    const s = rt.s;
    const t = now();
    const R = c.raid;
    const o = clans.get(R.target);
    const endRaid = (msg) => {
        c.raid = undefined;
        c.lastRaid = t;
        if (msg)
            say(msg);
        mark();
        return false;
    };
    if (!o || !o.base || o.base.dim !== rt.e.dimension.id)
        return endRaid(`§7${clanName(c.id)}§7 called off its raid`);
    const ms = membersOf(c).filter((m) => m.id !== s.id && m.clanRole !== "assassin");
    const behind = ms.filter((m) => {
        const e = entityOf(m);
        return e && e.dimension.id === rt.e.dimension.id && distH(e.location, rt.e.location) > CFG.CLAN_RAID_STICK;
    });
    switch (R.phase) {
        case "rally":
            task(rt, "gathering the clan for a raid");
            holdStill(rt);
            if (behind.length === 0 || t - R.since > 600) {
                R.phase = "march";
                R.since = t;
                say(`<${s.name}> let's go! ${clanName(o.id)}§r won't know what hit them`);
            }
            return true;
        case "march": {
            // (waits up for anyone falling more than 20 blocks behind)
            if (behind.length > 0 && t - (R.waitSince ?? t) < 200) {
                R.waitSince = R.waitSince ?? t;
                task(rt, "waiting for the clan to catch up");
                holdStill(rt);
                return true;
            }
            R.waitSince = undefined;
            task(rt, `leading a raid on ${clanName(o.id)}`);
            const st = travelTo(rt, o.base, `raid:${o.id}`, { r: 10, dy: 8 });
            if (st === "arrived" || distH(rt.e.location, o.base) < 14) {
                R.phase = "fight";
                R.since = t;
                say(`§c${clanName(c.id)}§c is raiding ${clanName(o.id)}§c!`);
            }
            else if (t - R.since > 4800)
                return endRaid(`§7${clanName(c.id)}§7 couldn't reach ${clanName(o.id)}`);
            return true;
        }
        case "fight": {
            const och = chiefOf(o);
            const alive2 = och && och.clan === o.id && !och.retired && !o.fallen;
            if (!alive2)
                return endRaid(`§6${clanName(c.id)}§6 won the raid on ${clanName(o.id)}!`);
            if (t - R.since > 3600 || s.hp <= 8)
                return endRaid(`§7${clanName(c.id)}§7 pulls back from ${clanName(o.id)}`);
            task(rt, `raiding ${clanName(o.id)}`);
            // (the fighting itself: its brain goes for enemies close by; otherwise it pushes to their chest)
            travelTo(rt, o.base, `raid-in:${o.id}`, { r: 4, dy: 4 });
            return true;
        }
    }
    return false;
}
/** A member on a raid: never more than 20 blocks from the chief. True while it's catching up / escorting. */
function raidFollow(rt, c) {
    const ch = chiefOf(c);
    const ce = ch ? entityOf(ch) : undefined;
    if (!ce || ce.dimension.id !== rt.e.dimension.id)
        return false;
    const d = distH(rt.e.location, ce.location);
    const far = c.raid.phase === "fight" ? CFG.CLAN_RAID_STICK : 8;
    if (d > far) {
        task(rt, `following ${ch.name} on the raid`);
        travelTo(rt, ce.location, `raid-follow:${Math.floor(ce.location.x / 4)},${Math.floor(ce.location.z / 4)}`, { r: 5, dy: 6 });
        return true;
    }
    if (c.raid.phase === "fight")
        return false; // (in range: its brain fights whoever is close)
    holdStill(rt);
    try {
        face(rt.e, ce.getHeadLocation());
    }
    catch {
        /* ignore */
    }
    task(rt, `raiding with ${ch.name}`);
    return true;
}
// ---------------------------------------------------------------- status
export function clanStatusLines() {
    load();
    const out = [];
    for (const c of clans.values()) {
        const ms = membersOf(c);
        const ch = chiefOf(c);
        const jobs = {};
        for (const m of ms)
            jobs[m.clanRole] = (jobs[m.clanRole] ?? 0) + 1;
        const stage = c.base ? (c.stage >= STAGES.length ? "castle done" : `building ${STAGES[c.stage]}`) : "no base yet";
        out.push(`${clanName(c.id)}§7: ${ms.length}/${CFG.CLAN_SIZE} | chief ${ch?.name ?? "—"}${c.fallen ? " §4(fallen)§7" : ""} | ` +
            `${Object.entries(jobs).map(([k, v]) => `${v} ${k}`).join(", ")} | ${stage} | golems ${(c.golems ?? []).length}` +
            (c.raid ? ` | §craiding ${clanName(c.raid.target)}` : ""));
    }
    if (out.length === 0)
        out.push("§7No clans yet (they form once there are a few Player bots around).");
    return out;
}
