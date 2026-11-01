import { EntityDamageCause } from "@minecraft/server";
import { holdStill, inWater, jump, mineTick, placeBlock, setAI, setBlocking, setVelH, swing, waterPush, } from "./actions.js";
import { HARD, HAZARD, LAVA_SET, SOLID, WATER, classify, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { hasWeapon, heldDamage, toolItem, weaponItem } from "./items.js";
import { crystalTick, crystalsLeft } from "./crystal.js";
import { goalNear } from "./pathfind.js";
import { buildingCount, peekBuildingBlock } from "./session.js";
import { blockIdAt, clamp, dist, distH, dlog, face, feetCell, now, sameCell, sound } from "./util.js";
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
    "minecraft:ravager": 1.1,
    "minecraft:spider": 0.45,
    "minecraft:cave_spider": 0.25,
    "minecraft:silverfish": 0.15,
    "minecraft:endermite": 0.15,
    "minecraft:slime": 0.5,
    "minecraft:magma_cube": 0.5,
    "minecraft:player": 0.9,
    "hunter:hunter": 0.9,
    "hunter:speedrunner": 0.9,
};
export function bodyCenter(e) {
    const l = e.location;
    return { x: l.x, y: l.y + (CENTER[e.typeId] ?? 0.95), z: l.z };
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
/** Bonus damage from a strength effect (+3 per level, like vanilla). */
function strengthBonus(e) {
    try {
        const ef = e.getEffect("minecraft:strength");
        return ef ? 3 * (ef.amplifier + 1) : 0;
    }
    catch {
        return 0;
    }
}
/** A swing the script controls itself (used on pillars and when the built-in attack can't connect). */
export function scriptedHit(rt, target, reach, mult = 1) {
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
    const dmg = heldDamage(rt.eq.main ?? weaponItem(rt.s.gear)) * mult + strengthBonus(rt.e);
    const ok = dealDamage(rt, target, dmg);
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
/** Mobs that shrug off hits from other mobs (the Wither ignores undead, the dragon only really takes player hits). */
const BOSSES = new Set(["minecraft:ender_dragon", "minecraft:wither", "minecraft:elder_guardian", "minecraft:warden"]);
function healthOf(e) {
    try {
        return e.getComponent("minecraft:health");
    }
    catch {
        return undefined;
    }
}
/**
 * Hurt a mob like a player's hit would. If the game won't count a mob's hit on a boss (no damage
 * taken), the damage goes straight onto its health instead — so a dragon or Wither fight always
 * makes progress. Players are never forced: a raised shield or creative mode still stops it.
 */
export function dealDamage(rt, target, dmg, cause = EntityDamageCause.entityAttack) {
    const h = healthOf(target);
    const before = h?.currentValue;
    let ok = false;
    try {
        ok = target.applyDamage(dmg, { cause, damagingEntity: rt.e });
    }
    catch {
        ok = false;
    }
    let isPlayer = false;
    try {
        isPlayer = target.typeId === "minecraft:player";
    }
    catch {
        return ok;
    }
    if (isPlayer || !h || before === undefined)
        return ok;
    let after = before;
    try {
        after = h.currentValue;
    }
    catch {
        return ok;
    }
    if (ok && after < before)
        return true;
    if (!BOSSES.has(target.typeId))
        return ok; // (armor / resistance soaked it up, or it's still flashing from the last hit: normal)
    // a boss that didn't count the hit: once more without a source (sensors that filter on the attacker skip it)...
    try {
        if (target.applyDamage(dmg, { cause: EntityDamageCause.override })) {
            if (h.currentValue < before)
                return true;
        }
    }
    catch {
        /* ignore */
    }
    // ...and failing that, straight off its health
    try {
        const left = h.currentValue - dmg;
        if (left <= 0)
            target.kill();
        else
            h.setCurrentValue(left);
        return true;
    }
    catch {
        return ok;
    }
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
    // end crystal PvP when it has crystals
    if (crystalsLeft(rt) > 0 && crystalTick(rt, p))
        return;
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
function lavaNext(e, c) {
    const dim = e.dimension;
    for (const [dx, dy, dz] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
        if (LAVA_SET.has(blockIdAt(dim, { x: c.x + dx, y: c.y + dy, z: c.z + dz })))
            return true;
    }
    return false;
}
/** Safe ground within a 3 block drop below a cell (no lava, no void). */
function landingOk(e, x, y, z) {
    const dim = e.dimension;
    for (let d = 0; d <= 3; d++) {
        const c = classify(blockIdAt(dim, { x, y: y - 1 - d, z }));
        if (c === SOLID || c === HARD)
            return true;
        if (c === WATER)
            return true;
        if (c === HAZARD)
            return false;
    }
    return false;
}
/**
 * Last resort when normal pathing keeps failing close to the player (sealed rooms, odd builds):
 * tunnel straight at them, one block at a time. Returns false if it can't (bedrock, lava...).
 */
function breachTick(rt, p) {
    const e = rt.e;
    const dim = e.dimension;
    const pos = e.location;
    const pl = p.location;
    const f = feetCell(pos);
    const pf = feetCell(pl);
    const dx = pl.x - pos.x;
    const dz = pl.z - pos.z;
    const dyc = pf.y - f.y;
    if (Math.hypot(dx, dz) < 0.9) {
        if (dyc < 0) {
            // right below: dig down
            const c = { x: f.x, y: f.y - 1, z: f.z };
            const cl = classify(blockIdAt(dim, c));
            if (cl !== SOLID || lavaNext(e, c) || !landingOk(e, f.x, f.y - 1, f.z))
                return false;
            return mineTick(rt, c) !== "fail";
        }
        return false; // right above: the normal search handles pillaring
    }
    let sx = 0;
    let sz = 0;
    if (Math.abs(dx) >= Math.abs(dz))
        sx = Math.sign(dx);
    else
        sz = Math.sign(dz);
    const nx = f.x + sx;
    const nz = f.z + sz;
    let cells;
    if (dyc > 0)
        cells = [{ x: f.x, y: f.y + 2, z: f.z }, { x: nx, y: f.y + 1, z: nz }, { x: nx, y: f.y + 2, z: nz }];
    else if (dyc < 0)
        cells = [{ x: nx, y: f.y + 1, z: nz }, { x: nx, y: f.y, z: nz }, { x: nx, y: f.y - 1, z: nz }];
    else
        cells = [{ x: nx, y: f.y, z: nz }, { x: nx, y: f.y + 1, z: nz }];
    const aheadC = classify(blockIdAt(dim, { x: nx, y: f.y, z: nz }));
    const up = dyc > 0 && standable(aheadC);
    if (aheadC === HAZARD)
        return false; // lava, fire, berry bushes...
    if (!up && !landingOk(e, nx, dyc < 0 ? f.y - 1 : f.y, nz))
        return false; // would drop into lava / a deep hole
    for (const c of cells) {
        const cl = classify(blockIdAt(dim, c));
        if (cl === HAZARD || cl === HARD)
            return false;
        if (cl === SOLID) {
            if (lavaNext(e, c))
                return false;
            return mineTick(rt, c) !== "fail";
        }
    }
    // the way is open: step through
    const tx = nx + 0.5 - pos.x;
    const tz = nz + 0.5 - pos.z;
    const len = Math.hypot(tx, tz) || 1;
    setVelH(e, (tx / len) * CFG.RUN_SPEED, (tz / len) * CFG.RUN_SPEED);
    if (up && e.isOnGround)
        jump(e);
    try {
        face(e, p.getHeadLocation());
    }
    catch {
        /* ignore */
    }
    return true;
}
export function chaseMode(rt, p) {
    setAI(rt, "scripted");
    const e = rt.e;
    const t = now();
    const pos = e.location;
    const pl = p.location;
    const d = dist(pos, pl);
    const dh = distH(pos, pl);
    updateShield(rt, p, d <= 6);
    // Watchdog: can't see them, not getting closer and not digging for 3 seconds counts as a failed
    // attempt. (In plain sight it's just a race — nothing to break through.)
    const see = lineOfSight(rt, p);
    if (t - rt.chaseWatch.t >= 60) {
        if (d < rt.chaseWatch.d - 1.5 || t - rt.lastDigAt < 30 || see)
            rt.chaseFails = Math.max(0, rt.chaseFails - 2);
        else
            rt.chaseFails++;
        rt.chaseWatch = { t, d };
    }
    if (rt.chaseFails >= 3 && d <= CFG.BREACH_RANGE && !see && t >= rt.breachUntil) {
        rt.breachUntil = t + 120;
        rt.chaseFails = 2;
        rt.mover.reset();
        dlog(`${rt.s.name} can't find a way in — tunnelling straight at ${p.name}`);
    }
    if (t < rt.breachUntil) {
        if (d <= CFG.BREACH_RANGE && !see && breachTick(rt, p))
            return;
        rt.breachUntil = 0;
    }
    // they're up above it (a pillar, a tree, a ledge): pillar straight up to their level and fight there
    if (climbTo(rt, p, pl, dh, see, d))
        return;
    // after a failed try, plan greedily: the quickest line — straight through walls rather than around them
    const weight = rt.chaseFails >= 1 ? CFG.ASTAR_GREEDY : undefined;
    const f0 = rt.mover.fails;
    if (dh > 40) {
        // far away: head their way in chunks
        const k = 24 / dh;
        const wp = { x: pos.x + (pl.x - pos.x) * k, y: pos.y + clamp(pl.y - pos.y, -8, 8), z: pos.z + (pl.z - pos.z) * k };
        rt.mover.go(rt, goalNear(wp, 3, -24, 6), `wp:${Math.round(wp.x / 4)},${Math.round(wp.z / 4)}`, { speed: CFG.RUN_SPEED, weight });
    }
    else {
        const pf = feetCell(pl);
        rt.mover.go(rt, goalNear({ x: pl.x, y: pf.y, z: pl.z }, 1.6, -1, 1), `p:${pf.x >> 1},${pf.y},${pf.z >> 1}`, {
            speed: CFG.RUN_SPEED,
            weight,
        });
    }
    const st = rt.mover.tick(rt);
    if (crystalsLeft(rt) > 0 && see && d <= CFG.CRYSTAL_MAX + 1 && crystalTick(rt, p))
        return;
    if (rt.mover.fails > f0)
        rt.chaseFails++;
    if (st === "arrived")
        rt.chaseFails = 0;
    if (st === "arrived" || st === "failed" || st === "planning") {
        try {
            face(e, p.getHeadLocation());
        }
        catch {
            /* ignore */
        }
    }
    if (d <= CFG.SCRIPT_REACH && see)
        scriptedHit(rt, p, CFG.SCRIPT_REACH);
}
/**
 * Target standing 2+ blocks higher and (nearly) straight above: build up underneath itself until it's
 * on the same level, swinging whenever they're in reach. Returns true while it's doing that.
 */
function climbTo(rt, p, pl, dh, see, d) {
    const e = rt.e;
    const f = feetCell(e.location);
    const above = Math.floor(pl.y + 0.5) - f.y;
    const C = rt.climb;
    const busy = !!C && C.pillar.jumpT > 0; // mid-jump: always finish placing that block
    if (!busy && (above < 2 || dh > 2.6 || buildingCount(rt.s) <= 0 || (C && C.placed.length >= CFG.TOWER_MAX_PILLAR * 2))) {
        if (C && above < 2)
            rt.climb = undefined;
        return false;
    }
    if (!rt.climb)
        rt.climb = { pillar: { jumpT: 0, fromY: 0 }, placed: [] };
    try {
        face(e, p.getHeadLocation());
    }
    catch {
        /* ignore */
    }
    if (d <= CFG.SCRIPT_REACH + 0.4 && see)
        scriptedHit(rt, p, CFG.SCRIPT_REACH + 0.4);
    const r = pillarOnce(rt, rt.climb.pillar, rt.climb.placed);
    if (r === "fail") {
        rt.climb = undefined;
        return false;
    }
    return true;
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
    const r = mineTick(rt, below);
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
