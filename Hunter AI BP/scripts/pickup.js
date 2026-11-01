import { world } from "@minecraft/server";
import { isFreshDrop, setAI, setBlocking } from "./actions.js";
import { checkOwned } from "./adv.js";
import { isBridgeBlock, isBuildingItem, isLog } from "./blocks.js";
import { FOOD } from "./vitals.js";
import { CFG, DEATH_TAG, THROWN_TAG } from "./config.js";
import { goalNear } from "./pathfind.js";
import { buildingCount, collect, invAdd, logCount } from "./session.js";
import { alive, dist, dlog, now, sound } from "./util.js";
/**
 * Picking things up like a player: anything useful it walks over gets grabbed, and for good stuff
 * (better tools/armor, end crystals, golden apples...) it goes a few blocks out of its way.
 * Better gear is put on straight away.
 */
const TOOL_RE = /^minecraft:(wooden|stone|iron|golden|diamond|netherite)_(sword|pickaxe|axe|shovel)$/;
const TOOL_TIER = { wooden: 1, golden: 1, stone: 2, iron: 3, diamond: 4, netherite: 5 };
const ARMOR_RE = /^minecraft:(leather|chainmail|iron|diamond|netherite)_(helmet|chestplate|leggings|boots)$/;
const ARMOR_TIER = { leather: 1, chainmail: 2, iron: 3, diamond: 4, netherite: 5 };
const ARMOR_SLOT = { helmet: "helmet", chestplate: "chest", leggings: "legs", boots: "feet" };
/** Diamond and netherite gear beats anything else lying around (it's worth dropping everything for). */
export const PREMIUM = 300;
function gearValue(tier) {
    return tier >= 4 ? PREMIUM + tier * 10 : 100 + tier * 10;
}
/** How much the mob wants this item (0 = leave it). */
export function itemValue(rt, id) {
    const s = rt.s;
    const g = s.gear;
    const runner = s.kind === "runner" || s.kind === "player";
    let m = TOOL_RE.exec(id);
    if (m) {
        const tier = TOOL_TIER[m[1]];
        return tier > g[m[2]] ? gearValue(tier) : 0;
    }
    m = ARMOR_RE.exec(id);
    if (m) {
        const tier = ARMOR_TIER[m[1]];
        return tier > g[ARMOR_SLOT[m[2]]] ? gearValue(tier) : 0;
    }
    switch (id) {
        case "minecraft:shield":
            return g.shield ? 0 : 80;
        case "minecraft:bucket":
            return g.bucket < 1 ? 50 : 0;
        case "minecraft:water_bucket":
            return g.bucket < 2 ? 60 : 0;
        case "minecraft:end_crystal":
            return 90;
        case "minecraft:bed":
            return runner ? 60 : 0;
        case "minecraft:obsidian":
            return 40;
        case "minecraft:golden_apple":
            return 90;
        case "minecraft:enchanted_golden_apple":
            return 95;
        case "minecraft:dragon_egg":
            return 95;
        case "minecraft:diamond":
            return 60;
        case "minecraft:iron_ingot":
        case "minecraft:raw_iron":
        case "minecraft:gold_ingot":
        case "minecraft:raw_gold":
            return 30;
        case "minecraft:coal":
            return runner ? 20 : 4;
        case "minecraft:bow":
            return runner && !g.bow ? 60 : 0;
        case "minecraft:flint_and_steel":
            return runner && !g.fns ? 50 : 0;
        case "minecraft:blaze_rod":
        case "minecraft:ender_pearl":
        case "minecraft:ender_eye":
            return runner ? 70 : 0;
        case "minecraft:wither_skeleton_skull":
            return runner ? 90 : 0;
        case "minecraft:string":
        case "minecraft:flint":
        case "minecraft:apple":
            return runner ? 20 : 0;
        case "minecraft:soul_sand":
            return runner ? 15 : 0;
        case "minecraft:crafting_table":
        case "minecraft:furnace":
            return 4;
    }
    if (FOOD[id])
        return ((s.food ?? 10) <= 6 ? 40 : 12) + FOOD[id]; // food for the road (worth a detour when hungry)
    // wood and blocks: worth a detour while it's short on them, otherwise grabbed in passing
    if (isLog(id))
        return logCount(s) < 8 ? 35 : 8;
    if (id.endsWith("_planks"))
        return 8;
    if (isBridgeBlock(id)) {
        const n = buildingCount(s);
        return n < CFG.STOCKPILE_MIN ? 32 : n < CFG.STOCKPILE_MAX ? 8 : 0;
    }
    return 0;
}
function upgradeSound(rt, id) {
    const snd = id.includes("netherite") ? "armor.equip_netherite"
        : id.includes("diamond") ? "armor.equip_diamond"
            : id.includes("iron") ? "armor.equip_iron"
                : id.includes("chainmail") ? "armor.equip_chain"
                    : id.includes("leather") ? "armor.equip_leather" : "armor.equip_generic";
    sound(rt.e.dimension, snd, rt.e.location, 0.9, 1);
}
/** Take an item entity: gear goes on, everything else into its stash. */
export function takeItem(rt, item) {
    let id = "";
    let amount = 0;
    try {
        const st = item.getComponent("minecraft:item")?.itemStack;
        if (!st)
            return false;
        id = st.typeId;
        amount = st.amount;
    }
    catch {
        return false;
    }
    const s = rt.s;
    const g = s.gear;
    let equipped = false;
    let m = TOOL_RE.exec(id);
    if (m) {
        const slot = m[2];
        const tier = TOOL_TIER[m[1]];
        if (tier > g[slot]) {
            g[slot] = tier; // swaps its old one out for this better one
            equipped = true;
            dlog(`${s.name} picked up a better ${slot}: ${id}`);
        }
    }
    else if ((m = ARMOR_RE.exec(id))) {
        const slot = ARMOR_SLOT[m[2]];
        const tier = ARMOR_TIER[m[1]];
        if (tier > g[slot]) {
            g[slot] = tier;
            equipped = true;
            dlog(`${s.name} put on ${id}`);
        }
    }
    else if (id === "minecraft:shield") {
        if (!g.shield)
            equipped = g.shield = true;
    }
    else if (id === "minecraft:bucket") {
        if (g.bucket < 1) {
            g.bucket = 1;
            equipped = true;
        }
    }
    else if (id === "minecraft:water_bucket") {
        if (g.bucket < 2) {
            g.bucket = 2;
            equipped = true;
        }
    }
    else if (id === "minecraft:bow") {
        if (!g.bow)
            equipped = g.bow = true;
    }
    else if (id === "minecraft:flint_and_steel") {
        if (!g.fns)
            equipped = g.fns = true;
    }
    else if (isBuildingItem(id)) {
        for (let i = 0; i < amount; i++)
            collect(s, id);
    }
    else {
        invAdd(s, id, amount);
    }
    try {
        item.remove();
    }
    catch {
        return false;
    }
    if (equipped)
        upgradeSound(rt, id);
    else
        sound(rt.e.dimension, "random.pop", rt.e.location, 0.4, 1.4 + Math.random() * 0.4);
    checkOwned(s);
    return true;
}
/** Items it must leave alone: gold it threw to a piglin, and (for a Hunter) a dead Hunter's loot. */
function offLimits(rt, item) {
    try {
        return item.hasTag(THROWN_TAG) || (rt.s.kind === "hunter" && item.hasTag(DEATH_TAG));
    }
    catch {
        return true;
    }
}
/**
 * Every few ticks: grab anything useful within reach, and return the best item worth walking
 * over to (if any).
 */
/** Somewhere a warden or wither is waiting: not worth the walk. */
function dangerous(dim, at) {
    try {
        return dim.getEntities({ type: "minecraft:warden", location: at, maxDistance: 18 }).length > 0 ||
            dim.getEntities({ type: "minecraft:wither", location: at, maxDistance: 14 }).length > 0;
    }
    catch {
        return false;
    }
}
export function pickupScan(rt, allowDetour) {
    const t = now();
    if (t - rt.lastPickScan < 6)
        return undefined;
    rt.lastPickScan = t;
    const e = rt.e;
    const runner = rt.s.kind === "runner" || rt.s.kind === "player";
    let items;
    try {
        items = e.dimension.getEntities({ type: "minecraft:item", location: e.location, maxDistance: runner ? CFG.PICKUP_SCAN_RUNNER : CFG.PICKUP_SCAN });
    }
    catch {
        return undefined;
    }
    if (items.length === 0)
        return undefined;
    if (dangerous(e.dimension, e.location))
        allowDetour = false;
    let best;
    let bestScore = 0;
    for (const it of items) {
        if (offLimits(rt, it) || rt.pickBlack.has(it.id))
            continue;
        let id = "";
        try {
            id = it.getComponent("minecraft:item")?.itemStack.typeId ?? "";
            if (isFreshDrop(e.dimension.id, it.location, id))
                continue; // (what it just mined: already in the bag)
        }
        catch {
            continue;
        }
        const v = itemValue(rt, id);
        if (v <= 0)
            continue;
        const d = dist(e.location, it.location);
        if (d <= 1.7) {
            takeItem(rt, it); // walked over it
            continue;
        }
        if (!allowDetour || v < CFG.PICKUP_DETOUR)
            continue;
        const score = v - d * (runner ? 2 : 3);
        if (score > bestScore) {
            bestScore = score;
            best = it;
        }
    }
    if (rt.pickBlack.size > 64)
        rt.pickBlack.clear();
    return best;
}
/**
 * Diamond / netherite tools or armor better than what it has, lying anywhere within
 * CFG.PREMIUM_SCAN blocks: returns the closest one (the bot drops what it's doing for it).
 * `foeD` = how far the player it's fighting is (right on top of it: finish that first).
 */
export function premiumScan(rt, foeD = Number.POSITIVE_INFINITY) {
    const t = now();
    if (foeD <= 3 || t - (rt.lastPremiumScan ?? -99) < 10)
        return undefined;
    rt.lastPremiumScan = t;
    const e = rt.e;
    let items;
    try {
        items = e.dimension.getEntities({ type: "minecraft:item", location: e.location, maxDistance: CFG.PREMIUM_SCAN });
    }
    catch {
        return undefined;
    }
    if (items.length === 0 || dangerous(e.dimension, e.location))
        return undefined;
    let best;
    let bestD = Number.POSITIVE_INFINITY;
    for (const it of items) {
        if (offLimits(rt, it) || rt.pickBlack.has(it.id))
            continue;
        let id = "";
        try {
            id = it.getComponent("minecraft:item")?.itemStack.typeId ?? "";
        }
        catch {
            continue;
        }
        if (itemValue(rt, id) < PREMIUM)
            continue;
        const d = dist(e.location, it.location);
        if (d <= 1.7) {
            takeItem(rt, it);
            continue;
        }
        if (d < bestD) {
            bestD = d;
            best = it;
        }
    }
    if (best)
        dlog(`${rt.s.name} spotted ${best.getComponent("minecraft:item")?.itemStack.typeId} — going for it`);
    return best;
}
/** Walk over to the item and pick it up. Returns false once there's nothing (left) to do. */
export function pickupMode(rt) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const P = rt.pick;
    if (!P)
        return false;
    const it = world.getEntity(P.id);
    if (!alive(it)) {
        rt.pick = undefined;
        return false;
    }
    const t = now();
    const d = dist(rt.e.location, it.location);
    if (d <= 1.7) {
        takeItem(rt, it);
        rt.pick = undefined;
        return false;
    }
    if (t - P.since > (P.premium ? 400 : 120)) {
        rt.pickBlack.add(P.id); // can't get to it
        rt.pick = undefined;
        return false;
    }
    const l = it.location;
    // (diamond gear: it digs and bridges its way there if it has to)
    rt.mover.go(rt, goalNear(l, 0.9, P.premium ? -3 : -2, 1), `pick:${P.id}`, { speed: CFG.RUN_SPEED });
    const st = rt.mover.tick(rt);
    if (st === "failed") {
        rt.pickBlack.add(P.id);
        rt.pick = undefined;
        return false;
    }
    return true;
}
