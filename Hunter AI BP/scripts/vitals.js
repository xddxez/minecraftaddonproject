import { EntityDamageCause, world } from "@minecraft/server";
import { WATER, classify } from "./blocks.js";
import { CFG } from "./config.js";
import { fightMob } from "./mobfight.js";
import { alive, blockIdAt, dist, dlog, now } from "./util.js";
/**
 * Health, armor and hunger like a player's: 20 health, armor points from what it wears, and a 10 bar
 * hunger meter that drops a bar every 5 minutes. With an empty bar it starves (2 damage a second) until
 * it eats; cooked food fills 2 bars, raw food 1. It only heals on its own with a (nearly) full bar.
 */
// armor points per piece (leather, chainmail, iron, diamond, netherite), same as vanilla
const ARMOR_POINTS = {
    helmet: [0, 1, 2, 2, 3, 3],
    chest: [0, 3, 5, 6, 8, 8],
    legs: [0, 2, 4, 5, 6, 6],
    feet: [0, 1, 1, 2, 3, 3],
};
export function armorPoints(g) {
    return ARMOR_POINTS.helmet[g.helmet] + ARMOR_POINTS.chest[g.chest] + ARMOR_POINTS.legs[g.legs] + ARMOR_POINTS.feet[g.feet];
}
const TIER_LABEL = ["", "leather", "chainmail", "iron", "diamond", "netherite"];
function armorLabel(g) {
    const tiers = [g.helmet, g.chest, g.legs, g.feet];
    const worn = tiers.filter((x) => x > 0).length;
    if (worn === 0)
        return "no armor";
    if (worn === 4 && tiers.every((x) => x === tiers[0]))
        return `full ${TIER_LABEL[tiers[0]]}`;
    return `${worn}/4 pieces`;
}
export function foodOf(s) {
    if (typeof s.food !== "number")
        s.food = CFG.FOOD_MAX;
    return s.food;
}
export function feed(s, bars) {
    s.food = Math.min(CFG.FOOD_MAX, foodOf(s) + bars);
}
export function resetVitals(s) {
    s.food = CFG.FOOD_MAX;
    s.foodClock = 0;
}
/** "hp 18/20 | armor 15 (full iron) | food 7/10" */
export function vitalsLabel(s) {
    const f = foodOf(s);
    return `hp ${Math.round(s.hp)}/20 | armor ${armorPoints(s.gear)} (${armorLabel(s.gear)}) | ${f <= 0 ? "§cSTARVING§7" : `food ${f}/${CFG.FOOD_MAX}`}`;
}
function heal(e, n) {
    try {
        const h = e.getComponent("minecraft:health");
        if (h && h.currentValue > 0 && h.currentValue < h.effectiveMax)
            h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + n));
    }
    catch {
        /* ignore */
    }
}
function headInWater(e) {
    try {
        const l = e.getHeadLocation();
        return classify(blockIdAt(e.dimension, { x: Math.floor(l.x), y: Math.floor(l.y), z: Math.floor(l.z) })) === WATER;
    }
    catch {
        return false;
    }
}
/** Hunger, starving, natural healing and coming up for air. Call every tick it's awake (not paused). */
export function vitalsTick(rt) {
    const s = rt.s;
    const e = rt.e;
    const t = now();
    foodOf(s);
    s.foodClock = (s.foodClock ?? 0) + 1;
    if (s.foodClock >= CFG.HUNGER_EVERY) {
        s.foodClock = 0;
        s.food = Math.max(0, s.food - 1);
        if (s.food === 0)
            dlog(`${s.name} is starving`);
    }
    if (s.food <= 0) {
        if (t % 20 === 0) {
            try {
                e.applyDamage(CFG.STARVE_DAMAGE, { cause: EntityDamageCause.starve });
            }
            catch {
                /* ignore */
            }
        }
    }
    else if (s.food >= CFG.REGEN_FOOD && t % CFG.REGEN_EVERY === 0) {
        heal(e, 1);
    }
    // under water: it drowns like a player (15 seconds of air), so it swims up before that
    if (headInWater(e)) {
        rt.underwater = (rt.underwater ?? 0) + 1;
        if (rt.underwater > CFG.AIR_SURFACE) {
            try {
                const v = e.getVelocity();
                e.applyImpulse({ x: 0, y: Math.max(0, 0.2 - v.y), z: 0 });
            }
            catch {
                /* ignore */
            }
        }
    }
    else {
        rt.underwater = 0;
    }
}
const ANIMALS = ["minecraft:cow", "minecraft:pig", "minecraft:sheep", "minecraft:chicken", "minecraft:rabbit", "minecraft:mooshroom"];
/** Hungry with nothing to eat and no fight on: is there an animal close enough to go and kill for food? */
export function wantsFood(rt, foeDist) {
    const s = rt.s;
    const f = foodOf(s);
    const hungry = f <= CFG.FOOD_HUNT_AT || (f < CFG.REGEN_FOOD && s.hp <= CFG.LOW_HP);
    if (!hungry || foeDist <= 24 || hasFood(s))
        return false;
    const t = now();
    if (rt.foodPrey) {
        const m = world.getEntity(rt.foodPrey.id);
        if (alive(m) && t - rt.foodPrey.since < 600)
            return true;
        rt.foodPrey = undefined;
    }
    if (t - (rt.foodScanAt ?? -999) < 40)
        return false;
    rt.foodScanAt = t;
    const ent = rt.e;
    let best;
    let bd = CFG.FOOD_HUNT_RANGE;
    try {
        for (const type of ANIMALS) {
            for (const m of ent.dimension.getEntities({ type, location: ent.location, maxDistance: CFG.FOOD_HUNT_RANGE })) {
                const d = dist(m.location, ent.location);
                if (d < bd) {
                    bd = d;
                    best = m;
                }
            }
        }
    }
    catch {
        return false;
    }
    if (!best)
        return false;
    rt.foodPrey = { id: best.id, since: t };
    dlog(`${s.name} is hungry — going after a ${best.typeId.replace("minecraft:", "")}`);
    return true;
}
/** Kill the animal it picked (its meat drops, and gets picked up like anything else). */
export function foodMode(rt) {
    const m = rt.foodPrey ? world.getEntity(rt.foodPrey.id) : undefined;
    if (!m || !alive(m)) {
        rt.foodPrey = undefined;
        return;
    }
    if (rt.runner)
        rt.runner.task = `hungry: hunting a ${m.typeId.replace("minecraft:", "")}`;
    if (fightMob(rt, m, { crit: false, lostAfter: 200, crystals: false }) !== "fighting")
        rt.foodPrey = undefined;
}
// ---------------------------------------------------------------- food
/** Hunger bars each food fills: cooked (or baked) 2, raw 1. */
export const FOOD = {
    "minecraft:cooked_beef": 2, "minecraft:cooked_porkchop": 2, "minecraft:cooked_mutton": 2, "minecraft:cooked_chicken": 2,
    "minecraft:cooked_rabbit": 2, "minecraft:cooked_cod": 2, "minecraft:cooked_salmon": 2, "minecraft:baked_potato": 2,
    "minecraft:bread": 2, "minecraft:pumpkin_pie": 2, "minecraft:golden_carrot": 2, "minecraft:cookie": 2, "minecraft:dried_kelp": 2,
    "minecraft:rabbit_stew": 2, "minecraft:mushroom_stew": 2, "minecraft:beetroot_soup": 2,
    "minecraft:beef": 1, "minecraft:porkchop": 1, "minecraft:mutton": 1, "minecraft:chicken": 1, "minecraft:rabbit": 1,
    "minecraft:cod": 1, "minecraft:salmon": 1, "minecraft:tropical_fish": 1, "minecraft:potato": 1, "minecraft:carrot": 1,
    "minecraft:beetroot": 1, "minecraft:apple": 1, "minecraft:melon_slice": 1, "minecraft:sweet_berries": 1,
    "minecraft:glow_berries": 1, "minecraft:rotten_flesh": 1,
};
/** Raw food → what it cooks into. */
export const COOKS_INTO = {
    "minecraft:beef": "minecraft:cooked_beef", "minecraft:porkchop": "minecraft:cooked_porkchop",
    "minecraft:mutton": "minecraft:cooked_mutton", "minecraft:chicken": "minecraft:cooked_chicken",
    "minecraft:rabbit": "minecraft:cooked_rabbit", "minecraft:cod": "minecraft:cooked_cod",
    "minecraft:salmon": "minecraft:cooked_salmon", "minecraft:potato": "minecraft:baked_potato",
};
/** Hiding to heal only works with enough bars to heal on (or food to eat in there). */
export function canHeal(s) {
    return foodOf(s) >= CFG.REGEN_FOOD || hasFood(s);
}
export function hasFood(s) {
    return Object.keys(FOOD).some((id) => (s.inv[id] ?? 0) > 0);
}
/** What to eat: cooked food when there's room for 2 bars, otherwise the smallest bite (nothing wasted). */
export function bestFood(s) {
    const room = CFG.FOOD_MAX - foodOf(s);
    let best = "";
    for (const id of Object.keys(FOOD)) {
        if ((s.inv[id] ?? 0) <= 0)
            continue;
        if (!best)
            best = id;
        else if (room >= 2 ? FOOD[id] > FOOD[best] : FOOD[id] < FOOD[best])
            best = id;
    }
    return best;
}
