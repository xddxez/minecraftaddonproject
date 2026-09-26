import { holdStill, inWater, mineTick, placeBlock, swing } from "./actions.js";
import { AIR, HARD, HAZARD, LAVA_SET, PASS, SOLID, WATER, classify } from "./blocks.js";
import { CFG } from "./config.js";
import { toolItem, weaponItem } from "./items.js";
import { blockIdAt, center, dlog, face, now, sound } from "./util.js";
function setMlgProp(e, on) {
    try {
        e.setProperty("hunter:mlg", on);
    }
    catch {
        /* ignore */
    }
}
/** First solid block under a column (y of that block), or undefined. Returns "water" if it hits water first. */
function groundBelow(rt, x, fromY) {
    const dim = rt.e.dimension;
    const l = rt.e.location;
    const z = Math.floor(l.z);
    for (let y = fromY, n = 0; n < 80; y--, n++) {
        const id = blockIdAt(dim, { x, y, z });
        if (id === "")
            return undefined;
        const c = classify(id);
        if (c === WATER)
            return { y, water: true };
        if (c === SOLID || c === HARD || c === HAZARD)
            return { y, water: false };
    }
    return undefined;
}
function groundAt(rt, x, z, fromY) {
    const dim = rt.e.dimension;
    for (let y = fromY, n = 0; n < 80; y--, n++) {
        const c = classify(blockIdAt(dim, { x, y, z }));
        if (c === WATER)
            return undefined;
        if (c === SOLID || c === HARD || c === HAZARD)
            return y;
    }
    return undefined;
}
function scoop(rt) {
    const m = rt.mlg;
    const e = rt.e;
    if (m.cell) {
        try {
            const b = e.dimension.getBlock(m.cell);
            if (b && (b.typeId === "minecraft:water" || b.typeId === "minecraft:flowing_water")) {
                face(e, center(m.cell));
                swing(rt);
                b.setType("minecraft:air");
                rt.s.gear.bucket = 2;
                sound(e.dimension, "bucket.fill_water", center(m.cell), 1, 1);
                rt.handHold = { item: "minecraft:water_bucket", until: now() + 15 };
            }
        }
        catch {
            /* ignore */
        }
    }
    m.active = false;
    m.cell = undefined;
    setMlgProp(e, false);
}
/**
 * Water bucket clutch. Falling more than 5 blocks with a water bucket: place water at the
 * landing spot while still at least 3 blocks above it, land in it, then scoop it straight back up.
 * Returns true while the clutch is in progress (nothing else should move the hunter).
 */
export function mlgTick(rt) {
    const e = rt.e;
    const t = now();
    let v;
    try {
        v = e.getVelocity();
    }
    catch {
        return false;
    }
    const pos = e.location;
    const onGround = e.isOnGround;
    const wet = inWater(e);
    if (onGround || wet)
        rt.airMaxY = pos.y;
    else
        rt.airMaxY = Math.max(rt.airMaxY, pos.y);
    const m = rt.mlg;
    if (m.active) {
        rt.hand = "minecraft:bucket";
        if (onGround || wet) {
            m.landed++;
            if (m.landed >= 5)
                scoop(rt);
        }
        else if (t - m.placedAt > 80) {
            scoop(rt);
        }
        return m.active;
    }
    if (onGround || wet || v.y > -0.3)
        return false;
    if (rt.s.gear.bucket !== 2)
        return false;
    if (e.dimension.id === "minecraft:nether")
        return false; // water evaporates there
    const px = Math.floor(pos.x);
    const g = groundBelow(rt, px, Math.floor(pos.y) - 1);
    if (!g || g.water)
        return false;
    const land = g.y + 1;
    const fall = rt.airMaxY - land;
    const gap = pos.y - land;
    if (fall <= CFG.MLG_MIN_FALL)
        return false;
    // place while the landing spot is still >= 3 blocks below (earlier if falling fast)
    const trigger = Math.max(5, -v.y * 2 + CFG.MLG_MIN_GAP);
    if (gap > trigger || gap < 1)
        return false;
    // where will it actually land?
    const ticks = gap / Math.max(0.2, -v.y);
    let cell = { x: px, y: land, z: Math.floor(pos.z) };
    const lx = Math.floor(pos.x + v.x * ticks);
    const lz = Math.floor(pos.z + v.z * ticks);
    if (lx !== cell.x || lz !== cell.z) {
        const gy = groundAt(rt, lx, lz, Math.floor(pos.y) - 1);
        if (gy !== undefined)
            cell = { x: lx, y: gy + 1, z: lz };
    }
    const dim = e.dimension;
    const here = classify(blockIdAt(dim, cell));
    if (here !== AIR && here !== PASS)
        return false;
    try {
        const b = dim.getBlock(cell);
        if (!b)
            return false;
        face(e, center(cell));
        swing(rt);
        b.setType("minecraft:water");
    }
    catch {
        return false;
    }
    rt.s.gear.bucket = 1;
    setMlgProp(e, true); // safety net: no fall damage while the clutch is active
    sound(dim, "bucket.empty_water", center(cell), 1, 1);
    rt.mlg = { active: true, cell, placedAt: t, landed: 0 };
    rt.hand = "minecraft:bucket";
    dlog(`${rt.s.name} water-bucket clutch!`);
    return true;
}
/** Trapped in a boat or minecart? Smash it (it breaks like a player broke it). */
export function vehicleTick(rt) {
    let veh;
    try {
        veh = rt.e.getComponent("minecraft:riding")?.entityRidingOn;
    }
    catch {
        veh = undefined;
    }
    if (!veh) {
        rt.ridingTicks = 0;
        return false;
    }
    rt.ridingTicks++;
    const g = rt.s.gear;
    rt.hand = g.axe ? toolItem("axe", g.axe) : weaponItem(g);
    const vl = veh.location;
    face(rt.e, { x: vl.x, y: vl.y + 0.3, z: vl.z });
    if (rt.ridingTicks % 5 === 1) {
        swing(rt);
        sound(rt.e.dimension, "hit.wood", vl, 0.8, 1);
    }
    if (rt.ridingTicks >= 12) {
        sound(rt.e.dimension, "random.break", vl, 1, 1);
        try {
            veh.kill();
        }
        catch {
            try {
                veh.remove();
            }
            catch {
                /* ignore */
            }
        }
        rt.ridingTicks = 0;
        dlog(`${rt.s.name} smashed the ${veh.typeId.replace("minecraft:", "")}`);
    }
    return true;
}
/** Stuck inside a block (gravel fell on it, etc.)? Dig out. */
export function unstick(rt) {
    const e = rt.e;
    const l = e.location;
    for (const dy of [1.5, 0.5]) {
        const c = { x: Math.floor(l.x), y: Math.floor(l.y + dy), z: Math.floor(l.z) };
        if (classify(blockIdAt(e.dimension, c)) === SOLID) {
            rt.stuckTicks++;
            if (rt.stuckTicks < 6)
                return false;
            holdStill(rt);
            mineTick(rt, c);
            return true;
        }
    }
    rt.stuckTicks = 0;
    return false;
}
function inLava(e) {
    const l = e.location;
    for (const dy of [0.1, 0.9]) {
        if (LAVA_SET.has(blockIdAt(e.dimension, { x: Math.floor(l.x), y: Math.floor(l.y + dy), z: Math.floor(l.z) })))
            return true;
    }
    return false;
}
/** Fell into lava anyway? Get out: head for the nearest safe ground, or build a block to stand on. */
export function lavaEscape(rt) {
    const e = rt.e;
    if (!inLava(e))
        return false;
    const dim = e.dimension;
    const l = e.location;
    const f = { x: Math.floor(l.x), y: Math.floor(l.y), z: Math.floor(l.z) };
    let best;
    let bestD = 99;
    for (let dx = -5; dx <= 5; dx++) {
        for (let dz = -5; dz <= 5; dz++) {
            for (let dy = -1; dy <= 2; dy++) {
                const c = { x: f.x + dx, y: f.y + dy, z: f.z + dz };
                const feet = classify(blockIdAt(dim, c));
                if (feet !== AIR && feet !== PASS)
                    continue;
                if (classify(blockIdAt(dim, { x: c.x, y: c.y + 1, z: c.z })) === SOLID)
                    continue;
                const floorId = blockIdAt(dim, { x: c.x, y: c.y - 1, z: c.z });
                const fc = classify(floorId);
                if (fc !== SOLID && fc !== HARD)
                    continue;
                const d = Math.hypot(dx, dz) + Math.abs(dy) * 0.5;
                if (d < bestD) {
                    bestD = d;
                    best = c;
                }
            }
        }
    }
    if (best) {
        const dx = best.x + 0.5 - l.x;
        const dz = best.z + 0.5 - l.z;
        const len = Math.hypot(dx, dz) || 1;
        try {
            const v = e.getVelocity();
            e.applyImpulse({ x: (dx / len) * 0.25 - v.x, y: Math.max(v.y, 0.2) - v.y, z: (dz / len) * 0.25 - v.z });
            e.setRotation({ x: 0, y: (Math.atan2(-dx, dz) * 180) / Math.PI });
        }
        catch {
            /* ignore */
        }
    }
    else {
        // nowhere to go: turn the lava under and around it into blocks and climb out
        const below = { x: f.x, y: f.y - 1, z: f.z };
        if (LAVA_SET.has(blockIdAt(dim, below)))
            placeBlock(rt, below);
        try {
            e.teleport({ x: f.x + 0.5, y: f.y + 1.05, z: f.z + 0.5 });
        }
        catch {
            /* ignore */
        }
        placeBlock(rt, f);
    }
    return true;
}
