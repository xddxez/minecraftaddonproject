import { pick, randInt } from "./util.js";
export function emptyGear() {
    return { sword: 0, pickaxe: 0, axe: 0, shovel: 0, helmet: 0, chest: 0, legs: 0, feet: 0, shield: false, bucket: 0 };
}
export const TIER_NAME = ["no", "wooden", "stone", "iron", "diamond", "netherite"];
const TOOL_MAT = ["", "wooden", "stone", "iron", "diamond", "netherite"];
export function toolItem(slot, tier) {
    return tier > 0 ? `minecraft:${TOOL_MAT[tier]}_${slot}` : "";
}
const ARMOR_NAME = { helmet: "helmet", chest: "chestplate", legs: "leggings", feet: "boots" };
export function armorItem(slot, tier) {
    if (tier === 1)
        return `minecraft:leather_${ARMOR_NAME[slot]}`;
    if (tier === 2)
        return `minecraft:chainmail_${ARMOR_NAME[slot]}`;
    if (tier === 3)
        return `minecraft:iron_${ARMOR_NAME[slot]}`;
    if (tier === 4)
        return `minecraft:diamond_${ARMOR_NAME[slot]}`;
    if (tier === 5)
        return `minecraft:netherite_${ARMOR_NAME[slot]}`;
    return "";
}
export function bucketItem(g) {
    return g.bucket === 2 ? "minecraft:water_bucket" : g.bucket === 1 ? "minecraft:bucket" : "";
}
const GEAR_TOOL_RE = /^minecraft:(wooden|stone|iron|golden|diamond|netherite)_(sword|pickaxe|axe|shovel)$/;
const GEAR_TOOL_TIER = { wooden: 1, golden: 1, stone: 2, iron: 3, diamond: 4, netherite: 5 };
const GEAR_ARMOR_RE = /^minecraft:(leather|chainmail|iron|diamond|netherite)_(helmet|chestplate|leggings|boots)$/;
const GEAR_ARMOR_TIER = { leather: 1, chainmail: 2, iron: 3, diamond: 4, netherite: 5 };
const GEAR_ARMOR_SLOT = { helmet: "helmet", chestplate: "chest", leggings: "legs", boots: "feet" };
/**
 * Look through its bag: any tool, armor, shield, bucket, bow or flint and steel in there (from a chest,
 * a kill, anywhere) is worn / held right away if it beats what it has, and the item leaves the bag.
 * So an iron sword it looted counts as its sword: it won't go and craft a stone one.
 * Returns true if anything changed.
 */
export function absorbGear(s) {
    const g = s.gear;
    let changed = false;
    for (const id of Object.keys(s.inv)) {
        if ((s.inv[id] ?? 0) <= 0)
            continue;
        let used = false;
        let m = GEAR_TOOL_RE.exec(id);
        if (m) {
            const tier = GEAR_TOOL_TIER[m[1]];
            if (tier > g[m[2]])
                g[m[2]] = tier;
            used = true;
        }
        else if ((m = GEAR_ARMOR_RE.exec(id))) {
            const slot = GEAR_ARMOR_SLOT[m[2]];
            const tier = GEAR_ARMOR_TIER[m[1]];
            if (tier > g[slot])
                g[slot] = tier;
            used = true;
        }
        else if (id === "minecraft:shield") {
            g.shield = true;
            used = true;
        }
        else if (id === "minecraft:water_bucket") {
            g.bucket = 2;
            used = true;
        }
        else if (id === "minecraft:bucket" && g.bucket < 1) {
            g.bucket = 1;
            used = true;
        }
        else if (id === "minecraft:bow") {
            g.bow = true;
            used = true;
        }
        else if (id === "minecraft:flint_and_steel") {
            g.fns = true;
            used = true;
        }
        if (used) {
            delete s.inv[id];
            changed = true;
        }
    }
    return changed;
}
export function hasWeapon(g) {
    return g.sword > 0 || g.axe > 0;
}
export function weaponItem(g) {
    if (g.sword)
        return toolItem("sword", g.sword);
    if (g.axe)
        return toolItem("axe", g.axe);
    return "";
}
// Bedrock attack damage of each tool (wooden/golden, stone, iron, diamond, netherite); a bare hand is 1.
const HELD_RE = /^minecraft:(wooden|golden|stone|iron|diamond|netherite)_(sword|axe|pickaxe|shovel|hoe)$/;
const HELD_TIER = { wooden: 0, golden: 0, stone: 1, iron: 2, diamond: 3, netherite: 4 };
const HELD_DMG = {
    sword: [5, 6, 7, 8, 9],
    axe: [4, 5, 6, 7, 8],
    pickaxe: [2, 3, 4, 5, 6],
    shovel: [2, 3, 4, 5, 6],
    hoe: [2, 3, 4, 5, 6],
};
/** How hard a hit with this item in hand is, like a player's (1 to 9). */
export function heldDamage(itemId) {
    const m = HELD_RE.exec(itemId ?? "");
    return m ? HELD_DMG[m[2]][HELD_TIER[m[1]]] : 1;
}
const T = (slot, tier) => ({ kind: "tool", slot, tier });
const A = (slot, tier) => ({ kind: "armor", slot, tier });
/** The whole progression, in order. Stops after diamond. */
export const PLAN = [
    // wood (no hoe)
    T("sword", 1), T("axe", 1), T("pickaxe", 1), T("shovel", 1),
    // stone
    T("sword", 2), T("pickaxe", 2), T("axe", 2), T("shovel", 2),
    // iron: sword, pickaxe, axe first, then shield and bucket (filled from a real water source)
    T("sword", 3), T("pickaxe", 3), T("axe", 3), { kind: "shield" }, { kind: "bucket" }, { kind: "fill" },
    A("chest", 3), A("legs", 3), A("helmet", 3), A("feet", 3), T("shovel", 3),
    // diamond
    T("sword", 4), T("pickaxe", 4), A("chest", 4), A("legs", 4), A("helmet", 4), A("feet", 4), T("axe", 4), T("shovel", 4),
];
/** Speedrunner gear, in order (the goal decides how far down the list it has to get). */
export const RUN_PLAN_WOOD = [T("pickaxe", 1), T("sword", 1), T("axe", 1), T("shovel", 1)];
export const RUN_PLAN_STONE = [T("pickaxe", 2), T("sword", 2), T("axe", 2), T("shovel", 2)];
export const RUN_PLAN_IRON = [
    T("pickaxe", 3), T("sword", 3), { kind: "bucket" }, { kind: "fill" }, { kind: "shield" }, { kind: "fns" }, { kind: "bow" },
];
export const RUN_PLAN_DIAMOND = [
    T("pickaxe", 4), T("sword", 4), A("chest", 4), A("legs", 4), A("helmet", 4), A("feet", 4), T("axe", 4), T("shovel", 4),
];
/** Diamond gear, in the order it's worth making, with its cost in diamonds. */
const DIAMOND_ORDER = [
    ["sword", 2], ["pickaxe", 3], ["chest", 8], ["legs", 7], ["helmet", 5], ["feet", 4], ["axe", 3], ["shovel", 1],
];
/**
 * Diamonds in the bag (mined, looted, or off someone it killed) go straight into diamond gear —
 * best piece first. `spare` = how many of them it may use (default: all). Returns what it made.
 */
export function diamondUpgrade(s, spare) {
    let have = Math.min(s.inv["minecraft:diamond"] ?? 0, spare ?? Number.POSITIVE_INFINITY);
    const made = [];
    for (const [slot, cost] of DIAMOND_ORDER) {
        if (s.gear[slot] >= 4 || have < cost)
            continue;
        s.gear[slot] = 4;
        have -= cost;
        s.inv["minecraft:diamond"] -= cost;
        if (s.inv["minecraft:diamond"] <= 0)
            delete s.inv["minecraft:diamond"];
        made.push(slot);
    }
    return made;
}
export function goalDone(goal, g) {
    switch (goal.kind) {
        case "fns":
            return !!g.fns;
        case "bow":
            return !!g.bow;
        case "tool": {
            if (g[goal.slot] >= goal.tier)
                return true;
            // with diamond / netherite gear already in hand, wooden and stone tools are a waste of time
            const best = Math.max(g.sword, g.pickaxe, g.axe, g.shovel);
            return best >= 4 && goal.tier <= 2 && (goal.slot !== "sword" || g.axe >= 3);
        }
        case "armor":
            return g[goal.slot] >= goal.tier;
        case "shield":
            return g.shield;
        case "bucket":
            return g.bucket >= 1;
        case "fill":
            return g.bucket >= 2;
    }
}
export function applyGoal(goal, g) {
    switch (goal.kind) {
        case "fns":
            g.fns = true;
            break;
        case "bow":
            g.bow = true;
            break;
        case "tool":
            g[goal.slot] = Math.max(g[goal.slot], goal.tier);
            break;
        case "armor":
            g[goal.slot] = Math.max(g[goal.slot], goal.tier);
            break;
        case "shield":
            g.shield = true;
            break;
        case "bucket":
            g.bucket = Math.max(g.bucket, 1);
            break;
        case "fill":
            g.bucket = 2;
            break;
    }
}
export function goalItem(goal) {
    switch (goal.kind) {
        case "fns":
            return "minecraft:flint_and_steel";
        case "bow":
            return "minecraft:bow";
        case "tool":
            return toolItem(goal.slot, goal.tier);
        case "armor":
            return armorItem(goal.slot, goal.tier);
        case "shield":
            return "minecraft:shield";
        case "bucket":
            return "minecraft:bucket";
        case "fill":
            return "minecraft:water_bucket";
    }
}
export function goalLabel(goal) {
    switch (goal.kind) {
        case "fns":
            return "flint and steel";
        case "bow":
            return "bow";
        case "tool":
        case "armor":
            return `${TIER_NAME[goal.tier]} ${goal.slot}`;
        case "shield":
            return "shield";
        case "bucket":
            return "bucket";
        case "fill":
            return "water bucket";
    }
}
export function goalTier(goal) {
    return goal.kind === "tool" || goal.kind === "armor" ? goal.tier : 3;
}
const MAT_BY_TIER = ["planks", "planks", "stone", "iron", "diamond"];
const TOOL_COST = { sword: 2, pickaxe: 3, axe: 3, shovel: 1 };
const TOOL_STICKS = { sword: 1, pickaxe: 2, axe: 2, shovel: 2 };
const ARMOR_COST = { helmet: 5, chest: 8, legs: 7, feet: 4 };
/** Vanilla recipe costs. */
export function recipe(goal) {
    const r = {};
    switch (goal.kind) {
        case "tool":
            r[MAT_BY_TIER[goal.tier]] = TOOL_COST[goal.slot];
            r.stick = TOOL_STICKS[goal.slot];
            break;
        case "armor":
            r[MAT_BY_TIER[goal.tier]] = ARMOR_COST[goal.slot];
            break;
        case "shield":
            r.planks = 6;
            r.iron = 1;
            break;
        case "bucket":
            r.iron = 3;
            break;
        case "fill":
            break;
        case "fns":
            r.iron = 1;
            r.flint = 1;
            break;
        case "bow":
            r.stick = 3;
            r.string = 3;
            break;
    }
    return r;
}
export const KITS = ["normal", "hard", "impossible"];
export function parseKit(s) {
    const k = (s ?? "").trim().toLowerCase();
    if (k === "normal" || k === "easy" || k === "1")
        return "normal";
    if (k === "hard" || k === "diamond" || k === "2")
        return "hard";
    if (k === "impossible" || k === "netherite" || k === "3")
        return "impossible";
    return undefined;
}
/** Hard = full diamond, Impossible = full netherite. Normal starts with nothing. */
export function kitGear(kit) {
    if (kit === "normal")
        return undefined;
    const t = kit === "hard" ? 4 : 5;
    return { sword: t, pickaxe: t, axe: t, shovel: t, helmet: t, chest: t, legs: t, feet: t, shield: true, bucket: 2 };
}
export function equipSound(goal) {
    if (goal.kind === "armor")
        return goal.tier === 4 ? "armor.equip_diamond" : "armor.equip_iron";
    return "random.pop";
}
// ---------------------------------------------------------------- names
const FIRST = [
    "Shadow", "Blaze", "Frost", "Night", "Iron", "Stone", "Ghost", "Pixel", "Crafty", "Ender", "Storm", "Dusk",
    "Rogue", "Venom", "Grim", "Silent", "Hollow", "Rust", "Ash", "Wolf", "Raven", "Viper", "Cobble", "Lava",
    "Creeper", "Obsidian", "Echo", "Nova", "Onyx", "Cinder", "Toxic", "Feral",
];
const SECOND = [
    "Hunter", "Stalker", "Miner", "Slayer", "Walker", "Runner", "Digger", "Crafter", "Reaper", "Seeker", "Tracker",
    "Fang", "Blade", "Knight", "Wraith", "Brute", "Striker", "Chaser", "Ranger", "Prowler",
];
const RUN_SECOND = [
    "Runner", "Speed", "Rush", "Dash", "Sprint", "Pearl", "Bolt", "Flash", "Zoom", "Blitz", "Swift", "Frames", "Any",
];
/** A made-up gamertag, different every spawn. */
export function randomName(runner = false) {
    const a = pick(FIRST);
    const b = pick(runner ? RUN_SECOND : SECOND);
    const num = String(randInt(1, 99)).padStart(randInt(1, 2), "0");
    switch (randInt(0, 5)) {
        case 0:
            return `${a}${b}${num}`;
        case 1:
            return `${a}_${b}`;
        case 2:
            return `xX_${a}${b}_Xx`;
        case 3:
            return `${a.toLowerCase()}${b}${num}`;
        case 4:
            return `The${a}${b}`;
        default:
            return `${a}${b}_${randInt(100, 999)}`;
    }
}
