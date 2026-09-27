import { BlockPermutation, ItemStack } from "@minecraft/server";
import { holdStill, swing } from "./actions.js";
import { AIR, HAZARD, PASS, SOLID, WATER, classify, standable } from "./blocks.js";
import { plankIds } from "./planner.js";
import { inv, invAdd, invSum, invTake, invTakeAny, logIds, stoneCount } from "./session.js";
import { STONE_MATERIALS } from "./blocks.js";
import { travelTo } from "./travel.js";
import { blockIdAt, center, dist, dlog, face, now, sound } from "./util.js";
import { atStation, stationNear, workTick } from "./work.js";
/**
 * The Player's house: a classic villager (plains) house.
 *   7 × 7, cobblestone floor and bottom row, oak plank walls with oak log corners, glass windows on
 *   every side, an oak door, a pitched oak-stair roof with plank gables, and inside a bed, a chest,
 *   a crafting table, a furnace and a torch.
 * It gathers and crafts everything first (like a player would), then puts it up block by block.
 */
const W = 7; // x 0..6
const D = 7; // z 0..6
export const HOUSE_ITEMS = {
    cobble: "minecraft:cobblestone",
    log: "minecraft:oak_log",
    planks: "minecraft:oak_planks",
    stairs: "minecraft:oak_stairs",
    glass: "minecraft:glass",
    door: "minecraft:wooden_door",
    bed: "minecraft:bed",
    chest: "minecraft:chest",
    table: "minecraft:crafting_table",
    furnace: "minecraft:furnace",
    torch: "minecraft:torch",
};
const I = HOUSE_ITEMS;
const WINDOWS = [[1, 0], [5, 0], [6, 2], [6, 4], [0, 3], [2, 6], [4, 6]];
const DOOR = [3, 0];
/** Every block of the house in building order: [dx, dy, dz, item, block permutation states?]. */
export function blueprint() {
    const out = [];
    // floor
    for (let x = 0; x < W; x++)
        for (let z = 0; z < D; z++)
            out.push({ x, y: 0, z, item: I.cobble });
    // walls
    for (let y = 1; y <= 3; y++) {
        for (let x = 0; x < W; x++) {
            for (let z = 0; z < D; z++) {
                const edge = x === 0 || x === W - 1 || z === 0 || z === D - 1;
                if (!edge)
                    continue;
                const corner = (x === 0 || x === W - 1) && (z === 0 || z === D - 1);
                if (x === DOOR[0] && z === DOOR[1] && y <= 2)
                    continue;
                if (y === 2 && WINDOWS.some(([wx, wz]) => wx === x && wz === z)) {
                    out.push({ x, y, z, item: I.glass });
                    continue;
                }
                out.push({ x, y, z, item: corner ? I.log : y === 1 ? I.cobble : I.planks });
            }
        }
    }
    // roof: two slopes of stairs rising to a plank ridge (along x), plank gable ends
    for (let L = 0; L < 3; L++) {
        const y = 4 + L;
        for (let x = 0; x < W; x++) {
            out.push({ x, y, z: L, item: I.stairs, states: { weirdo_direction: 2, upside_down_bit: false } });
            out.push({ x, y, z: D - 1 - L, item: I.stairs, states: { weirdo_direction: 3, upside_down_bit: false } });
        }
        for (const x of [0, W - 1]) {
            for (let z = L + 1; z <= D - 2 - L; z++)
                out.push({ x, y, z, item: I.planks });
        }
    }
    for (let x = 0; x < W; x++)
        out.push({ x, y: 7, z: 3, item: I.planks });
    // door and furniture
    out.push({ x: DOOR[0], y: 1, z: DOOR[1], item: I.door, states: { direction: 3, upper_block_bit: false }, door: true });
    out.push({ x: 1, y: 1, z: 4, item: I.bed, states: { direction: 0, head_piece_bit: false }, bed: true });
    out.push({ x: 5, y: 1, z: 5, item: I.chest, states: { "minecraft:cardinal_direction": "west" }, chest: true });
    out.push({ x: 5, y: 1, z: 4, item: I.table });
    out.push({ x: 5, y: 1, z: 3, item: I.furnace, states: { "minecraft:cardinal_direction": "west" } });
    out.push({ x: 1, y: 1, z: 1, item: I.torch });
    return out;
}
/**
 * A block with its states. Block state names differ between game versions (doors went from
 * "direction" to "minecraft:cardinal_direction"), so it tries the other spelling, then just the
 * states it's sure of.
 */
const DIR_NAMES = ["east", "south", "west", "north"];
function perm(id, states) {
    const tries = [states];
    if ("direction" in states) {
        const { direction, ...rest } = states;
        tries.push({ ...rest, "minecraft:cardinal_direction": DIR_NAMES[direction] ?? "north" });
        tries.push(rest);
    }
    const { "minecraft:cardinal_direction": _c, ...plain } = states;
    tries.push(plain, {});
    let last;
    for (const st of tries) {
        try {
            return BlockPermutation.resolve(id, st);
        }
        catch (e) {
            last = e;
        }
    }
    throw last;
}
/** What the whole house takes (items, after crafting). */
export function houseNeeds(from = 0) {
    const n = {};
    for (const b of blueprint().slice(from))
        n[b.item] = (n[b.item] ?? 0) + 1;
    return n;
}
/** Raw materials: logs (planks, stairs, door, chest, bed frame, table), cobblestone, sand, wool, coal. */
export function rawNeeds(from = 0) {
    const n = houseNeeds(from);
    const planks = (n[I.planks] ?? 0) + Math.ceil((n[I.stairs] ?? 0) / 4) * 6 + (n[I.door] ? 2 : 0) + (n[I.bed] ? 3 : 0) + (n[I.chest] ? 8 : 0) + (n[I.table] ? 4 : 0);
    return {
        logs: (n[I.log] ?? 0) + Math.ceil(planks / 4),
        cobble: (n[I.cobble] ?? 0) + (n[I.furnace] ? 8 : 0),
        sand: n[I.glass] ?? 0,
        wool: 3,
        coal: 1 + (n[I.torch] ?? 0),
    };
}
/** A flat-ish spot for it (floor at ground level), close to where it is. */
export function findSite(rt) {
    const dim = rt.e.dimension;
    const base = rt.e.location;
    let best;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let r = 0; r <= 16; r += 4) {
        for (let a = 0; a < 8; a++) {
            const ang = (a / 8) * Math.PI * 2;
            const ox = Math.floor(base.x + Math.cos(ang) * r) - 3;
            const oz = Math.floor(base.z + Math.sin(ang) * r) - 3;
            let top;
            try {
                top = dim.getTopmostBlock({ x: ox + 3, z: oz + 3 });
            }
            catch {
                top = undefined;
            }
            if (!top)
                continue;
            const y0 = top.y;
            // how uneven is the ground under the floor? (and no water / lava)
            let bad = 0;
            let ok = true;
            for (let x = 0; x < W && ok; x += 2) {
                for (let z = 0; z < D && ok; z += 2) {
                    let t;
                    try {
                        t = dim.getTopmostBlock({ x: ox + x, z: oz + z });
                    }
                    catch {
                        t = undefined;
                    }
                    if (!t) {
                        ok = false;
                        break;
                    }
                    const k = classify(t.typeId);
                    if (k === WATER || k === HAZARD)
                        ok = false;
                    bad += Math.abs(t.y - y0);
                }
            }
            if (!ok)
                continue;
            const score = bad * 3 + r;
            if (score < bestScore) {
                bestScore = score;
                best = { x: ox, y: y0, z: oz, dim: dim.id };
            }
            if (r === 0)
                break;
        }
        if (best && bestScore < 6)
            break;
    }
    return best;
}
/**
 * A crafting table / furnace to work at: the one nearby, or it puts one down (making it first if it
 * has to). Returns true when it's there to use; otherwise it did a step toward it this tick.
 */
export function ensureStation(rt, which) {
    const s = rt.s;
    if (stationNear(rt, which))
        return true;
    const planks = invSum(s, plankIds(s));
    const logs = logIds(s).reduce((a, id) => a + inv(s, id), 0);
    if (which === "table") {
        if (inv(s, I.table) > 0)
            workTick(rt, { t: "place_table" }, undefined);
        else if (planks >= 4)
            workTick(rt, { t: "craft_table" }, undefined);
        else if (logs > 0)
            workTick(rt, { t: "craft_planks", logs: 1 }, undefined);
        else
            workTick(rt, { t: "gather", res: "log", count: 1 }, undefined);
        return false;
    }
    if (inv(s, I.furnace) > 0) {
        workTick(rt, { t: "place_furnace" }, undefined);
        return false;
    }
    if (stoneCount(s) < 8) {
        workTick(rt, { t: "gather", res: "stone", count: 8 - stoneCount(s) }, undefined);
        return false;
    }
    if (!ensureStation(rt, "table"))
        return false;
    workTick(rt, { t: "craft_furnace" }, undefined);
    return false;
}
/** Crafting everything for the house at a table (one long crafting session). Returns true while busy. */
export function craftParts(rt, from = 0) {
    const s = rt.s;
    const need = houseNeeds(from);
    const have = (id) => inv(s, id);
    const plan = [];
    // planks from logs (keeping the logs for the corners)
    const keepLogs = need[I.log] ?? 0;
    const planksNeeded = (need[I.planks] ?? 0) + Math.max(0, Math.ceil(((need[I.stairs] ?? 0) - have(I.stairs)) / 4)) * 6 +
        (have(I.door) < (need[I.door] ?? 0) ? 2 : 0) + (have(I.chest) < (need[I.chest] ?? 0) ? 8 : 0) + (have(I.table) < (need[I.table] ?? 0) ? 4 : 0) + (have(I.bed) < (need[I.bed] ?? 0) && woolCount(s) >= 3 ? 3 : 0);
    const planksHave = invSum(s, plankIds(s));
    if (planksHave < planksNeeded) {
        const logsSpare = logIds(s).reduce((a, id) => a + inv(s, id), 0) - keepLogs;
        const crafts = Math.min(Math.max(0, logsSpare), Math.ceil((planksNeeded - planksHave) / 4));
        if (crafts > 0)
            plan.push(() => {
                // (any logs turn into oak-ish planks for the house)
                let left = crafts;
                for (const id of logIds(s)) {
                    const n = Math.min(left, Math.max(0, inv(s, id) - (id === I.log ? keepLogs : 0)));
                    invTake(s, id, n);
                    left -= n;
                    if (left <= 0)
                        break;
                }
                invAdd(s, I.planks, (crafts - left) * 4);
            });
    }
    if (plan.length === 0) {
        // normalise planks to oak and make the parts
        const all = invSum(s, plankIds(s));
        const take = (n) => {
            if (all <= 0)
                return false;
            return invTakeAny(s, plankIds(s), n);
        };
        if (have(I.stairs) < (need[I.stairs] ?? 0)) {
            const k = Math.ceil(((need[I.stairs] ?? 0) - have(I.stairs)) / 4);
            if (invSum(s, plankIds(s)) >= k * 6)
                plan.push(() => { if (take(k * 6)) invAdd(s, I.stairs, k * 4); });
        }
        if (have(I.door) < (need[I.door] ?? 0) && invSum(s, plankIds(s)) >= 6)
            plan.push(() => { if (take(2)) invAdd(s, I.door, 1); }); // (6 planks make 3 doors: it keeps one)
        if (have(I.chest) < (need[I.chest] ?? 0) && invSum(s, plankIds(s)) >= 8)
            plan.push(() => { if (take(8)) invAdd(s, I.chest, 1); });
        if (have(I.table) < (need[I.table] ?? 0) && invSum(s, plankIds(s)) >= 4)
            plan.push(() => { if (take(4)) invAdd(s, I.table, 1); });
        if (have(I.bed) < (need[I.bed] ?? 0) && woolCount(s) >= 3 && invSum(s, plankIds(s)) >= 3)
            plan.push(() => { if (take(3) && takeWool(s, 3)) invAdd(s, I.bed, 1); });
        if (have(I.furnace) < (need[I.furnace] ?? 0) && stoneCount(s) >= 8)
            plan.push(() => { if (invTakeAny(s, STONE_MATERIALS, 8)) invAdd(s, I.furnace, 1); });
        if (have(I.torch) < Math.min(2, need[I.torch] ?? 0) && have("minecraft:coal") >= 1) {
            plan.push(() => {
                if (invTake(s, "minecraft:coal", 1)) {
                    invAdd(s, I.torch, 4);
                    invTakeAny(s, plankIds(s), 1);
                }
            });
        }
    }
    if (plan.length === 0)
        return false;
    // at a table, like a player
    if (!ensureStation(rt, "table"))
        return true;
    const tbl = s.table;
    if (!atStation(rt, tbl))
        return true;
    holdStill(rt);
    face(rt.e, center(tbl));
    if (now() % 12 === 0) {
        swing(rt);
        sound(rt.e.dimension, "random.pop", center(tbl), 0.4, 1.4);
        plan[0]();
    }
    return true;
}
export function woolCount(s) {
    return Object.keys(s.inv).filter((k) => k.endsWith("_wool")).reduce((a, k) => a + inv(s, k), 0);
}
function takeWool(s, n) {
    if (woolCount(s) < n)
        return false;
    for (const id of Object.keys(s.inv).filter((k) => k.endsWith("_wool"))) {
        while (n > 0 && invTake(s, id, 1))
            n--;
    }
    return true;
}
/**
 * Put the house up, block by block. `H` = s.home (with its build index). Returns "working",
 * "missing" (an item ran out: go get more) or "done".
 */
export function buildTick(rt, H) {
    const dim = rt.e.dimension;
    const plan = blueprint();
    const t = now();
    // first: clear the space (trees, grass, the ground where the floor goes up)
    if (!H.cleared) {
        let n = 0;
        for (let x = -1; x <= W && n < 8; x++) {
            for (let z = -1; z <= D && n < 8; z++) {
                for (let y = 1; y <= 8 && n < 8; y++) {
                    const c = { x: H.x + x, y: H.y + y, z: H.z + z };
                    const k = classify(blockIdAt(dim, c));
                    if (k === AIR || k === HAZARD)
                        continue;
                    try {
                        dim.getBlock(c)?.setType("minecraft:air");
                    }
                    catch {
                        /* ignore */
                    }
                    n++;
                }
            }
        }
        // and something solid under every floor block
        for (let x = 0; x < W && n < 8; x++) {
            for (let z = 0; z < D && n < 8; z++) {
                const c = { x: H.x + x, y: H.y - 1, z: H.z + z };
                if (!standable(classify(blockIdAt(dim, c)))) {
                    try {
                        dim.getBlock(c)?.setType("minecraft:dirt");
                    }
                    catch {
                        /* ignore */
                    }
                    n++;
                }
            }
        }
        if (n > 0) {
            swing(rt);
            if (t % 6 === 0)
                sound(dim, "dig.grass", rt.e.location, 0.6, 1);
            if (rt.runner)
                rt.runner.task = "clearing a spot for its house";
            return "working";
        }
        H.cleared = true;
    }
    if (rt.runner)
        rt.runner.task = `building its house (${Math.round((H.i / plan.length) * 100)}%)`;
    // stand in the middle of it (on the floor once that's down)
    const mid = { x: H.x + 3.5, y: H.y + 1, z: H.z + 3.5 };
    if (dist(rt.e.location, mid) > 2.2) {
        if (travelTo(rt, mid, "house-mid", { r: 1.5, dy: 2 }) === "failed") {
            // (walled in outside? it can build from where it is if it reaches)
        }
        if (dist(rt.e.location, mid) > 6)
            return "working";
    }
    else
        holdStill(rt);
    if (t % 3 !== 0)
        return "working";
    while (H.i < plan.length) {
        const b = plan[H.i];
        const c = { x: H.x + b.x, y: H.y + b.y, z: H.z + b.z };
        const cur = blockIdAt(dim, c);
        const done = cur === b.item || (b.item === I.door && cur.includes("door")) || (b.item === I.bed && cur === "minecraft:bed") ||
            (b.item === I.furnace && cur.includes("furnace"));
        if (done) {
            H.i++;
            continue;
        }
        if (inv(rt.s, b.item) < 1)
            return "missing";
        // (not into the cell it's standing in: it steps into the middle first)
        const fp = rt.e.location;
        const fy = Math.floor(fp.y);
        const top = b.door ? c.y + 1 : c.y;
        const inMe = (x, z) => Math.floor(fp.x) === x && Math.floor(fp.z) === z && fy <= top && fy + 1 >= c.y;
        if (inMe(c.x, c.z) || (b.bed && inMe(c.x, c.z + 1))) {
            travelTo(rt, mid, "house-mid", { r: 0.8, dy: 2 });
            return "working";
        }
        if (classify(cur) !== AIR && classify(cur) !== PASS && cur !== "minecraft:water") {
            try {
                dim.getBlock(c)?.setType("minecraft:air");
            }
            catch {
                /* ignore */
            }
        }
        let placed = false;
        try {
            const blk = dim.getBlock(c);
            if (blk) {
                if (b.states) {
                    try {
                        blk.setPermutation(perm(b.item, b.states));
                    }
                    catch {
                        blk.setType(b.item);
                    }
                }
                else
                    blk.setType(b.item);
                placed = true;
                // two-block things
                if (b.door) {
                    const up = dim.getBlock({ x: c.x, y: c.y + 1, z: c.z });
                    try {
                        up?.setPermutation(perm(I.door, { ...b.states, upper_block_bit: true }));
                    }
                    catch {
                        up?.setType("minecraft:wooden_door");
                    }
                }
                if (b.bed) {
                    const head = dim.getBlock({ x: c.x, y: c.y, z: c.z + 1 });
                    try {
                        head?.setPermutation(perm(I.bed, { ...b.states, head_piece_bit: true }));
                    }
                    catch {
                        head?.setType("minecraft:bed");
                    }
                    H.bed = { x: c.x, y: c.y, z: c.z };
                }
                if (b.chest)
                    H.chest = { x: c.x, y: c.y, z: c.z };
            }
        }
        catch {
            placed = false;
        }
        if (!placed) {
            H.i++; // (can't put that one there: skip it)
            continue;
        }
        invTake(rt.s, b.item, 1);
        rt.handHold = { item: b.item, until: t + 6 };
        face(rt.e, center(c));
        swing(rt);
        sound(dim, b.item.includes("glass") ? "random.glass" : b.item === I.cobble || b.item === I.furnace ? "dig.stone" : "dig.wood", center(c), 0.7, 1);
        H.i++;
        return "working";
    }
    return "done";
}
/** Put spare stuff away in its chest (and take what it needs back out after a death). */
const KEEP = {
    "minecraft:cobblestone": 32, "minecraft:dirt": 32, "minecraft:bread": 16, "minecraft:torch": 16, "minecraft:coal": 8,
    "minecraft:iron_ingot": 8, "minecraft:bone": 6, "minecraft:golden_apple": 8, "minecraft:cooked_beef": 16,
};
const NEVER_STORE = new Set(["minecraft:ender_pearl", "minecraft:water_bucket", "minecraft:bucket", "minecraft:shield"]);
export function storeItems(rt, H) {
    const dim = rt.e.dimension;
    let c;
    try {
        c = dim.getBlock(H.chest)?.getComponent("minecraft:inventory")?.container;
    }
    catch {
        c = undefined;
    }
    if (!c)
        return 0;
    const s = rt.s;
    let stored = 0;
    for (const [id, n] of Object.entries(s.inv)) {
        if (n <= 0 || NEVER_STORE.has(id))
            continue;
        const keep = KEEP[id] ?? (id.includes("log") || id.includes("planks") ? 8 : id === "minecraft:diamond" ? 0 : 0);
        const put = n - keep;
        if (put <= 0)
            continue;
        let left = put;
        while (left > 0) {
            const k = Math.min(64, left);
            let rest;
            try {
                rest = c.addItem(new ItemStack(id, k));
            }
            catch {
                rest = new ItemStack(id, k);
            }
            const moved = k - (rest?.amount ?? 0);
            if (moved <= 0) {
                left = 0;
                break;
            }
            invTake(s, id, moved);
            stored += moved;
            left -= moved;
        }
    }
    if (stored > 0) {
        sound(dim, "random.chestopen", center(H.chest), 0.8, 1);
        dlog(`${s.name} put ${stored} items in its chest`);
    }
    return stored;
}
/** After a death: iron, diamonds, food and blocks come back out of the chest. */
export function takeBack(rt, H) {
    const dim = rt.e.dimension;
    let c;
    try {
        c = dim.getBlock(H.chest)?.getComponent("minecraft:inventory")?.container;
    }
    catch {
        c = undefined;
    }
    if (!c)
        return 0;
    let n = 0;
    for (let i = 0; i < c.size; i++) {
        const it = c.getItem(i);
        if (!it)
            continue;
        if (!/iron_ingot|diamond|bread|cooked|golden_apple|cobblestone|coal|torch|oak_log|planks/.test(it.typeId))
            continue;
        invAdd(rt.s, it.typeId, it.amount);
        n += it.amount;
        try {
            c.setItem(i, undefined);
        }
        catch {
            /* ignore */
        }
    }
    if (n > 0)
        sound(dim, "random.chestopen", center(H.chest), 0.8, 1);
    return n;
}
