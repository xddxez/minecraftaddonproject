import { EntityDamageCause, system, world } from "@minecraft/server";
import { swing } from "./actions.js";
import { AIR, PASS, classify, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { lineOfSight } from "./fight.js";
import { invTake } from "./session.js";
import { alive, blockIdAt, dist, dlog, face, now, sound } from "./util.js";
/**
 * End crystal PvP, the way players do it: put obsidian down right next to the target (or use
 * obsidian/bedrock that's already there), place a crystal on it and hit it straight away.
 * The mob wears "blast protection": its own crystals don't hurt it.
 */
const CRYSTAL = "minecraft:end_crystal";
const OBSIDIAN = "minecraft:obsidian";
export function crystalsLeft(rt) {
    return rt.s.inv[CRYSTAL] ?? 0;
}
/** Its own blast is coming: don't take explosion damage for a moment. */
export function setBlastproof(rt, ticks) {
    rt.blastUntil = Math.max(rt.blastUntil, now() + ticks);
    if (!rt.blastOn) {
        rt.blastOn = true;
        try {
            rt.e.setProperty("hunter:blastproof", true);
        }
        catch {
            /* ignore */
        }
    }
}
export function blastproofTick(rt) {
    if (rt.blastOn && now() >= rt.blastUntil) {
        rt.blastOn = false;
        try {
            rt.e.setProperty("hunter:blastproof", false);
        }
        catch {
            /* ignore */
        }
    }
}
function open(id) {
    const c = classify(id);
    return c === AIR || c === PASS;
}
const RING = [
    [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];
/** Where to put the crystal: returns the block it will sit on and whether obsidian must be placed first. */
function pickBase(rt, target) {
    const dim = rt.e.dimension;
    const tl = target.location;
    const tx = Math.floor(tl.x);
    const ty = Math.floor(tl.y + 0.5);
    const tz = Math.floor(tl.z);
    const eye = rt.e.getHeadLocation();
    const haveObs = (rt.s.inv[OBSIDIAN] ?? 0) > 0;
    let best;
    for (const [dx, dz] of RING) {
        const x = tx + dx;
        const z = tz + dz;
        // (a) obsidian or bedrock already on the ground next to them
        const ground = { x, y: ty - 1, z };
        const gid = blockIdAt(dim, ground);
        const top = { x: x + 0.5, y: ty + 0.5, z: z + 0.5 };
        const dOk = (p) => dist(eye, p) <= CFG.CRYSTAL_MAX && dist(rt.e.location, p) >= CFG.CRYSTAL_MIN;
        if ((gid === OBSIDIAN || gid === "minecraft:bedrock") && open(blockIdAt(dim, { x, y: ty, z })) &&
            open(blockIdAt(dim, { x, y: ty + 1, z })) && dOk(top)) {
            const score = 10 - Math.abs(dx) - Math.abs(dz);
            if (!best || score > best.score)
                best = { base: ground, place: false, score };
            continue;
        }
        // (b) put obsidian down at their feet level, crystal on top (right at chest height)
        if (!haveObs)
            continue;
        const cell = { x, y: ty, z };
        if (!open(blockIdAt(dim, cell)) || !standable(classify(blockIdAt(dim, ground))))
            continue;
        if (!open(blockIdAt(dim, { x, y: ty + 1, z })) || !open(blockIdAt(dim, { x, y: ty + 2, z })))
            continue;
        if (!dOk({ x: x + 0.5, y: ty + 1.5, z: z + 0.5 }))
            continue;
        const score = 5 - Math.abs(dx) - Math.abs(dz);
        if (!best || score > best.score)
            best = { base: cell, place: true, score };
    }
    return best ? { base: best.base, place: best.place } : undefined;
}
/**
 * One tick of crystal PvP against `target`. Returns true if it did something with a crystal
 * this tick (so the caller shouldn't also swing a sword).
 */
export function crystalTick(rt, target) {
    const t = now();
    const C = rt.crystal;
    if (C) {
        const ce = world.getEntity(C.id);
        if (!alive(ce)) {
            rt.crystal = undefined;
            return false;
        }
        face(rt.e, ce.location);
        if (t - C.at < CFG.CRYSTAL_HIT_DELAY)
            return true;
        // hit it
        swing(rt);
        setBlastproof(rt, 12);
        const loc = { ...ce.location };
        try {
            ce.applyDamage(1, { cause: EntityDamageCause.entityAttack, damagingEntity: rt.e });
        }
        catch {
            /* ignore */
        }
        const dim = rt.e.dimension;
        const self = rt.e;
        system.runTimeout(() => {
            // make sure it went off
            if (!alive(ce))
                return;
            try {
                dim.createExplosion(loc, 6, { source: self, breaksBlocks: false });
                ce.remove();
            }
            catch {
                /* ignore */
            }
        }, 1);
        rt.crystal = undefined;
        rt.crystalAt = t;
        return true;
    }
    if (t - rt.crystalAt < CFG.CRYSTAL_COOLDOWN || crystalsLeft(rt) <= 0)
        return false;
    let d;
    try {
        d = dist(rt.e.location, target.location);
    }
    catch {
        return false;
    }
    if (d < CFG.CRYSTAL_MIN || d > CFG.CRYSTAL_MAX + 1)
        return false;
    if (!lineOfSight(rt, target))
        return false;
    const pick = pickBase(rt, target);
    if (!pick)
        return false;
    const dim = rt.e.dimension;
    const b = pick.base;
    if (pick.place) {
        try {
            dim.getBlock(b)?.setType(OBSIDIAN);
        }
        catch {
            return false;
        }
        invTake(rt.s, OBSIDIAN, 1);
        sound(dim, "use.stone", { x: b.x + 0.5, y: b.y + 0.5, z: b.z + 0.5 }, 0.8, 1);
    }
    let ce;
    try {
        ce = dim.spawnEntity("minecraft:ender_crystal", { x: b.x + 0.5, y: b.y + 1, z: b.z + 0.5 });
    }
    catch {
        return false;
    }
    invTake(rt.s, CRYSTAL, 1);
    face(rt.e, ce.location);
    swing(rt);
    rt.crystal = { id: ce.id, at: t };
    rt.crystalAt = t;
    dlog(`${rt.s.name} placed an end crystal`);
    return true;
}
