import { lifeTask } from "./life.js";
import { saveWinningRun } from "./replay.js";
import { mateOf, supportTask } from "./team.js";
import { bedTask, onSheepKilled } from "./beds.js";
import { world } from "@minecraft/server";
import { holdStill, inWater, seqTick, setAI, setBlocking } from "./actions.js";
import { grant } from "./adv.js";
import { bossTask } from "./bosses.js";
import { brewTask } from "./brew.js";
import { CFG } from "./config.js";
import { craftEyes, endTask, strongholdTask } from "./endgame.js";
import { lineOfSight, towerCondition, towerKeep } from "./fight.js";
import { lootTask } from "./loot.js";
import { PEARL, ROD, SKULL, needsNether, netherTask } from "./nether.js";
import { pickupScan, premiumScan } from "./pickup.js";
import { golemScan, needsIron, startGolem } from "./golem.js";
import { hostileScan } from "./hostiles.js";
import { buildPortalAt, netherPortalTask, portalIntact, arrivalPortal } from "./portal.js";
import { runnerPlan } from "./runplan.js";
import { RUN_GOAL_LABEL, buildingCount, inv, invAdd, invTake } from "./session.js";
import { startHide } from "./survive.js";
import { travelTo } from "./travel.js";
import { alive, dist, dlog, now, peaceful, sound } from "./util.js";
import { gatherTick, workStep } from "./work.js";
import { canHeal } from "./vitals.js";
let transfer = () => undefined;
/** Wiring from sessions.ts (avoids an import cycle). */
export function setTransferHook(t) {
    transfer = t;
}
export function formatTime(ticks) {
    const secs = Math.floor(ticks / 20);
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const sec = secs % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}
/** It did it. */
export function winGoal(rt, goal) {
    winGoalFor(rt.s, goal);
}
export function winGoalFor(s, goal) {
    const R = s.run;
    if (!R)
        return;
    R.won = R.won ?? [];
    if (R.won.includes(goal))
        return;
    R.won.push(goal);
    const time = formatTime(R.elapsed);
    if (goal === "dragon")
        grant(s, "free_end");
    try {
        world.sendMessage(`§6§l${s.name} beat the game!§r §7(${RUN_GOAL_LABEL[goal]}) §7in §e${time}`);
        world.sendMessage(`<${s.name}> gg`);
        for (const p of world.getAllPlayers()) {
            p.onScreenDisplay.setTitle("§6GG", { fadeInDuration: 5, stayDuration: 60, fadeOutDuration: 20, subtitle: `§e${s.name} §7— ${time}` });
            p.playSound("random.levelup", { volume: 1, pitch: 1 });
        }
    }
    catch {
        /* ignore */
    }
    dlog(`${s.name} won: ${goal}`);
    saveWinningRun(s, RUN_GOAL_LABEL[goal]);
    // a team wins together
    const mate = mateOf(s);
    if (mate?.run && mate.run.goal === goal && !(mate.run.won ?? []).includes(goal))
        winGoalFor(mate, goal);
}
/** The dragon is dead (by its hand). */
export function dragonKilled(s) {
    const R = s.run;
    grant(s, "free_end");
    if (R?.goal === "dragon")
        winGoalFor(s, "dragon");
    else if (R) {
        R.won = R.won ?? [];
        if (!R.won.includes("dragon"))
            R.won.push("dragon"); // (done with the End either way)
    }
}
/** Loot from the mobs it kills (the game only drops some of these for players). */
export function onRunnerKill(rt, dead, loc) {
    const s = rt.s;
    const R = s.run;
    let type = "";
    try {
        type = dead.typeId;
    }
    catch {
        return;
    }
    const hostile = ["minecraft:blaze", "minecraft:enderman", "minecraft:wither_skeleton", "minecraft:piglin", "minecraft:zombie",
        "minecraft:skeleton", "minecraft:creeper", "minecraft:spider", "minecraft:warden", "minecraft:wither", "minecraft:elder_guardian",
        "minecraft:ender_dragon"];
    if (hostile.includes(type))
        grant(s, "monster_hunter");
    switch (type) {
        case "minecraft:sheep":
            onSheepKilled(rt);
            if (s.kind === "player")
                invAdd(s, "minecraft:white_wool", 1);
            break;
        case "minecraft:skeleton":
        case "minecraft:stray":
            if (s.kind === "player")
                invAdd(s, "minecraft:bone", 1 + Math.floor(Math.random() * 2)); // (for taming a wolf)
            break;
        case "minecraft:blaze":
            if (Math.random() < 0.6) {
                s.inv[ROD] = (s.inv[ROD] ?? 0) + 1;
                sound(rt.e.dimension, "random.pop", rt.e.location, 0.6, 1.3);
                grant(s, "into_fire");
            }
            break;
        case "minecraft:enderman":
            if (Math.random() < 0.6) {
                s.inv[PEARL] = (s.inv[PEARL] ?? 0) + 1;
                sound(rt.e.dimension, "random.pop", rt.e.location, 0.6, 1.3);
            }
            break;
        case "minecraft:wither_skeleton":
            if (Math.random() < 0.34) {
                s.inv[SKULL] = (s.inv[SKULL] ?? 0) + 1;
                sound(rt.e.dimension, "random.pop", rt.e.location, 0.6, 1.3);
                grant(s, "spooky");
            }
            break;
        case "minecraft:iron_golem":
            if (R?.goal === "golem") {
                grant(s, "golem_down");
                winGoal(rt, "golem");
            }
            break;
        case "minecraft:elder_guardian":
            if (R?.goal === "elder") {
                grant(s, "elder_down");
                winGoal(rt, "elder");
            }
            break;
        case "minecraft:warden":
            if (R?.goal === "warden") {
                grant(s, "warden_down");
                winGoal(rt, "warden");
            }
            break;
        case "minecraft:wither":
            if (R?.goal === "wither") {
                grant(s, "wither_down");
                winGoal(rt, "wither");
            }
            break;
        case "minecraft:ender_dragon":
            dragonKilled(s);
            break;
    }
    void loc;
}
// ---------------------------------------------------------------- deciding
/** Fights it sees through even when hurt. */
const GOAL_BOSSES = new Set([
    "minecraft:ender_dragon", "minecraft:wither", "minecraft:elder_guardian", "minecraft:warden", "minecraft:iron_golem",
]);
/** Which mode this tick (fighting a player / hiding / its run...). */
export function decideRunner(rt, foe, lastTower) {
    const t = now();
    const s = rt.s;
    const e = rt.e;
    if (rt.hide) {
        const H = rt.hide;
        if (!H.breached)
            return "hide";
        // something got at it in there (a blaze, an arrow...) and nobody is right there: take the
        // hideout down and come back to the ground instead of staying up on it
        if (!foe && (H.wallPlaced.length > 0 || H.pillarPlaced.length > 0)) {
            H.breached = false;
            H.phase = "open";
            return "hide";
        }
        rt.hide = undefined;
    }
    let d = Number.POSITIVE_INFINITY;
    if (foe) {
        try {
            d = dist(e.location, foe.location);
        }
        catch {
            d = Number.POSITIVE_INFINITY;
        }
    }
    // Against the goal boss it keeps going down to 3 hearts (golden apples help); anything else isn't
    // worth getting that low for.
    const fightId = rt.runner?.fight?.id;
    const fightMobE = fightId ? world.getEntity(fightId) : undefined;
    const golemE = rt.golem ? world.getEntity(rt.golem.id) : undefined;
    const boss = golemE && alive(golemE) ? golemE
        : fightMobE && alive(fightMobE) && GOAL_BOSSES.has(fightMobE.typeId) ? fightMobE : undefined;
    const low = s.hp <= (boss ? 6 : CFG.LOW_HP) && canHeal(s);
    // a golem that hit it: keep away while hurt, otherwise deal with it again
    if (rt.threatId) {
        const g = world.getEntity(rt.threatId);
        if (!alive(g))
            rt.threatId = undefined;
        else if (low) {
            const dd = dist(e.location, g.location);
            if (dd < 16)
                rt.retreat = { from: { ...g.location }, until: t + 60, dist: 24 };
            else if (dd > 48)
                rt.threatId = undefined;
        }
        else if (t >= rt.golemCooldownUntil)
            rt.threatId = undefined;
    }
    if (rt.retreat) {
        if (t < rt.retreat.until)
            return "retreat";
        rt.retreat = undefined;
    }
    // up on its pillar is the safest place there is from an iron golem — and against the Warden,
    // climbing down next to it is certain death: it fights on from up there (golden apples!)
    const onGolemPillar = !!rt.golem && ((rt.golem.placed.length >= 3 && golemE?.typeId === "minecraft:iron_golem") ||
        (rt.golem.phase === "poke" && golemE?.typeId === "minecraft:warden"));
    if (low && onGolemPillar && d > 10)
        return "golem";
    const threat = boss ?? (fightMobE && alive(fightMobE) ? fightMobE : undefined);
    if (low && !foe && threat) {
        // back off from the blaze / enderman / boss, then box in and heal; the fight goes on after
        const big = threat === boss;
        rt.retreat = { from: { ...threat.location }, until: t + (big ? 160 : 80), dist: big ? 24 : 12 };
        if (rt.runner)
            rt.runner.fight = undefined;
        rt.golem = undefined;
        dlog(`${s.name} is low — backing off to heal`);
        return "retreat";
    }
    if (low) {
        if (foe) {
            if (rt.mode === "tower" && towerKeep(rt, foe))
                return "tower";
            if (towerCondition(rt, foe, lastTower))
                return "tower";
            if (t < rt.corneredUntil)
                return "combat";
            return "flee";
        }
        if (!onGolemPillar && e.isOnGround && !inWater(e)) {
            startHide(rt);
            return "hide";
        }
    }
    if (rt.golem)
        return "golem";
    // diamond / netherite gear lying around: go get it
    if (rt.pick?.premium && !(foe && d <= 3))
        return "pickup";
    const prem = premiumScan(rt, foe ? d : Number.POSITIVE_INFINITY);
    if (prem) {
        rt.pick = { id: prem.id, since: t, premium: true };
        return "pickup";
    }
    // quick iron: a golem close by while it still needs iron gear
    if (!foe && e.dimension.id === "minecraft:overworld" && t >= rt.golemCooldownUntil && needsIron(s) &&
        buildingCount(s) >= CFG.GOLEM_PILLAR + 1) {
        const g = golemScan(rt);
        if (g) {
            startGolem(rt, g);
            return "golem";
        }
    }
    if (foe) {
        let see = false;
        try {
            see = lineOfSight(rt, foe);
        }
        catch {
            see = false;
        }
        if (see)
            rt.lastSeen = t;
        const dy = Math.abs(foe.location.y - e.location.y);
        if (rt.mode === "combat" ? d <= CFG.MELEE_RANGE_EXIT && t - rt.lastSeen <= 20 && dy <= 3 && t >= rt.noMeleeUntil
            : see && d <= CFG.MELEE_RANGE && dy <= 2.5 && t >= rt.noMeleeUntil)
            return "combat";
        return "chase";
    }
    // hostile mobs within 15 blocks get cleared out (not while the goal boss is out)
    if (!bossOut(rt) && hostileScan(rt, Number.POSITIVE_INFINITY, !!rt.seq))
        return "mobs";
    // things lying around worth picking up
    if (rt.pick)
        return "pickup";
    const it = pickupScan(rt, !rt.seq && !rt.mining && !rt.runner?.fight);
    if (it) {
        rt.pick = { id: it.id, since: t };
        return "pickup";
    }
    return "run";
}
// ---------------------------------------------------------------- the run
/** The goal boss is up and it's fighting it. */
function bossOut(rt) {
    const R = rt.s.run;
    const RR = rt.runner;
    if (!R || !RR || R.goal === "dragon" || R.goal === "diamond")
        return false;
    if (rt.golem)
        return true;
    if (RR.fight) {
        const m = world.getEntity(RR.fight.id);
        if (m && alive(m) && GOAL_BOSSES.has(m.typeId))
            return true;
    }
    return R.goal === "wither" && RR.boss?.phase === "wither:fight" && witherNear(rt);
}
function witherNear(rt) {
    try {
        return rt.e.dimension.getEntities({ type: "minecraft:wither", location: rt.e.location, maxDistance: 96 }).length > 0;
    }
    catch {
        return false;
    }
}
/** A boss still hanging around where it died: grabbing its stuff now would just get it killed again. */
function bossAt(rt, at) {
    try {
        for (const type of ["minecraft:warden", "minecraft:wither", "minecraft:elder_guardian"]) {
            if (rt.e.dimension.getEntities({ type, location: at, maxDistance: 20 }).length > 0)
                return true;
        }
    }
    catch {
        /* ignore */
    }
    return false;
}
const peaceNoted = new Set();
/** Hang around after winning. */
function idleTask(rt) {
    const RR = rt.runner;
    if (RR)
        RR.task = "done — gg";
    holdStill(rt);
}
/** Go back to where it died and pick its stuff back up (items last 5 minutes). */
function recoverTask(rt) {
    const R = rt.s.run;
    const RR = rt.runner;
    if (!R || !RR || !R.deathLoc)
        return false;
    const D = R.deathLoc;
    const t = now();
    if (D.dim !== rt.e.dimension.id || t - D.at > 5600) {
        R.deathLoc = undefined;
        return false;
    }
    if (bossAt(rt, D)) {
        // wait it out a safe distance away (a warden digs back down after a minute of quiet)
        RR.task = "waiting for the boss to leave its stuff";
        if (dist(rt.e.location, D) < 30) {
            const away = { x: D.x + (rt.e.location.x - D.x) * 3, y: rt.e.location.y, z: D.z + (rt.e.location.z - D.z) * 3 };
            travelTo(rt, away, "recover-wait", { r: 3, dy: 6 });
        }
        else
            holdStill(rt);
        return true;
    }
    RR.task = "running back for its stuff";
    const st = travelTo(rt, D, "recover", { r: 1.5, dy: 3 });
    if (st === "failed")
        R.deathLoc = undefined;
    else if (st === "arrived") {
        pickupScan(rt, false);
        if (t - D.at > 200)
            R.deathLoc = undefined;
        D.at = Math.min(D.at, t - 200); // stay a moment, then move on
    }
    return true;
}
/** One tick of the actual speedrun. */
export function runTask(rt, foe) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const s = rt.s;
    const R = s.run;
    const RR = rt.runner;
    if (!R || !RR)
        return;
    const dim = rt.e.dimension;
    if (rt.seq) {
        seqTick(rt); // finishing a craft / smelt
        return;
    }
    // the survival Player: just lives
    if (R.goal === "survive") {
        lifeTask(rt, foe, recoverTask);
        return;
    }
    // teammate: sticks with its leader and backs it up (it fights the dragon alongside it, though)
    if (dim.id !== "minecraft:the_end" && supportTask(rt))
        return;
    if (dim.id === "minecraft:the_end") {
        if (endTask(rt, () => undefined))
            transfer(rt, "exit");
        return;
    }
    if (dim.id === "minecraft:nether") {
        if (netherTask(rt)) {
            transfer(rt, "to_overworld");
            return;
        }
        if (!needsNether(s) && !(R.portalN && portalIntact(dim, R.portalN))) {
            // its way home is gone: build a new one right here
            RR.task = "building a portal home";
            const o = arrivalPortal(dim, rt.e.location);
            if ((s.inv["minecraft:obsidian"] ?? 0) >= 10)
                invTake(s, "minecraft:obsidian", 10);
            buildPortalAt(dim, o, o.axis, "minecraft:netherrack");
            R.portalN = o;
        }
        return;
    }
    // ---- overworld
    if (R.won?.includes(R.goal)) {
        idleTask(rt);
        return;
    }
    if (recoverTask(rt))
        return;
    if (lootTask(rt, R.goal === "diamond" ? 48 : 24))
        return;
    if (R.goal === "diamond" && inv(s, "minecraft:diamond") >= 1) {
        winGoal(rt, "diamond");
        return;
    }
    // those bosses don't exist on Peaceful: it says so, gears up anyway and waits for the difficulty to go up
    const noBoss = peaceful() && (R.goal === "warden" || R.goal === "elder" || R.goal === "wither");
    if (!noBoss)
        peaceNoted.delete(s.id);
    else if (!peaceNoted.has(s.id)) {
        peaceNoted.add(s.id);
        try {
            world.sendMessage(`§7${s.name}: §e${RUN_GOAL_LABEL[R.goal]}§7 can't be done on Peaceful — set the difficulty to Easy or harder.`);
        }
        catch {
            /* ignore */
        }
    }
    // gear first — unless the boss is already out (no wandering off to mine gold mid-fight)
    if (!bossOut(rt) && workStep(rt, foe, runnerPlan))
        return;
    if (noBoss) {
        RR.task = "waiting: no bosses on Peaceful";
        holdStill(rt);
        return;
    }
    switch (R.goal) {
        case "diamond":
            RR.task = "mining for diamonds";
            gatherTick(rt, "diamond", 1, foe);
            return;
        case "dragon": {
            // (standing at the portal filling frames: finish that before worrying about more eyes)
            const atPortal = RR.eyes?.phase === "fill" || RR.eyes?.phase === "enter";
            if (!atPortal && needsNether(s)) {
                if (netherPortalTask(rt))
                    transfer(rt, "to_nether");
                return;
            }
            if (craftEyes(rt))
                return;
            // beds for the dragon (a village's, or wool from sheep)
            if (bedTask(rt))
                return;
            if (strongholdTask(rt))
                transfer(rt, "to_end");
            return;
        }
        case "wither": {
            // (once the T is going up — or the Wither is out — the skulls and soul sand are spent: no going back)
            const B = RR.boss;
            const started = !!B && B.phase.startsWith("wither") && (B.n > 0 || B.phase === "wither:fight");
            if (!started && !witherNear(rt) && needsNether(s)) {
                RR.task = "heading to the Nether (skulls)";
                if (netherPortalTask(rt))
                    transfer(rt, "to_nether");
                return;
            }
            bossTask(rt);
            return;
        }
        case "warden":
            // potions first (Nether: rods, wart, glowstone → brew at home)
            if (!bossOut(rt) && !RR.stand && needsNether(s)) {
                RR.task = "heading to the Nether (potion ingredients)";
                if (netherPortalTask(rt))
                    transfer(rt, "to_nether");
                return;
            }
            if (!bossOut(rt) && brewTask(rt))
                return;
            bossTask(rt);
            return;
        default:
            bossTask(rt);
    }
}
