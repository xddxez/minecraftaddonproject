import { inClanZone, isProtected } from "./doors.js";
import { system } from "@minecraft/server";
import { AIR, HARD, HAZARD, PASS, SOLID, WATER, breakTicks, classify, dropFor, hitSound, isOwnDrop, placeSound, replaceable, toolFor, } from "./blocks.js";
import { armorItem, heldDamage, toolItem } from "./items.js";
import { collect, invAdd, takeBuildingBlock } from "./session.js";
import { blockIdAt, center, ckey, face, now, run, sound } from "./util.js";
export function toolsOf(g) {
    return { pickaxe: g.pickaxe, axe: g.axe, shovel: g.shovel };
}
// ---------------------------------------------------------------- movement primitives
/** Set horizontal velocity, keep vertical. */
/** Knocked back (hit): until when its own steering leaves its velocity alone. */
const knockedUntil = new Map();
export function setKnocked(id, until) {
    knockedUntil.set(id, until);
    if (knockedUntil.size > 256)
        for (const [k, v] of knockedUntil)
            if (v < now())
                knockedUntil.delete(k);
}
function knocked(e) {
    try {
        return (knockedUntil.get(e.id) ?? 0) > now();
    }
    catch {
        return false;
    }
}
function airborne(e) {
    try {
        return !e.isOnGround && !e.isInWater;
    }
    catch {
        return false;
    }
}
/**
 * Set horizontal velocity, keep vertical. Like a player: full control on the ground, only a little in
 * the air (no turning around mid-jump), and none at all while it's flying back from a hit.
 */
export function setVelH(e, vx, vz) {
    if (knocked(e))
        return;
    try {
        const v = e.getVelocity();
        const k = airborne(e) ? 0.3 : 1;
        e.applyImpulse({ x: (vx - v.x) * k, y: 0, z: (vz - v.z) * k });
        steered(e.id, v.x + (vx - v.x) * k, v.z + (vz - v.z) * k);
    }
    catch {
        /* ignore */
    }
}
/** The horizontal speed it was steered to this tick (getVelocity doesn't show that until next tick). */
const lastSteer = new Map();
function steered(id, x, z) {
    lastSteer.set(id, { t: now(), x, z });
    if (lastSteer.size > 256)
        for (const [k, v] of lastSteer)
            if (v.t < now())
                lastSteer.delete(k);
}
/** Stop walking (on the ground; in the air it keeps its momentum, like a player). */
export function holdStill(rt) {
    if (now() < rt.knockUntil || knocked(rt.e) || airborne(rt.e))
        return;
    try {
        const v = rt.e.getVelocity();
        if (Math.abs(v.x) > 0.003 || Math.abs(v.z) > 0.003)
            rt.e.applyImpulse({ x: -v.x, y: 0, z: -v.z });
        steered(rt.e.id, 0, 0);
    }
    catch {
        /* ignore */
    }
}
const lastJump = new Map();
/**
 * Exactly a player's jump: 0.42 up (1.25 blocks), whatever the game says its vertical speed is. (On the
 * tick it lands the game still reports the old falling speed, and subtracting that made the jump too big:
 * too high, with a hang in the air.) Running speed carries straight on, so sprint-jumps don't stall.
 */
export function jump(e, power = 0.42) {
    try {
        const t = now();
        if (t - (lastJump.get(e.id) ?? -99) < 8)
            return;
        const st = lastSteer.get(e.id);
        const v = e.getVelocity();
        const h = st && st.t === t ? st : v;
        e.clearVelocity();
        e.applyImpulse({ x: h.x, y: Math.min(power, 0.42), z: h.z });
        lastJump.set(e.id, t);
        if (lastJump.size > 256)
            lastJump.clear();
    }
    catch {
        /* ignore */
    }
}
/**
 * Move across water at boat speed. Keeps the hunter on the surface ("running on water")
 * unless it is deliberately swimming down toward wantY.
 */
export function waterPush(e, vx, vz, wantY) {
    try {
        const v = e.getVelocity();
        const l = e.location;
        const headWet = classify(blockIdAt(e.dimension, { x: Math.floor(l.x), y: Math.floor(l.y + 1.5), z: Math.floor(l.z) })) === WATER;
        let vy = v.y;
        if (wantY !== undefined && wantY < l.y - 1)
            vy = -0.12;
        else if (headWet)
            vy = 0.1;
        else if (vy < 0)
            vy = 0;
        e.applyImpulse({ x: vx - v.x, y: vy - v.y, z: vz - v.z });
    }
    catch {
        /* ignore */
    }
}
/**
 * Run straight away from a point for a moment (used while a proper escape path is still being
 * worked out, so it never just stands there next to a golem). Only steps somewhere safe.
 */
export function runAway(rt, from, speed) {
    const e = rt.e;
    const l = e.location;
    let dx = l.x - from.x;
    let dz = l.z - from.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const dim = e.dimension;
    const nx = Math.floor(l.x + dx * 0.9);
    const nz = Math.floor(l.z + dz * 0.9);
    const fy = Math.floor(l.y + 0.5);
    const at = (y) => classify(blockIdAt(dim, { x: nx, y, z: nz }));
    const open = (c) => c === AIR || c === PASS;
    const floor = at(fy - 1);
    if (open(at(fy)) && open(at(fy + 1)) && (floor === SOLID || floor === HARD || floor === WATER)) {
        setVelH(e, dx * speed, dz * speed);
    }
    else if ((at(fy) === SOLID || at(fy) === HARD) && open(at(fy + 1)) && open(at(fy + 2))) {
        setVelH(e, dx * speed, dz * speed);
        let grounded = false;
        try {
            grounded = e.isOnGround;
        }
        catch {
            grounded = false;
        }
        if (grounded)
            jump(e);
    }
    else {
        holdStill(rt);
        return;
    }
    try {
        e.setRotation({ x: 0, y: (Math.atan2(-dx, dz) * 180) / Math.PI });
    }
    catch {
        /* ignore */
    }
}
/** In water, or bobbing on its surface (counts as "on water" for the boat-speed boost). */
export function inWater(e) {
    try {
        if (e.isInWater)
            return true;
    }
    catch {
        /* ignore */
    }
    const l = e.location;
    const x = Math.floor(l.x);
    const z = Math.floor(l.z);
    if (classify(blockIdAt(e.dimension, { x, y: Math.floor(l.y + 0.2), z })) === WATER)
        return true;
    let grounded = true;
    try {
        grounded = e.isOnGround;
    }
    catch {
        /* ignore */
    }
    return !grounded && classify(blockIdAt(e.dimension, { x, y: Math.floor(l.y - 0.3), z })) === WATER;
}
// ---------------------------------------------------------------- looks
export function swing(rt) {
    const t = now();
    if (t - rt.lastSwingAnim < 4)
        return;
    rt.lastSwingAnim = t;
    try {
        rt.e.playAnimation("animation.hunter.swing", { blendOutTime: 0.05 });
    }
    catch {
        /* ignore */
    }
}
export function craftAnim(rt) {
    try {
        rt.e.playAnimation("animation.hunter.craft", { blendOutTime: 0.1 });
    }
    catch {
        /* ignore */
    }
}
const SLOT_NAMES = {
    main: "slot.weapon.mainhand",
    off: "slot.weapon.offhand",
    head: "slot.armor.head",
    chest: "slot.armor.chest",
    legs: "slot.armor.legs",
    feet: "slot.armor.feet",
};
/** Put the right items in the hunter's hands and armor slots (only sends commands when something changed). */
export function applyEquipment(rt, mainhand) {
    let g = rt.s.gear;
    if ((rt.s.invisUntil ?? 0) > now()) {
        // invisible (a trapper sneaking in): nothing in its hands or on it gives it away
        mainhand = "";
        g = { shield: false, helmet: 0, chest: 0, legs: 0, feet: 0 };
    }
    const want = {
        main: mainhand,
        off: g.shield ? "minecraft:shield" : "",
        head: armorItem("helmet", g.helmet),
        chest: armorItem("chest", g.chest),
        legs: armorItem("legs", g.legs),
        feet: armorItem("feet", g.feet),
    };
    // (re-sent now and then: a command that didn't take would otherwise leave its hands empty for good)
    if (now() % 100 === 0)
        rt.eq.main = undefined;
    for (const k in want) {
        if (rt.eq[k] === want[k])
            continue;
        rt.eq[k] = want[k];
        if (!run(rt.e, `replaceitem entity @s ${SLOT_NAMES[k]} 0 ${want[k] || "air"}`))
            rt.eq[k] = undefined;
    }
    // its punches hit as hard as what's in its hand (a diamond sword: 8, like a player's)
    const dmg = heldDamage(want.main);
    if (rt.dmg !== dmg) {
        try {
            rt.e.triggerEvent(`hunter:dmg_${dmg}`);
            rt.dmg = dmg;
        }
        catch {
            /* ignore */
        }
    }
}
/** Switch between the built-in melee brain and full script control. */
export function setAI(rt, group) {
    if (rt.ai === group)
        return;
    rt.ai = group;
    try {
        rt.e.triggerEvent(group === "melee" ? "hunter:ai_melee" : "hunter:ai_scripted");
    }
    catch {
        /* ignore */
    }
}
export function setBlocking(rt, on) {
    if (rt.blocking === on)
        return;
    rt.blocking = on;
    try {
        rt.e.setProperty("hunter:blocking", on);
    }
    catch {
        /* ignore */
    }
    if (on) {
        try {
            rt.e.playAnimation("animation.hunter.shield_block", {
                stopExpression: "!query.property('hunter:blocking')",
                blendOutTime: 0.15,
            });
        }
        catch {
            /* ignore */
        }
    }
}
export function handToolFor(g, blockId) {
    const t = toolFor(blockId);
    if (t && g[t] > 0)
        return toolItem(t, g[t]);
    return "";
}
// ---------------------------------------------------------------- mining & placing
/** Mine a block with a vanilla-like break time. Call every tick until it returns "done". */
export function mineTick(rt, pos) {
    const dim = rt.e.dimension;
    if (isProtected(dim.id, pos.x, pos.y, pos.z))
        return "fail"; // (someone's house)
    const id = blockIdAt(dim, pos);
    const c = classify(id);
    if (c === AIR || c === PASS || c === WATER) {
        rt.mining = undefined;
        return "done";
    }
    if (c === HAZARD || c === HARD) {
        rt.mining = undefined;
        return "fail";
    }
    const k = ckey(pos);
    if (!rt.mining || rt.mining.key !== k || rt.mining.id !== id) {
        const total = breakTicks(id, toolsOf(rt.s.gear));
        rt.mining = { key: k, pos: { x: pos.x, y: pos.y, z: pos.z }, id, total, left: total };
    }
    const m = rt.mining;
    rt.hand = handToolFor(rt.s.gear, id);
    holdStill(rt);
    const cpos = center(pos);
    face(rt.e, cpos);
    if ((m.total - m.left) % 5 === 0) {
        swing(rt);
        sound(dim, hitSound(id), cpos, 0.5, 1);
    }
    m.left--;
    if (m.left > 0)
        return "working";
    rt.mining = undefined;
    rt.lastDigAt = now();
    breakBlock(rt, pos, id);
    return "done";
}
/** Blocks broken in the last few ticks: their drops are already in the bag (don't pick them up twice). */
const freshBreaks = [];
export function isFreshDrop(dimId, at, itemId) {
    const t = now();
    while (freshBreaks.length > 0 && t - freshBreaks[0].t > 4)
        freshBreaks.shift();
    for (const b of freshBreaks) {
        if (b.dim === dimId && Math.abs(b.c.x - at.x) <= 1.6 && Math.abs(b.c.y - at.y) <= 1.6 && Math.abs(b.c.z - at.z) <= 1.6 &&
            isOwnDrop(b.bid, itemId))
            return true;
    }
    return false;
}
/** Break a block like a player would (particles + sound) and keep what it drops. */
export function breakBlock(rt, pos, id) {
    const dim = rt.e.dimension;
    const bid = id ?? blockIdAt(dim, pos);
    if (!bid)
        return;
    let drop = dropFor(bid, rt.s.gear.pickaxe);
    if (rt.s.kind === "runner" || rt.s.kind === "player") {
        // what a player digging for these is after
        if (bid === "minecraft:gravel")
            drop = Math.random() < 0.4 ? "minecraft:flint" : undefined;
        else if (bid === "minecraft:oak_leaves" || bid === "minecraft:dark_oak_leaves")
            drop = Math.random() < 0.15 ? "minecraft:apple" : undefined;
    }
    const c = center(pos);
    // items already lying here aren't from this block (a player's dropped stuff): leave those alone
    let before;
    try {
        before = new Set(dim.getEntities({ type: "minecraft:item", location: c, maxDistance: 1.8 }).map((it) => it.id));
    }
    catch {
        before = undefined;
    }
    if (!run(dim, `setblock ${pos.x} ${pos.y} ${pos.z} air destroy`)) {
        try {
            dim.getBlock(pos)?.setType("minecraft:air");
        }
        catch {
            /* ignore */
        }
    }
    if (drop)
        collect(rt.s, drop);
    freshBreaks.push({ dim: dim.id, c, bid, t: now() });
    // The hunter "picks up" the drop: remove the item entity the break just spawned.
    system.runTimeout(() => {
        try {
            for (const it of dim.getEntities({ type: "minecraft:item", location: c, maxDistance: 1.6 })) {
                if (before?.has(it.id))
                    continue;
                const stack = it.getComponent("minecraft:item")?.itemStack;
                if (stack && isOwnDrop(bid, stack.typeId))
                    it.remove();
            }
        }
        catch {
            /* ignore */
        }
    }, 1);
}
/** Place a block into an empty cell. Uses the stockpile unless a specific block id is given. */
export function placeBlock(rt, pos, blockId) {
    const dim = rt.e.dimension;
    let b;
    try {
        b = dim.getBlock(pos);
    }
    catch {
        b = undefined;
    }
    if (!b || !replaceable(b.typeId))
        return false;
    // (no pillars, bridges or stray blocks inside a clan's base — a crafting table / furnace it picks
    // right back up is fine)
    if (!blockId && inClanZone(dim.id, pos.x, pos.y, pos.z) !== undefined)
        return false;
    const id = blockId ?? takeBuildingBlock(rt.s);
    if (!id)
        return false;
    try {
        b.setType(id);
    }
    catch {
        if (!blockId)
            invAdd(rt.s, id, 1);
        return false;
    }
    swing(rt);
    sound(dim, placeSound(id), center(pos), 0.8, 1);
    return true;
}
// ---------------------------------------------------------------- timed sequences
export function startSeq(rt, label, steps) {
    rt.seq = { steps, i: 0, t: 0, hand: rt.eq.main ?? "", label };
}
/** Advance the current timed sequence (crafting, placing a table, smelting...). */
export function seqTick(rt) {
    const q = rt.seq;
    if (!q)
        return "done";
    const st = q.steps[q.i];
    if (q.t === 0) {
        if (st.hand !== undefined)
            q.hand = st.hand;
        if (st.anim === "swing")
            swing(rt);
        else if (st.anim === "craft") {
            craftAnim(rt);
            swing(rt);
        }
        if (st.sound)
            sound(rt.e.dimension, st.sound, rt.e.location, 0.8, st.pitch ?? 1);
        if (st.act && st.act() === false) {
            rt.seq = undefined;
            return "fail";
        }
    }
    if (st.face)
        face(rt.e, st.face);
    rt.hand = q.hand;
    holdStill(rt);
    q.t++;
    if (q.t >= st.ticks) {
        q.i++;
        q.t = 0;
        if (q.i >= q.steps.length) {
            rt.seq = undefined;
            rt.handHold = { item: q.hand, until: now() + 12 };
            return "done";
        }
    }
    return "running";
}
/** Grab dropped items near a spot (e.g. a dead golem's iron). Returns how many were taken. */
export function pickupItems(rt, loc, radius, want) {
    let n = 0;
    try {
        for (const it of rt.e.dimension.getEntities({ type: "minecraft:item", location: loc, maxDistance: radius })) {
            const st = it.getComponent("minecraft:item")?.itemStack;
            if (!st || !want(st.typeId))
                continue;
            invAdd(rt.s, st.typeId, st.amount);
            n += st.amount;
            it.remove();
        }
    }
    catch {
        /* ignore */
    }
    if (n > 0)
        sound(rt.e.dimension, "random.pop", rt.e.location, 0.6, 1.2);
    return n;
}
