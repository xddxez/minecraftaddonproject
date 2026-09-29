import * as MC from "@minecraft/server";
import { BlockVolume, EntityDamageCause, ItemStack, system, world } from "@minecraft/server";
import { breakBlock, craftAnim, holdStill, mineTick, swing } from "./actions.js";
import { inClanZone, setClanZone } from "./doors.js";
import { AIR, HARD, HAZARD, LOG_BLOCKS, PASS, SOLID, WATER, classify, isLog, knownBlockTypes } from "./blocks.js";
import { CFG } from "./config.js";
import { applyGoal } from "./items.js";
import { myWolf, tameTask } from "./pets.js";
import { isPaused } from "./admin.js";
import { allSessions, engageRunner, rtForEntityId, runtimeOf, say } from "./sessions.js";
import { inv, invAdd, invTake } from "./session.js";
import { travelTo } from "./travel.js";
import { gatherTick, workTick } from "./work.js";
import { alive, blockIdAt, center, dist, distH, dlog, face, now, sound } from "./util.js";
/**
 * Clans of Player bots, played out over a 3-day cycle.
 *
 * Day 1 — setup. Up to 5 unclanned bots become chiefs (in a full set of iron armor, for good). Chiefs
 *   walk up to unclanned bots one at a time and ask them to join (50/50; a "no" is respected for a
 *   while). Everyone is neutral: no fighting, no golems, no spies or trappers. Clanless bots just live.
 * Day 2 — gathering and settling. Members gather at their chief; the chief looks for a base with lots
 *   of wood around, at least 150 blocks from every other clan's base. The base becomes the clan's
 *   respawn point. Miners dig the bunker and tunnels the clan lives in, builders start the castle,
 *   everyone else harvests (wood above all). Still neutral.
 * Day 3 — war. Clans are hostile: anyone from another clan within 15 blocks gets attacked (more when
 *   they're harvesting the same spot). Golem guards, spies and trappers switch on. Building and
 *   harvesting go on (castle → houses → a skyscraper).
 *
 * Jobs (the chief hands them out and moves people around when something falls behind):
 *   knights — never more than 10 blocks from the chief, fight anyone who threatens it
 *   miners   — iron, diamonds, coal and lots of stone into the clan's double chest; they dig the bunkers
 *   builders — castle walls, towers, keep, houses, a skyscraper
 *   spy (max 1) — poses as a clanless bot, gets recruited by an enemy clan, waits a full day, then goes
 *                 for that clan's chief. Caught → that clan hunts him.
 *   trapper  — 5 TNT under an enemy clan's chest, arms it, runs, boom (never on its own base)
 * Discipline: a member who gets nowhere with its job for 5 minutes gets a warning; 3 warnings and it's
 * exiled. An exile has to leave the area or its old clan attacks it. Other clans can take it in.
 * Clanless bots can trade ores with a clan's chest for iron and gold.
 * Once a chief dies, nobody in that clan respawns any more.
 */
const CLANS_DP = "hunter:clans_v3";
export const CLAN_NAMES = ["§cRed Wolves", "§9Blue Sharks", "§aGreen Vipers", "§eGold Lions", "§5Purple Ravens", "§6Orange Foxes",
    "§bIce Bears", "§dPink Panthers", "§2Forest Owls", "§8Iron Crows"];
export const ROLE_LABEL = { chief: "Chief", knight: "Knight", miner: "Miner", builder: "Builder", spy: "Spy", trapper: "Trapper" };
/** Jobs handed out as people join (after the chief). */
// (the spy and the trapper come early: before, a clan needed 8 members before anyone got those jobs)
const ROLE_ORDER = ["miner", "builder", "spy", "trapper", "knight", "miner", "builder", "knight", "builder"];
const MAX_ROLE = { spy: 1, knight: 3, trapper: 2 };
/** Warnings: how much a job has to get done in 5 minutes. */
const JOB_TARGET = { miner: 20, builder: 12, knight: 40, spy: 1, trapper: 1 };
const DIG_STAGES = ["bunker", "tunnels", "mine"];
const BUILD_STAGES = ["keep", "walls", "towers", "houses", "skyscraper"];
const HALL_STAGES = ["hall"];
const STAGE_LABEL = {
    bunker: "the underground bunker", tunnels: "the living tunnels", mine: "the mine",
    walls: "the castle walls", towers: "the corner towers", keep: "the keep", houses: "the houses", skyscraper: "a skyscraper",
    hall: "the community hall",
};
const STONE_BUILD = ["minecraft:cobblestone", "minecraft:stone_bricks", "minecraft:cobbled_deepslate", "minecraft:stone", "minecraft:blackstone",
    "minecraft:andesite", "minecraft:diorite", "minecraft:granite", "minecraft:tuff", "minecraft:deepslate", "minecraft:mossy_cobblestone"];
const TO_CHEST = ["minecraft:iron_ingot", "minecraft:raw_iron", "minecraft:coal", "minecraft:diamond", "minecraft:raw_gold", "minecraft:gold_ingot",
    "minecraft:emerald", "minecraft:lapis_lazuli", "minecraft:redstone", "minecraft:cobblestone", "minecraft:cobbled_deepslate", "minecraft:stone",
    "minecraft:andesite", "minecraft:diorite", "minecraft:granite", "minecraft:tuff", "minecraft:blackstone"];
const ARMOR_COST = { helmet: 5, chest: 8, legs: 7, feet: 4 };
const clans = new Map();
/** World state: the phase and when it started (absolute world time). */
let W = { phase: CFG.CLAN_PHASE, since: -1 };
let loaded = false;
let dirty = false;
export function clanName(c) {
    return (CLAN_NAMES[c % CLAN_NAMES.length] ?? "§fClan " + c) + "§r";
}
function worldTime() {
    try {
        return world.getAbsoluteTime();
    }
    catch {
        return system.currentTick;
    }
}
function load() {
    if (loaded)
        return;
    loaded = true;
    try {
        const raw = world.getDynamicProperty(CLANS_DP);
        if (typeof raw === "string") {
            const d = JSON.parse(raw);
            W = d.w ?? W;
            for (const c of d.clans ?? [])
                clans.set(c.id, c);
        }
    }
    catch {
        /* start fresh */
    }
    if (W.since < 0)
        W.since = worldTime();
}
function save() {
    if (!dirty)
        return;
    dirty = false;
    try {
        world.setDynamicProperty(CLANS_DP, JSON.stringify({ w: W, clans: [...clans.values()] }));
    }
    catch {
        /* ignore */
    }
}
function mark() {
    dirty = true;
}
function isNight() {
    try {
        const t = world.getTimeOfDay();
        return t >= 13000 && t < 23000;
    }
    catch {
        return false;
    }
}
export function clanPhase() {
    load();
    return W.phase;
}
const PHASE_MSG = {
    1: "§6§lDay 1 — Setup.§r§7 Chiefs are recruiting. Everyone is neutral.",
    2: "§6§lDay 2 — Gathering.§r§7 Clans gather, pick their bases and start building. Still neutral.",
    3: "§4§lDay 3 — War.§r§7 Clans are hostile to each other now.",
};
/** /scriptevent hunter:phase <1-3> (and the automatic advance each in-game day). */
export function setClanPhase(p) {
    load();
    W.phase = Math.max(1, Math.min(3, p));
    W.since = worldTime();
    // (job clocks start fresh with each day)
    for (const s of players()) {
        s.jobSince = now();
        s.jobProgress = 0;
    }
    say(PHASE_MSG[W.phase]);
    mark();
    save();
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
function fullArmor(s, tier) {
    const g = s.gear;
    return Math.min(g.helmet, g.chest, g.legs, g.feet) >= tier;
}
function progress(s, n) {
    s.jobProgress = (s.jobProgress ?? 0) + n;
}
/** A spy on a mission shows up as a clanless bot (to everyone but its own clan). */
function disguised(x) {
    return x.clanRole === "spy" && !!x.spy && !x.spy.caught;
}
/**
 * Should clan `c` fight bot `x` right now? Caught spies and exiles who wouldn't leave: always.
 * Everyone else from another clan: only on day 3.
 */
function enemyOf(c, x) {
    if (x.clan === c.id)
        return false;
    if ((c.hunt?.[x.id] ?? 0) > now())
        return true;
    if (c.enemies?.[x.id])
        return true;
    if (W.phase < 3 || x.clan === undefined)
        return false;
    if (disguised(x))
        return false; // (looks clanless: nobody suspects it)
    return true;
}
// ---------------------------------------------------------------- world tick (every 2 seconds)
/** Clans by size, biggest first (the book's scoreboard). */
export function clanBoard() {
    load();
    return [...clans.values()]
        .map((c) => ({ name: clanName(c.id), members: membersOf(c).length, fallen: !!c.fallen }))
        .sort((a, b) => b.members - a.members);
}
/** The book's setting: clans on (default) or off (everyone just survives on their own). */
export function clansEnabled() {
    load();
    return !W.off;
}
export function setClansEnabled(on) {
    load();
    W.off = !on;
    if (!on) {
        for (const s of players()) {
            s.clan = undefined;
            s.clanRole = undefined;
            s.spy = undefined;
            s.exiledFrom = undefined;
            s.mate = undefined;
            s.teamRole = undefined;
        }
        clans.clear();
        say("§7Clans are §coff§7: every Player bot survives on its own.");
    }
    else
        say("§7Clans are §aon§7.");
    mark();
    save();
}
export function clanWorldTick(t) {
    load();
    if (W.off || isPaused("player"))
        return; // (clans off, or the AI Players are paused: nothing moves on)
    // a new in-game day: next phase
    if (CFG.CLAN_AUTO_PHASE && W.phase < 3 && worldTime() - W.since >= CFG.CLAN_DAY_TICKS)
        setClanPhase(W.phase + 1);
    const ps = players();
    for (const s of ps) {
        if (s.clan !== undefined && !clans.has(s.clan)) {
            s.clan = undefined;
            s.clanRole = undefined;
        }
    }
    for (const id of [...clanZonesSeen])
        if (!clans.has(id) || !clans.get(id).base) {
            setClanZone(id, undefined);
            clanZonesSeen.delete(id);
        }
    for (const c of [...clans.values()]) {
        if (c.base && !clanZonesSeen.has(c.id)) {
            setClanZone(c.id, baseZone(c.base));
            clanZonesSeen.add(c.id);
        }
        const members = ps.filter((x) => x.clan === c.id);
        if (members.length === 0) {
            clans.delete(c.id);
            say(`§7${clanName(c.id)}§7 is gone — nobody is left.`);
            mark();
            continue;
        }
        if (!c.fallen && !members.some((x) => x.id === c.chief))
            fallClan(c, undefined);
        // the base is everyone's respawn point
        if (c.base)
            for (const m of members)
                m.run.spawn = { x: c.base.x + 0.5, y: c.base.y, z: c.base.z + 0.5, dim: c.base.dim };
        if (W.phase >= 2)
            disciplineTick(c, members, t);
        if (t % 2400 === 0)
            reassignJobs(c, members);
        if (t % CFG.CLAN_SWAP_EVERY === 0)
            swapShifts(c, members);
        exileTick(c, t);
        golemTick(c, t);
        raidTick(c, members);
        supplyTick(c);
        pickSaboteur(c, members, t);
    }
    if (W.phase === 1)
        foundClans(ps);
    stashTick(t);
    if (t % 200 === 0)
        mark();
    save();
}
const clanZonesSeen = new Set();
/**
 * Everything a clan builds and digs (castle, towers, hall, bunker, tunnels and their rooms): nobody's
 * pathing digs through it or drops pillars / bridges / stray blocks in it.
 */
function baseZone(B) {
    const R = CFG.CASTLE_RADIUS + 3;
    return { dim: B.dim, x0: B.x - R, x1: B.x + 24, y0: B.y - 14, y1: B.y + 45, z0: B.z - R, z1: B.z + 26 };
}
/** Day 1: up to CLAN_MAX random unclanned bots become chiefs (leaving enough people around to recruit). */
function foundClans(ps) {
    if (clans.size >= CFG.CLAN_MAX)
        return;
    const free = ps.filter((x) => x.clan === undefined && x.exiledFrom === undefined && !x.friendOf);
    const want = Math.min(CFG.CLAN_MAX, Math.floor(ps.filter((x) => !x.friendOf).length / 3));
    if (clans.size >= want || free.length < 2)
        return;
    const chief = free[Math.floor(Math.random() * free.length)];
    let id = 0;
    while (clans.has(id))
        id++;
    const c = { id, chief: chief.id, founded: now(), dig: { stage: 0, i: 0 }, build: { stage: 0, i: 0 }, golems: [], declined: {}, hunt: {}, enemies: {} };
    clans.set(id, c);
    chief.clan = id;
    chief.clanRole = "chief";
    chief.warnings = 0;
    chief.mate = undefined;
    chief.teamRole = undefined;
    chiefArmor(chief);
    say(`§e${chief.name}§7 is the §6Chief§7 of ${clanName(id)}`);
    mark();
}
/** The next job: the first one on the list the clan is short of. */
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
    s.warnings = 0;
    s.jobProgress = 0;
    s.jobSince = now();
    s.exiledFrom = undefined;
    for (const x of allSessions())
        if (x.mate === s.id) {
            x.mate = undefined;
            x.teamRole = undefined;
        }
    s.mate = undefined;
    s.teamRole = undefined;
    say(`§b${s.name}§7 joined ${clanName(c.id)}§7 as a §f${ROLE_LABEL[s.clanRole]}§7 (${membersOf(c).length}/${CFG.CLAN_SIZE})`);
    mark();
}
function setRole(c, s, role, why) {
    if (s.clanRole === role)
        return;
    s.clanRole = role;
    s.jobProgress = 0;
    s.jobSince = now();
    const ch = chiefOf(c);
    say(`<${ch?.name ?? "Chief"}> ${s.name}, you're a ${ROLE_LABEL[role].toLowerCase()} now${why ? " — " + why : ""}`);
    mark();
}
/** The chief moves people around when something's behind (every 2 minutes). */
function reassignJobs(c, members) {
    if (c.fallen || W.phase < 2 || !c.base)
        return;
    const by = (r) => members.filter((m) => m.clanRole === r);
    const buildDone = c.build.stage >= BUILD_STAGES.length;
    const digDone = c.dig.stage >= DIG_STAGES.length;
    // castle behind and there's stone for it: a miner goes building
    if (!buildDone && by("builder").length < 3 && by("miner").length >= 2 && (c.stoneInChest ?? 0) >= 64)
        setRole(c, by("miner")[0], "builder", "the castle is behind");
    // no stone and the bunker isn't dug: a builder goes mining
    else if (!digDone && by("miner").length === 0 && by("builder").length >= 2)
        setRole(c, by("builder")[0], "miner", "we need the bunker dug");
    // nobody watching the chief
    else if (W.phase === 3 && by("knight").length === 0 && members.length >= 4) {
        const pick = by("builder")[0] ?? by("miner")[0];
        if (pick)
            setRole(c, pick, "knight", "stay close to me");
    }
    // every clan of 4+ gets a spy, and of 5+ a trapper (clans made before this change too)
    else if (by("spy").length === 0 && members.length >= 4) {
        const pick = by("builder")[1] ?? by("miner")[1] ?? by("builder")[0];
        if (pick)
            setRole(c, pick, "spy", "I need eyes inside the other clans");
    }
    else if (by("trapper").length === 0 && members.length >= 5) {
        const pick = by("miner")[1] ?? by("builder")[1] ?? by("miner")[0];
        if (pick)
            setRole(c, pick, "trapper", "you're on TNT duty");
    }
}
/** Every 5 minutes knights and miners trade places: everybody takes a turn down the mine. */
function swapShifts(c, members) {
    if (c.fallen || W.phase < 2 || !c.base || c.raid)
        return;
    const knights = members.filter((m) => m.clanRole === "knight");
    const miners = members.filter((m) => m.clanRole === "miner");
    if (knights.length === 0 || miners.length === 0)
        return;
    for (const m of knights)
        m.clanRole = "miner";
    for (const m of miners)
        m.clanRole = "knight";
    for (const m of [...knights, ...miners]) {
        m.jobProgress = 0;
        m.jobSince = now();
        m.armorCarry = undefined;
    }
    const ch = chiefOf(c);
    say(`<${ch?.name ?? "Chief"}> shift change! ${knights.map((m) => m.name).join(", ")} — to the mine. ${miners.map((m) => m.name).join(", ")} — guard me.`);
    mark();
}
// ---------------------------------------------------------------- discipline
function disciplineTick(c, members, t) {
    for (const m of members) {
        if (m.clanRole === "chief")
            continue;
        if (m.jobSince === undefined || m.jobSince > t) {
            m.jobSince = t;
            m.jobProgress = 0;
            continue;
        }
        // (knights: time spent close to the chief counts)
        if (m.clanRole === "knight") {
            const ch = chiefOf(c);
            const me = entityOf(m);
            const ce = ch ? entityOf(ch) : undefined;
            if (me && ce && me.dimension.id === ce.dimension.id && distH(me.location, ce.location) <= CFG.KNIGHT_RANGE)
                progress(m, 1);
        }
        if (t - m.jobSince < CFG.JOB_WINDOW)
            continue;
        // (dead for part of it, or nothing to do — the castle is finished: no warning)
        const excused = m.respawnAt !== undefined || !entityOf(m) || !c.base || c.fallen ||
            (m.clanRole === "builder" && c.build.stage >= BUILD_STAGES.length);
        if (!excused && (m.jobProgress ?? 0) < (JOB_TARGET[m.clanRole] ?? 1)) {
            m.warnings = (m.warnings ?? 0) + 1;
            const ch = chiefOf(c);
            if (m.warnings >= CFG.JOB_WARNINGS)
                exile(c, m);
            else
                say(`<${ch?.name ?? "Chief"}> ${m.name}, do your job — warning ${m.warnings}/${CFG.JOB_WARNINGS}`);
        }
        m.jobSince = t;
        m.jobProgress = 0;
    }
}
function exile(c, m) {
    say(`§c${m.name}§7 was §cexiled§7 from ${clanName(c.id)}§7 (${CFG.JOB_WARNINGS} warnings). They have to leave.`);
    m.clan = undefined;
    m.clanRole = undefined;
    m.warnings = 0;
    m.exiledFrom = c.id;
    m.exiledAt = now();
    m.spy = undefined;
    try {
        const e = entityOf(m);
        if (e) {
            m.run.spawn = { x: e.location.x, y: e.location.y, z: e.location.z, dim: e.dimension.id };
            e.nameTag = m.name;
        }
    }
    catch {
        /* ignore */
    }
    mark();
}
/** Exiles still hanging around the base after the grace period become enemies. */
function exileTick(c, t) {
    if (!c.base)
        return;
    for (const x of players()) {
        if (x.exiledFrom !== c.id || c.enemies[x.id] || t - (x.exiledAt ?? t) < CFG.EXILE_GRACE)
            continue;
        const e = entityOf(x);
        if (e && e.dimension.id === c.base.dim && distH(e.location, c.base) < 48) {
            c.enemies[x.id] = true;
            say(`§c${x.name}§7 didn't leave — ${clanName(c.id)}§7 attacks!`);
            mark();
        }
    }
}
// ---------------------------------------------------------------- deaths
export function onClanDeath(s) {
    load();
    const c = clanOf(s);
    if (!c || s.clanRole !== "chief" || c.fallen)
        return;
    const inRaid = !!c.raid || !!underRaid(c);
    fallClan(c, s);
    if (inRaid)
        chiefDiedInRaid(c);
}
/**
 * Whoever killed a clan member: another clan's member → that clan is who they raid next (payback).
 * Called before the death is handled.
 */
export function onClanKill(deadId, killer) {
    load();
    if (!killer)
        return;
    const s = [...allSessions()].find((x) => x.entityId === deadId);
    const c = s ? clanOf(s) : undefined;
    if (!c)
        return;
    let kc;
    try {
        const krt = rtForEntityId(killer.id);
        kc = krt ? clanOf(krt.s) : killer.typeId === "minecraft:player" ? playerClan(killer.id) : undefined;
    }
    catch {
        return;
    }
    if (!kc || kc.id === c.id)
        return;
    if (c.vendetta !== kc.id) {
        c.vendetta = kc.id;
        say(`§c${clanName(c.id)}§c swears revenge on ${clanName(kc.id)}§c for ${s.name}!`);
        mark();
    }
}
/** Someone died: whoever a clan was out to get "to the death" is off the hook (and a player's kill streak resets). */
export function clanForget(id) {
    load();
    for (const c of clans.values()) {
        if (c.avenge?.[id]) {
            delete c.avenge[id];
            mark();
        }
    }
}
function fallClan(c, chief) {
    c.fallen = true;
    for (const m of membersOf(c))
        m.lives = m.respawnAt !== undefined ? 0 : Math.min(m.lives ?? 3, 1);
    if (chief)
        chief.lives = 1;
    say(`§4${chief?.name ?? "The chief"} has fallen — ${clanName(c.id)}§4 can't respawn any more!`);
    mark();
}
// ---------------------------------------------------------------- per bot
/** Being talked to by a chief (stands still and listens). */
export function clanTalk(rt) {
    const T = rt.talk;
    if (!T)
        return false;
    if (now() > T.until) {
        rt.talk = undefined;
        return false;
    }
    holdStill(rt);
    const other = runtimeOf(T.with);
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
/** One tick of clan life (clanless bots: exiles leaving, trading). True when this took care of the tick. */
export function clanTask(rt) {
    const s = rt.s;
    load();
    if (W.off || s.friendOf)
        return false; // (clans off / a player's Friend: no clan life at all)
    const c = clanOf(s);
    if (!c) {
        if (fleeTask(rt))
            return true;
        clanlessTemper(rt);
        if (exileLeave(rt))
            return true;
        if (askToJoin(rt))
            return true;
        return tradeTask(rt);
    }
    const t = now();
    if (t % 100 === s.id.length % 100) {
        decorate(rt, c);
        chiefArmor(s);
    }
    // the diamond stash (day 3 nights): the clan's miners and trappers go and break in
    if (stashHunter(rt, c) && stashTask(rt, c))
        return true;
    if (armorFromChest(rt, c))
        return true;
    // 15% of its loot goes into the clan chest
    if (titheTask(rt, c))
        return true;
    // on a raid: march with the chief, then fight at the enemy base
    if (c.raid && s.clanRole !== "chief" && s.clanRole !== "spy" && raidMember(rt, c))
        return true;
    // being raided: everyone up to the surface of the base and into the fight (no hiding in the bunker)
    const raiders = underRaid(c);
    if (raiders && !(s.clanRole === "spy" && s.spy?.inside !== undefined) && defendTask(rt, c, raiders))
        return true;
    // day 3: the clan's saboteur sneaks into the closest enemy base and empties their chest
    if (c.saboteur === s.id && sabotageTask(rt, c))
        return true;
    // a wolf of its own to fight alongside it
    if (wolfTask(rt, c))
        return true;
    const onMission = (s.clanRole === "spy" || s.clanRole === "trapper") && W.phase === 3;
    // day 2: everyone gathers at the chief until the base is picked, then goes there
    if (W.phase >= 2 && s.clanRole !== "chief" && !onMission) {
        if (!c.base && followChief(rt, c, 12, "gathering at the chief"))
            return true;
    }
    if (c.base && !c.raid && !onMission && c.base.dim === rt.e.dimension.id) {
        const d = distH(rt.e.location, c.base);
        // back home by night
        if (isNight()) {
            const H = clanHome(s);
            const mid = H ? { x: H.x + 3.5, y: H.y + 1, z: H.z + 3.5 } : c.base;
            if (dist(rt.e.location, mid) > 4) {
                task(rt, "heading home for the night");
                if (travelTo(rt, mid, "clan-night", { r: 3, dy: 3 }) !== "failed")
                    return true;
            }
            task(rt, "home for the night");
            holdStill(rt);
            return true;
        }
        // never too far from the base: builders 50 blocks, miners 300, everyone else 150
        // (the chief mines too, and its knights go wherever it goes)
        const leash = s.clanRole === "builder" ? CFG.BUILDER_RANGE : ["miner", "chief", "knight"].includes(s.clanRole) ? CFG.MINER_RANGE : CFG.CLAN_LEASH;
        if (d > leash || (rt.leashBack && d > leash * 0.8)) {
            rt.leashBack = true;
            task(rt, "too far from the base — heading back");
            travelTo(rt, c.base, "clan-leash", { r: 10, dy: 8 });
            return true;
        }
        rt.leashBack = false;
    }
    switch (s.clanRole) {
        case "chief":
            return chiefTask(rt, c);
        case "knight":
            return knightTask(rt, c);
        case "miner":
            return minerTask(rt, c);
        case "builder":
            return builderTask(rt, c);
        case "spy":
            return spyTask(rt, c);
        case "trapper":
            return trapperTask(rt, c);
    }
    return false;
}
function decorate(rt, c) {
    const s = rt.s;
    let tag = `${clanName(c.id)} ${s.name}§7 (${ROLE_LABEL[s.clanRole] ?? "Member"})`;
    if (disguised(s) && W.phase === 3)
        tag = s.name; // (just another clanless bot)
    if ((s.invisUntil ?? 0) > now())
        tag = ""; // (an invisible trapper shows no name either)
    try {
        if (rt.e.nameTag !== tag)
            rt.e.nameTag = tag;
    }
    catch {
        /* ignore */
    }
}
/** A chief always wears (at least) a full set of iron armor. */
function chiefArmor(s) {
    if (s.clanRole !== "chief")
        return;
    for (const k of ["helmet", "chest", "legs", "feet"])
        if (s.gear[k] < 3)
            s.gear[k] = 3;
}
function followChief(rt, c, r, label) {
    const ch = chiefOf(c);
    const ce = ch && ch.id !== rt.s.id ? entityOf(ch) : undefined;
    if (!ce || ce.dimension.id !== rt.e.dimension.id)
        return false;
    const d = distH(rt.e.location, ce.location);
    if (d > r)
        rt.following = true;
    else if (d <= r / 2)
        rt.following = false;
    task(rt, label);
    progress(rt.s, 0.01);
    if (!rt.following) {
        holdStill(rt);
        return true;
    }
    travelTo(rt, ce.location, `follow:${Math.floor(ce.location.x / 4)},${Math.floor(ce.location.z / 4)}`, { r: r / 2, dy: 6 });
    return true;
}
/** Where a clan member lives: down in the bunker once it's dug (the keep area until then). */
export function clanHome(s) {
    const c = clanOf(s);
    if (!c?.base || !c.chest)
        return undefined;
    const B = c.base;
    const room = c.dig.stage > 0 ? { x: B.x + 7, y: B.y - 11, z: B.z + 10 } : { x: B.x, y: B.y, z: B.z };
    return { x: room.x - 3, y: room.y - 1, z: room.z - 3, dim: B.dim, built: true, chest: c.chest };
}
/** Clan members don't go on long trips: they harvest around the base (wood above all). */
export function clanIdle(rt) {
    const c = clanOf(rt.s);
    if (!c)
        return false;
    if (!c.base) {
        if (followChief(rt, c, 12, "with the clan"))
            return true;
        return false;
    }
    // everybody pitches in on the community hall (every other minute; the rest of the time: wood)
    if (rt.s.gear.pickaxe >= 1 && Math.floor(now() / 1200) % 2 === 0 && workOps(rt, c, "hall"))
        return true;
    return harvestTask(rt, c);
}
/** Harvest near the base and bring it home (logs first). */
function harvestTask(rt, c) {
    const s = rt.s;
    const B = c.base;
    if (!B || B.dim !== rt.e.dimension.id)
        return false;
    const logs = Object.keys(s.inv).filter(isLog).reduce((a, k) => a + inv(s, k), 0);
    if (logs >= 32 || (logs > 0 && distH(rt.e.location, B) > 80)) {
        if (!atChest(rt, c, "bringing wood to the clan chest"))
            return true;
        let n = 0;
        for (const id of Object.keys(s.inv).filter(isLog)) {
            const put = inv(s, id) - (id === "minecraft:oak_log" ? 8 : 0);
            if (put > 0)
                n += putIn(rt, c, id, put);
        }
        progress(s, n / 4);
        return true;
    }
    task(rt, "harvesting wood for the clan");
    rt.harvesting = now();
    workTick(rt, { t: "gather", res: "log", count: 8 }, undefined);
    return true;
}
// ---------------------------------------------------------------- the chief
function chiefTask(rt, c) {
    if (c.fallen)
        return false;
    // day 2 without a base: finding one comes first
    if (W.phase >= 2 && !c.base)
        return baseSearch(rt, c);
    if (c.raid)
        return raidLead(rt, c);
    if (W.phase === 3 && now() % 100 === 0 && raidReady(c) && raidSlotFree())
        startRaid(rt, c);
    // day 1: recruit (anywhere); later only people who come by the base
    if (recruitTask(rt, c))
        return true;
    if (W.phase === 1)
        return false; // (lives its own life between pitches)
    // armor for its people (a chief with iron / diamonds to spare makes it just like a miner)
    if (deliverTask(rt, c))
        return true;
    // the rest of the time it mines, like a miner (the knights come along)
    return minerTask(rt, c);
}
/** Anyone the chief could ask: clanless (never another chief), not asked lately, not its own exile. */
function candidate(c, x, t) {
    if (x.friendOf)
        return false; // (a player's Friend is spoken for)
    if (x.clan !== undefined && !(disguised(x) && x.clan !== c.id && W.phase === 3 && x.spy.inside === undefined))
        return false;
    if (x.exiledFrom === c.id || (c.declined[x.id] ?? 0) > t || (x.leftAloneUntil ?? 0) > t)
        return false;
    if (x.exiledFrom !== undefined && t - (x.exiledAt ?? 0) < CFG.EXILE_GRACE * 3)
        return false; // (still on its way out of its old clan's land)
    return true;
}
function recruitTask(rt, c) {
    const s = rt.s;
    const t = now();
    if (membersOf(c).length >= CFG.CLAN_SIZE) {
        rt.recruit = undefined;
        return false;
    }
    const R = rt.recruit;
    if (R) {
        const other = [...allSessions()].find((x) => x.id === R.sid);
        const oe = other ? entityOf(other) : undefined;
        if (!other || !oe || !candidate(c, other, t) || oe.dimension.id !== rt.e.dimension.id || t - R.since > 1200) {
            rt.recruit = undefined;
            rt.nextPitch = t + CFG.CLAN_PITCH_COOLDOWN;
            return false;
        }
        if (!R.talking) {
            if (dist(rt.e.location, oe.location) > 3) {
                task(rt, `walking over to ${other.name}`);
                travelTo(rt, oe.location, `recruit:${R.sid}`, { r: 2.5, dy: 2 });
                return true;
            }
            R.talking = t;
            const ort = runtimeOf(other.id);
            if (ort)
                ort.talk = { with: s.id, until: t + 90 };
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
        if (t - R.talking < 70)
            return true;
        const spyIn = disguised(other) && other.clan !== c.id;
        if (Math.random() < CFG.CLAN_ACCEPT) {
            say(`<${other.name}> sure, I'm in`);
            if (spyIn) {
                // (a spy: it "joins" — and starts counting down a full day)
                other.spy.inside = c.id;
                other.spy.since = worldTime();
                say(`§b${other.name}§7 joined ${clanName(c.id)}§7 as a §fBuilder§7`);
            }
            else
                join(c, other);
            sound(rt.e.dimension, "random.levelup", rt.e.location, 0.5, 1.3);
        }
        else {
            say(`<${other.name}> nah, I'm good`);
            c.declined[other.id] = t + CFG.CLAN_ASK_AGAIN;
            other.leftAloneUntil = t + CFG.CLAN_LEFT_ALONE;
            mark();
        }
        rt.recruit = undefined;
        rt.nextPitch = t + CFG.CLAN_PITCH_COOLDOWN;
        return true;
    }
    if (t < (rt.nextPitch ?? 0) || t % 20 !== 0)
        return false;
    // (day 1: anywhere around; after that, only people who come near the base)
    const from = W.phase >= 2 && c.base ? c.base : rt.e.location;
    const range = W.phase >= 2 ? 48 : CFG.CLAN_RECRUIT_RANGE;
    let best;
    let bd = range;
    for (const x of players()) {
        if (x.id === s.id || !candidate(c, x, t))
            continue;
        const xrt = runtimeOf(x.id);
        if (!xrt || !alive(xrt.e) || xrt.e.dimension.id !== rt.e.dimension.id || xrt.talk)
            continue;
        if ([...allSessions()].some((o) => o.id !== s.id && runtimeOf(o.id)?.recruit?.sid === x.id))
            continue; // (another chief is already on its way to this one)
        const d = distH(xrt.e.location, from);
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
/**
 * Day 2: gather everyone (a minute at most), then settle quickly: right here if it's above ground and
 * at least CLAN_BASE_SPACING blocks from every other clan's base spot (other chiefs don't count),
 * otherwise walk straight away from the closest base until it is. It glances around for a spot with
 * more trees on the way, but never keeps the clan waiting on that. (Stuck? a player can set it with
 * the chief's snowball, or /scriptevent hunter:setbase.)
 */
function baseSearch(rt, c) {
    const s = rt.s;
    const t = now();
    const e = rt.e;
    const S = (rt.baseSearch = rt.baseSearch ?? { since: t, legs: 0 });
    if (!S.gathered) {
        const far = membersOf(c).filter((m) => {
            if (m.id === s.id || m.clanRole === "spy")
                return false;
            const me = entityOf(m);
            return me && me.dimension.id === e.dimension.id && distH(me.location, e.location) > 16;
        });
        task(rt, "waiting for the clan to gather");
        holdStill(rt);
        if (far.length === 0 || t - S.since > 1200) {
            S.gathered = true;
            say(`<${s.name}> everyone's here — let's find a place for our base`);
        }
        return true;
    }
    if (e.dimension.id !== "minecraft:overworld") {
        task(rt, "needs to be in the overworld to pick a base");
        return false;
    }
    if (S.to) {
        task(rt, "looking for a base spot");
        const st = travelTo(rt, S.to, `basesearch:${S.legs}`, { r: 5, dy: 16 });
        if (st === "moving" && t - S.legSince < 1200)
            return true;
        S.to = undefined; // (arrived, stuck, or took too long: decide from wherever it got to)
    }
    const here = { x: Math.floor(e.location.x), y: Math.floor(e.location.y), z: Math.floor(e.location.z) };
    const near = closestBase(c, here, e.dimension.id);
    if (near && near.d < CFG.CLAN_BASE_SPACING) {
        // too close to another clan's spot: head straight away from it (a little past the limit)
        const dx = here.x - near.b.x;
        const dz = here.z - near.b.z;
        const len = Math.hypot(dx, dz) || 1;
        const a = Math.atan2(dz, dx) + (len < 1 ? Math.random() * 6.28 : (Math.random() - 0.5) * 0.5);
        const step = CFG.CLAN_BASE_SPACING - near.d + 12;
        S.to = { x: here.x + Math.cos(a) * step, y: here.y, z: here.z + Math.sin(a) * step };
        S.legSince = t;
        S.legs++;
        if (S.legs > 12) {
            say(`<${s.name}> I can't find a spot for our base — someone help me pick one! (right-click me)`);
            S.legs = 0;
        }
        return true;
    }
    // far enough: one look for a spot with more trees close by (never more than two hops)
    const wood = woodAround(e.dimension, here);
    if (wood < CFG.CLAN_BASE_MIN_WOOD && (S.hops ?? 0) < 2 && t - S.since < 4800) {
        S.hops = (S.hops ?? 0) + 1;
        const a = Math.random() * Math.PI * 2;
        S.to = { x: here.x + Math.cos(a) * 32, y: here.y, z: here.z + Math.sin(a) * 32 };
        S.legSince = t;
        return true;
    }
    if (!settleBase(c, e.dimension, here, s.name, wood))
        return true;
    rt.baseSearch = undefined;
    teleportAll(c, rt);
    return true;
}
function closestBase(c, at, dimId) {
    let best;
    for (const o of clans.values()) {
        if (o.id === c.id || !o.base || o.base.dim !== dimId)
            continue;
        const d = distH(o.base, at);
        if (!best || d < best.d)
            best = { b: o.base, d };
    }
    return best;
}
let logTypes;
function woodAround(dim, at) {
    logTypes = logTypes ?? knownBlockTypes(LOG_BLOCKS);
    let n = 0;
    try {
        const vol = new BlockVolume({ x: at.x - 16, y: at.y - 4, z: at.z - 16 }, { x: at.x + 16, y: at.y + 16, z: at.z + 16 });
        const list = dim.getBlocks(vol, { includeTypes: logTypes }, true);
        for (const _ of list.getBlockLocationIterator())
            n++;
    }
    catch {
        /* unloaded bits: count what we got */
    }
    return n;
}
/**
 * Put the base down at a spot (always on the surface there, never underground). False (with a message
 * to `tell`) if it's too close to another clan's base.
 */
function settleBase(c, dim, at, who, wood, tell) {
    const near = closestBase(c, at, dim.id);
    if (near && near.d < CFG.CLAN_BASE_SPACING) {
        tell?.(`§cToo close to another clan's base (${Math.round(near.d)} blocks) — it has to be ${CFG.CLAN_BASE_SPACING} away.`);
        return false;
    }
    let top;
    try {
        top = dim.getTopmostBlock({ x: at.x, z: at.z });
    }
    catch {
        top = undefined;
    }
    const gy = groundY(dim, at.x, at.z, top ? top.y : at.y);
    if (gy === undefined) {
        tell?.("§cThat spot isn't loaded yet.");
        return false;
    }
    c.base = { x: Math.floor(at.x), y: gy + 1, z: Math.floor(at.z), dim: dim.id };
    const B = c.base;
    const chest = { x: B.x + 2, y: B.y, z: B.z + 2 };
    const chest2 = { x: B.x + 2, y: B.y, z: B.z + 3 };
    const table = { x: B.x + 2, y: B.y, z: B.z + 1 };
    try {
        dim.getBlock(chest)?.setType("minecraft:chest");
        dim.getBlock(chest2)?.setType("minecraft:chest");
        dim.getBlock(table)?.setType("minecraft:crafting_table");
    }
    catch {
        /* ignore */
    }
    c.chest = chest;
    c.chest2 = chest2;
    setClanZone(c.id, baseZone(c.base));
    clanZonesSeen.add(c.id);
    say(`<${who}> this is our home — ${clanName(c.id)}§r builds its castle here${wood !== undefined ? ` (${wood} logs around)` : ""}`);
    mark();
    return true;
}
/** Once per clan, ever: the chief calls every member to it (at the new base). */
function teleportAll(c, rt) {
    if (c.teleported)
        return;
    c.teleported = true;
    let n = 0;
    for (const m of membersOf(c)) {
        const e = entityOf(m);
        if (!e || m.id === rt.s.id)
            continue;
        try {
            const a = Math.random() * Math.PI * 2;
            e.teleport({ x: c.base.x + 0.5 + Math.cos(a) * 3, y: c.base.y + 1, z: c.base.z + 0.5 + Math.sin(a) * 3 }, { dimension: rt.e.dimension });
            runtimeOf(m.id)?.mover.reset();
            n++;
        }
        catch {
            /* ignore */
        }
    }
    say(`<${rt.s.name}> everyone, to me! §8(${n} teleported — the chief can only do this once)`);
    mark();
}
// ---------------------------------------------------------------- players setting the base
const SNOWBALL_NAME = "§ePlace Base Here";
// ---------------------------------------------------------------- real players in clans
/** The clan a real player belongs to (undefined: none). */
export function playerClan(pid) {
    load();
    for (const c of clans.values())
        if (c.players?.[pid])
            return c;
    return undefined;
}
const STREAK_DP = "hunter:streak";
function streakOf(p) {
    try {
        const v = p.getDynamicProperty(STREAK_DP);
        return typeof v === "number" ? v : 0;
    }
    catch {
        return 0;
    }
}
/** A real player's kills since they last died: every kill makes a chief likelier to take them in. */
export function addKillStreak(p) {
    try {
        p.setDynamicProperty(STREAK_DP, streakOf(p) + 1);
    }
    catch {
        /* ignore */
    }
}
export function resetKillStreak(p) {
    try {
        p.setDynamicProperty(STREAK_DP, 0);
    }
    catch {
        /* ignore */
    }
}
export function joinChance(p) {
    return Math.min(0.95, CFG.PLAYER_JOIN_BASE + CFG.PLAYER_JOIN_PER_KILL * streakOf(p));
}
export function addPlayerToClan(c, p) {
    for (const o of clans.values())
        if (o.players?.[p.id])
            delete o.players[p.id];
    c.players = c.players ?? {};
    c.players[p.id] = { name: p.name };
    if (c.avenge?.[p.id])
        delete c.avenge[p.id];
    try {
        p.nameTag = `${clanName(c.id)} ${p.name}`;
    }
    catch {
        /* ignore */
    }
    say(`§b${p.name}§7 joined ${clanName(c.id)}§7!`);
    mark();
}
export function removePlayerFromClan(p) {
    const c = playerClan(p.id);
    if (!c)
        return false;
    delete c.players[p.id];
    try {
        p.nameTag = p.name;
    }
    catch {
        /* ignore */
    }
    say(`§7${p.name} left ${clanName(c.id)}§7.`);
    mark();
    return true;
}
const asked = new Map();
/**
 * A real player right-clicked a chief: they ask to join (the more kills since their last death, the
 * likelier a yes). Sneaking + right-click on a chief with no base: the snowball that sets it.
 */
export function onChiefInteract(p, ent) {
    load();
    const rt = rtForEntityId(ent.id);
    const c = rt ? clanOf(rt.s) : undefined;
    if (!c || rt.s.clanRole !== "chief")
        return;
    const mine = playerClan(p.id);
    let sneaking = false;
    try {
        sneaking = p.isSneaking;
    }
    catch {
        sneaking = false;
    }
    if (!sneaking || c.base) {
        if (mine?.id === c.id)
            p.sendMessage(`§7You're in ${clanName(c.id)}§7 (${membersOf(c).length} bots${c.base ? `, base at ${c.base.x}, ${c.base.y}, ${c.base.z}` : ", no base yet — sneak + right-click me for the base snowball"}).`);
        else if (mine)
            p.sendMessage(`§7You're already in ${clanName(mine.id)}§7.`);
        else
            askChief(p, rt, c);
        return;
    }
    try {
        const it = new ItemStack("minecraft:snowball", 1);
        it.nameTag = SNOWBALL_NAME;
        it.setLore([`§7${clanName(c.id)}`, `§8clan:${c.id}`]);
        p.getComponent("minecraft:inventory")?.container?.addItem(it);
        p.sendMessage(`§7${rt.s.name} gave you a snowball: use it where ${clanName(c.id)}§7 should build its base (stand there and throw it).`);
        say(`<${rt.s.name}> ${p.name}, show us where to build!`);
    }
    catch {
        /* ignore */
    }
}
function askChief(p, rt, c) {
    const t = now();
    const key = `${p.id}:${c.id}`;
    if (t - (asked.get(key) ?? -99999) < 600) {
        p.sendMessage(`§7${rt.s.name} already answered you — ask again in a bit.`);
        return;
    }
    asked.set(key, t);
    say(`<${p.name}> ${rt.s.name}, can I join ${clanName(c.id)}§r?`);
    if (c.fallen || membersOf(c).length + Object.keys(c.players ?? {}).length >= CFG.CLAN_SIZE) {
        say(`<${rt.s.name}> we can't take anyone in right now, ${p.name}`);
        return;
    }
    if (c.avenge?.[p.id]?.toDeath || c.enemies[p.id]) {
        say(`<${rt.s.name}> after what you did? Never.`);
        return;
    }
    const chance = joinChance(p);
    rt.talk = { with: "", until: t + 60 };
    if (Math.random() < chance) {
        say(`<${rt.s.name}> welcome aboard, ${p.name}`);
        addPlayerToClan(c, p);
        sound(rt.e.dimension, "random.levelup", rt.e.location, 0.5, 1.3);
    }
    else
        say(`<${rt.s.name}> not today, ${p.name} §8(${Math.round(chance * 100)}% — every kill since your last death helps)`);
}
/** The player used the chief's snowball: the base goes where they stand. True if it was that snowball. */
export function onBaseSnowball(p, item) {
    if (item?.typeId !== "minecraft:snowball" || item.nameTag !== SNOWBALL_NAME)
        return false;
    load();
    const lore = (item.getLore?.() ?? []).join(" ");
    const m = /clan:(\d+)/.exec(lore);
    const c = m ? clans.get(Number(m[1])) : undefined;
    if (!c) {
        p.sendMessage("§cThat clan doesn't exist any more.");
        return true;
    }
    setBaseAt(c, p, p.location);
    return true;
}
/** /scriptevent hunter:setbase — the closest chief without a base settles where the player stands. */
export function setBaseForNearestChief(p) {
    load();
    let best;
    let bd = Number.POSITIVE_INFINITY;
    for (const c of clans.values()) {
        if (c.base || c.fallen)
            continue;
        const ch = chiefOf(c);
        const e = ch ? entityOf(ch) : undefined;
        const d = e && e.dimension.id === p.dimension.id ? dist(e.location, p.location) : 1e7;
        if (d < bd) {
            bd = d;
            best = c;
        }
    }
    if (!best) {
        p.sendMessage("§7Every clan already has a base.");
        return;
    }
    setBaseAt(best, p, p.location);
}
function setBaseAt(c, p, loc) {
    if (c.base) {
        p.sendMessage(`§7${clanName(c.id)}§7 already has its base.`);
        return;
    }
    const ch = chiefOf(c);
    const at = { x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) };
    if (!settleBase(c, p.dimension, at, ch?.name ?? "Chief", undefined, (msg) => p.sendMessage(msg)))
        return;
    const crt = ch ? runtimeOf(ch.id) : undefined;
    if (crt) {
        crt.baseSearch = undefined;
        teleportAll(c, crt);
    }
}
// ---------------------------------------------------------------- knights
function knightTask(rt, c) {
    const ch = chiefOf(c);
    const ce = ch ? entityOf(ch) : undefined;
    if (!ce || ce.dimension.id !== rt.e.dimension.id)
        return false;
    const d = distH(rt.e.location, ce.location);
    // anyone threatening the chief (day 3: any enemy within 15 of it; always: whoever just hit it)
    const threat = threatTo(c, ce);
    if (threat && d <= CFG.KNIGHT_RANGE + 6) {
        engageRunner(rt, threat);
        return false;
    }
    task(rt, `guarding ${ch.name}`);
    if (d > CFG.KNIGHT_RANGE - 3 || (rt.knightBack && d > 4)) {
        rt.knightBack = true;
        travelTo(rt, ce.location, `knight:${Math.floor(ce.location.x / 3)},${Math.floor(ce.location.z / 3)}`, { r: 3, dy: 4 });
        return true;
    }
    rt.knightBack = false;
    holdStill(rt);
    try {
        face(rt.e, ce.getHeadLocation());
    }
    catch {
        /* ignore */
    }
    return true;
}
function threatTo(c, ce) {
    const t = now();
    if (c.chiefHitBy && t - c.chiefHitBy.at < 200) {
        const a = world.getEntity(c.chiefHitBy.id);
        if (alive(a))
            return a;
    }
    let best;
    let bd = CFG.CLAN_AGGRO;
    for (const x of players()) {
        if (!enemyOf(c, x))
            continue;
        const e = entityOf(x);
        if (!e || e.dimension.id !== ce.dimension.id)
            continue;
        const d = dist(e.location, ce.location);
        if (d < bd) {
            bd = d;
            best = e;
        }
    }
    return best;
}
/**
 * Who this bot should go after right now (or undefined). Day 3: another clan's member within 15 blocks
 * (24 when both are harvesting the same spot). Always: caught spies and exiles who stayed.
 */
export function clanEnemy(rt) {
    const s = rt.s;
    const c = clanOf(s);
    if (!c || (s.clanRole === "spy" && W.phase === 3 && s.spy && !s.spy.caught))
        return undefined;
    const t = now();
    // whoever attacked one of us: everybody goes for them while they're within 50 blocks of the base
    // (someone who wrecked the base or its chests: to the death, wherever they go)
    const avenger = avengeTarget(rt, c);
    if (avenger)
        return avenger;
    const busy = t - (rt.harvesting ?? -999) < 100 || !!rt.gather;
    const raiders = underRaid(c);
    let best;
    let bd = Number.POSITIVE_INFINITY;
    // real players in an enemy clan (day 3)
    if (W.phase === 3) {
        for (const p of world.getAllPlayers()) {
            const pc = playerClan(p.id);
            if (!pc || pc.id === c.id || p.dimension.id !== rt.e.dimension.id)
                continue;
            const d = dist(p.location, rt.e.location);
            if (d <= CFG.CLAN_AGGRO && d < bd) {
                bd = d;
                best = p;
            }
        }
    }
    for (const x of players()) {
        if (!enemyOf(c, x))
            continue;
        if ((x.invisUntil ?? 0) > t)
            continue; // (an invisible trapper: nobody sees it)
        const xrt = runtimeOf(x.id);
        const e = xrt && alive(xrt.e) ? xrt.e : undefined;
        if (!e || e.dimension.id !== rt.e.dimension.id)
            continue;
        const d = dist(e.location, rt.e.location);
        let r = CFG.CLAN_AGGRO;
        if (c.raid?.target === x.clan)
            r = CFG.CLAN_COMPETE; // (on a raid against them)
        if (raiders && x.clan === raiders.id)
            r = 64; // (raiding us: all of them, with everything we've got)
        if ((c.hunt?.[x.id] ?? 0) > t)
            r = 64; // (a caught spy gets hunted down)
        else if (busy && xrt && (t - (xrt.harvesting ?? -999) < 100 || xrt.gather))
            r = CFG.CLAN_COMPETE; // (fighting over the same trees / ores)
        if (d <= r && d < bd) {
            bd = d;
            best = e;
        }
    }
    return best;
}
/** The closest attacker the clan is avenging (see onClanHurt), or undefined. */
function avengeTarget(rt, c) {
    if (!c.avenge)
        return undefined;
    const t = now();
    let best;
    let bd = Number.POSITIVE_INFINITY;
    for (const [id, A] of Object.entries(c.avenge)) {
        if (!A.toDeath && (A.until < t || A.until - t > 24000)) {
            delete c.avenge[id];
            continue;
        }
        let e;
        try {
            e = world.getEntity(id);
        }
        catch {
            e = undefined;
        }
        if (!alive(e)) {
            if (!A.toDeath)
                delete c.avenge[id];
            continue;
        }
        const pc = e.typeId === "minecraft:player" ? playerClan(e.id) : undefined;
        if (pc?.id === c.id || e.dimension.id !== rt.e.dimension.id) {
            continue;
        }
        const anchor = c.base && c.base.dim === e.dimension.id ? c.base : A.at;
        if (!A.toDeath && anchor && distH(e.location, anchor) > CFG.CLAN_DEFEND_RANGE) {
            delete c.avenge[id]; // (they got away: 50 blocks from the base)
            continue;
        }
        const d = dist(e.location, rt.e.location);
        if (d < (A.toDeath ? 160 : 100) && d < bd) {
            bd = d;
            best = e;
        }
    }
    return best;
}
/** Mark someone the whole clan goes after (toDeath: until they die, wherever they are). */
function avenge(c, src, at, toDeath = false) {
    c.avenge = c.avenge ?? {};
    const old = c.avenge[src.id];
    c.avenge[src.id] = { until: now() + 2400, at: { x: at.x, y: at.y, z: at.z }, toDeath: toDeath || !!old?.toDeath };
    if (!old)
        mark();
}
/**
 * Someone hit a clan member: it hits back (bots from other clans only on day 3), and the whole clan goes
 * after the attacker until they're 50 blocks from the base; a spy that hits anybody of the clan it's
 * hiding in is caught.
 */
export function onClanHurt(rt, src) {
    const s = rt.s;
    if (!src)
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
    if (!srt && !isPlayer)
        return; // (mobs / golems: dealt with elsewhere)
    const c = clanOf(s);
    if (!c) {
        // a clanless bot (not a Friend with its own player) fights back against any bot that hits it
        if (srt && srt.s.kind === "player" && !(s.friendOf && src.id === s.friendOf))
            engageRunner(rt, src);
        return;
    }
    const t = now();
    const o = srt?.s;
    if (o && o.clan === c.id)
        return; // (friendly fire)
    if (isPlayer && playerClan(src.id)?.id === c.id)
        return; // (a clanmate — a real player in the clan)
    // a spy hiding in this clan just showed its hand
    if (o?.spy?.inside === c.id && !o.spy.caught) {
        o.spy.caught = true;
        c.hunt[o.id] = t + 12000;
        say(`§c${clanName(c.id)}§c caught a spy: ${o.name}! Hunt him down!`);
        if (srt)
            decorate(srt, clanOf(o) ?? c);
        mark();
    }
    // (a clanless bot that picks a fight gets one back, any day)
    const hostile = isPlayer || (o && (enemyOf(c, o) || (o.clan === undefined && !o.friendOf)));
    if (!hostile)
        return; // (days 1–2: a bump from another clan isn't a war)
    engageRunner(rt, src);
    if (s.clanRole === "chief")
        c.chiefHitBy = { id: src.id, at: t };
    avenge(c, src, rt.e.location);
    rallyAgainst(c, src, rt.e.location, s.id);
}
/** Everybody in the clan (close enough to matter) turns on `src` — while it's within 50 of the base. */
function rallyAgainst(c, src, at, except) {
    const anchor = c.base && c.base.dim === src.dimension.id ? c.base : at;
    if (distH(src.location, anchor) > CFG.CLAN_DEFEND_RANGE && !c.avenge?.[src.id]?.toDeath)
        return;
    for (const m of membersOf(c)) {
        if (m.id === except || (m.clanRole === "spy" && m.spy?.inside !== undefined))
            continue;
        const mrt = runtimeOf(m.id);
        if (!mrt || !alive(mrt.e) || mrt.e.dimension.id !== src.dimension.id)
            continue;
        if (dist(mrt.e.location, src.location) <= 100)
            engageRunner(mrt, src);
    }
}
/** A real player in a clan got hurt: the clan goes for whoever did it (just like for its bots). */
export function onClanPlayerHurt(p, src) {
    load();
    const c = playerClan(p.id);
    if (!c || !src || src.id === p.id)
        return;
    try {
        const srt = rtForEntityId(src.id);
        if (srt ? srt.s.clan === c.id : src.typeId !== "minecraft:player" || playerClan(src.id)?.id === c.id)
            return; // (mobs: not a clan matter; clanmates: an accident)
    }
    catch {
        return;
    }
    avenge(c, src, p.location);
    rallyAgainst(c, src, p.location);
}
/**
 * A real player broke part of a clan's base (its chests, the castle, the hall): that clan hunts them
 * down, to the death. (Bots can't: nobody's pathing digs or builds inside a base any more.)
 */
const PROPERTY = ["chest", "crafting_table", "cobblestone", "stone_bricks", "planks", "glass", "torch", "oak_log", "furnace", "door"];
export function onBaseBlockBroken(p, dimId, loc, typeId) {
    load();
    const id = inClanZone(dimId, loc.x, loc.y, loc.z);
    const c = id === undefined ? undefined : clans.get(id);
    if (!c || c.fallen || playerClan(p.id)?.id === c.id)
        return;
    if (!PROPERTY.some((k) => typeId.includes(k)))
        return;
    const was = !!c.avenge?.[p.id]?.toDeath;
    avenge(c, p, loc, true);
    if (!was) {
        say(`§c${p.name} wrecked part of ${clanName(c.id)}§c's base — they're hunting you down!`);
        try {
            p.sendMessage(`§c${clanName(c.id)}§c won't stop until you're dead.`);
        }
        catch {
            /* ignore */
        }
        mark();
    }
    rallyAgainst(c, p, loc);
}
// ---------------------------------------------------------------- building (miners dig, builders build)
function goingHome(rt, c) {
    const B = c.base;
    if (!B || B.dim !== rt.e.dimension.id)
        return false;
    if (distH(rt.e.location, B) > 128) {
        progress(rt.s, 0.01); // (on its way: that's doing what it's told)
        task(rt, "heading to the clan base");
        travelTo(rt, B, "clan-base", { r: 10, dy: 8 });
        return true;
    }
    return false;
}
/** One tick of working through a stage list (the dig track or the build track). */
function workOps(rt, c, track) {
    const s = rt.s;
    c.hall = c.hall ?? { stage: 0, i: 0 };
    const T = track === "dig" ? c.dig : track === "hall" ? c.hall : c.build;
    const stages = track === "dig" ? DIG_STAGES : track === "hall" ? HALL_STAGES : BUILD_STAGES;
    if (T.stage >= stages.length)
        return false;
    const t = now();
    const dim = rt.e.dimension;
    const stage = stages[T.stage];
    const ops = stageOps(c, stage);
    let checks = 0;
    let cell;
    let op;
    while (T.i < ops.length && checks++ < 60) {
        op = ops[T.i];
        cell = opCell(c, dim, op);
        if (!cell || opDone(dim, op, cell)) {
            T.i++;
            cell = undefined;
            continue;
        }
        break;
    }
    if (T.i >= ops.length) {
        if (stage === "mine") {
            const last = ops[ops.length - 1];
            c.mineBottom = { x: c.base.x + last.x, y: c.base.y + last.y, z: c.base.z + last.z };
        }
        say(`§7${clanName(c.id)}§7 finished ${STAGE_LABEL[stage]}`);
        T.stage++;
        T.i = 0;
        mark();
        return true;
    }
    if (!cell)
        return true;
    task(rt, `${track === "dig" ? "digging" : "building"} ${STAGE_LABEL[stage]} (${Math.round((T.i / ops.length) * 100)}%)`);
    if (op.kind === "place" && !hasMaterial(s, op.item)) {
        if (op.item === "minecraft:torch" || op.item === "minecraft:glass") {
            T.i++; // (optional bits)
            return true;
        }
        if (op.item === "planks" || isLog(op.item)) {
            if (takeFromChest(rt, c, isLog, 16))
                return true;
            task(rt, "chopping wood to build with");
            progress(s, 0.01);
            workTick(rt, { t: "gather", res: "log", count: 16 }, undefined);
            return true;
        }
        if (takeFromChest(rt, c, (id) => STONE_BUILD.includes(id), 64))
            return true;
        task(rt, "mining stone to build with");
        progress(s, 0.01);
        workTick(rt, { t: "gather", res: "stone", count: 48 }, undefined);
        return true;
    }
    const eye = rt.e.getHeadLocation();
    const reach = op.kind === "dig" ? 5 : CFG.BUILD_REACH;
    // high blocks (towers, the skyscraper): built from the ground right next to them, scaffold-style —
    // no pillars of junk left all over the base
    const high = op.kind === "place" && op.g && op.y > 5;
    const far = high ? distH(eye, center(cell)) > 4 : dist(eye, center(cell)) > reach;
    if (far) {
        const to = op.kind === "dig" ? { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }
            : op.g ? { x: cell.x + 0.5, y: cell.y - op.y + 1, z: cell.z + 0.5 } : { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 };
        // (inside the base it walks through what's already dug — the tunnels come out straight — and
        // never digs its own way or drops blocks to get there)
        const st = travelTo(rt, to, `${track}:${T.stage}:${Math.floor(T.i / 8)}`, { r: op.kind === "dig" ? 2 : 3, dy: op.kind === "dig" ? 3 : high ? op.y + 2 : 8, canDig: false, noPlace: true });
        // (can't get there, or there but still out of reach: skip that block after a while)
        const stuck = st === "failed" || st === "arrived";
        if (stuck && (rt.buildFails = (rt.buildFails ?? 0) + 1) > (st === "failed" ? 6 : 100)) {
            T.i++;
            rt.buildFails = 0;
        }
        return true;
    }
    rt.buildFails = 0;
    holdStill(rt);
    if (t % 2 !== 0)
        return true;
    const fp = rt.e.location;
    if (op.kind === "place" && Math.floor(fp.x) === cell.x && Math.floor(fp.z) === cell.z && Math.abs(Math.floor(fp.y) - cell.y) <= 1) {
        travelTo(rt, { x: cell.x + 2.5, y: fp.y, z: cell.z + 0.5 }, "build-step", { r: 1, dy: 3 });
        return true;
    }
    face(rt.e, center(cell));
    swing(rt);
    if (op.kind === "dig")
        breakBlock(rt, cell, blockIdAt(dim, cell));
    else {
        const item = useMaterial(s, op.item);
        if (!item)
            return true;
        try {
            dim.getBlock(cell)?.setType(item);
            rt.handHold = { item, until: t + 6 };
            sound(dim, item.includes("planks") || isLog(item) ? "dig.wood" : item.includes("glass") ? "random.glass" : "dig.stone", center(cell), 0.7, 1);
        }
        catch {
            invAdd(s, item, 1);
        }
    }
    progress(s, 1);
    T.i++;
    return true;
}
function planksHave(s) {
    return Object.keys(s.inv).filter((k) => k.endsWith("_planks")).reduce((a, k) => a + inv(s, k), 0);
}
function hasMaterial(s, item) {
    if (item === "stone")
        return STONE_BUILD.some((id) => inv(s, id) > 0);
    if (item === "planks")
        return planksHave(s) > 0 || Object.keys(s.inv).some((k) => isLog(k) && inv(s, k) > 0);
    if (isLog(item))
        return Object.keys(s.inv).some((k) => isLog(k) && inv(s, k) > 0); // (any kind of log will do)
    return inv(s, item) > 0;
}
function useMaterial(s, item) {
    if (item === "stone") {
        for (const id of STONE_BUILD)
            if (invTake(s, id, 1))
                return id;
        return undefined;
    }
    if (item === "planks") {
        let p = Object.keys(s.inv).find((k) => k.endsWith("_planks") && inv(s, k) > 0);
        if (!p) {
            // (a log → 4 planks, right there)
            const log = Object.keys(s.inv).find((k) => isLog(k) && inv(s, k) > 0);
            if (!log)
                return undefined;
            invTake(s, log, 1);
            invAdd(s, "minecraft:oak_planks", 4);
            p = "minecraft:oak_planks";
        }
        invTake(s, p, 1);
        return p;
    }
    if (isLog(item)) {
        const log = Object.keys(s.inv).find((k) => isLog(k) && inv(s, k) > 0);
        return log && invTake(s, log, 1) ? log : undefined;
    }
    return invTake(s, item, 1) ? item : undefined;
}
/** Ground under a column (skipping trees and the castle's own stone), near the base height. */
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
    for (let k = 0; k < 64; k++, y--) {
        const id = blockIdAt(dim, { x, y, z });
        if (id === "")
            return undefined;
        const c = classify(id);
        if (c !== SOLID && c !== HARD)
            continue;
        if (isLog(id) || id.includes("leaves") || id.includes("planks") || id.includes("glass") || id === "minecraft:cobblestone" ||
            id === "minecraft:stone_bricks" || id === "minecraft:torch" || id === "minecraft:mossy_cobblestone")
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
        if (groundCache.size > 6000)
            groundCache.clear();
        groundCache.set(k, gy);
    }
    return { x, y: gy + op.y, z };
}
function opDone(dim, op, cell) {
    const id = blockIdAt(dim, cell);
    if (id === "")
        return false;
    const k = classify(id);
    if (op.kind === "dig")
        return k === AIR || k === PASS || k === WATER || k === HARD || k === HAZARD;
    if (op.fill)
        return k === SOLID || k === HARD;
    if (op.item === "minecraft:torch")
        return id === "minecraft:torch" || k !== AIR;
    return (k === SOLID || k === HARD) && !id.includes("leaves") && (!isLog(id) || op.item === "planks");
}
const opsCache = new Map();
/** Every block of one stage, relative to the base centre (g: height counted from the ground there). */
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
            // a 2-wide staircase down from inside the walls to a big hall (12 × 8 × 4) ten blocks under the base
            for (let k = 0; k <= 9; k++)
                for (const x of [6, 7])
                    for (let dy = 2; dy >= 0; dy--)
                        dig(x, -1 - k + dy, -3 + k);
            const fy = -11;
            for (let x = 2; x <= 13; x++)
                for (let z = 7; z <= 14; z++)
                    for (let dy = 3; dy >= 0; dy--)
                        dig(x, fy + dy, z);
            for (const [x, z] of [[2, 7], [13, 7], [2, 14], [13, 14], [7, 10]])
                put(x, fy, z, "minecraft:torch");
            break;
        }
        case "tunnels": {
            // tunnels off the hall to bunk rooms where the clan lives
            const fy = -11;
            const rooms = [[-6, 10], [20, 10], [7, 22], [7, -2]];
            for (const [rx, rz] of rooms) {
                // corridor from the hall centre (7, 10)
                const sx = Math.sign(rx - 7);
                const sz = Math.sign(rz - 10);
                let x = 7;
                let z = 10;
                while (x !== rx || z !== rz) {
                    if (x !== rx)
                        x += sx;
                    else
                        z += sz;
                    for (let dy = 2; dy >= 0; dy--)
                        dig(x, fy + dy, z);
                }
                for (let dx = -3; dx <= 3; dx++)
                    for (let dz = -3; dz <= 3; dz++)
                        for (let dy = 2; dy >= 0; dy--)
                            dig(rx + dx, fy + dy, rz + dz);
                put(rx, fy, rz, "minecraft:torch");
            }
            break;
        }
        case "mine": {
            // a staircase from the hall down toward diamond level, then long 2 × 2 branch tunnels
            const fy = -11;
            const minY = -54 - c.base.y;
            let y = fy;
            let x = 14;
            for (let k = 0; k < 40 && y - 1 > minY; k++) {
                y--;
                for (const z of [11, 12])
                    for (let dy = 2; dy >= 0; dy--)
                        dig(x, y + dy, z);
                x++;
            }
            for (let dz = 1; dz <= 24; dz++)
                for (const zz of [11 - dz, 12 + dz])
                    for (const xx of [x - 1, x])
                        for (let dy = 1; dy >= 0; dy--)
                            dig(xx, y + dy, zz);
            for (let dx = 1; dx <= 24; dx++)
                for (const z of [11, 12])
                    for (let dy = 1; dy >= 0; dy--)
                        dig(x + dx, y + dy, z);
            break;
        }
        case "walls": {
            // a square curtain wall, 5 high with battlements, a 3-wide gate on the north side
            const seen = new Set();
            const add = (x, y, z) => {
                const k = `${x},${y},${z}`;
                if (!seen.has(k)) {
                    seen.add(k);
                    put(x, y, z, "stone", true);
                }
            };
            for (let y = 1; y <= 5; y++)
                for (let i = -R; i <= R; i++)
                    for (const [x, z] of [[i, -R], [i, R], [-R, i], [R, i]])
                        if (!(z === -R && Math.abs(x) <= 1 && y <= 4))
                            add(x, y, z);
            for (let i = -R; i <= R; i += 2)
                for (const [x, z] of [[i, -R], [i, R], [-R, i], [R, i]])
                    if (!(z === -R && Math.abs(x) <= 1))
                        add(x, 6, z);
            break;
        }
        case "towers": {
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
            const K = 4;
            const keepFree = (x, y, z) => y === 0 && x === 2 && (z === 1 || z === 2 || z === 3);
            for (let x = -K + 1; x <= K - 1; x++)
                for (let z = -K + 1; z <= K - 1; z++)
                    for (let y = 5; y >= 0; y--)
                        if (!keepFree(x, y, z))
                            dig(x, y, z);
            for (let x = -K; x <= K; x++)
                for (let z = -K; z <= K; z++)
                    put(x, -1, z, "stone", false, true);
            for (let y = 0; y <= 5; y++)
                for (let x = -K; x <= K; x++)
                    for (let z = -K; z <= K; z++) {
                        if (Math.abs(x) !== K && Math.abs(z) !== K)
                            continue;
                        if (x === 0 && z === -K && y <= 1)
                            continue;
                        if (y === 2 && ((Math.abs(x) === K && z === 0) || (x === 0 && z === K)))
                            continue;
                        put(x, y, z);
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
        case "houses": {
            // two small wooden houses inside the walls (log corners, plank walls, a door gap, flat roof)
            for (const [hx, hz] of [[-10, -10], [8, 6]]) {
                for (let x = 0; x < 5; x++)
                    for (let z = 0; z < 5; z++)
                        put(hx + x, 0, hz + z, "planks", true, true);
                for (let y = 1; y <= 3; y++)
                    for (let x = 0; x < 5; x++)
                        for (let z = 0; z < 5; z++) {
                            const edge = x === 0 || x === 4 || z === 0 || z === 4;
                            if (!edge)
                                continue;
                            const corner = (x === 0 || x === 4) && (z === 0 || z === 4);
                            if (x === 2 && z === 4 && y <= 2)
                                continue; // door gap
                            put(hx + x, y, hz + z, corner ? "minecraft:oak_log" : "planks", true);
                        }
                for (let x = 0; x < 5; x++)
                    for (let z = 0; z < 5; z++)
                        put(hx + x, 4, hz + z, "planks", true);
                put(hx + 1, 1, hz + 1, "minecraft:torch", true);
            }
            break;
        }
        case "hall": {
            // the community hall: 13 × 8, stone floor, log pillars, plank walls with windows, a wide door
            const x0 = -12;
            const z0 = 5;
            const W2 = 13;
            const D2 = 8;
            for (let x = 0; x < W2; x++)
                for (let z = 0; z < D2; z++)
                    put(x0 + x, 0, z0 + z, "stone", true, true);
            for (let y = 1; y <= 5; y++)
                for (let x = 0; x < W2; x++)
                    for (let z = 0; z < D2; z++) {
                        const edge = x === 0 || x === W2 - 1 || z === 0 || z === D2 - 1;
                        if (!edge)
                            continue;
                        if (z === 0 && x >= 5 && x <= 7 && y <= 3)
                            continue; // the doors
                        const pillar = (x === 0 || x === W2 - 1 || x === 6) && (z === 0 || z === D2 - 1);
                        const window = y === 3 && !pillar && x % 3 === 1;
                        put(x0 + x, y, z0 + z, pillar ? "minecraft:oak_log" : window ? "minecraft:glass" : "planks", true);
                    }
            for (let x = 0; x < W2; x++)
                for (let z = 0; z < D2; z++)
                    put(x0 + x, 6, z0 + z, "planks", true);
            for (const [x, z] of [[2, 2], [10, 2], [2, 5], [10, 5], [6, 4]])
                put(x0 + x, 1, z0 + z, "minecraft:torch", true);
            break;
        }
        case "skyscraper": {
            // a 7 × 7 stone tower, 40 high, a floor every 5 levels and glass windows
            const sx = 6;
            const sz = -11;
            for (let y = 1; y <= 40; y++) {
                for (let x = 0; x < 7; x++)
                    for (let z = 0; z < 7; z++) {
                        const edge = x === 0 || x === 6 || z === 0 || z === 6;
                        const floor = y % 5 === 0;
                        if (!edge && !floor)
                            continue;
                        if (!edge && floor && x === 3 && z === 3)
                            continue; // (a hole to climb through)
                        if (edge && y <= 2 && x === 3 && z === 0)
                            continue; // door
                        const window = edge && y % 5 === 2 && (x === 3 || z === 3);
                        put(sx + x, y, sz + z, window ? "minecraft:glass" : "stone", true);
                    }
            }
            break;
        }
    }
    // the bunker and the tunnels are dug outward from their entrance, a whole column at a time (top
    // down): every block is next to what's already open, so it's dug from inside — straight and tidy
    const entry = { bunker: [6, -3], tunnels: [7, 10] }[stage];
    if (entry) {
        const d = (o) => Math.abs(o.x - entry[0]) + Math.abs(o.z - entry[1]);
        const digs = ops.filter((o) => o.kind === "dig").sort((a, b) => d(a) - d(b) || a.x - b.x || a.z - b.z || b.y - a.y);
        ops = [...digs, ...ops.filter((o) => o.kind !== "dig")];
    }
    opsCache.set(key, ops);
    return ops;
}
// ---------------------------------------------------------------- the clan (double) chest
function containers(dim, c) {
    const out = [];
    for (const p of [c.chest, c.chest2]) {
        if (!p)
            continue;
        try {
            const b = dim.getBlock(p);
            if (b && b.typeId !== "minecraft:chest" && classify(b.typeId) !== HARD)
                b.setType("minecraft:chest"); // (blown up / broken: a new, empty one goes down)
            const con = dim.getBlock(p)?.getComponent("minecraft:inventory")?.container;
            if (con)
                out.push(con);
        }
        catch {
            /* ignore */
        }
    }
    return out;
}
function chestCount(cons, pred) {
    let n = 0;
    for (const con of cons)
        for (let i = 0; i < con.size; i++) {
            const it = con.getItem(i);
            if (it && pred(it.typeId))
                n += it.amount;
        }
    return n;
}
function chestTake(cons, pred, max) {
    const got = {};
    let left = max;
    for (const con of cons)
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
function chestPut(cons, id, n) {
    let left = n;
    for (const con of cons) {
        while (left > 0) {
            const k = Math.min(64, left);
            let rest;
            try {
                rest = con.addItem(new ItemStack(id, k));
            }
            catch {
                break;
            }
            const moved = k - (rest?.amount ?? 0);
            if (moved <= 0)
                break;
            left -= moved;
        }
    }
    return n - left;
}
function putIn(rt, c, id, n) {
    const moved = chestPut(containers(rt.e.dimension, c), id, n);
    invTake(rt.s, id, moved);
    return moved;
}
function atChest(rt, c, label) {
    if (!c.chest || c.base?.dim !== rt.e.dimension.id)
        return false;
    if (dist(rt.e.location, center(c.chest)) <= 3.5)
        return true;
    task(rt, label);
    travelTo(rt, { x: c.chest.x - 1.5, y: c.chest.y, z: c.chest.z + 0.5 }, "clan-chest", { r: 2, dy: 2 });
    return false;
}
function takeFromChest(rt, c, pred, max) {
    const t = now();
    if (t < (rt.chestEmptyUntil ?? 0) || !c.chest || c.base?.dim !== rt.e.dimension.id)
        return false;
    if (chestCount(containers(rt.e.dimension, c), pred) <= 0) {
        rt.chestEmptyUntil = t + 600;
        return false;
    }
    if (!atChest(rt, c, "getting materials from the clan chest"))
        return true;
    const got = chestTake(containers(rt.e.dimension, c), pred, max);
    for (const [id, n] of Object.entries(got))
        invAdd(rt.s, id, n);
    progress(rt.s, 3); // (fetching materials is part of the job)
    sound(rt.e.dimension, "random.chestopen", center(c.chest), 0.7, 1);
    return true;
}
/** Iron armor pieces (and a diamond sword) made from what the miners brought home. */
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
    // (armor is the miners' job: they make it and bring it round — members only help themselves when
    // the clan has nobody mining)
    const armorers = membersOf(c).some((m) => m.clanRole === "miner" || m.clanRole === "chief");
    const slot = armorers ? undefined : ["chest", "legs", "helmet", "feet"].find((k) => g[k] < 3);
    const wantSword = g.sword < 4;
    if (!slot && !wantSword) {
        rt.armorCheckAt = t + 1200;
        return false;
    }
    const cons = containers(rt.e.dimension, c);
    c.stoneInChest = chestCount(cons, (id) => STONE_BUILD.includes(id));
    const ingots = chestCount(cons, (id) => id === "minecraft:iron_ingot");
    const diamonds = chestCount(cons, (id) => id === "minecraft:diamond");
    const doArmor = slot && ingots >= ARMOR_COST[slot];
    const doSword = !doArmor && wantSword && diamonds >= 2;
    if (!doArmor && !doSword) {
        rt.armorCheckAt = t + 400;
        return false;
    }
    if (!atChest(rt, c, "going to make armor at the clan chest"))
        return true;
    if (doArmor) {
        chestTake(cons, (id) => id === "minecraft:iron_ingot", ARMOR_COST[slot]);
        applyGoal({ kind: "armor", slot, tier: 3 }, g);
        sound(rt.e.dimension, "armor.equip_iron", rt.e.location, 0.9, 1);
    }
    else {
        chestTake(cons, (id) => id === "minecraft:diamond", 2);
        applyGoal({ kind: "tool", slot: "sword", tier: 4 }, g);
        sound(rt.e.dimension, "random.anvil_use", rt.e.location, 0.6, 1.2);
    }
    craftAnim(rt);
    swing(rt);
    holdStill(rt);
    rt.armorCheckAt = t + 40;
    return true;
}
// ---------------------------------------------------------------- armor, made by the miners and brought round
const ARMOR_SLOTS = ["chest", "legs", "helmet", "feet"];
/**
 * Who needs what next: the chief first, then whoever wears the least. Iron for anyone missing a piece
 * of iron, then diamond once everybody is in iron. Returns { m, slot, tier } or undefined.
 */
function armorNeed(c, have) {
    const ms = membersOf(c).filter((m) => m.respawnAt === undefined && m.clanRole !== "spy");
    const worn = (m) => ARMOR_SLOTS.reduce((a, k) => a + m.gear[k], 0);
    ms.sort((a, b) => (b.clanRole === "chief" ? 1 : 0) - (a.clanRole === "chief" ? 1 : 0) || worn(a) - worn(b));
    for (const tier of [3, 4]) {
        const mat = tier === 3 ? have.iron : have.dia;
        for (const m of ms) {
            const slot = ARMOR_SLOTS.find((k) => m.gear[k] < tier && ARMOR_COST[k] <= mat);
            if (slot && !ms.some((o) => o.armorFor?.sid === m.id && o.armorFor.slot === slot))
                return { m, slot, tier };
        }
    }
    return undefined;
}
/**
 * A miner (or the chief) makes armor out of iron and diamonds — its own and the clan chest's — then
 * walks it over to whoever needs it and hands it to them. True while busy with that.
 */
function deliverTask(rt, c) {
    const s = rt.s;
    const t = now();
    if (!c.base || c.base.dim !== rt.e.dimension.id || W.phase < 2)
        return false;
    const A = s.armorFor;
    if (A) {
        const to = [...allSessions()].find((x) => x.id === A.sid);
        const te = to && to.clan === c.id ? entityOf(to) : undefined;
        if (!to || to.clan !== c.id || t - A.since > 3600) {
            // (they left or it took too long: it wears it itself if that's better)
            s.gear[A.slot] = Math.max(s.gear[A.slot], A.tier);
            s.armorFor = undefined;
            return false;
        }
        if (to.gear[A.slot] >= A.tier) {
            s.armorFor = undefined; // (they already got one)
            invAdd(s, A.tier === 4 ? "minecraft:diamond" : "minecraft:iron_ingot", ARMOR_COST[A.slot]);
            return false;
        }
        if (to.id === s.id) {
            s.gear[A.slot] = A.tier;
            s.armorFor = undefined;
            sound(rt.e.dimension, A.tier === 4 ? "armor.equip_diamond" : "armor.equip_iron", rt.e.location, 0.9, 1);
            return true;
        }
        if (!te || te.dimension.id !== rt.e.dimension.id)
            return false; // (dead or away: it carries it until they're back)
        const piece = `${A.tier === 4 ? "diamond" : "iron"} ${A.slot === "chest" ? "chestplate" : A.slot === "legs" ? "leggings" : A.slot === "feet" ? "boots" : "helmet"}`;
        if (dist(rt.e.location, te.location) > 3) {
            task(rt, `bringing ${to.name} an ${piece}`);
            progress(s, 0.01);
            travelTo(rt, te.location, `armor-to:${to.id}:${Math.floor(te.location.x / 4)},${Math.floor(te.location.z / 4)}`, { r: 2.5, dy: 3 });
            return true;
        }
        holdStill(rt);
        try {
            face(rt.e, te.getHeadLocation());
        }
        catch {
            /* ignore */
        }
        swing(rt);
        to.gear[A.slot] = Math.max(to.gear[A.slot], A.tier);
        sound(rt.e.dimension, A.tier === 4 ? "armor.equip_diamond" : "armor.equip_iron", te.location, 0.9, 1);
        say(`<${s.name}> here ${to.name}, an ${piece} for you`);
        s.armorFor = undefined;
        progress(s, 6);
        mark();
        return true;
    }
    if (t < (rt.armorLookAt ?? 0))
        return false;
    rt.armorLookAt = t + 200;
    // what it has: raw iron smelts right away (it has a furnace at the base), plus the chest
    const cons = distH(rt.e.location, c.base) <= 64 ? containers(rt.e.dimension, c) : [];
    const chestIron = chestCount(cons, (id) => id === "minecraft:iron_ingot");
    const chestDia = chestCount(cons, (id) => id === "minecraft:diamond");
    const myIron = inv(s, "minecraft:iron_ingot") + inv(s, "minecraft:raw_iron");
    const myDia = inv(s, "minecraft:diamond");
    const need = armorNeed(c, { iron: myIron + chestIron, dia: myDia + chestDia });
    if (!need)
        return false;
    const cost = ARMOR_COST[need.slot];
    const item = need.tier === 4 ? "minecraft:diamond" : "minecraft:iron_ingot";
    const mine = need.tier === 4 ? myDia : myIron;
    if (mine < cost) {
        // (not enough on it: the rest comes out of the clan chest)
        if (!atChest(rt, c, "fetching iron and diamonds to make armor")) {
            rt.armorLookAt = t; // (keep walking there)
            return true;
        }
        const got = chestTake(containers(rt.e.dimension, c), (id) => id === item, cost - mine);
        invAdd(s, item, got[item] ?? 0);
        sound(rt.e.dimension, "random.chestopen", center(c.chest), 0.7, 1);
    }
    if (need.tier === 3) {
        const raw = Math.min(inv(s, "minecraft:raw_iron"), Math.max(0, cost - inv(s, "minecraft:iron_ingot")));
        if (raw > 0) {
            invTake(s, "minecraft:raw_iron", raw);
            invAdd(s, "minecraft:iron_ingot", raw);
        }
    }
    if (inv(s, item) < cost)
        return true;
    invTake(s, item, cost);
    s.armorFor = { sid: need.m.id, slot: need.slot, tier: need.tier, since: t };
    craftAnim(rt);
    swing(rt);
    holdStill(rt);
    sound(rt.e.dimension, "random.anvil_use", rt.e.location, 0.6, 1.1);
    task(rt, `making armor for ${need.m.name}`);
    dlog(`${s.name} made a ${need.tier === 4 ? "diamond" : "iron"} ${need.slot} for ${need.m.name}`);
    return true;
}
// ---------------------------------------------------------------- miners
function minerTask(rt, c) {
    const s = rt.s;
    const t = now();
    if (!c.base)
        return false; // (no base yet: its own life)
    if (s.gear.pickaxe < 1)
        return false;
    if (goingHome(rt, c))
        return true;
    minerQuota(rt);
    // armor for the clan comes before more ore
    if (deliverTask(rt, c))
        return true;
    // the bag's full: smelt and store
    const stone = STONE_BUILD.reduce((a, id) => a + inv(s, id), 0);
    const raw = inv(s, "minecraft:raw_iron") + inv(s, "minecraft:iron_ingot");
    const coal = inv(s, "minecraft:coal");
    const dia = inv(s, "minecraft:diamond");
    const M = (rt.mine = rt.mine ?? { since: t });
    const full = stone >= 128 || raw >= 16 || dia >= 3 || coal >= 32 || (t - M.since > 6000 && stone + raw + dia + coal > 16);
    if (full && t >= (M.noChestUntil ?? 0)) {
        if (!atChest(rt, c, "taking ores to the clan chest"))
            return true;
        const stored = depositOres(rt, c);
        rt.mine = { since: t, noChestUntil: stored > 0 ? 0 : t + 1200 }; // (chest full / gone: carry on mining)
        return true;
    }
    // miners dig the bunker, the tunnels and the mine
    if (workOps(rt, c, "dig"))
        return true;
    // ...and lend a hand on the community hall now and then
    if (Math.floor(t / 1200) % 3 === 0 && workOps(rt, c, "hall"))
        return true;
    if (s.gear.pickaxe < 2)
        return false; // (a stone pickaxe for iron first)
    // down the mine for ores
    if (c.mineBottom && c.base.dim === rt.e.dimension.id && rt.e.location.y > c.base.y - 20 && t - (M.downAt ?? -9999) > 2400) {
        task(rt, "heading down the clan mine");
        if (travelTo(rt, c.mineBottom, "clan-mine", { r: 6, dy: 8 }) === "moving")
            return true;
        M.downAt = t;
    }
    let res = "iron";
    if (coal < Math.ceil(raw / 8) + 2)
        res = "coal";
    else if (s.gear.pickaxe >= 3 && raw >= 8 && dia < 3)
        res = "diamond";
    else if (stone < 32)
        res = "stone";
    task(rt, `mining ${res} for the clan`);
    progress(s, 0.003);
    const before = raw + coal + dia + stone;
    gatherTick(rt, res, res === "diamond" ? 1 : res === "stone" ? 32 : 4, undefined, true);
    const after = inv(s, "minecraft:raw_iron") + inv(s, "minecraft:iron_ingot") + inv(s, "minecraft:coal") + inv(s, "minecraft:diamond") +
        STONE_BUILD.reduce((a, id) => a + inv(s, id), 0);
    if (after > before)
        progress(s, (after - before) * (res === "stone" ? 0.25 : 2));
    return true;
}
/**
 * Real ore veins are slow to find, so a working miner is guaranteed its day's haul: a stack of iron
 * (64 raw iron) and CFG.MINER_DIAMONDS diamonds (with an iron pickaxe), spread evenly over the day
 * while it's out mining — on top of whatever it digs up itself.
 */
function minerQuota(rt) {
    const s = rt.s;
    const day = Math.floor(worldTime() / CFG.CLAN_DAY_TICKS);
    const Q = (s.quota = s.quota?.day === day ? s.quota : { day, iron: 0, dia: 0 });
    const into = worldTime() % CFG.CLAN_DAY_TICKS; // (how far into the day)
    const ironDue = Math.floor((into / CFG.CLAN_DAY_TICKS) * CFG.MINER_IRON);
    const diaDue = s.gear.pickaxe >= 3 ? Math.floor((into / CFG.CLAN_DAY_TICKS) * CFG.MINER_DIAMONDS) : 0;
    if (Q.iron < ironDue) {
        invAdd(s, "minecraft:raw_iron", ironDue - Q.iron);
        Q.iron = ironDue;
        progress(s, 2);
    }
    if (Q.dia < diaDue) {
        invAdd(s, "minecraft:diamond", diaDue - Q.dia);
        Q.dia = diaDue;
        progress(s, 4);
        sound(rt.e.dimension, "random.orb", rt.e.location, 0.5, 1.4);
    }
}
function depositOres(rt, c) {
    const s = rt.s;
    // smelt it all at the base (coal if it has some — the rest burns wood from the clan's pile)
    const raw = inv(s, "minecraft:raw_iron");
    if (raw > 0) {
        invTake(s, "minecraft:raw_iron", raw);
        invTake(s, "minecraft:coal", Math.min(inv(s, "minecraft:coal"), Math.ceil(raw / 8)));
        invAdd(s, "minecraft:iron_ingot", raw);
        sound(rt.e.dimension, "block.furnace.lit", rt.e.location, 0.8, 1);
    }
    let stored = 0;
    for (const id of TO_CHEST) {
        const keep = id === "minecraft:coal" ? 4 : id === "minecraft:cobblestone" ? 16 : 0;
        const n = inv(s, id) - keep;
        if (n > 0)
            stored += putIn(rt, c, id, n);
    }
    if (stored > 0) {
        swing(rt);
        sound(rt.e.dimension, "random.chestopen", center(c.chest), 0.8, 1);
        progress(s, stored / 4);
        dlog(`${s.name} stored ${stored} items in the clan chest`);
    }
    return stored;
}
// ---------------------------------------------------------------- builders
function builderTask(rt, c) {
    const s = rt.s;
    if (!c.base || s.gear.pickaxe < 1)
        return false;
    if (goingHome(rt, c))
        return true;
    // the keep first, then the community hall, then the rest of the castle
    if (c.build.stage >= 1 && workOps(rt, c, "hall"))
        return true;
    if (workOps(rt, c, "build"))
        return true;
    return harvestTask(rt, c); // (everything's built: more wood)
}
// ---------------------------------------------------------------- the spy (day 3)
function spyTask(rt, c) {
    const s = rt.s;
    const t = now();
    if (W.phase < 3) {
        s.spy = undefined;
        return builderTask(rt, c); // (days 1–2: an ordinary builder)
    }
    const S = (s.spy = s.spy ?? { caught: false });
    progress(s, 0.05);
    if (S.caught) {
        // cover blown: home
        if (goingHome(rt, c))
            return true;
        return builderTask(rt, c);
    }
    decorate(rt, c);
    if (S.inside === undefined) {
        // pick an enemy clan and hang around its base looking like a clanless bot
        const target = clans.get(S.target) ?? nearestEnemyClan(rt, c);
        if (!target || !target.base) {
            return builderTask(rt, c);
        }
        S.target = target.id;
        task(rt, "wandering near an enemy base (looking for work)");
        if (distH(rt.e.location, target.base) > 30) {
            travelTo(rt, target.base, `spy:${target.id}`, { r: 20, dy: 8 });
            return true;
        }
        holdStill(rt);
        return true; // (their chief comes over to "recruit" it)
    }
    const o = clans.get(S.inside);
    if (!o || o.fallen) {
        S.inside = undefined;
        S.target = undefined;
        return true;
    }
    // a full day of looking like a loyal member
    if (worldTime() - S.since < CFG.SPY_TRUST) {
        task(rt, "working for the enemy (undercover)");
        if (o.base && distH(rt.e.location, o.base) > 12)
            travelTo(rt, o.base, `spy-in:${o.id}`, { r: 8, dy: 6 });
        else
            holdStill(rt);
        return true;
    }
    // now: their chief
    const ch = chiefOf(o);
    const ce = ch ? entityOf(ch) : undefined;
    if (!ce || ce.dimension.id !== rt.e.dimension.id)
        return true;
    if (!S.striking) {
        S.striking = true;
        dlog(`${s.name} makes its move on ${ch.name}`);
    }
    task(rt, `going for ${ch.name}`);
    if (dist(rt.e.location, ce.location) <= 5) {
        engageRunner(rt, ce);
        return false;
    }
    travelTo(rt, ce.location, "spy-strike", { r: 3, dy: 3 });
    return true;
}
function nearestEnemyClan(rt, c) {
    let best;
    let bd = Number.POSITIVE_INFINITY;
    for (const o of clans.values()) {
        if (o.id === c.id || !o.base || o.fallen || o.base.dim !== rt.e.dimension.id)
            continue;
        const d = distH(o.base, rt.e.location);
        if (d < bd) {
            bd = d;
            best = o;
        }
    }
    return best;
}
// ---------------------------------------------------------------- the trapper (day 3)
function trapperTask(rt, c) {
    const s = rt.s;
    const t = now();
    if (W.phase < 3)
        return minerTask(rt, c); // (days 1–2: mines like the rest)
    const T = (rt.trap = rt.trap ?? { phase: "gather" });
    if (t < (s.trapCooldown ?? 0))
        return minerTask(rt, c);
    progress(s, 0.05);
    switch (T.phase) {
        case "gather": {
            // 5 TNT: 4 sand each (the gunpowder comes from creepers along the way)
            if (inv(s, "minecraft:tnt") >= CFG.TRAP_TNT) {
                T.phase = "go";
                return true;
            }
            const sand = inv(s, "minecraft:sand");
            if (sand >= 4) {
                const n = Math.min(Math.floor(sand / 4), CFG.TRAP_TNT - inv(s, "minecraft:tnt"));
                invTake(s, "minecraft:sand", n * 4);
                invAdd(s, "minecraft:tnt", n);
                craftAnim(rt);
                return true;
            }
            task(rt, "digging sand for TNT");
            gatherTick(rt, "sand", CFG.TRAP_TNT * 4 - sand, undefined, true);
            return true;
        }
        case "go": {
            const o = clans.get(T.target) ?? nearestEnemyClan(rt, c);
            if (!o || !o.chest || o.id === c.id)
                return minerTask(rt, c);
            T.target = o.id;
            invisibility(rt, o);
            task(rt, `sneaking up on ${clanName(o.id)}§r's chest`);
            if (dist(rt.e.location, center(o.chest)) > 3) {
                travelTo(rt, { x: o.chest.x - 1.5, y: o.chest.y, z: o.chest.z + 0.5 }, `trap:${o.id}`, { r: 2, dy: 2 });
                return true;
            }
            T.phase = "arm";
            T.placed = [];
            return true;
        }
        case "arm": {
            const o = clans.get(T.target);
            if (!o || !o.chest || o.id === c.id) {
                rt.trap = undefined;
                return true;
            }
            holdStill(rt);
            if (t % 4 !== 0)
                return true;
            const spots = [[0, -1, 0], [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1]];
            const k = T.placed.length;
            if (k < CFG.TRAP_TNT && inv(s, "minecraft:tnt") > 0) {
                const [dx, dy, dz] = spots[k % spots.length];
                const p = { x: o.chest.x + dx, y: o.chest.y + dy - Math.floor(k / spots.length), z: o.chest.z + dz };
                try {
                    rt.e.dimension.getBlock(p)?.setType("minecraft:tnt");
                    invTake(s, "minecraft:tnt", 1);
                    T.placed.push(p);
                    face(rt.e, center(p));
                    swing(rt);
                    sound(rt.e.dimension, "dig.grass", center(p), 0.6, 1);
                }
                catch {
                    T.placed.push(p);
                }
                return true;
            }
            T.phase = "run";
            T.since = t;
            T.from = { ...o.chest };
            say(`<${s.name}> run!`);
            return true;
        }
        case "run": {
            // armed: get well away, then set it off
            const d = distH(rt.e.location, T.from);
            task(rt, "running from the TNT");
            if (d < 16 && t - T.since < 200) {
                const dx = rt.e.location.x - T.from.x;
                const dz = rt.e.location.z - T.from.z;
                const len = Math.hypot(dx, dz) || 1;
                travelTo(rt, { x: T.from.x + (dx / len) * 22, y: rt.e.location.y, z: T.from.z + (dz / len) * 22 }, "trap-run", { r: 3, dy: 6 });
                return true;
            }
            const dim = rt.e.dimension;
            for (const p of T.placed) {
                try {
                    if (blockIdAt(dim, p) !== "minecraft:tnt")
                        continue;
                    dim.getBlock(p)?.setType("minecraft:air");
                    dim.spawnEntity("minecraft:tnt", center(p));
                }
                catch {
                    /* ignore */
                }
            }
            say(`§c${s.name}§7 blew up ${clanName(T.target)}§7's base!`);
            s.trapCooldown = t + CFG.CLAN_DAY_TICKS / 2;
            rt.trap = undefined;
            progress(s, 5);
            return true;
        }
    }
    return false;
}
/**
 * Within 50 blocks of the enemy base the trapper goes invisible for 30 seconds (then it has to wait
 * 15 minutes before it can do that again).
 */
function invisibility(rt, o) {
    const s = rt.s;
    const t = now();
    if ((s.invisReadyAt ?? 0) - t > CFG.TRAP_INVIS_COOLDOWN)
        s.invisReadyAt = t; // (the world was reloaded: clocks start over)
    if (t < (s.invisReadyAt ?? 0) || !o.base || distH(rt.e.location, o.base) > CFG.TRAP_INVIS_RANGE)
        return;
    try {
        rt.e.addEffect("invisibility", CFG.TRAP_INVIS_TIME, { amplifier: 0, showParticles: false });
    }
    catch {
        return;
    }
    s.invisUntil = t + CFG.TRAP_INVIS_TIME;
    s.invisReadyAt = t + CFG.TRAP_INVIS_COOLDOWN;
    try {
        rt.e.nameTag = "";
    }
    catch {
        /* ignore */
    }
    sound(rt.e.dimension, "mob.endermen.portal", rt.e.location, 0.4, 1.4);
    dlog(`${s.name} went invisible near ${clanName(o.id)}`);
}
// ---------------------------------------------------------------- sabotage (day 3)
const LOOT = ["minecraft:diamond", "minecraft:iron_ingot", "minecraft:gold_ingot", "minecraft:emerald", "minecraft:raw_iron", "minecraft:raw_gold",
    "minecraft:iron_block", "minecraft:diamond_block", "minecraft:tnt", "minecraft:iron_helmet", "minecraft:iron_chestplate",
    "minecraft:iron_leggings", "minecraft:iron_boots"];
/** Every 10 minutes on day 3 one builder or miner is sent to rob the closest enemy base. */
function pickSaboteur(c, members, t) {
    if (W.phase < 3 || !c.base || c.fallen || c.raid) {
        if (c.saboteur !== undefined) {
            c.saboteur = undefined;
            mark();
        }
        return;
    }
    if (c.sabotageAt === undefined || c.sabotageAt > t)
        c.sabotageAt = t - CFG.CLAN_SABOTAGE_EVERY + 1200; // (the first one a minute in)
    if (c.saboteur !== undefined) {
        const x = members.find((m) => m.id === c.saboteur);
        if (x && x.respawnAt === undefined && t - c.sabotageAt < 10800)
            return;
        if (x)
            x.sabotage = undefined; // (dead, gone or took too long: called off)
        c.saboteur = undefined;
        c.sabotageAt = t;
        return;
    }
    if (t - c.sabotageAt < CFG.CLAN_SABOTAGE_EVERY)
        return;
    const pool = members.filter((m) => (m.clanRole === "builder" || m.clanRole === "miner") && m.respawnAt === undefined && entityOf(m));
    if (pool.length === 0)
        return;
    const m = pool[Math.floor(Math.random() * pool.length)];
    c.saboteur = m.id;
    c.sabotageAt = t;
    m.sabotage = undefined;
    mark();
}
function sabotageTask(rt, c) {
    const s = rt.s;
    const t = now();
    const S = (s.sabotage = s.sabotage ?? { phase: "go", since: t });
    const done = () => {
        s.sabotage = undefined;
        c.saboteur = undefined;
        c.sabotageAt = t;
        mark();
        return false;
    };
    if (S.phase === "go") {
        const o = clans.get(S.target) ?? nearestEnemyClan(rt, c);
        if (!o || !o.chest || o.id === c.id || t - S.since > 4800)
            return done();
        S.target = o.id;
        progress(s, 0.05);
        if (!atChest(rt, o, `sneaking into ${clanName(o.id)}§r's base to rob their chest`))
            return true;
        const got = chestTake(containers(rt.e.dimension, o), (id) => LOOT.includes(id), 96);
        let n = 0;
        for (const [id, k] of Object.entries(got)) {
            invAdd(s, id, k);
            n += k;
        }
        swing(rt);
        sound(rt.e.dimension, "random.chestopen", center(o.chest), 0.6, 0.8);
        say(n > 0 ? `§c${s.name}§7 of ${clanName(c.id)}§7 robbed ${clanName(o.id)}§7's chest (${n} items)!` : `§7${s.name} found ${clanName(o.id)}§7's chest empty.`);
        S.phase = "back";
        S.stolen = got;
        S.since = t;
        return true;
    }
    // home with the loot, into our own chest
    if (t - S.since > 6000)
        return done();
    if (!atChest(rt, c, "bringing the stolen loot home"))
        return true;
    for (const [id, k] of Object.entries(S.stolen ?? {}))
        putIn(rt, c, id, Math.min(k, inv(s, id)));
    progress(s, 10);
    done();
    return true;
}
// ---------------------------------------------------------------- wolves
/**
 * Every member (not a spy) gets a wolf to fight alongside it: bones once a day, and if there's no wild
 * wolf around, now and then one wanders in near the base.
 */
function wolfTask(rt, c) {
    const s = rt.s;
    if (!c.base || W.phase < 2 || s.clanRole === "spy" || myWolf(s) || !s.life)
        return false;
    const t = now();
    if (t < (rt.wolfCheckAt ?? 0))
        return rt.taming ? tameTask(rt) : false;
    rt.wolfCheckAt = t + 400;
    const day = Math.floor(worldTime() / CFG.CLAN_DAY_TICKS);
    if ((s.boneDay ?? -1) < day) {
        s.boneDay = day;
        invAdd(s, "minecraft:bone", 4);
        // (no wild wolf close: one shows up nearby)
        if (rt.e.dimension.id === c.base.dim && distH(rt.e.location, c.base) < 60 && Math.random() < CFG.CLAN_WOLF_CHANCE) {
            try {
                const wild = rt.e.dimension.getEntities({ type: "minecraft:wolf", location: rt.e.location, maxDistance: 40 });
                if (wild.length === 0) {
                    const a = Math.random() * Math.PI * 2;
                    const x = Math.floor(rt.e.location.x + Math.cos(a) * 10);
                    const z = Math.floor(rt.e.location.z + Math.sin(a) * 10);
                    const top = rt.e.dimension.getTopmostBlock({ x, z });
                    if (top && top.y >= rt.e.location.y - 6 && top.y <= rt.e.location.y + 6)
                        rt.e.dimension.spawnEntity("minecraft:wolf", { x: x + 0.5, y: top.y + 1, z: z + 0.5 });
                }
            }
            catch {
                /* ignore */
            }
        }
    }
    if (inv(s, "minecraft:bone") <= 0)
        return false;
    rt.taming = tameTask(rt);
    return rt.taming;
}
// ---------------------------------------------------------------- exiles and clanless bots
/** An exile gets out of its old clan's area. */
function exileLeave(rt) {
    const s = rt.s;
    if (s.exiledFrom === undefined)
        return false;
    const o = clans.get(s.exiledFrom);
    if (!o || !o.base || o.base.dim !== rt.e.dimension.id) {
        return false;
    }
    const d = distH(rt.e.location, o.base);
    if (d >= 96)
        return false;
    task(rt, "leaving (exiled)");
    const dx = rt.e.location.x - o.base.x;
    const dz = rt.e.location.z - o.base.z;
    const len = Math.hypot(dx, dz) || 1;
    travelTo(rt, { x: o.base.x + (dx / len) * 110, y: rt.e.location.y, z: o.base.z + (dz / len) * 110 }, "exile-leave", { r: 8, dy: 16 });
    return true;
}
/** What a clanless bot can sell a clan (item → what it gets back per `per` of them). */
const TRADES = [
    { id: "minecraft:diamond", per: 1, iron: 4, gold: 2 },
    { id: "minecraft:emerald", per: 1, iron: 2, gold: 1 },
    { id: "minecraft:coal", per: 8, iron: 1, gold: 0 },
    { id: "minecraft:redstone", per: 16, iron: 0, gold: 1 },
    { id: "minecraft:lapis_lazuli", per: 8, iron: 0, gold: 1 },
    { id: "minecraft:raw_copper", per: 8, iron: 1, gold: 0 },
    { id: "minecraft:stone_sword", per: 1, iron: 1, gold: 0 },
    { id: "minecraft:iron_sword", per: 1, iron: 2, gold: 0 },
    { id: "minecraft:diamond_sword", per: 1, iron: 5, gold: 2 },
];
/** A clanless bot passing near a clan base trades its ores / spare weapons for iron and gold. */
function tradeTask(rt) {
    const s = rt.s;
    const t = now();
    if (t < (rt.tradeAt ?? 0))
        return false;
    const goods = TRADES.filter((tr) => inv(s, tr.id) >= tr.per);
    if (goods.length === 0) {
        rt.tradeAt = t + 1200;
        return false;
    }
    let o;
    let bd = 40;
    for (const c of clans.values()) {
        if (!c.chest || c.base.dim !== rt.e.dimension.id || c.enemies[s.id] || s.exiledFrom === c.id)
            continue;
        const d = distH(c.base, rt.e.location);
        if (d < bd) {
            bd = d;
            o = c;
        }
    }
    if (!o) {
        rt.tradeAt = t + 400;
        return false;
    }
    if (!atChest(rt, o, `trading with ${clanName(o.id)}`))
        return true;
    const cons = containers(rt.e.dimension, o);
    let did = 0;
    for (const tr of goods) {
        const lots = Math.floor(inv(s, tr.id) / tr.per);
        for (let k = 0; k < lots; k++) {
            const ironOk = chestCount(cons, (id) => id === "minecraft:iron_ingot") >= tr.iron;
            const goldOk = chestCount(cons, (id) => id === "minecraft:gold_ingot") >= tr.gold;
            if (!ironOk || !goldOk)
                break;
            if (tr.iron)
                chestTake(cons, (id) => id === "minecraft:iron_ingot", tr.iron);
            if (tr.gold)
                chestTake(cons, (id) => id === "minecraft:gold_ingot", tr.gold);
            invTake(s, tr.id, tr.per);
            chestPut(cons, tr.id, tr.per);
            invAdd(s, "minecraft:iron_ingot", tr.iron);
            invAdd(s, "minecraft:gold_ingot", tr.gold);
            did++;
        }
    }
    if (did > 0) {
        say(`<${s.name}> traded with ${clanName(o.id)}§r (${did} deals for iron and gold)`);
        sound(rt.e.dimension, "random.orb", rt.e.location, 0.7, 1.2);
    }
    rt.tradeAt = t + 6000;
    return true;
}
// ---------------------------------------------------------------- clanless bots: temper and asking to join
/** A clanless bot now and then picks a fight: 15% chance with whoever's within 15 blocks (clan or not). */
function clanlessTemper(rt) {
    const s = rt.s;
    const t = now();
    if (t < (rt.temperAt ?? 0))
        return;
    rt.temperAt = t + CFG.CLANLESS_TEMPER_EVERY;
    if (rt.runner?.engage)
        return;
    let best;
    let bd = 15;
    for (const x of players()) {
        if (x.id === s.id || x.friendOf)
            continue;
        const e = entityOf(x);
        if (!e || e.dimension.id !== rt.e.dimension.id)
            continue;
        const d = dist(e.location, rt.e.location);
        if (d < bd) {
            bd = d;
            best = { x, e };
        }
    }
    if (!best || Math.random() >= CFG.CLANLESS_AGGRO)
        return;
    engageRunner(rt, best.e);
    say(`<${s.name}> ${best.x.name}, you're in my way!`);
}
/** Once a day a clanless bot walks to the closest clan base and asks to join (50/50). */
function askToJoin(rt) {
    const s = rt.s;
    const t = now();
    const day = Math.floor(worldTime() / CFG.CLAN_DAY_TICKS);
    let A = rt.asking;
    if (!A) {
        if ((s.askedDay ?? -1) >= day || t < (rt.askCheckAt ?? 0))
            return false;
        rt.askCheckAt = t + 400;
        let best;
        let bd = CFG.CLANLESS_ASK_RANGE;
        for (const c of clans.values()) {
            if (c.fallen || !c.base || c.base.dim !== rt.e.dimension.id || c.enemies[s.id] || s.exiledFrom === c.id)
                continue;
            if (membersOf(c).length >= CFG.CLAN_SIZE)
                continue;
            const d = distH(c.base, rt.e.location);
            if (d < bd) {
                bd = d;
                best = c;
            }
        }
        if (!best)
            return false; // (no clan with a base to go to yet)
        A = rt.asking = { clan: best.id, since: t };
        dlog(`${s.name} goes to ask ${clanName(best.id)} to take it in`);
    }
    const c = clans.get(A.clan);
    const done = () => {
        rt.asking = undefined;
        s.askedDay = day;
        return true;
    };
    if (!c || !c.base || c.fallen || membersOf(c).length >= CFG.CLAN_SIZE || t - A.since > 4800)
        return done();
    const ch = chiefOf(c);
    const ce = ch ? entityOf(ch) : undefined;
    const to = ce && ce.dimension.id === rt.e.dimension.id && distH(ce.location, c.base) < 40 ? ce.location : c.base;
    if (!A.talking) {
        if (dist(rt.e.location, to) > 4) {
            task(rt, `walking to ${clanName(c.id)}§r to ask to join`);
            travelTo(rt, to, `ask:${c.id}`, { r: 3, dy: 4 });
            return true;
        }
        A.talking = t;
        say(`<${s.name}> ${ch ? `hey ${ch.name}, ` : ""}can I join ${clanName(c.id)}§r?`);
        const crt = ch ? runtimeOf(ch.id) : undefined;
        if (crt && ce && dist(ce.location, rt.e.location) < 8)
            crt.talk = { with: s.id, until: t + 70 };
    }
    holdStill(rt);
    if (ce) {
        try {
            face(rt.e, ce.getHeadLocation());
        }
        catch {
            /* ignore */
        }
    }
    task(rt, `asking ${clanName(c.id)}§r to join`);
    if (t - A.talking < 60)
        return true;
    if (Math.random() < CFG.CLAN_ACCEPT) {
        say(`<${ch?.name ?? "Chief"}> welcome aboard, ${s.name}`);
        join(c, s);
    }
    else
        say(`<${ch?.name ?? "Chief"}> not today, ${s.name}`);
    return done();
}
// ---------------------------------------------------------------- the clan's share
const TITHE = ["minecraft:iron_ingot", "minecraft:raw_iron", "minecraft:gold_ingot", "minecraft:raw_gold", "minecraft:diamond",
    "minecraft:emerald", "minecraft:coal"];
/** Every few minutes, near the base: 15% of its ores go into the clan chest (miners put in everything anyway). */
function titheTask(rt, c) {
    const s = rt.s;
    const t = now();
    if (s.clanRole === "miner" || !c.chest || c.base?.dim !== rt.e.dimension.id || t < (s.titheAt ?? 0))
        return false;
    const due = TITHE.map((id) => [id, Math.floor(inv(s, id) * CFG.CLAN_TITHE)]).filter(([, n]) => n > 0);
    if (due.length === 0 || distH(rt.e.location, c.base) > 40) {
        s.titheAt = t + 1200;
        return false;
    }
    if (!atChest(rt, c, "putting its share in the clan chest"))
        return true;
    let n = 0;
    for (const [id, k] of due)
        n += putIn(rt, c, id, k);
    if (n > 0) {
        swing(rt);
        sound(rt.e.dimension, "random.chestopen", center(c.chest), 0.7, 1);
        dlog(`${s.name} put its 15% share (${n} items) in the clan chest`);
    }
    s.titheAt = t + 6000;
    return true;
}
// ---------------------------------------------------------------- the diamond stash (day 3 nights)
/** Night on day 3: an obsidian box with a chest of 64 diamonds appears between the bases. */
function stashTick(t) {
    if (t % 200 !== 0)
        return;
    const day = Math.floor(worldTime() / CFG.CLAN_DAY_TICKS);
    if (W.stash) {
        // still there? (a player may have got to it first)
        let empty = false;
        try {
            const dim = world.getDimension(W.stash.dim);
            const b = dim.getBlock(W.stash);
            if (b) {
                const con = b.typeId === "minecraft:chest" ? b.getComponent("minecraft:inventory")?.container : undefined;
                empty = !con || chestCount([con], () => true) === 0;
            }
        }
        catch {
            empty = false;
        }
        if (empty) {
            say("§7The diamond stash is gone — someone got there first.");
            W.stash = undefined;
            mark();
        }
        return;
    }
    if (W.phase < 3 || !isNight() || (W.stashDay ?? -1) >= day)
        return;
    const bases = [...clans.values()].filter((c) => c.base && !c.fallen).map((c) => c.base);
    if (bases.length === 0)
        return;
    const b = bases[Math.floor(Math.random() * bases.length)];
    let dim;
    try {
        dim = world.getDimension(b.dim);
    }
    catch {
        return;
    }
    // somewhere between the bases (the middle if that's loaded, else out from one of them)
    const same = bases.filter((x) => x.dim === b.dim);
    const mx = same.reduce((a, x) => a + x.x, 0) / same.length;
    const mz = same.reduce((a, x) => a + x.z, 0) / same.length;
    let ax = mx - b.x;
    let az = mz - b.z;
    let len = Math.hypot(ax, az);
    if (len < 1) {
        const a = Math.random() * Math.PI * 2;
        ax = Math.cos(a);
        az = Math.sin(a);
        len = 1;
    }
    const tries = [{ x: mx, z: mz }, { x: b.x + (ax / len) * 60, z: b.z + (az / len) * 60 }, { x: b.x + (ax / len) * 35, z: b.z + (az / len) * 35 }];
    for (const p of tries) {
        const x = Math.floor(p.x);
        const z = Math.floor(p.z);
        let top;
        try {
            top = dim.getTopmostBlock({ x, z });
        }
        catch {
            top = undefined;
        }
        if (!top)
            continue;
        const cy = top.y + 2; // (the box sits on the ground: its middle layer is 2 up)
        try {
            for (let dx = -1; dx <= 1; dx++)
                for (let dy = -1; dy <= 1; dy++)
                    for (let dz = -1; dz <= 1; dz++)
                        dim.getBlock({ x: x + dx, y: cy + dy, z: z + dz })?.setType(dx || dy || dz ? "minecraft:obsidian" : "minecraft:chest");
            dim.getBlock({ x, y: cy, z })?.getComponent("minecraft:inventory")?.container?.addItem(new ItemStack("minecraft:diamond", 64));
        }
        catch {
            continue;
        }
        W.stash = { x, y: cy, z, dim: dim.id };
        W.stashDay = day;
        say(`§b§lA diamond stash appeared at ${x}, ${cy}, ${z}!§r§7 An obsidian box with a stack of diamonds — the first clan to break in keeps it.`);
        mark();
        return;
    }
}
/** Who goes for the stash: the clan's miners and trappers (builders too, if it has no miners). */
function stashHunter(rt, c) {
    const S = W.stash;
    if (!S || S.dim !== rt.e.dimension.id || c.raid || distH(rt.e.location, S) > CFG.STASH_RANGE)
        return false;
    const r = rt.s.clanRole;
    if (r === "miner" || r === "trapper")
        return true;
    return r === "builder" && !membersOf(c).some((m) => m.clanRole === "miner");
}
/** Walk up to the box, break into it (obsidian takes a while) and take the diamonds. */
function stashTask(rt, c) {
    const S = W.stash;
    const e = rt.e;
    const l = e.location;
    // the side of the box facing it
    const alongX = Math.abs(l.x - (S.x + 0.5)) >= Math.abs(l.z - (S.z + 0.5));
    const sgn = alongX ? (l.x >= S.x + 0.5 ? 1 : -1) : (l.z >= S.z + 0.5 ? 1 : -1);
    const wall = alongX ? { x: S.x + sgn, y: S.y, z: S.z } : { x: S.x, y: S.y, z: S.z + sgn };
    const stand = alongX ? { x: S.x + 2 * sgn + 0.5, y: S.y - 1, z: S.z + 0.5 } : { x: S.x + 0.5, y: S.y - 1, z: S.z + 2 * sgn + 0.5 };
    if (dist(l, center(wall)) > 3.5) {
        task(rt, "going for the diamond stash");
        travelTo(rt, stand, "stash", { r: 1.2, dy: 2 });
        return true;
    }
    const dim = e.dimension;
    if (blockIdAt(dim, wall) === "minecraft:obsidian") {
        task(rt, "breaking into the diamond stash");
        mineTick(rt, wall);
        return true;
    }
    // in: take everything
    let got = 0;
    try {
        const con = dim.getBlock(S)?.getComponent("minecraft:inventory")?.container;
        if (con) {
            const all = chestTake([con], () => true, 64 * 27);
            for (const [id, n] of Object.entries(all)) {
                invAdd(rt.s, id, n);
                got += n;
            }
        }
    }
    catch {
        /* ignore */
    }
    if (W.stash === S) {
        W.stash = undefined;
        mark();
        say(got > 0 ? `§b§l${rt.s.name} of ${clanName(c.id)}§b§l broke into the diamond stash and keeps it!` : "§7The diamond stash was empty.");
    }
    return true;
}
// ---------------------------------------------------------------- golem guards (hostile on day 3 only)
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
    if (c.golems.length < CFG.CLAN_GOLEMS && c.chest && t % 200 === 0) {
        try {
            const cons = containers(dim, c);
            const iron = chestCount(cons, (id) => id === "minecraft:iron_ingot") + 9 * chestCount(cons, (id) => id === "minecraft:iron_block");
            if (cons.length > 0 && iron >= CFG.CLAN_GOLEM_IRON) {
                let need = CFG.CLAN_GOLEM_IRON;
                const blocks = chestTake(cons, (id) => id === "minecraft:iron_block", Math.floor(need / 9));
                need -= 9 * (blocks["minecraft:iron_block"] ?? 0);
                if (need > 0)
                    chestTake(cons, (id) => id === "minecraft:iron_ingot", need);
                const g = dim.spawnEntity("minecraft:iron_golem", { x: c.base.x + 0.5, y: c.base.y, z: c.base.z - 7 + 0.5 });
                g.addTag("clan_golem");
                g.addTag(`clan_${c.id}`);
                g.nameTag = `${clanName(c.id)} Guard`;
                c.golems.push(g.id);
                say(`§7${clanName(c.id)}§7 built an iron golem guard (${c.golems.length}/${CFG.CLAN_GOLEMS})`);
                mark();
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
        let enemy;
        if (W.phase === 3 || Object.keys(c.enemies).length > 0) {
            let bd = CFG.CLAN_AGGRO;
            for (const x of players()) {
                if (!enemyOf(c, x))
                    continue;
                const e = entityOf(x);
                if (!e || e.dimension.id !== g.dimension.id)
                    continue;
                const d = dist(e.location, g.location);
                if (d < bd) {
                    bd = d;
                    enemy = e;
                }
            }
        }
        if (enemy) {
            if (t - (c.provokedAt?.[id] ?? -999) >= 80) {
                c.provokedAt = c.provokedAt ?? {};
                c.provokedAt[id] = t;
                try {
                    // a golem goes for whatever hurts it: a scratch "from" the enemy, healed right back
                    g.applyDamage(1, { cause: EntityDamageCause.entityAttack, damagingEntity: enemy });
                    const h = g.getComponent("minecraft:health");
                    if (h)
                        h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + 1));
                }
                catch {
                    /* ignore */
                }
            }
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
            try {
                g.teleport({ x: c.base.x + 0.5, y: c.base.y, z: c.base.z - 7 + 0.5 });
            }
            catch {
                /* ignore */
            }
        }
    }
}
export function ownClanGolem(s, g) {
    try {
        return s.clan !== undefined && g.hasTag(`clan_${s.clan}`);
    }
    catch {
        return false;
    }
}
// ---------------------------------------------------------------- raids (day 3)
/** At least 3 members in a full set of armor (the others can come along without). */
function raidReady(c) {
    const ms = membersOf(c).filter((m) => m.clanRole !== "spy" && m.respawnAt === undefined);
    if (ms.length < 3 || c.fallen || !c.base)
        return false;
    return ms.filter((m) => fullArmor(m, CFG.CLAN_RAID_ARMOR)).length >= CFG.CLAN_RAID_ARMORED;
}
/** One raid in the whole world every 2 in-game days (and never two at once). */
function raidSlotFree() {
    if ([...clans.values()].some((o) => o.raid))
        return false;
    return W.lastRaidAt === undefined || worldTime() - W.lastRaidAt >= CFG.CLAN_RAID_GAP || worldTime() < W.lastRaidAt;
}
/** The clan raiding `c` right now (undefined: nobody). */
function underRaid(c) {
    for (const o of clans.values())
        if (o.raid?.target === c.id && o.id !== c.id)
            return o;
    return undefined;
}
/**
 * The chief calls a raid: on the clan that killed one of its members if there is one, otherwise on a
 * random enemy base. Every raider (armored or not) is teleported to ~50 blocks from it, walks up
 * and attacks. Ends when their chief is dead, after 3 minutes, or when the raiders are nearly all down.
 */
function startRaid(rt, c) {
    const bases = [...clans.values()].filter((o) => o.id !== c.id && o.base && !o.fallen && o.base.dim === rt.e.dimension.id);
    if (bases.length === 0)
        return;
    const payback = clans.get(c.vendetta);
    const target = payback && bases.includes(payback) ? payback : bases[Math.floor(Math.random() * bases.length)];
    const dim = rt.e.dimension;
    const a = Math.atan2(c.base.z - target.base.z, c.base.x - target.base.x);
    const drop = { x: target.base.x + Math.cos(a) * CFG.CLAN_RAID_DROP, z: target.base.z + Math.sin(a) * CFG.CLAN_RAID_DROP };
    let y = target.base.y;
    try {
        y = (dim.getTopmostBlock({ x: Math.floor(drop.x), z: Math.floor(drop.z) })?.y ?? y) + 1;
    }
    catch {
        /* ignore */
    }
    c.raid = { target: target.id, since: now(), at: { x: drop.x, y, z: drop.z } };
    W.lastRaidAt = worldTime();
    if (target === payback)
        c.vendetta = undefined;
    const raiders = membersOf(c).filter((m) => m.clanRole !== "spy");
    for (const m of raiders) {
        const e = entityOf(m);
        if (!e)
            continue;
        try {
            const r = Math.random() * 4;
            const b = Math.random() * Math.PI * 2;
            e.teleport({ x: drop.x + Math.cos(b) * r, y: y + 0.5, z: drop.z + Math.sin(b) * r }, { dimension: dim });
            runtimeOf(m.id)?.mover.reset();
        }
        catch {
            /* ignore */
        }
    }
    say(`§c${rt.s.name} leads ${clanName(c.id)}§c on a raid against ${clanName(target.id)}§c${target === payback ? " — payback for their dead!" : "!"}`);
    mark();
}
function endRaid(c, msg) {
    c.raid = undefined;
    c.lastRaid = now();
    if (msg)
        say(msg);
    mark();
    return false;
}
/** The raid's clock (runs even when the raiding chief is dead). */
function raidTick(c, members) {
    const R = c.raid;
    if (!R)
        return;
    const o = clans.get(R.target);
    if (!o || !o.base)
        return void endRaid(c, `§6The raid is over — ${clanName(R.target)}§6 is no more.`);
    const och = chiefOf(o);
    if (!och || och.clan !== o.id || o.fallen)
        return void endRaid(c, `§6${clanName(c.id)}§6 won the raid on ${clanName(o.id)}!`);
    const standing = members.filter((m) => m.respawnAt === undefined && entityOf(m)).length;
    if (now() - R.since > CFG.CLAN_RAID_TIME || now() < R.since || standing < 2)
        endRaid(c, `§7${clanName(c.id)}§7 pulls back from ${clanName(o.id)}`);
}
function raidLead(rt, c) {
    const R = c.raid;
    const o = clans.get(R.target);
    if (!o?.base)
        return false;
    // (fights anyone of theirs close by, like the rest)
    if (raidMember(rt, c))
        return true;
    task(rt, `raiding ${clanName(o.id)}`);
    return false;
}
/** A raider: walks on the enemy base, going for anyone of theirs close by. False when its brain should fight. */
function raidMember(rt, c) {
    const o = clans.get(c.raid.target);
    if (!o?.base || o.base.dim !== rt.e.dimension.id)
        return false;
    // an enemy close: fight (the brain takes over once it's engaged)
    let foe;
    let bd = CFG.CLAN_COMPETE;
    for (const x of membersOf(o)) {
        const e = entityOf(x);
        if (!e || e.dimension.id !== rt.e.dimension.id)
            continue;
        const d = dist(e.location, rt.e.location);
        if (d < bd) {
            bd = d;
            foe = e;
        }
    }
    if (foe) {
        engageRunner(rt, foe);
        return false;
    }
    task(rt, `raiding ${clanName(o.id)}`);
    travelTo(rt, o.base, `raid:${o.id}`, { r: 4, dy: 6 });
    return true;
}
/** Defending against a raid: up on the surface at the base, going for every raider that comes close. */
function defendTask(rt, c, o) {
    const B = c.base;
    if (!B || B.dim !== rt.e.dimension.id)
        return false;
    let foe;
    let bd = 64;
    for (const x of membersOf(o)) {
        const e = entityOf(x);
        if (!e || e.dimension.id !== B.dim || distH(e.location, B) > 64)
            continue;
        const d = dist(e.location, rt.e.location);
        if (d < bd) {
            bd = d;
            foe = e;
        }
    }
    if (foe) {
        engageRunner(rt, foe);
        return false; // (its brain fights)
    }
    const l = rt.e.location;
    if (distH(l, B) > 12 || l.y < B.y - 2) {
        task(rt, "rushing up to defend the base");
        travelTo(rt, { x: B.x + 0.5, y: B.y, z: B.z - 6.5 }, "defend", { r: 6, dy: 3 });
        return true;
    }
    task(rt, `defending the base against ${clanName(o.id)}`);
    holdStill(rt);
    return true;
}
/**
 * A chief died while its clan was raiding or being raided: 50/50 — its people fight on to the death,
 * or they scatter and become clanless.
 */
function chiefDiedInRaid(c) {
    const fight = Math.random() < 0.5;
    const ms = membersOf(c);
    if (fight) {
        c.lastStand = true;
        say(`§4${clanName(c.id)}§4 lost its chief mid-raid — they fight to the death!`);
        mark();
        return;
    }
    say(`§7${clanName(c.id)}§7 lost its chief mid-raid — the survivors scatter into the wild, clanless.`);
    for (const m of ms) {
        const e = entityOf(m);
        m.fledFrom = e ? { x: e.location.x, z: e.location.z, dim: e.dimension.id } : c.base ? { x: c.base.x, z: c.base.z, dim: c.base.dim } : undefined;
        m.clan = undefined;
        m.clanRole = undefined;
        m.spy = undefined;
        m.armorFor = undefined;
        m.lives = Math.min(m.lives ?? 1, 1);
        try {
            if (e) {
                e.nameTag = m.name;
                m.run.spawn = { x: e.location.x, y: e.location.y, z: e.location.z, dim: e.dimension.id };
            }
        }
        catch {
            /* ignore */
        }
    }
    clans.delete(c.id);
    for (const o of clans.values())
        if (o.raid?.target === c.id)
            endRaid(o, `§6${clanName(o.id)}§6 won — ${clanName(c.id)}§6 broke apart!`);
    mark();
}
/** A bot that just fled its broken clan gets well away first. */
function fleeTask(rt) {
    const s = rt.s;
    const F = s.fledFrom;
    if (!F)
        return false;
    if (F.dim !== rt.e.dimension.id || distH(rt.e.location, F) >= 100) {
        s.fledFrom = undefined;
        return false;
    }
    task(rt, "fleeing into the wild");
    const dx = rt.e.location.x - F.x;
    const dz = rt.e.location.z - F.z;
    const len = Math.hypot(dx, dz) || 1;
    if (travelTo(rt, { x: F.x + (dx / len) * 115, y: rt.e.location.y, z: F.z + (dz / len) * 115 }, "flee", { r: 8, dy: 16 }) === "failed")
        s.fledFrom = undefined;
    return true;
}
// ---------------------------------------------------------------- supply drops
const SUPPLY_ARMOR = ["minecraft:iron_helmet", "minecraft:iron_chestplate", "minecraft:iron_leggings", "minecraft:iron_boots"];
function enchantedPiece() {
    const id = SUPPLY_ARMOR[Math.floor(Math.random() * SUPPLY_ARMOR.length)];
    const it = new ItemStack(id, 1);
    const pick = [["protection", 1 + Math.floor(Math.random() * 4)], ["unbreaking", 1 + Math.floor(Math.random() * 3)]];
    if (Math.random() < 0.5)
        pick.push([id === "minecraft:iron_boots" ? "feather_falling" : id === "minecraft:iron_helmet" ? "respiration" : "thorns", 1 + Math.floor(Math.random() * 2)]);
    try {
        const ench = it.getComponent("minecraft:enchantable");
        for (const [name, level] of pick) {
            try {
                // (looked up at run time: an older game without the enchantment API just gets a plain piece)
                const type = MC.EnchantmentTypes?.get(name);
                if (type)
                    ench?.addEnchantment({ type, level: Math.min(level, type.maxLevel ?? level) });
            }
            catch {
                /* (can't go on this piece) */
            }
        }
    }
    catch {
        /* no enchantments: a plain piece */
    }
    it.setLore(["§bSupply drop"]);
    return it;
}
/** Every 15 minutes each clan's chest gets 15 diamonds, 15 iron and an enchanted iron armor piece. */
function supplyTick(c) {
    if (!c.base || !c.chest || c.fallen)
        return;
    const wt = worldTime();
    if (c.supplyAt === undefined || c.supplyAt > wt) {
        c.supplyAt = wt;
        mark();
        return;
    }
    if (wt - c.supplyAt < CFG.SUPPLY_EVERY)
        return;
    c.supplyAt = wt;
    let dim;
    try {
        dim = world.getDimension(c.base.dim);
    }
    catch {
        return;
    }
    const cons = containers(dim, c);
    if (cons.length === 0)
        return;
    chestPut(cons, "minecraft:diamond", CFG.SUPPLY_DIAMONDS);
    chestPut(cons, "minecraft:iron_ingot", CFG.SUPPLY_IRON);
    let piece = "";
    try {
        const it = enchantedPiece();
        piece = it.typeId.replace("minecraft:", "").replace("_", " ");
        for (const con of cons) {
            if (!con.addItem(it))
                break;
        }
    }
    catch {
        /* ignore */
    }
    sound(dim, "random.levelup", center(c.chest), 1, 0.8);
    try {
        dim.spawnParticle("minecraft:totem_particle", center(c.chest));
    }
    catch {
        /* ignore */
    }
    say(`§b${clanName(c.id)}§b got a supply drop: ${CFG.SUPPLY_DIAMONDS} diamonds, ${CFG.SUPPLY_IRON} iron${piece ? ` and an enchanted ${piece}` : ""}.`);
    mark();
}
// ---------------------------------------------------------------- the admin stick (a player setting teams up by hand)
export const ADMIN_ROLES = ["knight", "miner", "builder", "spy", "trapper"];
export function clanList() {
    load();
    return [...clans.values()].map((c) => ({ id: c.id, name: clanName(c.id), members: membersOf(c).length, fallen: !!c.fallen }));
}
/** Take a bot out of its clan (a chief hands the clan over to one of its people first). */
function leaveClan(s) {
    const c = clanOf(s);
    if (!c)
        return;
    if (c.chief === s.id) {
        const rest = membersOf(c).filter((m) => m.id !== s.id);
        const next = rest.find((m) => m.clanRole === "knight") ?? rest.find((m) => m.clanRole !== "spy") ?? rest[0];
        if (next) {
            c.chief = next.id;
            next.clanRole = "chief";
            chiefArmor(next);
            say(`§e${next.name}§7 is the new §6Chief§7 of ${clanName(c.id)}`);
        }
        else
            clans.delete(c.id);
    }
    if (c.saboteur === s.id)
        c.saboteur = undefined;
    s.clan = undefined;
    s.clanRole = undefined;
    s.spy = undefined;
    s.armorFor = undefined;
    s.sabotage = undefined;
    try {
        const e = entityOf(s);
        if (e)
            e.nameTag = s.name;
    }
    catch {
        /* ignore */
    }
}
function fresh(s) {
    s.warnings = 0;
    s.jobProgress = 0;
    s.jobSince = now();
    s.exiledFrom = undefined;
    s.fledFrom = undefined;
    s.friendOf = undefined;
    s.friendName = undefined;
    if ((s.lives ?? 0) < 1)
        s.lives = 1;
}
/** A brand new clan with this bot as its chief. Returns the clan's name, or an error message. */
export function adminNewClan(s) {
    load();
    if (s.kind !== "player")
        return { err: "Only Player bots can be in clans." };
    let id = 0;
    while (clans.has(id))
        id++;
    if (id >= CLAN_NAMES.length)
        return { err: "There are already as many clans as there are clan names." };
    leaveClan(s);
    fresh(s);
    W.off = false;
    const c = { id, chief: s.id, founded: now(), dig: { stage: 0, i: 0 }, build: { stage: 0, i: 0 }, golems: [], declined: {}, hunt: {}, enemies: {} };
    clans.set(id, c);
    s.clan = id;
    s.clanRole = "chief";
    s.mate = undefined;
    s.teamRole = undefined;
    chiefArmor(s);
    say(`§e${s.name}§7 is the §6Chief§7 of ${clanName(id)}`);
    mark();
    save();
    return { name: clanName(id) };
}
/** Put a bot in a clan (with a job, or the next one the clan needs; "chief" makes it the chief). */
export function adminSetClan(s, clanId, role) {
    load();
    const c = clans.get(clanId);
    if (!c)
        return { err: "That clan doesn't exist any more." };
    if (s.kind !== "player")
        return { err: "Only Player bots can be in clans." };
    if (s.clan !== c.id) {
        leaveClan(s);
        fresh(s);
        if (!clans.has(c.id))
            return { err: "That clan is gone." };
        join(c, s);
    }
    if (role)
        adminSetRole(s, role);
    mark();
    save();
    return { name: clanName(c.id) };
}
/** Change a bot's job in its clan ("chief": it takes over, the old chief becomes a knight). */
export function adminSetRole(s, role) {
    load();
    const c = clanOf(s);
    if (!c)
        return { err: "It isn't in a clan." };
    if (role === "chief") {
        if (c.chief === s.id)
            return { name: clanName(c.id) };
        const old = [...allSessions()].find((x) => x.id === c.chief);
        if (old && old.clan === c.id)
            old.clanRole = "knight";
        c.chief = s.id;
        c.fallen = false;
        s.clanRole = "chief";
        chiefArmor(s);
        say(`§e${s.name}§7 is the new §6Chief§7 of ${clanName(c.id)}`);
    }
    else {
        if (c.chief === s.id) {
            const rest = membersOf(c).filter((m) => m.id !== s.id);
            const next = rest.find((m) => m.clanRole === "knight") ?? rest.find((m) => m.clanRole !== "spy") ?? rest[0];
            if (!next)
                return { err: "It's the only one in its clan: it has to stay the chief." };
            c.chief = next.id;
            next.clanRole = "chief";
            chiefArmor(next);
            say(`§e${next.name}§7 is the new §6Chief§7 of ${clanName(c.id)}`);
        }
        s.clanRole = undefined;
        setRole(c, s, role);
    }
    s.armorFor = undefined;
    s.spy = undefined;
    mark();
    save();
    return { name: clanName(c.id) };
}
export function adminRemoveFromClan(s) {
    load();
    const c = clanOf(s);
    if (!c)
        return { err: "It isn't in a clan." };
    const name = clanName(c.id);
    leaveClan(s);
    say(`§7${s.name} was taken out of ${name}§7.`);
    mark();
    save();
    return { name };
}
export function clanLabel(s) {
    const c = clanOf(s);
    return c ? `${clanName(c.id)}§r ${ROLE_LABEL[s.clanRole] ?? "Member"}` : s.kind === "player" ? (s.friendOf ? "a Friend" : "clanless") : "";
}
// ---------------------------------------------------------------- status
export function clanStatusLines() {
    load();
    const left = Math.max(0, Math.ceil((CFG.CLAN_DAY_TICKS - (worldTime() - W.since)) / 1200));
    const out = [`§6Clan phase: Day ${W.phase}§7${W.phase < 3 && CFG.CLAN_AUTO_PHASE ? ` (next in ~${left} min)` : ""}`];
    for (const c of clans.values()) {
        const ms = membersOf(c);
        const dig = c.dig.stage >= DIG_STAGES.length ? "dug out" : `digging ${DIG_STAGES[c.dig.stage]}`;
        const build = c.build.stage >= BUILD_STAGES.length ? "all built" : `building ${BUILD_STAGES[c.build.stage]}`;
        const hall = (c.hall?.stage ?? 0) >= 1 ? "hall done" : "hall " + Math.round(((c.hall?.i ?? 0) / Math.max(1, stageOps(c.base ? c : { ...c, base: { y: 0 } }, "hall").length)) * 100) + "%";
        out.push(`${clanName(c.id)}§7 ${ms.length}/${CFG.CLAN_SIZE}${c.fallen ? " §4(fallen)§7" : ""} | ${c.base ? `base ${c.base.x},${c.base.y},${c.base.z} | ${dig}, ${build}, ${hall}` : "§cno base yet§7 (right-click the chief for the base snowball)"} | golems ${(c.golems ?? []).length}` +
            (c.raid ? ` | §craiding ${clanName(c.raid.target)}§7` : "") + (raidReady(c) ? " | raid-ready" : ` | not raid-ready (needs ${CFG.CLAN_RAID_ARMORED} members in full armor)`));
        for (const m of ms) {
            const spy = m.spy?.inside !== undefined ? ` §8(undercover in ${clanName(m.spy.inside)}§8${m.spy.caught ? ", caught" : ""})` : "";
            const doing = runtimeOf(m.id)?.runner?.task;
            out.push(`  §7- §f${m.name}§7 ${ROLE_LABEL[m.clanRole] ?? "?"}${m.warnings ? ` §c${m.warnings}/${CFG.JOB_WARNINGS} warnings§7` : ""}${spy}${doing ? ` §8— ${doing}` : m.respawnAt !== undefined ? " §8— dead" : " §8— not loaded"}`);
        }
    }
    for (const c of clans.values()) {
        const ps = Object.values(c.players ?? {});
        if (ps.length)
            out.push(`${clanName(c.id)}§7 players: ${ps.map((x) => x.name).join(", ")}`);
    }
    const exiles = players().filter((x) => x.exiledFrom !== undefined && x.clan === undefined);
    if (exiles.length)
        out.push(`§7Exiled: ${exiles.map((x) => `${x.name} (from ${clanName(x.exiledFrom)}§7)`).join(", ")}`);
    if (clans.size === 0)
        out.push("§7No clans yet — chiefs are picked on day 1 once there are a few Player bots (3 per chief).");
    return out;
}
