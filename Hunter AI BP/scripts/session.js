import { BUILDING_ITEMS, STONE_MATERIALS, isBuildingItem, isLog, isPlaceableBlock, isWoodItem } from "./blocks.js";
import { CFG } from "./config.js";
import { emptyGear, kitGear, randomName } from "./items.js";
export const RUN_GOALS = ["dragon", "diamond", "golem", "warden", "elder", "wither"];
export const RUN_GOAL_LABEL = {
    dragon: "Kill the Ender Dragon",
    diamond: "Find a diamond",
    golem: "Kill an Iron Golem",
    warden: "Kill the Warden",
    elder: "Kill an Elder Guardian",
    wither: "Kill the Wither",
};
export function newSession(id, targetId, targetName, dim, loc) {
    return {
        id,
        targetId,
        targetName,
        dim,
        loc: { x: loc.x, y: loc.y, z: loc.z },
        name: randomName(),
        hp: 20,
        inv: {},
        gear: emptyGear(),
        deaths: 0,
        kind: "hunter",
        skin: Math.random() < 0.5 ? 0 : 1,
    };
}
export function newRunSession(id, dim, loc, goal) {
    const s = newSession(id, "", "", dim, loc);
    s.kind = "runner";
    s.name = randomName(true);
    // (a spawn point up in the sky / on the Nether roof would never load: keep it inside the world)
    const maxY = dim === "minecraft:nether" ? 120 : dim === "minecraft:the_end" ? 250 : 310;
    const minY = dim === "minecraft:overworld" ? -60 : 2;
    s.run = {
        goal,
        elapsed: 0,
        spawn: { x: loc.x, y: Math.max(minY, Math.min(maxY, loc.y)), z: loc.z, dim },
        looted: [],
    };
    s.adv = [];
    s.skin = Math.random() < 0.5 ? 0 : 1;
    return s;
}
export function isRunner(s) {
    return s.kind === "runner";
}
/** Speedrunners and Players: bots that play the game themselves (not hunters). */
export function runnerLike(s) {
    return s.kind === "runner" || s.kind === "player";
}
/** A survival "Player": same machinery as a Speedrunner, its goal is just to live. */
export function newPlayerSession(id, dim, loc) {
    const s = newRunSession(id, dim, loc, "survive");
    s.kind = "player";
    s.life = { phase: "start" };
    return s;
}
/** Hard = full diamond, Impossible = full netherite (plus blocks to build with). Normal = nothing. */
export function applyKit(s, kit) {
    s.kit = kit;
    const g = kitGear(kit);
    if (!g)
        return;
    s.gear = g;
    invAdd(s, "minecraft:dirt", 64);
    invAdd(s, "minecraft:cobblestone", 32);
    if (kit === "impossible") {
        // end crystal PvP
        invAdd(s, "minecraft:end_crystal", 6);
        invAdd(s, "minecraft:obsidian", 8);
    }
}
/** Death wipes everything: the next hunter starts from nothing (or from its kit again). */
export function resetForRespawn(s) {
    s.inv = {};
    s.gear = emptyGear();
    if (!runnerLike(s))
        s.name = randomName();
    s.hp = 20;
    s.table = undefined;
    s.furnace = undefined;
    s.entityId = undefined;
    s.missingSince = undefined;
    s.pending = undefined;
    s.waterRetryAt = undefined;
    s.stocking = undefined;
    s.deaths++;
    if (runnerLike(s))
        return; // a player keeps their name (and just lost their stuff)
    if (s.kit && s.kit !== "normal")
        applyKit(s, s.kit);
}
// ---------------------------------------------------------------- inventory
export function inv(s, id) {
    return s.inv[id] ?? 0;
}
export function invAdd(s, id, n = 1) {
    if (n <= 0)
        return;
    s.inv[id] = (s.inv[id] ?? 0) + n;
}
export function invTake(s, id, n = 1) {
    const have = s.inv[id] ?? 0;
    if (have < n)
        return false;
    if (have === n)
        delete s.inv[id];
    else
        s.inv[id] = have - n;
    return true;
}
export function invSum(s, ids) {
    let t = 0;
    for (const id of ids)
        t += s.inv[id] ?? 0;
    return t;
}
/** Take n items spread across several types (in order). All-or-nothing. */
export function invTakeAny(s, ids, n) {
    if (invSum(s, ids) < n)
        return false;
    let left = n;
    for (const id of ids) {
        const take = Math.min(left, s.inv[id] ?? 0);
        if (take > 0)
            invTake(s, id, take);
        left -= take;
        if (left <= 0)
            break;
    }
    return true;
}
export function logIds(s) {
    return Object.keys(s.inv).filter((id) => isLog(id) && (s.inv[id] ?? 0) > 0);
}
export function logCount(s) {
    return invSum(s, logIds(s));
}
export function stoneCount(s) {
    return invSum(s, STONE_MATERIALS);
}
/** Wood it keeps back for crafting (planks for sticks/shield/table, a few logs to make more). */
const WOOD_KEEP = { planks: 8, logs: 4 };
const BUILDING_PRIORITY = new Map(BUILDING_ITEMS.map((id, i) => [id, i]));
/**
 * Every block in its inventory it may build with, cheapest first, and how many of each it can spend:
 * junk blocks (dirt, netherrack, stone types...) → any other full block it picked up (bricks, sandstone,
 * wool...) → spare planks → spare logs. (Wood it still needs for crafting is never spent.)
 */
export function buildingStock(s) {
    const cheap = [];
    const other = [];
    const wood = [];
    let planks = 0;
    let logs = 0;
    for (const id in s.inv) {
        const n = s.inv[id] ?? 0;
        if (n <= 0 || !isPlaceableBlock(id))
            continue;
        if (isWoodItem(id)) {
            wood.push(id);
            if (isLog(id))
                logs += n;
            else
                planks += n;
        }
        else if (BUILDING_PRIORITY.has(id))
            cheap.push(id);
        else
            other.push(id);
    }
    cheap.sort((a, b) => (BUILDING_PRIORITY.get(a) ?? 0) - (BUILDING_PRIORITY.get(b) ?? 0));
    other.sort();
    const out = [];
    for (const id of cheap)
        out.push({ id, n: s.inv[id] ?? 0 });
    for (const id of other)
        out.push({ id, n: s.inv[id] ?? 0 });
    let plankSpare = Math.max(0, planks - WOOD_KEEP.planks);
    let logSpare = Math.max(0, logs - WOOD_KEEP.logs);
    for (const id of wood) {
        if (isLog(id))
            continue;
        const n = Math.min(plankSpare, s.inv[id] ?? 0);
        if (n > 0)
            out.push({ id, n });
        plankSpare -= n;
    }
    for (const id of wood) {
        if (!isLog(id))
            continue;
        const n = Math.min(logSpare, s.inv[id] ?? 0);
        if (n > 0)
            out.push({ id, n });
        logSpare -= n;
    }
    return out;
}
export function buildingCount(s) {
    let t = 0;
    for (const b of buildingStock(s))
        t += b.n;
    return t;
}
/** The block it would place next (without using it up). */
export function peekBuildingBlock(s) {
    return buildingStock(s)[0]?.id;
}
/** Remove one building block from the stockpile and return its id. */
export function takeBuildingBlock(s) {
    const id = peekBuildingBlock(s);
    if (id)
        invTake(s, id, 1);
    return id;
}
/** Add a mined drop. Building blocks are capped per type so it doesn't hoard stacks of cobblestone. */
export function collect(s, id) {
    if (isBuildingItem(id) && inv(s, id) >= CFG.STOCKPILE_MAX)
        return;
    invAdd(s, id, 1);
}
