import { EntityDamageCause, world } from "@minecraft/server";
import { holdStill, swing } from "./actions.js";
import { grant } from "./adv.js";
import { inv, invTake } from "./session.js";
import { travelTo } from "./travel.js";
import { alive, dist, dlog, face, now, sound } from "./util.js";
/**
 * One wolf per Player: it tames a wild wolf with bones (a third of the bones work, like vanilla),
 * and from then on the wolf follows it around and jumps on whatever it's fighting.
 */
export const PET_TAG = "hunter_pet";
const BONE = "minecraft:bone";
export function myWolf(s) {
    const id = s.life?.wolf;
    if (!id)
        return undefined;
    const w = world.getEntity(id);
    return alive(w) ? w : undefined;
}
/** A wild wolf close by (not someone's pet). */
function wildWolf(rt) {
    try {
        let best;
        let bd = 40;
        for (const w of rt.e.dimension.getEntities({ type: "minecraft:wolf", location: rt.e.location, maxDistance: 40 })) {
            if (w.hasTag(PET_TAG))
                continue;
            try {
                if (w.getComponent("minecraft:is_tamed"))
                    continue;
            }
            catch {
                /* ignore */
            }
            const d = dist(w.location, rt.e.location);
            if (d < bd) {
                bd = d;
                best = w;
            }
        }
        return best;
    }
    catch {
        return undefined;
    }
}
/** Taming: go over with bones and feed it. Returns true while it's busy with that. */
export function tameTask(rt) {
    const s = rt.s;
    const L = s.life;
    if (!L || myWolf(s) || inv(s, BONE) < 1)
        return false;
    const t = now();
    if (t - (L.lastWolfLook ?? -9999) < 200 && !L.wolfTarget)
        return false;
    L.lastWolfLook = t;
    const w = L.wolfTarget ? world.getEntity(L.wolfTarget) : wildWolf(rt);
    if (!alive(w)) {
        L.wolfTarget = undefined;
        return false;
    }
    L.wolfTarget = w.id;
    L.lastWolfLook = t;
    if (rt.runner)
        rt.runner.task = "taming a wolf";
    if (dist(rt.e.location, w.location) > 2.8) {
        if (travelTo(rt, w.location, `wolf:${w.id}`, { r: 2.2, dy: 3 }) === "failed")
            L.wolfTarget = undefined;
        return true;
    }
    holdStill(rt);
    face(rt.e, w.getHeadLocation());
    rt.handHold = { item: BONE, until: t + 10 };
    if (t % 15 !== 0)
        return true;
    swing(rt);
    invTake(s, BONE, 1);
    sound(rt.e.dimension, "mob.wolf.bark", w.location, 0.6, 1.2);
    if (Math.random() < 0.34) {
        adopt(rt, w);
        return false;
    }
    try {
        rt.e.dimension.spawnParticle("minecraft:basic_smoke_particle", w.getHeadLocation());
    }
    catch {
        /* ignore */
    }
    return true;
}
function adopt(rt, w) {
    const s = rt.s;
    try {
        w.addTag(PET_TAG);
        w.setDynamicProperty("hunter:owner", s.id);
        w.nameTag = `${s.name}'s Wolf`;
        rt.e.dimension.spawnParticle("minecraft:heart_particle", w.getHeadLocation());
    }
    catch {
        /* ignore */
    }
    s.life.wolf = w.id;
    s.life.wolfTarget = undefined;
    grant(s, "wolf");
    dlog(`${s.name} tamed a wolf`);
}
/** Every few ticks: the wolf keeps up with its owner and helps with whatever it's fighting. */
export function petTick(rt) {
    const t = now();
    if (t % 4 !== 0)
        return;
    const w = myWolf(rt.s);
    if (!w)
        return;
    const e = rt.e;
    try {
        if (w.dimension.id !== e.dimension.id) {
            w.teleport(e.location, { dimension: e.dimension });
            return;
        }
        // something to bite: whatever its owner is fighting
        const foeId = rt.mob?.id ?? rt.runner?.engage?.id;
        const foe = foeId ? world.getEntity(foeId) : undefined;
        const goal = alive(foe) && dist(foe.location, e.location) < 16 ? foe : undefined;
        const to = goal ? goal.location : e.location;
        const d = dist(w.location, to);
        if (!goal && d > 24) {
            // (like a real pet: it catches up by teleporting to its owner)
            w.teleport({ x: e.location.x + 1, y: e.location.y, z: e.location.z + 1 });
            return;
        }
        if (d > (goal ? 1.6 : 4)) {
            const dx = to.x - w.location.x;
            const dz = to.z - w.location.z;
            const len = Math.hypot(dx, dz) || 1;
            const v = w.getVelocity();
            const sp = goal ? 0.32 : 0.26;
            w.applyImpulse({ x: (dx / len) * sp - v.x, y: 0, z: (dz / len) * sp - v.z });
        }
        if (goal && d <= 2 && t - (rt.lastWolfBite ?? 0) >= 20) {
            rt.lastWolfBite = t;
            goal.applyDamage(4, { cause: EntityDamageCause.entityAttack, damagingEntity: w });
            sound(e.dimension, "mob.wolf.growl", w.location, 0.7, 1);
        }
    }
    catch {
        /* ignore */
    }
}
