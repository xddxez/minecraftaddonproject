import { holdStill, jump, mineTick, setAI, setBlocking, swing } from "./actions.js";
import { HARD, LAVA_SET, SOLID, classify } from "./blocks.js";
import { CFG } from "./config.js";
import { crystalTick, crystalsLeft } from "./crystal.js";
import { grounded, lineOfSight, pillarOnce, scriptedHit } from "./fight.js";
import { weaponItem } from "./items.js";
import { goalNear } from "./pathfind.js";
import { buildingCount } from "./session.js";
import { alive, blockIdAt, center, dist, distH, face, now, sound } from "./util.js";
/** Rough body centre height of the mobs it fights. */
const CENTER = {
    "minecraft:blaze": 0.9,
    "minecraft:enderman": 1.45,
    "minecraft:piglin": 0.95,
    "minecraft:wither_skeleton": 1.2,
    "minecraft:wither": 1.75,
    "minecraft:warden": 1.45,
    "minecraft:elder_guardian": 1.0,
    "minecraft:guardian": 0.45,
    "minecraft:iron_golem": 1.35,
    "minecraft:ender_dragon": 2.0,
    "minecraft:ghast": 2.0,
    "minecraft:player": 0.9,
};
export function centerOf(e) {
    const l = e.location;
    return { x: l.x, y: l.y + (CENTER[e.typeId] ?? 0.9), z: l.z };
}
/** Big mobs can be hit from further away. */
function reachFor(e) {
    switch (e.typeId) {
        case "minecraft:ender_dragon":
            return 7;
        case "minecraft:wither":
        case "minecraft:warden":
        case "minecraft:elder_guardian":
        case "minecraft:iron_golem":
        case "minecraft:ghast":
            return 4.6;
        default:
            return CFG.SCRIPT_REACH + 0.4;
    }
}
/** Is this mob one it gave up on for now? */
export function ignoredMob(rt, id) {
    const m = rt.runner?.ignoreMobs;
    const until = m?.get(id);
    if (until === undefined)
        return false;
    if (now() < until)
        return true;
    m.delete(id);
    return false;
}
function giveUpOn(rt, id) {
    const R = rt.runner;
    if (!R)
        return;
    R.ignoreMobs = R.ignoreMobs ?? new Map();
    if (R.ignoreMobs.size > 32)
        R.ignoreMobs.clear();
    R.ignoreMobs.set(id, now() + 600);
}
/** A wall between it and the mob: break the block in the way (like a player would). */
function digToward(rt, tc) {
    const e = rt.e;
    const dim = e.dimension;
    const eye = e.getHeadLocation();
    const d = dist(eye, tc);
    const n = Math.ceil(d / 0.3);
    for (let i = 1; i < n; i++) {
        const k = i / n;
        const p = { x: Math.floor(eye.x + (tc.x - eye.x) * k), y: Math.floor(eye.y + (tc.y - eye.y) * k), z: Math.floor(eye.z + (tc.z - eye.z) * k) };
        const c = classify(blockIdAt(dim, p));
        if (c === HARD)
            return false;
        if (c !== SOLID)
            continue;
        if (dist(eye, center(p)) > 4.5)
            return false;
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]]) {
            if (LAVA_SET.has(blockIdAt(dim, { x: p.x + dx, y: p.y + dy, z: p.z + dz })))
                return false;
        }
        return mineTick(rt, p) !== "fail";
    }
    return false;
}
/** Draw the bow and loose an arrow at the target (aimed a bit high for the drop). */
export function shootArrow(rt, target) {
    const e = rt.e;
    let tc;
    try {
        tc = "typeId" in target ? centerOf(target) : target;
    }
    catch {
        return false;
    }
    const eye = e.getHeadLocation();
    const dx = tc.x - eye.x;
    const dy = tc.y - eye.y;
    const dz = tc.z - eye.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    const speed = 3;
    const flight = d / speed;
    const drop = 0.5 * 0.05 * flight * flight;
    const vx = dx;
    const vy = dy + drop;
    const vz = dz;
    const len = Math.hypot(vx, vy, vz) || 1;
    const vel = { x: (vx / len) * speed, y: (vy / len) * speed, z: (vz / len) * speed };
    face(e, tc);
    rt.hand = "minecraft:bow";
    rt.handHold = { item: "minecraft:bow", until: now() + 10 };
    let arrow;
    try {
        arrow = e.dimension.spawnEntity("minecraft:arrow", {
            x: eye.x + (vx / len) * 1.2,
            y: eye.y + (vy / len) * 1.2,
            z: eye.z + (vz / len) * 1.2,
        });
    }
    catch {
        return false;
    }
    try {
        const proj = arrow.getComponent("minecraft:projectile");
        if (proj) {
            proj.owner = e;
            proj.shoot(vel);
        }
        else {
            arrow.applyImpulse(vel);
        }
    }
    catch {
        try {
            arrow.applyImpulse(vel);
        }
        catch {
            /* ignore */
        }
    }
    sound(e.dimension, "random.bow", eye, 0.8, 1);
    swing(rt);
    return true;
}
/**
 * Fight a mob: walk up and hit it (jump-crits against big ones), pillar up to flying ones,
 * shoot the bow when they're out of reach, and use end crystals if it has any.
 */
export function fightMob(rt, target, opts = {}) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const R = rt.runner;
    if (!alive(target)) {
        if (R)
            R.fight = undefined;
        return "dead";
    }
    const t = now();
    let F = R?.fight;
    if (!F || F.id !== target.id) {
        F = { id: target.id, since: t, lastHit: t, lastShot: 0, jumpAt: 0, pillar: { jumpT: 0, fromY: 0 }, placed: [] };
        if (R)
            R.fight = F;
        rt.mover.reset();
    }
    const e = rt.e;
    const g = rt.s.gear;
    rt.hand = weaponItem(g) || undefined;
    let tc;
    let eye;
    try {
        tc = centerOf(target);
        eye = e.getHeadLocation();
    }
    catch {
        return "lost";
    }
    const d = dist(eye, tc);
    const reach = reachFor(target);
    const see = lineOfSight(rt, target);
    // end crystals (on the ground-bound ones)
    if (!opts.flying && crystalsLeft(rt) > 0 && see && crystalTick(rt, target))
        return "fighting";
    if (d <= reach && see) {
        holdStill(rt);
        face(e, tc);
        if (t - rt.lastAttack < CFG.ATTACK_COOLDOWN)
            return "fighting";
        let falling = false;
        try {
            falling = e.getVelocity().y < -0.04;
        }
        catch {
            falling = false;
        }
        if (opts.crit) {
            // jump first: a hit on the way down is a critical hit (+50%), like a player does it
            if (grounded(e) && t - F.jumpAt > 12) {
                jump(e, 0.42);
                F.jumpAt = t;
                return "fighting";
            }
            if (!falling && t - F.jumpAt < 12)
                return "fighting";
        }
        const crit = !!opts.crit && falling;
        if (scriptedHit(rt, target, reach + 0.5, crit ? 1.5 : 1)) {
            F.lastHit = t;
            if (crit) {
                try {
                    e.dimension.spawnParticle("minecraft:critical_hit_emitter", tc);
                }
                catch {
                    /* ignore */
                }
            }
        }
        return "fighting";
    }
    // bow: flying mobs, or anything it can't get to
    if (g.bow && see && d <= 36 && (opts.flying || t - F.lastHit > 60) && t - F.lastShot >= 30) {
        holdStill(rt);
        if (shootArrow(rt, target)) {
            F.lastShot = t;
            return "fighting";
        }
    }
    const tl = target.location;
    const above = tl.y - e.location.y;
    const pillarMax = opts.pillarMax ?? 0;
    if (opts.flying && above > 3 && distH(e.location, tl) <= 5 && F.placed.length < pillarMax && buildingCount(rt.s) > 0 &&
        (F.pillar.jumpT > 0 || grounded(e))) {
        face(e, tc);
        pillarOnce(rt, F.pillar, F.placed);
        return "fighting";
    }
    const goalR = opts.flying ? 2.5 : 1.8;
    rt.mover.go(rt, goalNear(tl, goalR, opts.flying ? -12 : -2, opts.flying ? 2 : 2), `mob:${target.id}:${Math.floor(tl.x / 3)},${Math.floor(tl.y / 3)},${Math.floor(tl.z / 3)}`, { speed: CFG.RUN_SPEED });
    const st = rt.mover.tick(rt);
    if (st !== "moving")
        face(e, tc);
    // right there but something's in the way (a wall, a floor): dig through to it
    if (!see && st !== "moving" && st !== "planning" && d <= 8 && digToward(rt, tc))
        return "fighting";
    if (t - F.lastHit > (opts.lostAfter ?? 900)) {
        if (R)
            R.fight = undefined;
        giveUpOn(rt, target.id);
        return "lost";
    }
    return "fighting";
}
