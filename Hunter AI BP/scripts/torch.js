import { BlockVolume } from "@minecraft/server";
import { swing } from "./actions.js";
import { AIR, PASS, classify, standable } from "./blocks.js";
import { plankIds } from "./planner.js";
import { inv, invAdd, invSum, invTake, invTakeAny, logIds } from "./session.js";
import { blockIdAt, dlog, face, feetCell, now, sound } from "./util.js";
/**
 * Torches, like a player: made from coal and a stick (four at a time), put down wherever it's dark
 * — caves, mines, under a roof of rock — so there's always one within a few blocks.
 */
export const TORCH = "minecraft:torch";
const STICK = "minecraft:stick";
const COAL = "minecraft:coal";
/** Modes where it has a moment to put a torch down (not mid-fight or while hiding). */
const CALM = new Set(["gather", "run", "pickup", "chase", "home"]);
/** Keep a few torches: a coal (keeping at least one for smelting) and a stick make four. */
function craftTorches(rt) {
    const s = rt.s;
    if (inv(s, TORCH) >= 4 || inv(s, COAL) < 2)
        return false;
    if (inv(s, STICK) < 1) {
        const planks = plankIds(s);
        if (invSum(s, planks) >= 2)
            invTakeAny(s, planks, 2);
        else if (logIds(s).length > 0)
            invTakeAny(s, logIds(s), 1); // (a log → planks → sticks)
        else
            return false;
        invAdd(s, STICK, 4);
    }
    invTake(s, STICK, 1);
    invTake(s, COAL, 1);
    invAdd(s, TORCH, 4);
    try {
        rt.e.playAnimation("animation.hunter.craft");
    }
    catch {
        /* ignore */
    }
    return true;
}
/** Dark where it's standing: rock (not sky) overhead, in the Overworld. */
function isDark(rt) {
    const e = rt.e;
    const dim = e.dimension;
    if (dim.id !== "minecraft:overworld")
        return false;
    const f = feetCell(e.location);
    // deep down (caves, mines) it's dark even at the bottom of its own shaft
    if (f.y < 50)
        return true;
    try {
        const top = dim.getTopmostBlock({ x: f.x, z: f.z });
        return !!top && top.y > f.y + 3;
    }
    catch {
        return false;
    }
}
function torchNear(rt, r) {
    const dim = rt.e.dimension;
    const f = feetCell(rt.e.location);
    try {
        const vol = new BlockVolume({ x: f.x - r, y: f.y - 3, z: f.z - r }, { x: f.x + r, y: f.y + 3, z: f.z + r });
        for (const _ of dim.getBlocks(vol, { includeTypes: [TORCH] }, true).getBlockLocationIterator())
            return true;
    }
    catch {
        return true; // (can't tell: don't spam)
    }
    return false;
}
/** Every half second: dark around here and no torch close by? Put one down. */
export function torchTick(rt) {
    const t = now();
    if (t % 10 !== 0 || !CALM.has(rt.mode) || rt.seq)
        return;
    if (t - (rt.lastTorch ?? -9999) < 40)
        return;
    if (!isDark(rt))
        return;
    if (inv(rt.s, TORCH) < 1 && !craftTorches(rt))
        return;
    if (torchNear(rt, 7))
        return;
    const dim = rt.e.dimension;
    const f = feetCell(rt.e.location);
    // a free floor spot right next to it (not the cell it's walking through)
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const c = { x: f.x + dx, y: f.y, z: f.z + dz };
        if (classify(blockIdAt(dim, c)) !== AIR)
            continue;
        if (!standable(classify(blockIdAt(dim, { x: c.x, y: c.y - 1, z: c.z }))))
            continue;
        const up = classify(blockIdAt(dim, { x: c.x, y: c.y + 1, z: c.z }));
        if (up !== AIR && up !== PASS)
            continue;
        try {
            const b = dim.getBlock(c);
            if (!b)
                continue;
            b.setType(TORCH);
        }
        catch {
            continue;
        }
        invTake(rt.s, TORCH, 1);
        rt.lastTorch = t;
        rt.handHold = { item: TORCH, until: t + 8 };
        face(rt.e, { x: c.x + 0.5, y: c.y + 0.2, z: c.z + 0.5 });
        swing(rt);
        sound(dim, "dig.wood", c, 0.6, 1.2);
        dlog(`${rt.s.name} put a torch down`);
        return;
    }
}
