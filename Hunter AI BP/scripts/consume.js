import { invTake } from "./session.js";
import { dlog, now, sound } from "./util.js";
/**
 * Golden apples: eaten when it's getting hurt, like a player would (it keeps moving and fighting
 * while it eats). Regeneration + absorption, the enchanted one gives the full vanilla set.
 */
const GAPPLE = "minecraft:golden_apple";
const EGAPPLE = "minecraft:enchanted_golden_apple";
const EAT_TICKS = 32;
function addEffect(rt, id, ticks, amp) {
    try {
        rt.e.addEffect(id, ticks, { amplifier: amp, showParticles: true });
    }
    catch {
        /* ignore */
    }
}
/** Everyday food (what's in chests, apples off trees...): heals a little over a few seconds. */
export const FOOD = {
    "minecraft:cooked_beef": 8, "minecraft:cooked_porkchop": 8, "minecraft:golden_carrot": 6, "minecraft:cooked_mutton": 6,
    "minecraft:cooked_salmon": 6, "minecraft:baked_potato": 5, "minecraft:bread": 5, "minecraft:cooked_chicken": 6,
    "minecraft:cooked_cod": 5, "minecraft:pumpkin_pie": 8, "minecraft:apple": 4, "minecraft:carrot": 3, "minecraft:melon_slice": 2,
    "minecraft:sweet_berries": 2, "minecraft:cookie": 2,
};
function hasEffect(rt, id) {
    try {
        return !!rt.e.getEffect(id);
    }
    catch {
        return false;
    }
}
/**
 * Start eating if it's hurt: golden apples in a fight, normal food when it has a moment.
 * `keepAbsorption`: in a big boss fight it keeps a golden apple's absorption hearts up the whole time.
 */
export function maybeEat(rt, hpBelow, keepAbsorption = false) {
    const t = now();
    if (rt.eat || t - rt.lastEat < 40)
        return;
    const inv = rt.s.inv;
    const hp = rt.s.hp;
    const apples = (inv[GAPPLE] ?? 0) + (inv[EGAPPLE] ?? 0);
    if (keepAbsorption && apples > 0 && !hasEffect(rt, "minecraft:absorption")) {
        rt.eat = { item: (inv[GAPPLE] ?? 0) > 0 ? GAPPLE : EGAPPLE, start: t };
        return;
    }
    if (t - rt.lastEat < 120 && hp > 8)
        return;
    if (hp <= hpBelow) {
        const item = (inv[EGAPPLE] ?? 0) > 0 && hp <= 8 ? EGAPPLE : (inv[GAPPLE] ?? 0) > 0 ? GAPPLE : (inv[EGAPPLE] ?? 0) > 0 ? EGAPPLE : "";
        if (item) {
            rt.eat = { item, start: t };
            return;
        }
    }
    // (like a player topping up the hunger bar between fights)
    if (hp <= 16 && t - rt.lastHurt > 60) {
        let best = "";
        for (const id of Object.keys(FOOD))
            if ((inv[id] ?? 0) > 0 && (!best || FOOD[id] > FOOD[best]))
                best = id;
        if (best)
            rt.eat = { item: best, start: t };
    }
}
/** Potions of Strength II it brewed (kept as a count; shown as a potion in its hand). */
export const STRENGTH_POTION = "hunter:strength_potion";
const POTION_ITEM = "minecraft:potion";
/** Before (and during) a big fight: drink a Strength II potion if the last one wore off. */
export function maybeDrink(rt) {
    if (rt.eat || (rt.s.inv[STRENGTH_POTION] ?? 0) <= 0)
        return;
    try {
        if (rt.e.getEffect("minecraft:strength"))
            return;
    }
    catch {
        /* ignore */
    }
    rt.eat = { item: POTION_ITEM, start: now() };
}
/** Advance eating (call every tick). Returns the item to hold while eating, if any. */
export function eatTick(rt) {
    const E = rt.eat;
    if (!E)
        return undefined;
    const t = now();
    const k = t - E.start;
    const drinking = E.item === POTION_ITEM;
    if (k % 4 === 0)
        sound(rt.e.dimension, drinking ? "random.drink" : "random.eat", rt.e.location, 0.6, 0.9 + Math.random() * 0.2);
    if (k < EAT_TICKS)
        return E.item;
    rt.eat = undefined;
    if (drinking) {
        if (invTake(rt.s, STRENGTH_POTION, 1)) {
            addEffect(rt, "minecraft:strength", 1800, 1); // Strength II, 1:30
            dlog(`${rt.s.name} drank a potion of strength`);
        }
        return undefined;
    }
    rt.lastEat = t;
    if (!invTake(rt.s, E.item, 1))
        return undefined;
    sound(rt.e.dimension, "random.burp", rt.e.location, 0.6, 1);
    if (E.item === EGAPPLE) {
        addEffect(rt, "minecraft:regeneration", 400, 1);
        addEffect(rt, "minecraft:absorption", 2400, 3);
        addEffect(rt, "minecraft:resistance", 6000, 0);
        addEffect(rt, "minecraft:fire_resistance", 6000, 0);
    }
    else if (E.item === GAPPLE) {
        addEffect(rt, "minecraft:regeneration", 100, 1);
        addEffect(rt, "minecraft:absorption", 2400, 0);
    }
    else {
        // saturation regen, roughly: about half the food's value back over a few seconds
        addEffect(rt, "minecraft:regeneration", Math.max(50, (FOOD[E.item] ?? 4) * 25), 1);
    }
    dlog(`${rt.s.name} ate ${E.item.replace("minecraft:", "")}`);
    return undefined;
}
/** Fire resistance for the Nether (speedrunners get it from bartering; this one just has it). */
export function fireResistance(rt) {
    addEffect(rt, "minecraft:fire_resistance", 12000, 0);
}
