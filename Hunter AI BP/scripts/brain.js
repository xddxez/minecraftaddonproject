import { doorTick } from "./doors.js";
import { world } from "@minecraft/server";
import { applyEquipment, holdStill, inWater, setAI, setBlocking } from "./actions.js";
import { checkOwned } from "./adv.js";
import { eatTick, maybeDrink, maybeEat } from "./consume.js";
import { blastproofTick } from "./crystal.js";
import { pickupMode, pickupScan, premiumScan } from "./pickup.js";
import { decideRunner, runTask } from "./runner.js";
import { CFG } from "./config.js";
import { lavaEscape, mlgTick, unstick, vehicleTick } from "./extras.js";
import { chaseMode, combatMode, lineOfSight, towerCondition, towerKeep, towerMode } from "./fight.js";
import { golemMode, golemScan, isHostile, readAlert, startGolem } from "./golem.js";
import { hostileScan, mobMode } from "./hostiles.js";
import { hasWeapon, toolItem, weaponItem } from "./items.js";
import { upgradeDiamonds } from "./friend.js";
import { Mover } from "./mover.js";
import { fullyGeared, nextPlan } from "./planner.js";
import { buildingCount } from "./session.js";
import { fleeMode, hideMode, retreatMode, startHide } from "./survive.js";
import { alive, dist, dlog, face, now, sound } from "./util.js";
import { workStep } from "./work.js";
import { emoteBusy, emoteTick } from "./emote.js";
import { lootTask } from "./loot.js";
import { torchTick } from "./torch.js";
import { recordTick } from "./replay.js";
import { canHeal, foodMode, vitalsTick, wantsFood } from "./vitals.js";
export function createRT(s, e) {
    const t = now();
    // properties are saved with the entity: start from a known state (never stuck invulnerable)
    for (const k of ["hunter:frozen", "hunter:blocking", "hunter:mlg", "hunter:golem_alert", "hunter:blastproof", "hunter:crouch"]) {
        try {
            if (e.getProperty(k) === true)
                e.setProperty(k, false);
        }
        catch {
            /* ignore */
        }
    }
    return {
        s,
        e,
        mode: "gather",
        modeSince: t,
        mover: new Mover(),
        eq: {},
        ai: "",
        blocking: false,
        shieldOffUntil: 0,
        lastSwingAnim: 0,
        lastSwing: 0,
        lastMeleeHit: 0,
        lastAttack: 0,
        lastHurt: 0,
        knockUntil: 0,
        swordOut: false,
        noMeleeUntil: 0,
        meleeWatch: { t, d: 99 },
        airMaxY: e.location.y,
        mlg: { active: false, placedAt: 0, landed: 0 },
        ridingTicks: 0,
        ignoredGolems: new Map(),
        golemTrack: new Map(),
        golemAlertAt: -9999,
        golemCooldownUntil: 0,
        lastGolemScan: 0,
        restockUntil: 0,
        restockNextAt: 0,
        chaseFails: 0,
        chaseWatch: { t, d: 999 },
        lastDigAt: -9999,
        breachUntil: 0,
        see: { t: -9999, v: false },
        lastSeen: -9999,
        frozen: false,
        fleeFails: 0,
        corneredUntil: 0,
        stuckTicks: 0,
        lastPos: { ...e.location },
        planLabel: "",
        hunting: false,
        meleeOn: false,
        pickBlack: new Set(),
        lastPickScan: 0,
        lastEat: -9999,
        crystalAt: -9999,
        blastUntil: 0,
        blastOn: false,
        runner: s.kind === "runner" || s.kind === "player"
            ? { task: "", travelFails: 0, lastLootScan: -9999, lastSpawnHelp: -9999, exploreLegs: 0, netherSince: 0, lastScan: -9999 }
            : undefined,
    };
}
/** Can the hunter see the player right now? (cached for a few ticks — ray casts aren't free) */
function canSee(rt, p) {
    const t = now();
    if (t - rt.see.t >= 3) {
        rt.see = { t, v: lineOfSight(rt, p) };
        if (rt.see.v)
            rt.lastSeen = t;
    }
    return rt.see.v;
}
function startRestock(rt, t, why) {
    if (rt.restockUntil > t || t < rt.restockNextAt)
        return;
    rt.restockUntil = t + CFG.RESTOCK_TIME;
    rt.restockNextAt = t + CFG.RESTOCK_TIME + 600;
    dlog(`${rt.s.name} needs blocks (${why}) — going to dig some dirt`);
}
/**
 * Priority: hiding > keep away from a golem that hurt it > low health > golems > blocks >
 * close combat (only when it can actually see the player) > chase/dig > gather/craft.
 */
function decide(rt, p, lastTower) {
    const t = now();
    const s = rt.s;
    const e = rt.e;
    if (rt.hide) {
        if (!rt.hide.breached)
            return "hide";
        rt.hide = undefined;
    }
    let d = Number.POSITIVE_INFINITY;
    if (p) {
        try {
            d = dist(e.location, p.location);
        }
        catch {
            d = Number.POSITIVE_INFINITY;
        }
    }
    const low = s.hp <= CFG.LOW_HP && canHeal(s); // (no way to heal: it fights on, or goes for food)
    // a golem that hit us: while hurt, stay far away from it; otherwise it gets dealt with again
    if (rt.threatId) {
        const g = world.getEntity(rt.threatId);
        if (!alive(g)) {
            rt.threatId = undefined;
        }
        else if (low) {
            const dd = dist(e.location, g.location);
            if (dd < 16)
                rt.retreat = { from: { ...g.location }, until: t + 60, dist: 24 };
            else if (dd > 48)
                rt.threatId = undefined;
        }
        else if (t >= rt.golemCooldownUntil) {
            rt.threatId = undefined;
        }
    }
    if (rt.retreat) {
        if (t < rt.retreat.until)
            return "retreat";
        rt.retreat = undefined;
    }
    // already up on a golem pillar: that's the safest place to be, keep poking from there
    if (low && rt.golem && rt.golem.placed.length >= 3 && d > 10)
        return "golem";
    if (low) {
        if (p) {
            if (rt.mode === "tower" && towerKeep(rt, p))
                return "tower";
            if (towerCondition(rt, p, lastTower))
                return "tower";
            if (t < rt.corneredUntil)
                return "combat";
            return "flee";
        }
        if (e.isOnGround && !inWater(e)) {
            startHide(rt); // nobody around: still go and heal up
            return "hide";
        }
    }
    // iron golems come first — they are the thing that actually kills it (and quick iron)
    if (rt.golem)
        return "golem";
    // diamond / netherite gear lying around: drop everything else and grab it
    if (rt.pick?.premium && !(p && d <= 3))
        return "pickup";
    const prem = premiumScan(rt, p ? d : Number.POSITIVE_INFINITY);
    if (prem) {
        rt.pick = { id: prem.id, since: t, premium: true };
        return "pickup";
    }
    if (t >= rt.golemCooldownUntil) {
        const g = golemScan(rt, !(p && d <= 12)); // (the player right there: no detours for far golems)
        if (g) {
            if (buildingCount(s) >= CFG.GOLEM_PILLAR + 1) {
                startGolem(rt, g);
                return "golem";
            }
            if (isHostile(rt, g.id)) {
                // coming for us and no blocks to build up with: run, then go dig some
                rt.retreat = { from: { ...g.location }, until: t + 120, dist: 20 };
                startRestock(rt, t, "golem");
                return "retreat";
            }
            rt.ignoredGolems.set(g.id, t + 600); // calm: leave it alone until we have blocks
            startRestock(rt, t, "golem");
        }
    }
    // hostile mobs within 15 blocks get cleared out (closing in on the player: only ones right on it)
    if (hostileScan(rt, d, !!rt.seq))
        return "mobs";
    // stuff lying around: walk over for anything good (not in the middle of a close fight)
    if (rt.pick)
        return "pickup";
    const it = pickupScan(rt, !rt.seq && !rt.mining && d > 6);
    if (it) {
        rt.pick = { id: it.id, since: t };
        return "pickup";
    }
    // keep enough blocks for pillars, bridges and hiding
    const blocks = buildingCount(s);
    if (rt.restockUntil > t && blocks >= CFG.STOCKPILE_MIN)
        rt.restockUntil = 0;
    // (dirt wants a shovel; the Nether and End only have stone-like blocks, which want a pickaxe)
    const digTool = e.dimension.id === "minecraft:overworld" ? s.gear.shovel : s.gear.pickaxe;
    if (blocks < CFG.RESTOCK_AT && digTool > 0)
        startRestock(rt, t, "low");
    if (rt.restockUntil > t && d > CFG.RESTOCK_SAFE_DIST)
        return "gather";
    if (!p)
        return "gather";
    const armed = hasWeapon(s.gear);
    const see = canSee(rt, p);
    let dy = 0;
    try {
        dy = Math.abs(p.location.y - e.location.y);
    }
    catch {
        dy = 0;
    }
    const canFight = t >= rt.noMeleeUntil && (armed || d <= CFG.UNARMED_HUNT_RANGE);
    // Close combat only when it can see them and reach them. Behind a wall (a sealed house, a
    // tunnel) it keeps digging instead of pacing around outside.
    if (rt.mode === "combat") {
        if (canFight && d <= CFG.MELEE_RANGE_EXIT && t - rt.lastSeen <= 20 && dy <= 3)
            return "combat";
    }
    else if (canFight && see && d <= CFG.MELEE_RANGE && dy <= 2.5) {
        return "combat";
    }
    const huntRange = rt.mode === "chase" || rt.mode === "combat" ? CFG.HUNT_RANGE_EXIT : CFG.HUNT_RANGE;
    if (fullyGeared(s) || (armed && d <= huntRange) || d <= CFG.UNARMED_HUNT_RANGE)
        return "chase";
    return "gather";
}
function enterMode(rt, mode) {
    if (rt.mode === "tower")
        rt.tower = undefined;
    rt.climb = undefined;
    if (rt.mode === "golem" && mode !== "golem")
        rt.golem = undefined;
    if (mode !== "pickup")
        rt.pick = undefined;
    if (rt.runner && rt.mode === "run" && mode !== "run")
        rt.runner.fight = undefined;
    if (mode === "chase" && rt.mode !== "combat") {
        rt.chaseFails = 0;
        rt.chaseWatch = { t: now(), d: 999 };
    }
    rt.mover.reset();
    rt.mining = undefined;
    rt.seq = undefined;
    if (rt.gather) {
        rt.gather.phase = "scan";
        rt.gather.scan = undefined;
    }
    rt.fill = undefined;
    rt.mode = mode;
    rt.modeSince = now();
    dlog(`${rt.s.name} → ${mode}`);
}
const FIGHT_MODES = new Set(["combat", "tower", "golem", "flee", "mobs"]);
function defaultHand(rt, p) {
    const g = rt.s.gear;
    const w = weaponItem(g);
    const pick = toolItem("pickaxe", g.pickaxe);
    if (rt.mode === "combat" || rt.mode === "tower" || rt.mode === "golem" || rt.mode === "flee" ||
        rt.mode === "hide" || rt.mode === "wait" || rt.mode === "mobs")
        return w || pick;
    if (p) {
        try {
            const d = dist(rt.e.location, p.location);
            if (d <= CFG.SWORD_RANGE)
                rt.swordOut = true;
            else if (d > CFG.SWORD_RANGE_EXIT)
                rt.swordOut = false;
        }
        catch {
            /* ignore */
        }
    }
    if (rt.swordOut && w)
        return w;
    return pick || w;
}
function gatherMode(rt, p) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    // a chest close by (a village, a shipwreck...): smash it open and grab the good stuff
    if (lootTask(rt, 16))
        return;
    if (workStep(rt, p, nextPlan))
        return;
    // fully geared, nothing to do: stand and stare
    holdStill(rt);
    if (p) {
        try {
            face(rt.e, p.getHeadLocation());
        }
        catch {
            /* ignore */
        }
    }
}
/** Start countdown / waiting for the kit menu: stand still, look at the player, take no damage. */
function waitTick(rt, p) {
    if (rt.mode !== "wait")
        enterMode(rt, "wait");
    setAI(rt, "scripted");
    setBlocking(rt, false);
    holdStill(rt);
    if (p) {
        try {
            face(rt.e, p.getHeadLocation());
        }
        catch {
            /* ignore */
        }
    }
}
function setFrozen(rt, on) {
    if (rt.frozen === on)
        return;
    rt.frozen = on;
    try {
        rt.e.setProperty("hunter:frozen", on);
    }
    catch {
        /* ignore */
    }
}
function foeDist(rt, p) {
    if (!p)
        return Number.POSITIVE_INFINITY;
    try {
        return dist(rt.e.location, p.location);
    }
    catch {
        return Number.POSITIVE_INFINITY;
    }
}
/** One tick of thinking for one hunter or speedrunner. */
export function tickHunter(rt, p, lastTower, frozen = false) {
    const e = rt.e;
    rt.hand = undefined;
    try {
        const h = e.getComponent("minecraft:health");
        if (h)
            rt.s.hp = h.currentValue;
        rt.s.loc = { x: e.location.x, y: e.location.y, z: e.location.z };
        rt.s.dim = e.dimension.id;
    }
    catch {
        return;
    }
    readAlert(rt); // keep the golem sensor flag fresh (never act on a stale one)
    setFrozen(rt, frozen);
    if (frozen) {
        waitTick(rt, p);
        finish(rt, p);
        return;
    }
    vitalsTick(rt);
    if (vehicleTick(rt) || mlgTick(rt) || lavaEscape(rt) || unstick(rt)) {
        finish(rt, p);
        return;
    }
    if (emoteBusy(rt)) {
        finish(rt, p);
        return;
    }
    blastproofTick(rt);
    if (now() % 20 === 0) {
        checkOwned(rt.s);
        // diamonds (mined, looted, off a kill) become diamond gear right away — a Friend only uses the
        // ones its player gave back to it (the rest are for its player)
        const made = upgradeDiamonds(rt.s);
        if (made.length > 0) {
            sound(rt.e.dimension, "armor.equip_diamond", rt.e.location, 0.9, 1);
            dlog(`${rt.s.name} made diamond ${made.join(", ")}`);
        }
    }
    // (against the Warden: Strength II and golden-apple absorption hearts kept up the whole fight)
    let warden = false;
    if (rt.golem && rt.s.kind === "runner") {
        try {
            warden = world.getEntity(rt.golem.id)?.typeId === "minecraft:warden";
        }
        catch {
            warden = false;
        }
    }
    maybeEat(rt, rt.runner?.fight || rt.golem ? 14 : 12, warden && rt.golem?.phase === "poke");
    if (warden && rt.golem?.phase !== "provoke")
        maybeDrink(rt);
    const runner = rt.s.kind === "runner" || rt.s.kind === "player";
    let mode = runner ? decideRunner(rt, p, lastTower) : decide(rt, p, lastTower);
    // starving and nothing to eat: food comes before work (never in the middle of a fight)
    const otherFight = rt.runner?.fight && rt.runner.fight.id !== rt.foodPrey?.id;
    if ((mode === "gather" || mode === "run" || mode === "chase") && !otherFight && wantsFood(rt, foeDist(rt, p)))
        mode = "food";
    if (mode !== rt.mode)
        enterMode(rt, mode);
    switch (mode) {
        case "food":
            foodMode(rt);
            break;
        case "run":
            runTask(rt, p);
            break;
        case "pickup":
            if (!pickupMode(rt))
                rt.pick = undefined;
            break;
        case "mobs":
            if (!mobMode(rt))
                holdStill(rt);
            break;
        case "hide":
            hideMode(rt, p);
            break;
        case "flee":
            if (p)
                fleeMode(rt, p);
            break;
        case "tower":
            if (p)
                towerMode(rt, p);
            break;
        case "retreat":
            retreatMode(rt, p);
            break;
        case "golem":
            golemMode(rt);
            break;
        case "combat":
            if (p)
                combatMode(rt, p);
            break;
        case "chase":
            if (p)
                chaseMode(rt, p);
            break;
        default:
            gatherMode(rt, p);
    }
    finish(rt, p);
}
function finish(rt, p) {
    emoteTick(rt);
    torchTick(rt);
    doorTick(rt);
    recordTick(rt);
    const eating = eatTick(rt);
    if (eating)
        rt.hand = eating; // (it can keep walking/fighting while it eats, like a player)
    let main = rt.hand;
    // whatever it just used (a block for a bridge, a bucket, food...) stays in its hand for a moment, so it
    // actually shows instead of flicking back to the pickaxe the very next tick
    if (main)
        rt.handSticky = { item: main, until: now() + 15 };
    if (main === undefined) {
        if (rt.handHold && now() < rt.handHold.until)
            main = rt.handHold.item;
        else if (rt.handSticky && now() < rt.handSticky.until && !FIGHT_MODES.has(rt.mode))
            main = rt.handSticky.item;
        else
            main = defaultHand(rt, p);
    }
    applyEquipment(rt, main);
    if (rt.mode !== "combat" && rt.mode !== "chase")
        setBlocking(rt, false);
    if (rt.mode !== "combat")
        rt.meleeWatch = { t: now(), d: 99 };
}
