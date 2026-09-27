import { CFG } from "./config.js";
import { PLAN, absorbGear, goalDone, goalLabel, goalTier, recipe } from "./items.js";
import { buildingCount, inv, invSum, logCount, stoneCount } from "./session.js";
export const STICK = "minecraft:stick";
export const TABLE = "minecraft:crafting_table";
export const FURNACE = "minecraft:furnace";
export const RAW_IRON = "minecraft:raw_iron";
export const INGOT = "minecraft:iron_ingot";
export const DIAMOND = "minecraft:diamond";
export function plankIds(s) {
    return Object.keys(s.inv).filter((k) => k.endsWith("_planks") && (s.inv[k] ?? 0) > 0);
}
export function plankCount(s) {
    return invSum(s, plankIds(s));
}
/** First thing on the progression list that isn't done yet. */
export function firstGoal(s, t) {
    for (const g of PLAN) {
        if (goalDone(g, s.gear))
            continue;
        if (g.kind === "fill" && s.waterRetryAt !== undefined && t < s.waterRetryAt)
            continue;
        return g;
    }
    return undefined;
}
export function fullyGeared(s) {
    return PLAN.every((g) => g.kind === "fill" || goalDone(g, s.gear));
}
/** How much of a material the next few goals need, so it gathers a sensible batch in one trip. */
function batchNeed(s, mat, cap) {
    let sum = 0;
    for (const g of PLAN) {
        if (goalDone(g, s.gear) || g.kind === "fill")
            continue;
        const r = recipe(g);
        const n = r[mat] ?? 0;
        if (n === 0) {
            if (sum > 0)
                break; // stop at the first goal of a different material
            continue;
        }
        sum += n;
        if (sum >= cap)
            break;
    }
    return sum;
}
/** Decide the next small step toward the next piece of gear. */
export function nextPlan(s, tableNear, furnaceNear, t, restock = false) {
    absorbGear(s); // gear already in the bag counts as owned

    // Building blocks for pillars, bridges and hiding: once it has a shovel it digs a big pile of
    // dirt (and tops it up whenever it runs low).
    const blocks = buildingCount(s);
    if (blocks >= CFG.STOCKPILE_TARGET)
        s.stocking = false;
    else if (blocks < CFG.STOCKPILE_MIN && (s.gear.shovel >= 1 || s.gear.pickaxe >= 1 || restock))
        s.stocking = true; // (it always wants a stack of blocks for bridging and pillaring)
    if (restock)
        return { t: "gather", res: "dirt", count: Math.max(8, CFG.STOCKPILE_TARGET - blocks) };
    const goal = firstGoal(s, t);
    if (goal && goal.kind === "fill")
        return { t: "fill_bucket" };
    if (s.stocking && !tableNear && !furnaceNear) {
        return { t: "gather", res: "dirt", count: CFG.STOCKPILE_TARGET - blocks };
    }
    if (!goal)
        return { t: "done" };
    const r = recipe(goal);
    const haveTable = tableNear || inv(s, TABLE) > 0;
    // sticks and planks come from logs
    const stickShort = Math.max(0, (r.stick ?? 0) - inv(s, STICK));
    const stickCrafts = Math.ceil(stickShort / 4);
    const planksNeeded = (r.planks ?? 0) + (haveTable ? 0 : 4) + stickCrafts * 2;
    const planksShort = Math.max(0, planksNeeded - plankCount(s));
    if (planksShort > 0) {
        const logsNeeded = Math.ceil(planksShort / 4);
        const logs = logCount(s);
        if (logs >= logsNeeded)
            return { t: "craft_planks", logs: logsNeeded };
        const extra = goalTier(goal) === 1 ? 2 : 0; // grab a couple more at the start, like a real player
        return { t: "gather", res: "log", count: logsNeeded - logs + extra };
    }
    if (stickCrafts > 0)
        return { t: "craft_sticks", crafts: stickCrafts };
    if (r.stone) {
        const have = stoneCount(s);
        if (have < r.stone) {
            const furnace = inv(s, FURNACE) > 0 || furnaceNear ? 0 : 8;
            const want = Math.max(r.stone, batchNeed(s, "stone", 9)) + furnace;
            return { t: "gather", res: "stone", count: Math.max(1, want - have) };
        }
    }
    if (r.iron) {
        const ingots = inv(s, INGOT);
        if (ingots < r.iron) {
            const raw = inv(s, RAW_IRON);
            if (raw > 0) {
                if (!furnaceNear) {
                    if (inv(s, FURNACE) > 0)
                        return { t: "place_furnace" };
                    if (stoneCount(s) < 8)
                        return { t: "gather", res: "stone", count: 8 - stoneCount(s) };
                    if (!tableNear)
                        return inv(s, TABLE) > 0 ? { t: "place_table" } : { t: "craft_table" };
                    return { t: "craft_furnace" };
                }
                return { t: "smelt", count: raw };
            }
            // first batch covers sword + pickaxe + axe + shield + bucket (12 iron)
            const want = Math.max(r.iron, batchNeed(s, "iron", 12));
            return { t: "gather", res: "iron", count: Math.max(1, want - ingots) };
        }
    }
    if (r.diamond) {
        const have = inv(s, DIAMOND);
        if (have < r.diamond) {
            const want = Math.max(r.diamond, batchNeed(s, "diamond", 5));
            return { t: "gather", res: "diamond", count: Math.max(1, want - have) };
        }
    }
    if (!tableNear)
        return inv(s, TABLE) > 0 ? { t: "place_table" } : { t: "craft_table" };
    return { t: "craft_goal", goal };
}
export function usesTable(p) {
    return p.t === "craft_goal" || p.t === "craft_furnace" || (p.t === "craft_item" && p.table);
}
export function usesFurnace(p) {
    return p.t === "smelt";
}
export function planLabel(p) {
    switch (p.t) {
        case "done":
            return "fully geared";
        case "gather":
            return `getting ${p.count} ${p.res}`;
        case "craft_planks":
            return "making planks";
        case "craft_sticks":
            return "making sticks";
        case "craft_table":
            return "making a crafting table";
        case "place_table":
            return "placing crafting table";
        case "craft_goal":
            return `crafting ${goalLabel(p.goal)}`;
        case "craft_furnace":
            return "making a furnace";
        case "place_furnace":
            return "placing furnace";
        case "smelt":
            return `smelting ${p.count} ${(p.input ?? RAW_IRON).includes("gold") ? "gold" : "iron"}`;
        case "craft_item":
            return p.label;
        case "fill_bucket":
            return "filling bucket";
    }
}
