import { CFG } from "./config.js";
import { RUN_PLAN_DIAMOND, RUN_PLAN_IRON, RUN_PLAN_STONE, RUN_PLAN_WOOD, absorbGear, goalDone, goalTier, recipe, } from "./items.js";
import { DIAMOND, FURNACE, INGOT, RAW_IRON, STICK, TABLE, plankCount } from "./planner.js";
import { buildingCount, inv, logCount, stoneCount } from "./session.js";
/**
 * What a Speedrunner crafts, in order. How far down the list it has to get depends on its goal:
 * a diamond only needs an iron pickaxe; the dragon and the bosses want full diamond gear.
 */
export const COAL = "minecraft:coal";
export const RAW_GOLD = "minecraft:raw_gold";
export const GOLD = "minecraft:gold_ingot";
export const APPLE = "minecraft:apple";
export const GAPPLE = "minecraft:golden_apple";
export function runGear(goal) {
    switch (goal) {
        case "diamond":
            return [RUN_PLAN_WOOD[0], RUN_PLAN_WOOD[1], RUN_PLAN_STONE[0], RUN_PLAN_STONE[1], RUN_PLAN_IRON[0]];
        case "golem":
            return [...RUN_PLAN_WOOD, ...RUN_PLAN_STONE, ...RUN_PLAN_IRON.filter((g) => g.kind !== "fns" && g.kind !== "bow")];
        default:
            return [...RUN_PLAN_WOOD, ...RUN_PLAN_STONE, ...RUN_PLAN_IRON, ...RUN_PLAN_DIAMOND];
    }
}
function firstRunGoal(s, t) {
    const goal = s.run?.goal ?? "dragon";
    for (const g of runGear(goal)) {
        if (goalDone(g, s.gear))
            continue;
        if (g.kind === "fill" && s.waterRetryAt !== undefined && t < s.waterRetryAt)
            continue;
        return g;
    }
    return undefined;
}
export function runGeared(s) {
    const goal = s.run?.goal ?? "dragon";
    return runGear(goal).every((g) => g.kind === "fill" || goalDone(g, s.gear));
}
/** Material the next few gear pieces need, so it gathers a sensible batch in one go. */
function batch(s, mat, cap) {
    let sum = 0;
    for (const g of runGear(s.run?.goal ?? "dragon")) {
        if (goalDone(g, s.gear) || g.kind === "fill")
            continue;
        const n = recipe(g)[mat] ?? 0;
        if (n === 0) {
            if (sum > 0)
                break;
            continue;
        }
        sum += n;
        if (sum >= cap)
            break;
    }
    return sum;
}
/** Get a crafting table down: place the one it carries, or make one (getting wood first if it has none). */
function tablePlan(s) {
    if (inv(s, TABLE) > 0)
        return { t: "place_table" };
    return woodPlan(s, 0, 0, false) ?? { t: "craft_table" };
}
/** Furnace + fuel steps for smelting `raw` of something. */
function smeltPlan(s, tableNear, furnaceNear, raw, input, output) {
    const fuel = Math.ceil(raw / 8);
    if (inv(s, COAL) < fuel)
        return { t: "gather", res: "coal", count: fuel - inv(s, COAL) + 3 }; // (+ a couple for torches)
    if (!furnaceNear) {
        if (inv(s, FURNACE) > 0)
            return { t: "place_furnace" };
        if (stoneCount(s) < 8)
            return { t: "gather", res: "stone", count: 8 - stoneCount(s) };
        if (!tableNear)
            return tablePlan(s);
        return { t: "craft_furnace" };
    }
    return { t: "smelt", count: raw, input, output, fuel };
}
/** Planks / sticks / table for a recipe. Returns undefined when those are all there. */
function woodPlan(s, planks, sticks, tableNear) {
    const haveTable = tableNear || inv(s, TABLE) > 0;
    const stickShort = Math.max(0, sticks - inv(s, STICK));
    const stickCrafts = Math.ceil(stickShort / 4);
    const planksNeeded = planks + (haveTable ? 0 : 4) + stickCrafts * 2;
    const short = Math.max(0, planksNeeded - plankCount(s));
    if (short > 0) {
        const logsNeeded = Math.ceil(short / 4);
        const logs = logCount(s);
        if (logs >= logsNeeded)
            return { t: "craft_planks", logs: logsNeeded };
        return { t: "gather", res: "log", count: logsNeeded - logs + 1 };
    }
    if (stickCrafts > 0)
        return { t: "craft_sticks", crafts: stickCrafts };
    return undefined;
}
/** Torches for the dark: coal and a stick make four. (Once it has a few, nothing to do.) */
export function torchPlan(s, tableNear) {
    if (inv(s, "minecraft:torch") >= 4 || (s.torchesMade ?? 0) >= 48)
        return undefined;
    if (inv(s, COAL) < 1)
        return { t: "gather", res: "coal", count: 2 };
    const wood = woodPlan(s, 0, 1, tableNear);
    if (wood)
        return wood;
    return { t: "craft_item", out: "minecraft:torch", outCount: 4, uses: { [COAL]: 1, "minecraft:stick": 1 }, table: false, label: "making torches" };
}
/** The Speedrunner's next step toward its gear (and the optional golden apples). */
export function runnerPlan(s, tableNear, furnaceNear, t, restock) {
    // check the bag first: gear it already owns is never crafted again (iron sword → no stone sword)
    absorbGear(s);
    const blocks = buildingCount(s);
    if (blocks >= CFG.STOCKPILE_TARGET)
        s.stocking = false;
    else if (blocks < CFG.STOCKPILE_MIN && (s.gear.shovel >= 1 || s.gear.pickaxe >= 1 || restock))
        s.stocking = true; // (it always wants a stack of blocks for bridging and pillaring)
    if (restock)
        return { t: "gather", res: "dirt", count: Math.max(8, CFG.STOCKPILE_TARGET - blocks) };
    // raw ore in the bag: smelt it (coal first)
    const rawIron = inv(s, RAW_IRON);
    const goal = firstRunGoal(s, t);
    if (goal && goal.kind === "fill")
        return { t: "fill_bucket" };
    // The order every Player and Speedrunner goes in:
    //   30 wood → wooden tools → stone tools → 30 coal → iron pickaxe → more iron → diamonds (full set + tools)
    const g = s.gear;
    if (g.pickaxe < 1 && !s.woodDone) {
        const wood = logCount(s) + Math.floor(plankCount(s) / 4);
        if (wood < 30)
            return { t: "gather", res: "log", count: 30 - wood };
        s.woodDone = true;
    }
    if (g.pickaxe === 2 && !s.coalDone) {
        const coal = inv(s, COAL);
        if (coal < 30)
            return { t: "gather", res: "coal", count: 30 - coal };
        s.coalDone = true;
    }
    if (g.pickaxe === 3 && g.sword >= 3 && !s.ironDone) {
        const iron = inv(s, INGOT) + inv(s, RAW_IRON);
        if (iron < 24)
            return { t: "gather", res: "iron", count: 24 - iron };
        s.ironDone = true;
    }
    if (s.stocking && !tableNear && !furnaceNear)
        return { t: "gather", res: "dirt", count: CFG.STOCKPILE_TARGET - blocks };
    if (!goal)
        return extrasPlan(s, tableNear, furnaceNear) ?? { t: "done" };
    const r = recipe(goal);
    const wood = woodPlan(s, r.planks ?? 0, r.stick ?? 0, tableNear);
    if (wood)
        return wood;
    if (r.stone) {
        const have = stoneCount(s);
        if (have < r.stone) {
            const furnace = inv(s, FURNACE) > 0 || furnaceNear ? 0 : 8;
            const want = Math.max(r.stone, batch(s, "stone", 9)) + furnace;
            return { t: "gather", res: "stone", count: Math.max(1, want - have) };
        }
    }
    if (r.flint && inv(s, "minecraft:flint") < r.flint)
        return { t: "gather", res: "gravel", count: 1 };
    if (r.string && inv(s, "minecraft:string") < r.string) {
        return { t: "gather", res: "web", count: r.string - inv(s, "minecraft:string") };
    }
    if (r.iron) {
        const ingots = inv(s, INGOT);
        if (ingots < r.iron) {
            if (rawIron > 0)
                return smeltPlan(s, tableNear, furnaceNear, rawIron, RAW_IRON, INGOT);
            // heading down the mines: a few torches first (coal + a stick make four)
            const torches = torchPlan(s, tableNear);
            if (torches)
                return torches;
            const want = Math.max(r.iron, batch(s, "iron", 11));
            // it'll need coal to smelt it: grab some on the way (it's everywhere)
            if (inv(s, COAL) < Math.ceil(want / 8))
                return { t: "gather", res: "coal", count: Math.ceil(want / 8) - inv(s, COAL) + 3 }; // (+ a couple for torches)
            return { t: "gather", res: "iron", count: Math.max(1, want - ingots) };
        }
    }
    if (r.diamond) {
        const have = inv(s, DIAMOND);
        if (have < r.diamond) {
            const want = Math.max(r.diamond, batch(s, "diamond", 5));
            return { t: "gather", res: "diamond", count: Math.max(1, want - have) };
        }
    }
    if (!tableNear)
        return tablePlan(s);
    return { t: "craft_goal", goal };
}
/** Optional: a couple of golden apples if there's gold around (skipped if it can't find any). */
function extrasPlan(s, tableNear, furnaceNear) {
    const R = s.run;
    if (!R || R.skipGapple || R.goal === "diamond" || R.goal === "golem")
        return undefined;
    const want = R.goal === "warden" || R.goal === "wither" ? 3 : 2;
    if (inv(s, GAPPLE) >= want || (R.gapplesMade ?? 0) >= want + 1)
        return undefined;
    const gold = inv(s, GOLD);
    const raw = inv(s, RAW_GOLD);
    const apples = inv(s, APPLE);
    if (gold >= 8 && apples >= 1) {
        if (!tableNear)
            return tablePlan(s);
        return { t: "craft_item", out: GAPPLE, outCount: 1, uses: { [GOLD]: 8, [APPLE]: 1 }, table: true, label: "crafting a golden apple" };
    }
    if (gold + raw >= 8 && raw > 0)
        return smeltPlan(s, tableNear, furnaceNear, raw, RAW_GOLD, GOLD);
    if (gold + raw < 8)
        return { t: "gather", res: "gold", count: 8 - gold - raw, optional: true };
    if (apples < 1)
        return { t: "gather", res: "leaves", count: 1, optional: true };
    return undefined;
}
export { goalTier };
