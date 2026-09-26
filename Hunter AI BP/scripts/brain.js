import { world } from "@minecraft/server";
import { applyEquipment, seqTick, setAI, setBlocking } from "./actions.js";
import { CFG } from "./config.js";
import { lavaEscape, mlgTick, unstick, vehicleTick } from "./extras.js";
import { chaseMode, combatMode, towerCondition, towerKeep, towerMode } from "./fight.js";
import { golemBusy, golemMode, golemScan, startGolem } from "./golem.js";
import { hasWeapon, toolItem, weaponItem } from "./items.js";
import { Mover } from "./mover.js";
import { fullyGeared, nextPlan, planLabel, usesFurnace, usesTable } from "./planner.js";
import { fleeMode, retreatMode, walledMode } from "./survive.js";
import { alive, dist, dlog, now } from "./util.js";
import { stationNear, startPickup, workTick } from "./work.js";
export function createRT(s, e) {
    const t = now();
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
        lastGolemScan: 0,
        fleeFails: 0,
        corneredUntil: 0,
        stuckTicks: 0,
        lastPos: { ...e.location },
        planLabel: "",
        hunting: false,
        meleeOn: false,
    };
}
/** Priority: water clutch > low health > golem > close combat > chase > gather/craft. */
function decide(rt, p, lastTower) {
    const t = now();
    const s = rt.s;
    if (rt.wall) {
        if (!rt.wall.breached)
            return "walled";
        rt.wall = undefined;
    }
    // mid golem fight (up a pillar, climbing down, collecting): see it through — the pillar top is the
    // safest place to be, even at low health
    if (rt.golem) {
        if (golemBusy(rt))
            return "golem";
        rt.golem = undefined;
    }
    let d = Number.POSITIVE_INFINITY;
    if (p) {
        try {
            d = dist(rt.e.location, p.location);
        }
        catch {
            d = Number.POSITIVE_INFINITY;
        }
    }
    // a golem that hit us: stay away from it (much farther when hurt, so it can't find us walled in)
    if (rt.threatId) {
        const g = world.getEntity(rt.threatId);
        if (!alive(g)) {
            rt.threatId = undefined;
        }
        else {
            const dd = dist(rt.e.location, g.location);
            const keep = s.hp <= CFG.LOW_HP ? 28 : 12;
            if (dd < keep)
                rt.retreat = { from: { ...g.location }, until: t + 60, dist: keep + 2 };
            else if (dd > 48)
                rt.threatId = undefined;
        }
    }
    if (rt.retreat) {
        if (t < rt.retreat.until)
            return "retreat";
        rt.retreat = undefined;
    }
    if (p && s.hp <= CFG.LOW_HP) {
        if (rt.mode === "tower" && towerKeep(rt, p))
            return "tower";
        if (towerCondition(rt, p, lastTower))
            return "tower";
        if (t < rt.corneredUntil)
            return "combat";
        return "flee";
    }
    const golem = golemScan(rt);
    if (golem) {
        startGolem(rt, golem);
        return "golem";
    }
    if (!p)
        return "gather";
    const armed = hasWeapon(s.gear);
    const meleeRange = rt.mode === "combat" ? CFG.MELEE_RANGE_EXIT : CFG.MELEE_RANGE;
    if (d <= meleeRange && t >= rt.noMeleeUntil && (armed || d <= CFG.UNARMED_HUNT_RANGE))
        return "combat";
    const huntRange = rt.mode === "chase" || rt.mode === "combat" ? CFG.HUNT_RANGE_EXIT : CFG.HUNT_RANGE;
    if (fullyGeared(s) || (armed && d <= huntRange) || d <= CFG.UNARMED_HUNT_RANGE)
        return "chase";
    return "gather";
}
function enterMode(rt, mode) {
    if (rt.mode === "tower")
        rt.tower = undefined;
    if (rt.mode === "golem" && mode !== "golem")
        rt.golem = undefined;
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
function defaultHand(rt, p) {
    const g = rt.s.gear;
    const w = weaponItem(g);
    const pick = toolItem("pickaxe", g.pickaxe);
    if (rt.mode === "combat" || rt.mode === "tower" || rt.mode === "golem" || rt.mode === "flee")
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
    if (rt.seq) {
        seqTick(rt);
        return;
    }
    const s = rt.s;
    const tableNear = stationNear(rt, "table");
    const furnaceNear = stationNear(rt, "furnace");
    const plan = nextPlan(s, tableNear, furnaceNear, now());
    rt.planLabel = planLabel(plan);
    if (tableNear && !usesTable(plan)) {
        startPickup(rt, "table");
        if (rt.seq)
            seqTick(rt);
        return;
    }
    if (furnaceNear && !usesFurnace(plan)) {
        startPickup(rt, "furnace");
        if (rt.seq)
            seqTick(rt);
        return;
    }
    if (plan.t !== "gather")
        rt.gather = undefined;
    if (plan.t !== "fill_bucket")
        rt.fill = undefined;
    workTick(rt, plan, p);
    if (rt.seq)
        seqTick(rt);
}
/** One tick of thinking for one hunter. */
export function tickHunter(rt, p, lastTower) {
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
    if (vehicleTick(rt) || mlgTick(rt) || lavaEscape(rt) || unstick(rt)) {
        finish(rt, p);
        return;
    }
    const mode = decide(rt, p, lastTower);
    if (mode !== rt.mode)
        enterMode(rt, mode);
    switch (mode) {
        case "walled":
            walledMode(rt, p);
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
            retreatMode(rt);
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
    let main = rt.hand;
    if (main === undefined) {
        if (rt.handHold && now() < rt.handHold.until)
            main = rt.handHold.item;
        else
            main = defaultHand(rt, p);
    }
    applyEquipment(rt, main);
    if (rt.mode !== "combat" && rt.mode !== "chase")
        setBlocking(rt, false);
    if (rt.mode !== "combat")
        rt.meleeWatch = { t: now(), d: 99 };
}
