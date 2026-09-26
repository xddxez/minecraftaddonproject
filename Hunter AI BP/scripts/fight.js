import { EntityDamageCause } from "@minecraft/server";
import { holdStill, inWater, jump, mineTick, placeBlock, setAI, setBlocking, setVelH, swing, waterPush, } from "./actions.js";
import { HARD, HAZARD, SOLID, classify } from "./blocks.js";
import { CFG } from "./config.js";
import { hasWeapon, toolItem, weaponBonus, weaponItem } from "./items.js";
import { goalNear } from "./pathfind.js";
import { buildingCount, peekBuildingBlock } from "./session.js";
import { blockIdAt, clamp, dist, distH, face, feetCell, now, sameCell, sound } from "./util.js";
function bodyCenter(e) {
    const l = e.location;
    const h = e.typeId === "minecraft:iron_golem" ? 1.35 : e.typeId === "minecraft:player" ? 0.9 : 0.95;
    return { x: l.x, y: l.y + h, z: l.z };
}
/** Is there a clear line between the hunter's eyes and the target? */
export function lineOfSight(rt, target) {
    try {
        const a = rt.e.getHeadLocation();
        const b = bodyCenter(target);
        const d = dist(a, b);
        const n = Math.ceil(d / 0.3);
        const dim = rt.e.dimension;
        for (let i = 1; i < n; i++) {
            const k = i / n;
            const p = { x: Math.floor(a.x + (b.x - a.x) * k), y: Math.floor(a.y + (b.y - a.y) * k), z: Math.floor(a.z + (b.z - a.z) * k) };
            if (classify(blockIdAt(dim, p)) === SOLID)
                return false;
        }
        return true;
    }
    catch {
        return false;
    }
}
/** A swing the script controls itself (used on pillars and when the built-in attack can't connect). */
export function scriptedHit(rt, target, reach) {
    const t = now();
    if (t - rt.lastAttack < CFG.ATTACK_COOLDOWN)
        return false;
    let tc;
    let eye;
    try {
        tc = bodyCenter(target);
        eye = rt.e.getHeadLocation();
    }
    catch {
        return false;
    }
    if (dist(eye, tc) > reach)
        return false;
    rt.lastAttack = t;
    rt.lastSwing = t;
    face(rt.e, tc);
    swing(rt);
    const dmg = CFG.BASE_DAMAGE + weaponBonus(rt.s.gear);
    let ok = false;
    try {
        ok = target.applyDamage(dmg, { cause: EntityDamageCause.entityAttack, damagingEntity: rt.e });
    }
    catch {
        ok = false;
    }
    if (ok) {
        sound(rt.e.dimension, "game.player.attack.strong", tc, 0.8, 1);
        if (target.typeId === "minecraft:player") {
            try {
                const dx = tc.x - eye.x;
                const dz = tc.z - eye.z;
                const len = Math.hypot(dx, dz) || 1;
                target.applyKnockback(dx / len, dz / len, 0.4, 0.3);
            }
            catch {
                /* ignore */
            }
        }
    }
    return ok;
}
/** Raise the shield between swings while fighting. */
export function updateShield(rt, p, fighting) {
    const t = now();
    let want = false;
    if (rt.s.gear.shield && fighting && p && t >= rt.shieldOffUntil && t - rt.lastSwing > 8) {
        try {
            want = dist(rt.e.location, p.location) <= 6;
        }
        catch {
            want = false;
        }
    }
    setBlocking(rt, want);
}
// ---------------------------------------------------------------- close combat
export function combatMode(rt, p) {
    setAI(rt, "melee");
    const e = rt.e;
    const t = now();
    const d = dist(e.location, p.location);
    rt.hand = weaponItem(rt.s.gear);
    if (inWater(e)) {
        const dx = p.location.x - e.location.x;
        const dz = p.location.z - e.location.z;
        const len = Math.hypot(dx, dz) || 1;
        waterPush(e, (dx / len) * CFG.BOAT_SPEED, (dz / len) * CFG.BOAT_SPEED);
    }
    updateShield(rt, p, true);
    // If the built-in attack can't reach them (walls, pillars, holes), switch to digging for a bit.
    if (t - rt.meleeWatch.t >= 40) {
        const closer = d < rt.meleeWatch.d - 0.5;
        const hitting = t - rt.lastMeleeHit < 60;
        if (!closer && !hitting && d > 2.2)
            rt.noMeleeUntil = t + 100;
        rt.meleeWatch = { t, d };
    }
    if (d <= CFG.SCRIPT_REACH && t - rt.lastMeleeHit > 30 && lineOfSight(rt, p))
        scriptedHit(rt, p, CFG.SCRIPT_REACH);
}
// ---------------------------------------------------------------- chase (dig to them)
export function chaseMode(rt, p) {
    setAI(rt, "scripted");
    const e = rt.e;
    const pos = e.location;
    const pl = p.location;
    const d = dist(pos, pl);
    const dh = distH(pos, pl);
    updateShield(rt, p, d <= 6);
    if (dh > 40) {
        // far away: head their way in chunks
        const k = 24 / dh;
        const wp = { x: pos.x + (pl.x - pos.x) * k, y: pos.y + clamp(pl.y - pos.y, -8, 8), z: pos.z + (pl.z - pos.z) * k };
        rt.mover.go(rt, goalNear(wp, 3, -6, 6), `wp:${Math.round(wp.x / 4)},${Math.round(wp.z / 4)}`, { speed: CFG.RUN_SPEED, reserve: CFG.GOLEM_PILLAR });
    }
    else {
        const pf = feetCell(pl);
        rt.mover.go(rt, goalNear({ x: pl.x, y: pf.y, z: pl.z }, 1.6, -1, 1), `p:${pf.x >> 1},${pf.y},${pf.z >> 1}`, {
            speed: CFG.RUN_SPEED,
            reserve: 0, // closing in on the player: spend everything
        });
    }
    const st = rt.mover.tick(rt);
    if (st === "arrived" || st === "failed" || st === "planning") {
        try {
            face(e, p.getHeadLocation());
        }
        catch {
            /* ignore */
        }
    }
    if (d <= CFG.SCRIPT_REACH && lineOfSight(rt, p))
        scriptedHit(rt, p, CFG.SCRIPT_REACH);
}
// ---------------------------------------------------------------- pillars (golems, towering players)
/** On the ground, or resting on a block we just snapped onto. */
export function grounded(e) {
    try {
        if (e.isOnGround)
            return true;
        const l = e.location;
        if (Math.abs(e.getVelocity().y) > 0.02 || l.y - Math.floor(l.y) > 0.06)
            return false;
        return classify(blockIdAt(e.dimension, { x: Math.floor(l.x), y: Math.floor(l.y) - 1, z: Math.floor(l.z) })) >= HARD;
    }
    catch {
        return false;
    }
}
/** Jump and place a block underneath: raises the hunter by one block. */
export function pillarOnce(rt, ps, placed) {
    const e = rt.e;
    rt.hand = peekBuildingBlock(rt.s) ?? rt.hand;
    const pos = e.location;
    if (ps.jumpT === 0) {
        const f = feetCell(pos);
        for (const up of [2, 3]) {
            const c = { x: f.x, y: f.y + up, z: f.z };
            const hc = classify(blockIdAt(e.dimension, c));
            if (hc === SOLID)
                return mineTick(rt, c) === "fail" ? "fail" : "working";
            if (hc === HARD || hc === HAZARD)
                return "fail";
        }
        if (buildingCount(rt.s) <= 0)
            return "fail";
        if (!grounded(e)) {
            holdStill(rt);
            return "working";
        }
        const dx = f.x + 0.5 - pos.x;
        const dz = f.z + 0.5 - pos.z;
        if (Math.hypot(dx, dz) > 0.3) {
            ps.fromY++;
            if (ps.fromY < 10) {
                setVelH(e, dx * 0.5, dz * 0.5);
                return "working";
            }
            try {
                e.teleport({ x: f.x + 0.5, y: pos.y, z: f.z + 0.5 });
            }
            catch {
                /* ignore */
            }
        }
        holdStill(rt);
        jump(e, 0.46);
        ps.jumpT = 1;
        ps.fromY = pos.y;
        ps.cell = f;
        return "working";
    }
    ps.jumpT++;
    const cell = ps.cell;
    if (!cell) {
        ps.jumpT = 0;
        return "fail";
    }
    if (pos.y >= ps.fromY + 1.02 || ps.jumpT > 14) {
        if (ps.jumpT > 14) {
            try {
                e.teleport({ x: cell.x + 0.5, y: cell.y + 1.05, z: cell.z + 0.5 });
            }
            catch {
                /* ignore */
            }
        }
        ps.jumpT = 0;
        ps.fromY = 0;
        if (!placeBlock(rt, cell))
            return "fail";
        placed.push(cell);
        try {
            e.teleport({ x: cell.x + 0.5, y: cell.y + 1, z: cell.z + 0.5 }); // land on it right away
        }
        catch {
            /* ignore */
        }
        return "done";
    }
    return "working";
}
/** Break the pillar block under the hunter's feet (gets the block back). "done" once on natural ground. */
export function descendOnce(rt, placed) {
    const e = rt.e;
    if (!grounded(e)) {
        holdStill(rt); // still dropping onto the next block
        return "working";
    }
    const f = feetCell(e.location);
    const below = { x: f.x, y: f.y - 1, z: f.z };
    const idx = placed.findIndex((c) => sameCell(c, below));
    if (idx < 0)
        return "done";
    const r = mineTick(rt, below, true);
    if (r !== "working")
        placed.splice(idx, 1);
    return "working";
}
// ---------------------------------------------------------------- low health vs a towering player
export function towerCondition(rt, p, lastTower) {
    if (lastTower === undefined || now() - lastTower > 60)
        return false;
    const pos = rt.e.location;
    const pl = p.location;
    return pl.y - pos.y >= 1 && distH(pos, pl) <= CFG.TOWER_RANGE && dist(pos, pl) <= CFG.TOWER_RANGE + 1;
}
export function towerKeep(rt, p) {
    const T = rt.tower;
    if (!T)
        return false;
    const pos = rt.e.location;
    const pl = p.location;
    return dist(pos, pl) <= CFG.TOWER_KEEP_RANGE && pl.y > pos.y - 1.5 && now() - T.since < 600;
}
/** Pillar up to meet a towering player and fight back. */
export function towerMode(rt, p) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    if (!rt.tower)
        rt.tower = { since: now(), pillar: { jumpT: 0, fromY: 0 }, placed: [] };
    const T = rt.tower;
    const g = rt.s.gear;
    rt.hand = weaponItem(g) || toolItem("pickaxe", g.pickaxe);
    const pos = rt.e.location;
    const pl = p.location;
    // (pillarOnce below swaps to the block in hand while building)
    try {
        face(rt.e, p.getHeadLocation());
    }
    catch {
        /* ignore */
    }
    if (pos.y < pl.y - 1.2 && T.placed.length < CFG.TOWER_MAX_PILLAR && (T.pillar.jumpT > 0 || buildingCount(rt.s) > 0)) {
        const r = pillarOnce(rt, T.pillar, T.placed);
        if (r === "working")
            return;
    }
    holdStill(rt);
    scriptedHit(rt, p, CFG.SCRIPT_REACH + 0.4);
}
export function armed(rt) {
    return hasWeapon(rt.s.gear);
}
