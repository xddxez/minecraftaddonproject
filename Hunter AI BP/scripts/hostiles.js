import { world } from "@minecraft/server";
import { CFG } from "./config.js";
import { fightMob } from "./mobfight.js";
import { lineOfSight } from "./fight.js";
import { alive, dist, dlog, now } from "./util.js";
/**
 * Hostile mobs: both bots count as players to them (entity family), so zombies, skeletons, creepers
 * and friends come for them. The bots fight back and clear out every enemy within
 * CFG.MOB_RANGE blocks. Animals (and neutral mobs like endermen, piglins and zombified piglins)
 * are left alone; iron golems have their own fight (golem.ts); bosses are only fought on purpose.
 */
const NOT_ENEMIES = new Set([
    "hunter:hunter", "hunter:speedrunner",
    "minecraft:enderman", "minecraft:zombie_pigman", "minecraft:piglin",
    "minecraft:warden", "minecraft:wither", "minecraft:ender_dragon", "minecraft:elder_guardian",
    "minecraft:shulker", "minecraft:creaking", "minecraft:iron_golem",
]);
/** Out of sword reach: only worth going after with a bow. */
const FLYING = new Set(["minecraft:ghast", "minecraft:phantom", "minecraft:blaze", "minecraft:vex", "minecraft:breeze"]);
export function isEnemy(e) {
    try {
        if (NOT_ENEMIES.has(e.typeId))
            return false;
        return e.matches({ families: ["monster"] });
    }
    catch {
        return false;
    }
}
/** A mob hit the bot: it goes on the fight list right away (even a neutral one that got angry). */
export function onBotHurtBy(rt, src) {
    try {
        const t = src.typeId;
        if (t === "minecraft:iron_golem" || t === "minecraft:warden" || t === "minecraft:wither" || t === "minecraft:ender_dragon")
            return;
        if (!src.matches({ families: ["monster"] }))
            return;
    }
    catch {
        return;
    }
    rt.mobRevenge = { id: src.id, until: now() + 200 };
}
/**
 * The enemy to fight right now (or undefined). `foeD` is how far the bot's real target (the player it
 * hunts / fights) is: with them right there — or while it's busy crafting (`busy`) — only mobs that
 * are already on top of it get attention.
 */
export function hostileScan(rt, foeD = Number.POSITIVE_INFINITY, busy = false) {
    const near = foeD <= 8 || busy;
    const t = now();
    const e = rt.e;
    // still on one: keep at it while it's alive and close enough
    if (rt.mob) {
        const m = world.getEntity(rt.mob.id);
        if (alive(m) && t - rt.mob.since < 600) {
            try {
                const md = dist(e.location, m.location);
                if (md <= CFG.MOB_RANGE + 6 && (!near || md <= 4))
                    return m;
            }
            catch {
                /* ignore */
            }
        }
        rt.mob = undefined;
    }
    // whatever just hit it
    if (rt.mobRevenge && t < rt.mobRevenge.until) {
        const m = world.getEntity(rt.mobRevenge.id);
        if (alive(m)) {
            try {
                if (dist(e.location, m.location) <= CFG.MOB_RANGE + 6 && (!near || dist(e.location, m.location) <= 4))
                    return start(rt, m);
            }
            catch {
                /* ignore */
            }
        }
        rt.mobRevenge = undefined;
    }
    if (t - (rt.lastMobScan ?? -99) < 10)
        return undefined;
    rt.lastMobScan = t;
    let list;
    try {
        list = e.dimension.getEntities({ families: ["monster"], location: e.location, maxDistance: CFG.MOB_RANGE });
    }
    catch {
        return undefined;
    }
    const bow = !!rt.s.gear.bow;
    let best;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const m of list) {
        if (!isEnemy(m) || (rt.mobSkip?.get(m.id) ?? 0) > t)
            continue;
        let d;
        try {
            d = dist(e.location, m.location);
        }
        catch {
            continue;
        }
        // chasing someone / busy: only mobs that are right on it
        if (near && d > 4)
            continue;
        if (FLYING.has(m.typeId) && !bow && m.typeId !== "minecraft:blaze" && m.typeId !== "minecraft:vex")
            continue;
        // (behind a wall and not close: it can't get to us either)
        if (d > 6 && !lineOfSight(rt, m))
            continue;
        // creepers first (they blow up blocks and the bot), then the closest
        const score = d - (m.typeId === "minecraft:creeper" ? 6 : 0);
        if (score < bestScore) {
            bestScore = score;
            best = m;
        }
    }
    return best ? start(rt, best) : undefined;
}
function start(rt, m) {
    if (!rt.mob || rt.mob.id !== m.id) {
        rt.mob = { id: m.id, since: now() };
        dlog(`${rt.s.name} fights a ${m.typeId.replace("minecraft:", "")}`);
    }
    return m;
}
/** One tick of fighting the current enemy. Returns false once there's nothing to fight. */
export function mobMode(rt) {
    const M = rt.mob;
    if (!M)
        return false;
    const m = world.getEntity(M.id);
    if (!alive(m)) {
        rt.mob = undefined;
        return false;
    }
    const flying = FLYING.has(m.typeId);
    const r = fightMob(rt, m, { flying, crit: !flying, pillarMax: flying ? 4 : 2, lostAfter: 240, crystals: false });
    if (r === "dead" || r === "lost") {
        if (r === "lost") {
            rt.mobSkip = rt.mobSkip ?? new Map();
            if (rt.mobSkip.size > 32)
                rt.mobSkip.clear();
            rt.mobSkip.set(M.id, now() + 400);
        }
        rt.mob = undefined;
        return false;
    }
    return true;
}
