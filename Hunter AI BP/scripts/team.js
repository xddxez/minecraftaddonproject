import { holdStill, swing } from "./actions.js";
import { onBotHurtBy } from "./hostiles.js";
import { runGeared } from "./runplan.js";
import { allSessions, engageRunner, runtimeOf, say } from "./sessions.js";
import { inv, invAdd, invTake } from "./session.js";
import { travelTo } from "./travel.js";
import { alive, dist, distH, dlog, face, now, sound } from "./util.js";
/**
 * Speedrunner duos. Spawn ten and they pair up into five teams of two. Each pair sticks together:
 * one leads the run, the other gears up and then backs it up — following it everywhere (through
 * portals too), handing over what the run needs (eyes, pearls, rods, beds...), evening out iron,
 * diamonds, food and blocks, and jumping in whenever its partner gets attacked. When the leader
 * wins, the team wins.
 */
/** Handed straight to the leader: the stuff the goal itself needs. */
const FOR_THE_RUN = [
    "minecraft:ender_eye", "minecraft:ender_pearl", "minecraft:blaze_rod", "minecraft:blaze_powder",
    "minecraft:wither_skeleton_skull", "minecraft:soul_sand", "minecraft:bed", "hunter:strength_potion",
    "minecraft:nether_wart", "minecraft:glowstone_dust",
];
/** Split between the two (whoever has more gives half the difference). */
const EVEN_OUT = [
    "minecraft:iron_ingot", "minecraft:diamond", "minecraft:gold_ingot", "minecraft:coal", "minecraft:bread",
    "minecraft:cooked_beef", "minecraft:cooked_porkchop", "minecraft:apple", "minecraft:golden_apple", "minecraft:torch",
    "minecraft:obsidian", "minecraft:dirt", "minecraft:cobblestone",
];
const SHARE_EVERY = 400;
const SHARE_RANGE = 14;
const STICK_RANGE = 28;
export function mateOf(s) {
    if (!s.mate)
        return undefined;
    for (const x of allSessions())
        if (x.id === s.mate && x.mate === s.id)
            return x;
    return undefined;
}
function gearScore(s) {
    const g = s.gear;
    return g.sword + g.pickaxe + g.helmet + g.chest + g.legs + g.feet + (s.run?.elapsed ?? 0) / 12000;
}
function where(s) {
    const rt = runtimeOf(s.id);
    if (rt && alive(rt.e))
        return { dim: rt.e.dimension.id, loc: rt.e.location, rt };
    return { dim: s.dim, loc: s.loc, rt: undefined };
}
/** Every couple of seconds: pair up the singles, share between partners who are together. */
export function teamTick(t) {
    if (t % 40 !== 0)
        return;
    clanTick(t);
    pairUp(t, "player");
}
// ---------------------------------------------------------------- clans
/**
 * Clans: Player bots join clans of 5 (in the order they arrive). Clans gear each other up with iron
 * and fight every other clan until only one clan has anyone left standing.
 */
const CLAN_SIZE = 5;
const CLAN_NAMES = ["§cRed Wolves", "§9Blue Sharks", "§aGreen Vipers", "§eGold Lions", "§5Purple Ravens", "§6Orange Foxes", "§bIce Bears", "§dPink Panthers"];
let clanWon;
export function clanName(c) {
    return (CLAN_NAMES[c % CLAN_NAMES.length] ?? "§fClan " + c) + "§r";
}
function clanTick(t) {
    const ps = [...allSessions()].filter((x) => x.kind === "player" && x.run);
    const counts = new Map();
    for (const x of ps)
        if (x.clan !== undefined)
            counts.set(x.clan, (counts.get(x.clan) ?? 0) + 1);
    for (const x of ps) {
        if (x.clan !== undefined)
            continue;
        // the newest clan with room, or a new clan
        let c = [...counts.keys()].sort((a, b) => b - a).find((k) => (counts.get(k) ?? 0) < CLAN_SIZE);
        if (c === undefined) {
            c = counts.size === 0 ? 0 : Math.max(...counts.keys()) + 1;
            say(`§7A new clan was formed: §l${clanName(c)}`);
            clanWon = undefined;
        }
        x.clan = c;
        counts.set(c, (counts.get(c) ?? 0) + 1);
        say(`§b${x.name}§7 joined ${clanName(c)}§7 (${counts.get(c)}/${CLAN_SIZE})`);
    }
    // the last clan standing
    if (counts.size >= 1 && t % 200 === 0) {
        const everHad = Math.max(-1, ...ps.map((x) => x.clan ?? -1));
        if (counts.size === 1 && everHad >= 1 && clanWon === undefined) {
            clanWon = [...counts.keys()][0];
            say(`§6§l${clanName(clanWon)}§6§l is the last clan standing!`);
        }
    }
}
/** The closest member of another clan (within 48 blocks): someone to fight. */
export function clanFoe(rt) {
    const s = rt.s;
    if (s.clan === undefined)
        return undefined;
    let best;
    let bd = 48;
    for (const x of allSessions()) {
        if (x.kind !== "player" || x.clan === undefined || x.clan === s.clan)
            continue;
        const r = runtimeOf(x.id);
        if (!r || !alive(r.e) || r.e.dimension.id !== rt.e.dimension.id)
            continue;
        const d = dist(r.e.location, rt.e.location);
        if (d < bd) {
            bd = d;
            best = r.e;
        }
    }
    return best;
}
/** Clan mates (the other members of its clan). */
export function clanMates(s) {
    if (s.clan === undefined)
        return [];
    return [...allSessions()].filter((x) => x !== s && x.kind === "player" && x.clan === s.clan);
}
function pairUp(t, kind) {
    const runners = [...allSessions()].filter((x) => x.kind === kind && x.run);
    // partners that are gone (removed / stopped): single again
    for (const r of runners) {
        if (r.mate && !runners.some((x) => x.id === r.mate && x.mate === r.id)) {
            r.mate = undefined;
            r.teamRole = undefined;
        }
    }
    const singles = runners.filter((x) => !x.mate);
    while (singles.length >= 2) {
        const a = singles.shift();
        const wa = where(a);
        let bi = 0;
        let bd = Number.POSITIVE_INFINITY;
        singles.forEach((b, i) => {
            if (a.clan !== b.clan)
                return;
            const wb = where(b);
            const d = (wa.dim === wb.dim ? 0 : 1e6) + dist(wa.loc, wb.loc);
            if (d < bd) {
                bd = d;
                bi = i;
            }
        });
        if (bd === Number.POSITIVE_INFINITY)
            continue; // (nobody from its clan free)
        const b = singles.splice(bi, 1)[0];
        a.mate = b.id;
        b.mate = a.id;
        const lead = gearScore(a) >= gearScore(b) ? a : b;
        const help = lead === a ? b : a;
        lead.teamRole = "lead";
        help.teamRole = "help";
        say(`§b${lead.name}§7 and §b${help.name}§7 teamed up`);
        say(`<${help.name}> I got your back ${lead.name}`);
    }
    // (whenever they're together, at most every 20 seconds)
    if (kind === "runner") {
        for (const r of runners)
            if (r.teamRole === "help" && t - (r.lastShare ?? -99999) >= SHARE_EVERY && share(r))
                r.lastShare = t;
    }
    // Players: split their stuff every 5 minutes (when they're within 30 blocks of each other)
    if (kind === "player" && t % PLAYER_SHARE_EVERY === 0) {
        for (const r of runners)
            if (r.teamRole === "help")
                sharePlayers(r);
    }
}
const PLAYER_SHARE_EVERY = 6000;
const PLAYER_SHARE = /^minecraft:(iron_ingot|raw_iron|diamond|gold_ingot|emerald|coal|bread|cooked_\w+|apple|golden_apple|carrot|baked_potato|torch|arrow|bone|ender_pearl|string)$/;
const PLAYER_RANGE = 30;
function sharePlayers(help) {
    const lead = mateOf(help);
    if (!lead)
        return;
    const H = where(help);
    const L = where(lead);
    if (!H.rt || !L.rt || H.dim !== L.dim || dist(H.loc, L.loc) > PLAYER_RANGE)
        return;
    let gave = 0;
    // (what's worth splitting: not the stuff one of them is building its house with)
    const ids = new Set([...Object.keys(help.inv), ...Object.keys(lead.inv)].filter((id) => PLAYER_SHARE.test(id)));
    for (const id of ids) {
        const a = inv(help, id);
        const b = inv(lead, id);
        const k = Math.floor(Math.abs(a - b) / 2);
        if (k <= 0)
            continue;
        if (a > b && invTake(help, id, k))
            invAdd(lead, id, k);
        else if (b > a && invTake(lead, id, k))
            invAdd(help, id, k);
        gave += k;
    }
    if (gave === 0)
        return;
    try {
        swing(H.rt);
        swing(L.rt);
        sound(H.rt.e.dimension, "random.pop", H.rt.e.location, 0.7, 1.1);
    }
    catch {
        /* ignore */
    }
    say(`<${help.name}> ${lead.name}, split our stuff (${gave} items)`);
}
/** A teamed-up Player never strays more than 30 blocks from its partner. True while it's walking back. */
export function stayWithMate(rt) {
    const s = rt.s;
    const mate = mateOf(s);
    if (!mate)
        return false;
    const M = where(mate);
    if (!M.rt || M.dim !== rt.e.dimension.id)
        return false;
    if (s.teamRole !== "help") {
        // the lead waits up for its partner when it's fallen behind (not forever: it may be stuck)
        const d = distH(rt.e.location, M.loc);
        const t = now();
        if (d > PLAYER_RANGE - 6 && t - (rt.waitedAt ?? -99999) > 600) {
            rt.waitSince = rt.waitSince ?? t;
            if (t - rt.waitSince < 400) {
                if (rt.runner)
                    rt.runner.task = `waiting for ${mate.name}`;
                holdStill(rt);
                try {
                    face(rt.e, M.rt.e.getHeadLocation());
                }
                catch {
                    /* ignore */
                }
                return true;
            }
            rt.waitedAt = t;
        }
        if (d <= 16 || (rt.waitSince !== undefined && now() - rt.waitSince >= 400))
            rt.waitSince = undefined;
        return false;
    }
    // (starts back well before the 30-block limit, and walks right up to it)
    const dh = distH(rt.e.location, M.loc);
    if (dh <= 10 || (dh <= PLAYER_RANGE - 10 && !rt.catchingUp)) {
        rt.catchingUp = false;
        return false;
    }
    rt.catchingUp = true;
    if (rt.runner)
        rt.runner.task = `catching up with ${mate.name}`;
    return travelTo(rt, M.loc, `mate:${Math.floor(M.loc.x / 4)},${Math.floor(M.loc.z / 4)}`, { r: 6, dy: 6 }) !== "failed";
}
/** Pass things over (when they're right next to each other). */
function share(help) {
    const lead = mateOf(help);
    if (!lead)
        return false;
    const H = where(help);
    const L = where(lead);
    if (!H.rt || !L.rt || H.dim !== L.dim || dist(H.loc, L.loc) > SHARE_RANGE)
        return false;
    let gave = 0;
    for (const id of FOR_THE_RUN) {
        const n = inv(help, id);
        if (n > 0 && invTake(help, id, n)) {
            invAdd(lead, id, n);
            gave += n;
        }
    }
    for (const id of EVEN_OUT) {
        const a = inv(help, id);
        const b = inv(lead, id);
        const k = Math.floor(Math.abs(a - b) / 2);
        if (k <= 0)
            continue;
        if (a > b && invTake(help, id, k))
            invAdd(lead, id, k);
        else if (b > a && invTake(lead, id, k))
            invAdd(help, id, k);
        gave += k;
    }
    if (gave === 0)
        return true;
    // it tosses them over
    try {
        face(H.rt.e, L.rt.e.getHeadLocation());
        face(L.rt.e, H.rt.e.getHeadLocation());
        swing(H.rt);
        sound(H.rt.e.dimension, "random.pop", L.rt.e.location, 0.7, 1.1);
    }
    catch {
        /* ignore */
    }
    dlog(`${help.name} and ${lead.name} shared ${gave} items`);
    return true;
}
/**
 * The helper's part of the run: gear up close to its leader (never wandering far off), then stick
 * to it. Returns true when it took care of this tick.
 */
export function supportTask(rt) {
    const s = rt.s;
    if (s.teamRole !== "help" || s.kind !== "runner")
        return false;
    const lead = mateOf(s);
    if (!lead || (lead.run?.won ?? []).includes(lead.run.goal))
        return false;
    const L = where(lead);
    if (!L.rt || L.dim !== rt.e.dimension.id)
        return false; // (not with it right now: carries on on its own)
    const d = dist(rt.e.location, L.loc);
    const dh = distH(rt.e.location, L.loc); // (one of them down a mine is still "close")
    const RR = rt.runner;
    const geared = runGeared(s);
    if (dh > STICK_RANGE || (geared && d > 5)) {
        if (RR)
            RR.task = geared ? `backing up ${lead.name}` : `catching up with ${lead.name}`;
        if (travelTo(rt, L.loc, `mate:${Math.floor(L.loc.x / 3)},${Math.floor(L.loc.z / 3)}`, { r: 3, dy: 4 }) !== "failed")
            return true;
    }
    if (!geared)
        return false; // (gears up right here, next to its partner)
    if (RR)
        RR.task = `backing up ${lead.name}`;
    holdStill(rt);
    try {
        face(rt.e, L.rt.e.getHeadLocation());
    }
    catch {
        /* ignore */
    }
    return true;
}
/** The leader is going through a portal: its partner (if it's right there) comes along. */
export function takeMateAlong(rt, reason, transfer) {
    const mate = mateOf(rt.s);
    if (!mate || rt.s.teamRole !== "lead")
        return;
    const M = where(mate);
    if (!M.rt || M.dim !== rt.e.dimension.id || dist(M.loc, rt.e.location) > 24)
        return;
    transfer(M.rt, reason);
}
/** One of them got attacked: the other jumps in. */
export function defendMate(rt, attacker) {
    const mate = mateOf(rt.s);
    if (!mate)
        return;
    const M = where(mate);
    if (!M.rt || M.dim !== rt.e.dimension.id || dist(M.loc, rt.e.location) > 32)
        return;
    try {
        if (attacker.typeId === "minecraft:player" || attacker.typeId === "hunter:hunter")
            engageRunner(M.rt, attacker);
        else
            onBotHurtBy(M.rt, attacker);
    }
    catch {
        /* ignore */
    }
}
