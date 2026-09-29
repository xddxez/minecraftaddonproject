import { EquipmentSlot, ItemStack, world } from "@minecraft/server";
import { holdStill, swing } from "./actions.js";
import { THROWN_TAG } from "./config.js";
import { protectHouse } from "./doors.js";
import { blueprint, ensureStation } from "./house.js";
import { runtimeOf, say } from "./sessions.js";
import { clanMates } from "./team.js";
import { inv, invAdd, invTake } from "./session.js";
import { travelTo } from "./travel.js";
import { alive, blockIdAt, dist, distH, dlog, face, now, sound } from "./util.js";
import { gatherTick, workTick } from "./work.js";
/**
 * More for the Player bots:
 * - requests from real players ("diamonds" in chat: a few of them mine some and bring them over)
 * - iron for everybody: they mine and smelt iron and hand out iron armor + tools until every bot
 *   (Hunters, Speedrunners, Players) and every real player has a set
 * - fixing their house when blocks go missing
 * - a 50 block glass skyscraper next to the house (stairs inside, lights every few floors)
 * - un-sticking themselves when they haven't gotten anywhere for a while
 */
function task(rt, label) {
    if (rt.runner)
        rt.runner.task = label;
}
function playerById(id) {
    for (const p of world.getAllPlayers())
        if (p.id === id)
            return p;
    return undefined;
}
/** Hand items to someone: a real player gets them tossed at their feet, a bot gets them in its bag. */
function toss(rt, p, items) {
    face(rt.e, p.getHeadLocation());
    swing(rt);
    for (const [id, n] of items) {
        try {
            const it = p.dimension.spawnItem(new ItemStack(id, n), { x: p.location.x, y: p.location.y + 0.5, z: p.location.z });
            it.addTag(THROWN_TAG);
        }
        catch {
            /* ignore */
        }
    }
    sound(rt.e.dimension, "random.pop", p.location, 0.8, 1);
}
/** Walk over to a real player. True once it's next to them. */
function goTo(rt, p, key) {
    if (p.dimension.id !== rt.e.dimension.id)
        return false;
    if (dist(rt.e.location, p.location) <= 3.5)
        return true;
    travelTo(rt, p.location, `${key}:${Math.floor(p.location.x / 4)},${Math.floor(p.location.z / 4)}`, { r: 3, dy: 3 });
    return false;
}
// ---------------------------------------------------------------- requests
export function requestTask(rt) {
    const s = rt.s;
    const Q = s.life?.request;
    if (!Q)
        return false;
    const p = playerById(Q.pid);
    if (!p || now() - Q.since > 24000) {
        s.life.request = undefined;
        return false;
    }
    if (Q.what === "diamond") {
        if (inv(s, "minecraft:diamond") < Q.count) {
            task(rt, `mining diamonds for ${Q.name}`);
            gatherTick(rt, "diamond", Q.count - inv(s, "minecraft:diamond"), undefined);
            return true;
        }
        task(rt, `bringing diamonds to ${Q.name}`);
        if (!goTo(rt, p, "req"))
            return true;
        const n = inv(s, "minecraft:diamond");
        invTake(s, "minecraft:diamond", n);
        toss(rt, p, [["minecraft:diamond", n]]);
        say(`<${s.name}> here you go ${Q.name}, ${n} diamonds`);
        s.life.request = undefined;
        return true;
    }
    // "armor": the outfit task below handles them first
    s.life.outfitFirst = Q.pid;
    s.life.request = undefined;
    return false;
}
// ---------------------------------------------------------------- iron for everyone
const SET_IRON = 24 + 2 + 3; // helmet 5, chest 8, legs 7, boots 4, sword 2, pickaxe 3
const OUTFIT_DP = "hunter:outfitted";
function outfitted() {
    try {
        const raw = world.getDynamicProperty(OUTFIT_DP);
        return typeof raw === "string" ? JSON.parse(raw) : [];
    }
    catch {
        return [];
    }
}
function markOutfitted(id) {
    const l = outfitted();
    l.push(id);
    try {
        world.setDynamicProperty(OUTFIT_DP, JSON.stringify(l.slice(-300)));
    }
    catch {
        /* ignore */
    }
}
const IRONISH = /(iron|diamond|netherite)_/;
function playerHasIron(p) {
    try {
        const eq = p.getComponent("minecraft:equippable");
        for (const slot of [EquipmentSlot.Head, EquipmentSlot.Chest, EquipmentSlot.Legs, EquipmentSlot.Feet]) {
            const it = eq?.getEquipment(slot);
            if (!it || !IRONISH.test(it.typeId))
                return false;
        }
        return true;
    }
    catch {
        return false;
    }
}
function botNeedsIron(x) {
    const g = x.gear;
    return Math.min(g.helmet, g.chest, g.legs, g.feet, g.sword, g.pickaxe) < 3;
}
/** Who still needs iron gear: (the one who asked first), then the closest. */
function nextToOutfit(rt) {
    const s = rt.s;
    const done = outfitted();
    const here = rt.e.location;
    let best;
    let bd = Number.POSITIVE_INFINITY;
    // (only its own clan: clans gear up their members, nobody else)
    for (const x of clanMates(s)) {
        if (!botNeedsIron(x))
            continue;
        const r = runtimeOf(x.id);
        if (!r || !alive(r.e) || r.e.dimension.id !== rt.e.dimension.id)
            continue;
        const d = dist(r.e.location, here);
        if (d < bd && d < 200) {
            bd = d;
            best = { bot: x, rt: r };
        }
    }
    return best;
}
/** Iron: mine it, smelt it. True while busy getting `need` ingots. */
function ironFor(rt, need) {
    const s = rt.s;
    const ingots = inv(s, "minecraft:iron_ingot");
    if (ingots >= need)
        return false;
    const raw = inv(s, "minecraft:raw_iron");
    if (ingots + raw < need) {
        task(rt, `mining iron for armor (${ingots + raw}/${need})`);
        gatherTick(rt, "iron", need - ingots - raw, undefined);
        return true;
    }
    const fuel = Math.ceil(raw / 8);
    if (inv(s, "minecraft:coal") < fuel) {
        task(rt, "getting coal to smelt iron");
        workTick(rt, { t: "gather", res: "coal", count: fuel - inv(s, "minecraft:coal") }, undefined);
        return true;
    }
    task(rt, `smelting iron for armor (${raw})`);
    if (!ensureStation(rt, "furnace"))
        return true;
    workTick(rt, { t: "smelt", count: raw, input: "minecraft:raw_iron", output: "minecraft:iron_ingot", fuel }, undefined);
    return true;
}
/** Make iron armor + tools for everyone who doesn't have them yet. True while busy. */
export function outfitTask(rt) {
    const s = rt.s;
    const L = s.life;
    const t = now();
    if (t - (L.lastOutfitLook ?? -9999) < 200 && !L.outfit)
        return false;
    L.lastOutfitLook = t;
    const who = nextToOutfit(rt);
    if (!who) {
        L.outfit = undefined;
        L.outfitFirst = undefined;
        return false;
    }
    L.outfit = true;
    if (ironFor(rt, SET_IRON))
        return true;
    const x = who.bot;
    const r = who.rt;
    task(rt, `bringing iron gear to ${x.name}`);
    if (dist(rt.e.location, r.e.location) > 3.5) {
        travelTo(rt, r.e.location, `outfit:${Math.floor(r.e.location.x / 4)},${Math.floor(r.e.location.z / 4)}`, { r: 3, dy: 3 });
        return true;
    }
    invTake(s, "minecraft:iron_ingot", SET_IRON);
    const g = x.gear;
    for (const k of ["helmet", "chest", "legs", "feet", "sword", "pickaxe"])
        g[k] = Math.max(g[k], 3);
    face(rt.e, r.e.getHeadLocation());
    swing(rt);
    sound(rt.e.dimension, "random.pop", r.e.location, 0.8, 1);
    say(`<${s.name}> ${x.name}, here's some iron gear`);
    dlog(`${s.name} outfitted ${x.name}`);
    return true;
}
// ---------------------------------------------------------------- repairs
/** Every minute: blocks of its house gone (broken, blown up)? It builds it back up. */
export function checkHouse(rt, H) {
    const t = now();
    if (!H?.built || t - (H.checked ?? -9999) < 1200)
        return;
    H.checked = t;
    const dim = rt.e.dimension;
    if (H.dim !== dim.id)
        return;
    let missing = 0;
    for (const b of blueprint()) {
        if (b.item === "minecraft:torch")
            continue;
        const cur = blockIdAt(dim, { x: H.x + b.x, y: H.y + b.y, z: H.z + b.z });
        if (cur === "")
            return; // (not loaded)
        if (cur === "minecraft:air")
            missing++;
    }
    if (missing >= 2) {
        H.built = false;
        H.i = 0;
        H.cleared = true;
        say(`<${rt.s.name}> someone wrecked my house... rebuilding it`);
    }
}
// ---------------------------------------------------------------- the skyscraper
const TW = 7; // 7 × 7, 50 high
const TH = 50;
/** The tower: stone brick corners, glass walls, a floor every 5 levels with a stairwell, lights. */
function towerPlan() {
    const out = [];
    // spiral stairs around the inside ring (5 × 5 ring, 16 cells), one step up per cell
    const ring = [];
    for (let x = 1; x <= 5; x++)
        ring.push([x, 1, 1]); // (dx, dz, facing: 1 = going +x)
    for (let z = 2; z <= 5; z++)
        ring.push([5, z, 3]);
    for (let x = 4; x >= 1; x--)
        ring.push([x, 5, 0]);
    for (let z = 4; z >= 2; z--)
        ring.push([1, z, 2]);
    const DIRS = [1, 0, 3, 2]; // weirdo_direction for each leg
    for (let y = 0; y < TH; y++) {
        for (let x = 0; x < TW; x++) {
            for (let z = 0; z < TW; z++) {
                const edge = x === 0 || x === TW - 1 || z === 0 || z === TW - 1;
                const corner = (x === 0 || x === TW - 1) && (z === 0 || z === TW - 1);
                if (y === 0) {
                    out.push({ x, y, z, item: "minecraft:stone_bricks" });
                    continue;
                }
                if (edge) {
                    if (x === 3 && z === 0 && y <= 2)
                        continue; // the way in
                    out.push({ x, y, z, item: corner ? "minecraft:stone_bricks" : y % 5 === 0 ? "minecraft:stone_bricks" : "minecraft:glass" });
                    continue;
                }
                // lights in the ceiling corners of each floor
                if (y % 5 === 4 && (x === 2 || x === 4) && (z === 2 || z === 4))
                    out.push({ x, y, z, item: "minecraft:glowstone" });
            }
        }
        // the stair for this level
        const k = (y - 1 + ring.length * 4) % ring.length;
        if (y >= 1) {
            const [sx, sz, leg] = ring[k];
            out.push({ x: sx, y, z: sz, item: "minecraft:stone_brick_stairs", states: { weirdo_direction: DIRS[leg], upside_down_bit: false }, stair: true });
        }
    }
    // a roof with a light on top
    for (let x = 0; x < TW; x++)
        for (let z = 0; z < TW; z++)
            out.push({ x, y: TH, z, item: x === 3 && z === 3 ? "minecraft:glowstone" : "minecraft:stone_bricks" });
    // build it bottom-up: by height, then the stairs first on each level
    out.sort((a, b) => a.y - b.y || (b.stair ? 1 : 0) - (a.stair ? 1 : 0));
    return out;
}
let planCache;
/** Once the house is up and it has gear: a skyscraper next to it. Returns true while it's building. */
export function towerTask(rt, H) {
    const s = rt.s;
    const L = s.life;
    if (!H?.built || L.towerDone)
        return false;
    if (s.teamRole === "help")
        return false; // (one per team)
    const dim = rt.e.dimension;
    if (H.dim !== dim.id || distH(rt.e.location, H) > 120)
        return false;
    const T = (L.tower = L.tower ?? { x: H.x + 10, y: H.y, z: H.z, i: 0, dim: H.dim });
    protectHouse(s.id + ":tower", { x: T.x, y: T.y, z: T.z, dim: T.dim, h: TH + 1 });
    const plan = (planCache = planCache ?? towerPlan());
    // one block every 2 ticks, from wherever it can reach (it walks up its own stairs)
    const t = now();
    task(rt, `building a skyscraper (${Math.round((T.i / plan.length) * 100)}%)`);
    while (T.i < plan.length) {
        const b = plan[T.i];
        const c = { x: T.x + b.x, y: T.y + b.y, z: T.z + b.z };
        // (a new level: clear the inside first — hills, trees)
        if (b.y >= 1 && T.clearedY !== b.y) {
            T.clearedY = b.y;
            for (let x = 1; x < TW - 1; x++)
                for (let z = 1; z < TW - 1; z++) {
                    try {
                        const q = dim.getBlock({ x: T.x + x, y: T.y + b.y, z: T.z + z });
                        if (q && q.typeId !== "minecraft:air" && !q.typeId.includes("stairs") && q.typeId !== "minecraft:glowstone")
                            q.setType("minecraft:air");
                    }
                    catch {
                        /* ignore */
                    }
                }
        }
        const cur = blockIdAt(dim, c);
        if (cur === b.item) {
            T.i++;
            continue;
        }
        // stand near the level it's building: on the stairs just below
        const tgt = { x: T.x + 3.5, y: T.y + Math.max(1, b.y - 2), z: T.z + 3.5 };
        let stand = tgt;
        if (b.y > 2) {
            const prev = plan.find((q) => q.stair && q.y === Math.max(1, b.y - 1));
            if (prev)
                stand = { x: T.x + prev.x + 0.5, y: T.y + prev.y + 1, z: T.z + prev.z + 0.5 };
        }
        if (dist(rt.e.location, center(c)) > 7) {
            if (T.lastI !== T.i) {
                T.lastI = T.i;
                T.stallSince = t;
            }
            travelTo(rt, stand, `tower:${b.y}`, { r: 2, dy: 2 });
            // (the path up its own spiral stairs is fiddly: after a few seconds it just steps up there)
            if (t - (T.stallSince ?? t) > 100) {
                try {
                    rt.e.teleport(stand);
                }
                catch {
                    /* ignore */
                }
                T.stallSince = t;
            }
            return true;
        }
        if (t % 2 !== 0)
            return true;
        try {
            const blk = dim.getBlock(c);
            if (blk) {
                if (b.states) {
                    try {
                        blk.setPermutation(BlockPermutationOf(b.item, b.states));
                    }
                    catch {
                        blk.setType(b.item);
                    }
                }
                else
                    blk.setType(b.item);
            }
        }
        catch {
            /* ignore */
        }
        rt.handHold = { item: b.item, until: t + 4 };
        face(rt.e, center(c));
        swing(rt);
        if (t % 6 === 0)
            sound(dim, b.item.includes("glass") ? "random.glass" : "dig.stone", center(c), 0.6, 1);
        T.i++;
        return true;
    }
    L.towerDone = true;
    say(`<${s.name}> finished my skyscraper! 50 blocks tall`);
    holdStill(rt);
    return false;
}
function center(c) {
    return { x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5 };
}
import { BlockPermutation } from "@minecraft/server";
function BlockPermutationOf(id, states) {
    return BlockPermutation.resolve(id, states);
}
// ---------------------------------------------------------------- getting unstuck
/** Hasn't gotten 3 blocks anywhere in a minute: forget what it was doing and pick something new. */
export function unstuckTick(rt) {
    const s = rt.s;
    const L = s.life;
    const t = now();
    const here = rt.e.location;
    if (!L.stuckAt || dist(here, L.stuckAt) > 3) {
        L.stuckAt = { x: here.x, y: here.y, z: here.z };
        L.stuckSince = t;
        return;
    }
    if (t - L.stuckSince < 1200 || /at home for the night|home for the night|skyscraper|waiting|defending|guarding|talking/.test(rt.runner?.task ?? ""))
        return;
    dlog(`${s.name} was stuck (${rt.runner?.task}) — starting over`);
    L.stuckSince = t;
    L.stuckCount = (L.stuckCount ?? 0) + 1;
    // drop the current job
    rt.gather = undefined;
    rt.seq = undefined;
    rt.mining = undefined;
    L.trip = undefined;
    L.wolfTarget = undefined;
    L.lastWolfLook = t;
    try {
        rt.mover?.reset?.();
    }
    catch {
        /* ignore */
    }
    // really stuck (walled in, in a hole): hop up out of it, like a player would pillar out
    if (L.stuckCount % 3 === 0) {
        try {
            const top = rt.e.dimension.getTopmostBlock({ x: Math.floor(here.x), z: Math.floor(here.z) });
            if (top && top.y + 1 - here.y < 24)
                rt.e.teleport({ x: here.x, y: top.y + 1, z: here.z });
        }
        catch {
            /* ignore */
        }
    }
}
export { invAdd };
