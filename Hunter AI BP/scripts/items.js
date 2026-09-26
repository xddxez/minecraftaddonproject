import { pick, randInt } from "./util.js";
export function emptyGear() {
    return { sword: 0, pickaxe: 0, axe: 0, shovel: 0, helmet: 0, chest: 0, legs: 0, feet: 0, shield: false, bucket: 0 };
}
export const TIER_NAME = ["no", "wooden", "stone", "iron", "diamond"];
const TOOL_MAT = ["", "wooden", "stone", "iron", "diamond"];
export function toolItem(slot, tier) {
    return tier > 0 ? `minecraft:${TOOL_MAT[tier]}_${slot}` : "";
}
const ARMOR_NAME = { helmet: "helmet", chest: "chestplate", legs: "leggings", feet: "boots" };
export function armorItem(slot, tier) {
    if (tier === 3)
        return `minecraft:iron_${ARMOR_NAME[slot]}`;
    if (tier === 4)
        return `minecraft:diamond_${ARMOR_NAME[slot]}`;
    return "";
}
export function bucketItem(g) {
    return g.bucket === 2 ? "minecraft:water_bucket" : g.bucket === 1 ? "minecraft:bucket" : "";
}
// Bedrock sword/axe damage minus the 1 damage of a bare fist.
const SWORD_BONUS = [0, 4, 5, 6, 7];
const AXE_BONUS = [0, 3, 4, 5, 6];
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
export function weaponBonus(g) {
    if (g.sword)
        return SWORD_BONUS[g.sword];
    if (g.axe)
        return AXE_BONUS[g.axe];
    return 0;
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
export function goalDone(goal, g) {
    switch (goal.kind) {
        case "tool":
            return g[goal.slot] >= goal.tier;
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
    }
    return r;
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
/** A made-up gamertag, different every spawn. */
export function randomName() {
    const a = pick(FIRST);
    const b = pick(SECOND);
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
