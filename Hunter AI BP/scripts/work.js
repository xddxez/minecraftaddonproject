import { isProtected } from "./doors.js";
import { BlockVolume } from "@minecraft/server";
import { breakBlock, handToolFor, holdStill, mineTick, placeBlock, seqTick, startSeq, } from "./actions.js";
import { AIR, APPLE_LEAVES, BUILD_GATHER_BLOCKS, COAL_BLOCKS, DIAMOND_BLOCKS, DIRT_BLOCKS, GOLD_BLOCKS, GRAVEL_BLOCKS, IRON_BLOCKS, LAVA_SET, LOG_BLOCKS, PASS, SOLID, SOUL_SAND_BLOCKS, STONE_BLOCKS, STONE_MATERIALS, WEB_BLOCKS, classify, knownBlockTypes, planksFor, standable, } from "./blocks.js";
import { CFG } from "./config.js";
import { applyGoal, equipSound, goalItem, goalLabel, recipe } from "./items.js";
import { goalMine, goalNear } from "./pathfind.js";
import { FURNACE, INGOT, RAW_IRON, STICK, TABLE, plankIds, planLabel, usesFurnace, usesTable } from "./planner.js";
import { ScanJob } from "./scan.js";
import { invAdd, invSum, invTake, invTakeAny, logIds } from "./session.js";
import { blockIdAt, center, ckey, dist, distH, dlog, face, feetCell, now, sound } from "./util.js";
/** How far it looks for a crafting table / furnace to use before making its own. */
const STATION_RANGE = 10;
/**
 * A crafting table / furnace within 10 blocks it can use: the one it used last, or any other one
 * (a village's, a player's, one it left earlier). None around: it makes its own and leaves it there.
 */
export function stationNear(rt, which) {
    const s = rt.s;
    const pos = which === "table" ? s.table : s.furnace;
    const set = (p) => {
        if (which === "table")
            s.table = p;
        else
            s.furnace = p;
    };
    if (pos) {
        let ok = pos.dim === rt.e.dimension.id && dist(rt.e.location, center(pos)) <= STATION_RANGE;
        if (ok) {
            const id = blockIdAt(rt.e.dimension, pos);
            if (id !== "" && !(which === "table" ? id === TABLE : id === FURNACE || id === "minecraft:lit_furnace"))
                ok = false;
        }
        if (ok)
            return true;
        set(undefined);
    }
    const found = findStation(rt, which);
    if (!found)
        return false;
    set(found);
    return true;
}
/** Nearest crafting table / furnace block within STATION_RANGE (looked up at most every 2 seconds). */
function findStation(rt, which) {
    const t = now();
    rt.stationScan = rt.stationScan ?? {};
    const c = rt.stationScan[which];
    if (c && t - c.t < 40)
        return c.pos;
    let best;
    let bd = STATION_RANGE + 0.01;
    try {
        const dim = rt.e.dimension;
        const l = rt.e.location;
        const R = STATION_RANGE;
        const vol = new BlockVolume({ x: Math.floor(l.x) - R, y: Math.max(dim.heightRange.min, Math.floor(l.y) - R), z: Math.floor(l.z) - R }, { x: Math.floor(l.x) + R, y: Math.min(dim.heightRange.max, Math.floor(l.y) + R), z: Math.floor(l.z) + R });
        const types = which === "table" ? [TABLE] : [FURNACE, "minecraft:lit_furnace"];
        for (const q of dim.getBlocks(vol, { includeTypes: types }, true).getBlockLocationIterator()) {
            if (rt.badStations?.has(ckey(q)))
                continue;
            const d = dist(l, center(q));
            if (d < bd) {
                bd = d;
                best = { x: q.x, y: q.y, z: q.z, dim: dim.id };
            }
        }
    }
    catch {
        best = undefined;
    }
    rt.stationScan[which] = { t, pos: best };
    return best;
}
/** Walk next to a station before using it. */
export function atStation(rt, pos) {
    if (dist(rt.e.getHeadLocation(), center(pos)) <= 4.5) {
        rt.stationWalk = undefined;
        return true;
    }
    const key = "station:" + ckey(pos);
    if (rt.stationWalk?.key !== key)
        rt.stationWalk = { key, since: now() };
    rt.mover.go(rt, goalMine(pos), key, { speed: CFG.WALK_SPEED });
    const st = rt.mover.tick(rt);
    if (st === "failed" || st === "arrived" || st === "partial" || now() - rt.stationWalk.since > 300) {
        rt.stationWalk = undefined;
        // can't get to that one: don't try it again, it'll use another (or make its own)
        rt.badStations = rt.badStations ?? new Set();
        rt.badStations.add(ckey(pos));
        if (rt.s.table && ckey(rt.s.table) === ckey(pos))
            rt.s.table = undefined;
        if (rt.s.furnace && ckey(rt.s.furnace) === ckey(pos))
            rt.s.furnace = undefined;
        rt.stationScan = undefined;
    }
    return false;
}
/** A free spot next to the hunter (preferably in front of it) to put a block down. */
function findPlaceSpot(rt) {
    const e = rt.e;
    const f = feetCell(e.location);
    let yaw = 0;
    try {
        yaw = e.getRotation().y;
    }
    catch {
        /* ignore */
    }
    const fx = -Math.sin((yaw * Math.PI) / 180);
    const fz = Math.cos((yaw * Math.PI) / 180);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    dirs.sort((a, b) => b[0] * fx + b[1] * fz - (a[0] * fx + a[1] * fz));
    const dim = e.dimension;
    for (const dy of [0, 1, -1]) {
        for (const [dx, dz] of dirs) {
            const c = { x: f.x + dx, y: f.y + dy, z: f.z + dz };
            const cc = classify(blockIdAt(dim, c));
            if (cc !== AIR && cc !== PASS)
                continue;
            if (!standable(classify(blockIdAt(dim, { x: c.x, y: c.y - 1, z: c.z }))))
                continue;
            try {
                if (dim.getEntities({ type: "minecraft:player", location: center(c), maxDistance: 1.4 }).length > 0)
                    continue;
            }
            catch {
                /* ignore */
            }
            return c;
        }
    }
    return undefined;
}
function setFurnaceLit(rt, pos, lit) {
    try {
        const b = rt.e.dimension.getBlock(pos);
        if (b && (b.typeId === FURNACE || b.typeId === "minecraft:lit_furnace")) {
            b.setType(lit ? "minecraft:lit_furnace" : FURNACE);
        }
    }
    catch {
        /* ignore */
    }
}
export function startPickup(rt, which) {
    const pos = which === "table" ? rt.s.table : rt.s.furnace;
    if (!pos)
        return;
    if (!atStation(rt, pos))
        return;
    const c = center(pos);
    startSeq(rt, "pick up " + which, [
        { ticks: 6, face: c, hand: "" },
        {
            ticks: 8,
            anim: "swing",
            face: c,
            act: () => {
                breakBlock(rt, pos);
                if (which === "table")
                    rt.s.table = undefined;
                else
                    rt.s.furnace = undefined;
            },
        },
    ]);
}
// ---------------------------------------------------------------- crafting
function consume(rt, goal) {
    const s = rt.s;
    const r = recipe(goal);
    const planks = plankIds(s);
    if ((r.planks ?? 0) > invSum(s, planks))
        return false;
    if ((r.stick ?? 0) > (s.inv[STICK] ?? 0))
        return false;
    if ((r.stone ?? 0) > invSum(s, STONE_MATERIALS))
        return false;
    if ((r.iron ?? 0) > (s.inv[INGOT] ?? 0))
        return false;
    if ((r.diamond ?? 0) > (s.inv["minecraft:diamond"] ?? 0))
        return false;
    if (r.planks)
        invTakeAny(s, planks, r.planks);
    if (r.stick)
        invTake(s, STICK, r.stick);
    if (r.stone)
        invTakeAny(s, STONE_MATERIALS, r.stone);
    if (r.iron)
        invTake(s, INGOT, r.iron);
    if (r.diamond)
        invTake(s, "minecraft:diamond", r.diamond);
    return true;
}
function craftPlanks(rt, logs) {
    const s = rt.s;
    const first = logIds(s)[0];
    if (!first)
        return;
    startSeq(rt, "planks", [
        { ticks: 8, hand: first },
        { ticks: CFG.CRAFT_TICKS, anim: "craft" },
        {
            ticks: 10,
            hand: planksFor(first),
            sound: "random.pop",
            act: () => {
                let made = 0;
                for (let i = 0; i < logs; i++) {
                    const id = logIds(s)[0];
                    if (!id)
                        break;
                    invTake(s, id, 1);
                    invAdd(s, planksFor(id), 4);
                    made++;
                }
                return made > 0;
            },
        },
    ]);
}
function craftSticks(rt, crafts) {
    const s = rt.s;
    const pl = plankIds(s)[0];
    if (!pl)
        return;
    startSeq(rt, "sticks", [
        { ticks: 6, hand: pl },
        { ticks: CFG.CRAFT_TICKS, anim: "craft" },
        {
            ticks: 8,
            hand: STICK,
            sound: "random.pop",
            act: () => {
                let made = 0;
                for (let i = 0; i < crafts; i++) {
                    if (!invTakeAny(s, plankIds(s), 2))
                        break;
                    invAdd(s, STICK, 4);
                    made++;
                }
                return made > 0;
            },
        },
    ]);
}
function craftTableItem(rt) {
    const s = rt.s;
    const pl = plankIds(s)[0];
    if (!pl)
        return;
    startSeq(rt, "crafting table", [
        { ticks: 6, hand: pl },
        { ticks: CFG.CRAFT_TICKS, anim: "craft" },
        {
            ticks: 8,
            hand: TABLE,
            sound: "random.pop",
            act: () => {
                if (!invTakeAny(s, plankIds(s), 4))
                    return false;
                invAdd(s, TABLE, 1);
            },
        },
    ]);
}
function placeStation(rt, which) {
    const item = which === "table" ? TABLE : FURNACE;
    const spot = findPlaceSpot(rt);
    if (!spot) {
        // boxed in: step somewhere else and try again
        const l = rt.e.location;
        const a = Math.random() * Math.PI * 2;
        rt.mover.go(rt, goalNear({ x: l.x + Math.cos(a) * 3, y: l.y, z: l.z + Math.sin(a) * 3 }, 1.2, -1, 1), "room", {
            force: rt.mover.status !== "moving",
        });
        rt.mover.tick(rt);
        return;
    }
    const c = center(spot);
    startSeq(rt, "place " + which, [
        { ticks: 8, hand: item, face: c },
        {
            ticks: 8,
            face: c,
            act: () => {
                if (!invTake(rt.s, item, 1))
                    return false;
                if (!placeBlock(rt, spot, item)) {
                    invAdd(rt.s, item, 1);
                    return false;
                }
                const pos = { x: spot.x, y: spot.y, z: spot.z, dim: rt.e.dimension.id };
                if (which === "table")
                    rt.s.table = pos;
                else
                    rt.s.furnace = pos;
            },
        },
        { ticks: 4, hand: "" },
    ]);
}
function craftGoal(rt, goal) {
    const t = rt.s.table;
    if (!t || !atStation(rt, t))
        return;
    const c = center(t);
    startSeq(rt, "craft " + goalLabel(goal), [
        { ticks: CFG.CRAFT_TICKS, hand: "", anim: "craft", face: c },
        { ticks: 6, anim: "craft", face: c },
        {
            ticks: 14,
            hand: goalItem(goal),
            face: c,
            sound: equipSound(goal),
            act: () => {
                if (!consume(rt, goal))
                    return false;
                applyGoal(goal, rt.s.gear); // the old tier's tool is gone — replaced by the new one
                dlog(`${rt.s.name} crafted ${goalLabel(goal)}`);
            },
        },
    ]);
}
function craftFurnace(rt) {
    const t = rt.s.table;
    if (!t || !atStation(rt, t))
        return;
    const c = center(t);
    startSeq(rt, "furnace", [
        { ticks: CFG.CRAFT_TICKS, hand: "", anim: "craft", face: c },
        {
            ticks: 10,
            hand: FURNACE,
            face: c,
            sound: "random.pop",
            act: () => {
                if (!invTakeAny(rt.s, STONE_MATERIALS, 8))
                    return false;
                invAdd(rt.s, FURNACE, 1);
            },
        },
    ]);
}
function smelt(rt, count, input = RAW_IRON, output = INGOT, fuel = 0) {
    const f = rt.s.furnace;
    if (!f || !atStation(rt, f))
        return;
    const c = center(f);
    const steps = [];
    if (fuel > 0) {
        steps.push({
            ticks: 8,
            hand: "minecraft:coal",
            anim: "swing",
            face: c,
            act: () => invTake(rt.s, "minecraft:coal", fuel), // fuel goes in first
        });
    }
    steps.push({
        ticks: 8,
        hand: input,
        anim: "swing",
        face: c,
        sound: "block.furnace.lit",
        act: () => setFurnaceLit(rt, f, true),
    });
    for (let i = 0; i < count; i++) {
        steps.push({
            ticks: CFG.SMELT_TICKS,
            face: c,
            act: () => {
                if (!invTake(rt.s, input, 1))
                    return false;
                invAdd(rt.s, output, 1);
            },
        });
    }
    steps.push({ ticks: 10, hand: output, anim: "swing", face: c, sound: "random.pop", act: () => setFurnaceLit(rt, f, false) });
    startSeq(rt, "smelting", steps);
}
/** Craft any inventory item (golden apples at the table; blaze powder / eyes of ender in hand). */
function craftItem(rt, plan) {
    let c;
    if (plan.table) {
        const t = rt.s.table;
        if (!t || !atStation(rt, t))
            return;
        c = center(t);
    }
    const first = Object.keys(plan.uses)[0] ?? "";
    startSeq(rt, plan.label, [
        { ticks: 6, hand: first, face: c },
        { ticks: CFG.CRAFT_TICKS, anim: "craft", face: c },
        {
            ticks: 10,
            hand: plan.out,
            face: c,
            sound: "random.pop",
            act: () => {
                for (const [id, n] of Object.entries(plan.uses))
                    if ((rt.s.inv[id] ?? 0) < n)
                        return false;
                for (const [id, n] of Object.entries(plan.uses))
                    invTake(rt.s, id, n);
                invAdd(rt.s, plan.out, plan.outCount);
                if (plan.out === "minecraft:torch")
                    rt.s.torchesMade = (rt.s.torchesMade ?? 0) + plan.outCount;
                if (plan.out === "minecraft:golden_apple" && rt.s.run)
                    rt.s.run.gapplesMade = (rt.s.run.gapplesMade ?? 0) + plan.outCount;
                dlog(`${rt.s.name} crafted ${plan.outCount} ${plan.out}`);
            },
        },
    ]);
}
// ---------------------------------------------------------------- gathering
const typeCache = new Map();
function resTypes(res, dimId) {
    const key = res + "|" + dimId;
    let t = typeCache.get(key);
    if (!t) {
        let raw;
        switch (res) {
            case "log":
                raw = LOG_BLOCKS;
                break;
            case "stone":
                raw = STONE_BLOCKS;
                break;
            case "iron":
                raw = IRON_BLOCKS;
                break;
            case "diamond":
                raw = DIAMOND_BLOCKS;
                break;
            case "dirt":
                // quick to dig and everywhere on the surface; the Nether and End have their own
                raw = dimId === "minecraft:nether" ? ["minecraft:netherrack"]
                    : dimId === "minecraft:the_end" ? ["minecraft:end_stone"]
                        : DIRT_BLOCKS;
                break;
            case "coal":
                raw = COAL_BLOCKS;
                break;
            case "gold":
                raw = GOLD_BLOCKS;
                break;
            case "gravel":
                raw = GRAVEL_BLOCKS;
                break;
            case "web":
                raw = WEB_BLOCKS;
                break;
            case "leaves":
                raw = APPLE_LEAVES;
                break;
            case "soul_sand":
                raw = SOUL_SAND_BLOCKS;
                break;
            case "sand":
                raw = ["minecraft:sand", "minecraft:red_sand"];
                break;
            default:
                raw = BUILD_GATHER_BLOCKS;
        }
        t = knownBlockTypes(raw);
        typeCache.set(key, t);
    }
    return t;
}
/** Digging material for building blocks: never the column it is standing on (no pits). */
function notUnderMe(rt, q) {
    const f = feetCell(rt.e.location);
    return !(q.x === f.x && q.z === f.z && q.y < f.y);
}
function heights(dimId) {
    if (dimId === "minecraft:nether")
        return [0, 127];
    if (dimId === "minecraft:the_end")
        return [0, 255];
    return [-64, 319];
}
function resY(res, y, dimId) {
    const [lo, hi] = heights(dimId);
    let a;
    let b;
    switch (res) {
        case "log":
            a = y - 16;
            b = y + 24;
            break;
        case "stone":
            a = y - 32;
            b = y + 12;
            break;
        case "iron":
            a = lo;
            b = y + 24;
            break;
        case "diamond":
            a = lo;
            b = Math.min(16, y + 8);
            break;
        case "dirt":
            a = y - 3;
            b = y + 6;
            break;
        case "sand":
            a = y - 10;
            b = y + 16;
            break;
        case "coal":
            a = y - 24;
            b = y + 32;
            break;
        case "gold":
            a = lo;
            b = Math.min(40, y + 12);
            break;
        case "gravel":
            a = y - 16;
            b = y + 8;
            break;
        case "web":
            a = lo;
            b = y + 4;
            break;
        case "leaves":
            a = y - 4;
            b = y + 24;
            break;
        case "soul_sand":
            a = lo;
            b = hi;
            break;
        default:
            a = y - 10;
            b = y + 4;
    }
    return [Math.max(lo, a), Math.min(hi, b)];
}
function cheatItem(res, dimId) {
    switch (res) {
        case "log":
            return dimId === "minecraft:nether" ? "minecraft:crimson_stem" : "minecraft:oak_log";
        case "stone":
            return "minecraft:cobblestone";
        case "iron":
            return RAW_IRON;
        case "diamond":
            return "minecraft:diamond";
        case "coal":
            return "minecraft:coal";
        case "gold":
            return "minecraft:raw_gold";
        case "gravel":
            return "minecraft:flint";
        case "web":
            return "minecraft:string";
        case "leaves":
            return "minecraft:apple";
        case "soul_sand":
            return "minecraft:soul_sand";
        case "sand":
            return "minecraft:sand";
        default:
            return dimId === "minecraft:nether" ? "minecraft:netherrack" : dimId === "minecraft:the_end" ? "minecraft:end_stone" : "minecraft:dirt";
    }
}
function lavaAround(rt, p) {
    const d = rt.e.dimension;
    return (LAVA_SET.has(blockIdAt(d, { x: p.x, y: p.y + 1, z: p.z })) ||
        LAVA_SET.has(blockIdAt(d, { x: p.x + 1, y: p.y, z: p.z })) ||
        LAVA_SET.has(blockIdAt(d, { x: p.x - 1, y: p.y, z: p.z })) ||
        LAVA_SET.has(blockIdAt(d, { x: p.x, y: p.y, z: p.z + 1 })) ||
        LAVA_SET.has(blockIdAt(d, { x: p.x, y: p.y, z: p.z - 1 })));
}
/** Stay near the player: only accept resources inside their area. */
function nearPlayer(rt, p, pos) {
    if (!p)
        return true;
    try {
        if (p.dimension.id !== rt.e.dimension.id)
            return true;
        return distH(pos, p.location) <= CFG.GATHER_RADIUS_FROM_PLAYER;
    }
    catch {
        return true;
    }
}
function nextTarget(g) {
    g.target = g.cands.shift();
    g.phase = g.target ? "path" : "scan";
    g.phaseSince = now();
}
/** Tree trunks / ore veins: another matching block touching the one just mined. */
function connected(rt, b, types, building = false) {
    const dim = rt.e.dimension;
    const f = feetCell(rt.e.location);
    let best;
    let bestD = 99;
    for (let dy = 1; dy >= -1; dy--) {
        for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) {
                if (dx === 0 && dy === 0 && dz === 0)
                    continue;
                const c = { x: b.x + dx, y: b.y + dy, z: b.z + dz };
                if (!types.includes(blockIdAt(dim, c)))
                    continue;
                if (building && (!notUnderMe(rt, c) || c.y < (rt.gather?.baseY ?? f.y) - 2 || lavaAround(rt, c)))
                    continue;
                const reach = goalMine(c).test(f.x, f.y, f.z) ? 0 : 5;
                const d = reach + Math.abs(dx) + Math.abs(dz) - dy * 0.5;
                if (d < bestD) {
                    bestD = d;
                    best = c;
                }
            }
        }
    }
    return best;
}
function pickExplorePoint(rt, res, p) {
    const pos = rt.e.location;
    const dim = rt.e.dimension;
    const [lo] = heights(dim.id);
    for (let i = 0; i < 10; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = 12 + Math.random() * 6;
        const x = pos.x + Math.cos(a) * r;
        const z = pos.z + Math.sin(a) * r;
        if (!nearPlayer(rt, p, { x, y: 0, z }))
            continue;
        let y = Math.floor(pos.y);
        if (res === "diamond")
            y = Math.max(lo + 6, y - 12);
        else if (res === "iron" || res === "stone")
            y = Math.max(lo + 6, y - 5);
        else if (res === "log") {
            try {
                const top = dim.getTopmostBlock({ x: Math.floor(x), z: Math.floor(z) });
                if (top)
                    y = top.y + 1;
            }
            catch {
                /* ignore */
            }
        }
        return { x, y, z };
    }
    if (p && p.dimension.id === dim.id) {
        const pl = p.location;
        return { x: (pos.x + pl.x) / 2, y: pos.y, z: (pos.z + pl.z) / 2 };
    }
    return { x: pos.x + 8, y: pos.y, z: pos.z };
}
/** A solid block right next to the hunter, used when it has to "find" a resource. */
function adjacentSolid(rt) {
    const f = feetCell(rt.e.location);
    const dim = rt.e.dimension;
    const order = [
        [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [0, -1, 0],
    ];
    for (const [dx, dy, dz] of order) {
        const c = { x: f.x + dx, y: f.y + dy, z: f.z + dz };
        if (classify(blockIdAt(dim, c)) !== SOLID || lavaAround(rt, c))
            continue;
        if (dy < 0 && !standable(classify(blockIdAt(dim, { x: c.x, y: c.y - 1, z: c.z }))))
            continue; // would fall
        return c;
    }
    return undefined;
}
/** Find, walk to (digging if needed) and mine a resource. Falls back to exploring, then to "finding" it. */
export function gatherTick(rt, res, count, p, optional = false) {
    const t = now();
    const dim = rt.e.dimension;
    let g = rt.gather;
    if (!g || g.res !== res) {
        g = rt.gather = {
            res, need: count, got: 0, phase: "scan", cands: [], black: new Set(), tries: 0, phaseSince: t,
            baseY: feetCell(rt.e.location).y,
        };
    }
    g.need = count;
    // no dirt around (underground)? any stone-ish block will do
    const kind = res === "dirt" && g.alt ? "building" : res;
    const types = resTypes(kind, dim.id);
    const building = res === "dirt" || res === "building";
    switch (g.phase) {
        case "scan": {
            holdStill(rt);
            if (!g.scan && g.baseY !== undefined && building) {
                // picked back up somewhere else (chased the player into a cave...): measure from here
                const fy = feetCell(rt.e.location).y;
                if (fy < g.baseY - 2 || fy > g.baseY + 4) {
                    g.baseY = fy;
                    g.alt = false;
                    g.tries = 0;
                }
            }
            if (!g.scan) {
                const pos = rt.e.location;
                const [y0, y1] = resY(kind, Math.floor(pos.y), dim.id);
                const black = g.black;
                const radius = building ? CFG.DIRT_RADIUS : CFG.SEARCH_RADIUS;
                // building blocks: strip the top couple of layers around it instead of digging a pit
                const floorY = building && g.baseY !== undefined ? g.baseY - 2 : -999;
                g.scan = new ScanJob(dim, pos, types, radius, Math.max(y0, floorY), y1, (q) => !black.has(ckey(q)) && !isProtected(dim.id, q.x, q.y, q.z) && (res !== "log" || !builtLog(dim, q)) && nearPlayer(rt, p, q) && !lavaAround(rt, q) && (!building || notUnderMe(rt, q)));
            }
            if (!g.scan.step(4))
                return;
            g.cands = g.scan.results.slice(0, 24);
            g.scan = undefined;
            if (g.cands.length === 0 && res === "dirt" && !g.alt) {
                g.alt = true; // look for stone and the like instead, right away
                return;
            }
            if (g.cands.length === 0) {
                g.tries++;
                g.phase = g.tries >= CFG.EXPLORE_TRIES ? "cheat" : "explore";
                g.explore = undefined;
                g.target = undefined;
                g.phaseSince = t;
                dlog(`${rt.s.name}: no ${res} nearby (${g.phase})`);
                return;
            }
            nextTarget(g);
            return;
        }
        case "path": {
            const tg = g.target;
            if (!tg || !types.includes(blockIdAt(dim, tg))) {
                nextTarget(g);
                return;
            }
            rt.mover.go(rt, goalMine(tg), "mine:" + ckey(tg), { speed: CFG.WALK_SPEED });
            const st = rt.mover.tick(rt);
            if (!rt.mining)
                rt.hand = handToolFor(rt.s.gear, blockIdAt(dim, tg)) || undefined;
            if (st === "arrived") {
                g.phase = "mine";
                g.phaseSince = t;
            }
            else if (st === "failed" || t - g.phaseSince > 600) {
                g.black.add(ckey(tg));
                nextTarget(g);
            }
            return;
        }
        case "mine": {
            const tg = g.target;
            if (!tg) {
                nextTarget(g);
                return;
            }
            const r = mineTick(rt, tg);
            if (r === "working")
                return;
            if (r === "fail") {
                g.black.add(ckey(tg));
                nextTarget(g);
                return;
            }
            g.got++;
            const more = connected(rt, tg, types, building);
            if (more) {
                g.target = more;
                const f = feetCell(rt.e.location);
                g.phase = goalMine(more).test(f.x, f.y, f.z) ? "mine" : "path";
                g.phaseSince = t;
            }
            else {
                nextTarget(g);
            }
            return;
        }
        case "explore": {
            if (!g.explore)
                g.explore = pickExplorePoint(rt, res, p);
            const ex = g.explore;
            rt.mover.go(rt, goalNear(ex, 2, -2, 2), `explore:${Math.floor(ex.x)},${Math.floor(ex.z)}`, {
                speed: CFG.WALK_SPEED,
                noPlace: true, // don't burn blocks bridging just to look around
            });
            const st = rt.mover.tick(rt);
            if (st === "arrived" || st === "failed" || (st === "partial" && t - g.phaseSince > 200) || t - g.phaseSince > 500) {
                g.phase = "scan";
                g.explore = undefined;
                g.phaseSince = t;
            }
            return;
        }
        case "cheat": {
            if (optional) {
                // nice to have, not needed: forget about it
                if (rt.s.run)
                    rt.s.run.skipGapple = true;
                rt.gather = undefined;
                dlog(`${rt.s.name} couldn't find ${res} — skipping it`);
                return;
            }
            // Nothing within reach of the player's area: dig into the nearest wall and "find" some.
            if (!g.target)
                g.target = adjacentSolid(rt);
            if (g.target) {
                const r = mineTick(rt, g.target);
                if (r === "working")
                    return;
            }
            else if (t - g.phaseSince < 20) {
                holdStill(rt);
                return;
            }
            const n = Math.max(1, Math.min(count, CFG.CHEAT_BATCH));
            const item = cheatItem(res, dim.id);
            invAdd(rt.s, item, n);
            rt.handHold = { item, until: t + 30 };
            sound(dim, "random.pop", rt.e.location, 0.8, 1);
            dlog(`${rt.s.name} found ${n} ${item}`);
            g.tries = CFG.EXPLORE_TRIES - 1;
            g.target = undefined;
            g.phase = "scan";
            g.phaseSince = t;
            return;
        }
    }
}
// ---------------------------------------------------------------- water bucket
function isSource(rt, p) {
    try {
        const b = rt.e.dimension.getBlock(p);
        if (!b || b.typeId !== "minecraft:water")
            return false;
        const depth = b.permutation.getState("liquid_depth");
        return depth === undefined || depth === 0;
    }
    catch {
        return false;
    }
}
/** Find a real water source nearby and scoop it into the bucket. */
export function fillTick(rt, p) {
    const t = now();
    const s = rt.s;
    const dim = rt.e.dimension;
    if (dim.id === "minecraft:nether") {
        s.waterRetryAt = t + CFG.WATER_RETRY;
        return;
    }
    let g = rt.fill;
    if (!g)
        g = rt.fill = { res: "building", need: 1, got: 0, phase: "scan", cands: [], black: new Set(), tries: 0, phaseSince: t };
    switch (g.phase) {
        case "scan": {
            holdStill(rt);
            if (!g.scan) {
                const pos = rt.e.location;
                const black = g.black;
                // look well above too: it is often underground when it wants water
                g.scan = new ScanJob(dim, pos, ["minecraft:water"], CFG.SEARCH_RADIUS, Math.floor(pos.y) - 16, Math.floor(pos.y) + 48, (q) => !black.has(ckey(q)) && nearPlayer(rt, p, q) && isSource(rt, q));
            }
            if (!g.scan.step(4))
                return;
            g.cands = g.scan.results.slice(0, 12);
            g.scan = undefined;
            if (g.cands.length === 0) {
                s.waterRetryAt = t + CFG.WATER_RETRY; // no water around: carry on and look again later
                rt.fill = undefined;
                dlog(`${s.name}: no water source nearby`);
                return;
            }
            nextTarget(g);
            return;
        }
        case "path": {
            const tg = g.target;
            if (!tg || !isSource(rt, tg)) {
                nextTarget(g);
                return;
            }
            rt.mover.go(rt, goalMine(tg), "water:" + ckey(tg), { speed: CFG.WALK_SPEED });
            const st = rt.mover.tick(rt);
            rt.hand = "minecraft:bucket";
            if (st === "arrived") {
                g.phase = "mine";
            }
            else if (st === "failed" || t - g.phaseSince > 600) {
                g.black.add(ckey(tg));
                nextTarget(g);
            }
            return;
        }
        default: {
            const tg = g.target;
            rt.fill = undefined;
            if (!tg)
                return;
            const c = center(tg);
            startSeq(rt, "fill bucket", [
                { ticks: 6, hand: "minecraft:bucket", face: c },
                {
                    ticks: 10,
                    anim: "swing",
                    face: c,
                    act: () => {
                        if (!isSource(rt, tg))
                            return false;
                        try {
                            dim.getBlock(tg)?.setType("minecraft:air");
                        }
                        catch {
                            return false;
                        }
                        s.gear.bucket = 2;
                        sound(dim, "bucket.fill_water", c, 1, 1);
                    },
                    hand: "minecraft:water_bucket",
                },
            ]);
        }
    }
}
// ---------------------------------------------------------------- dispatcher
/**
 * One tick of gearing up with the given planner: picks up its table/furnace when done with them,
 * then does the next step. Returns false when there's nothing left to make.
 */
export function workStep(rt, p, planner) {
    if (rt.seq) {
        seqTick(rt);
        return true;
    }
    const s = rt.s;
    const tableNear = stationNear(rt, "table");
    const furnaceNear = stationNear(rt, "furnace");
    const plan = planner(s, tableNear, furnaceNear, now(), rt.restockUntil > now());
    rt.planLabel = planLabel(plan);
    // (it leaves crafting tables and furnaces where they are — the next one nearby gets used)
    if (plan.t === "done")
        return false;
    if (plan.t !== "gather")
        rt.gather = undefined;
    if (plan.t !== "fill_bucket")
        rt.fill = undefined;
    workTick(rt, plan, p);
    if (rt.seq)
        seqTick(rt);
    return true;
}
export function workTick(rt, plan, p) {
    switch (plan.t) {
        case "gather":
            gatherTick(rt, plan.res, plan.count, p, plan.optional);
            return;
        case "craft_planks":
            craftPlanks(rt, plan.logs);
            return;
        case "craft_sticks":
            craftSticks(rt, plan.crafts);
            return;
        case "craft_table":
            craftTableItem(rt);
            return;
        case "place_table":
            placeStation(rt, "table");
            return;
        case "place_furnace":
            placeStation(rt, "furnace");
            return;
        case "craft_goal":
            craftGoal(rt, plan.goal);
            return;
        case "craft_furnace":
            craftFurnace(rt);
            return;
        case "smelt":
            smelt(rt, plan.count, plan.input, plan.output, plan.fuel);
            return;
        case "craft_item":
            craftItem(rt, plan);
            return;
        case "fill_bucket":
            fillTick(rt, p);
            return;
        case "done":
            holdStill(rt);
            if (p)
                face(rt.e, p.getHeadLocation());
            return;
    }
}

/**
 * A log that's part of something built (a village house, an outpost, someone's base) rather than a
 * tree: left alone. A tree's trunk ends in leaves.
 */
const BUILT_RE = /(_planks|cobblestone|glass|_stairs|_fence|_slab|_door|_wool|_carpet)$/;
function builtLog(dim, q) {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
        if (BUILT_RE.test(blockIdAt(dim, { x: q.x + dx, y: q.y + dy, z: q.z + dz })))
            return true;
    }
    // up the trunk: leaves at the top (or next to it) = a tree
    for (let dy = 1; dy <= 14; dy++) {
        const c = { x: q.x, y: q.y + dy, z: q.z };
        const id = blockIdAt(dim, c);
        if (id.endsWith("_log") || id.endsWith("_wood"))
            continue;
        if (id.includes("leaves"))
            return false;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            if (blockIdAt(dim, { x: c.x + dx, y: c.y - 1, z: c.z + dz }).includes("leaves") || blockIdAt(dim, { x: c.x + dx, y: c.y, z: c.z + dz }).includes("leaves"))
                return false;
        }
        return true;
    }
    return false;
}
