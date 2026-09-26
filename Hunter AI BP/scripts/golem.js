import { world } from "@minecraft/server";
import { holdStill, jump, mineTick, pickupItems, placeBlock, setAI, setBlocking, setVelH, swing } from "./actions.js";
import { AIR, HARD, HAZARD, PASS, SOLID, classify, isPlaceableBlock, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { toolItem, weaponItem } from "./items.js";
import { goalMine, goalNear } from "./pathfind.js";
import { descendOnce, grounded, scriptedHit } from "./fight.js";
import { buildingCount, peekBuildingBlock } from "./session.js";
import { alive, blockIdAt, center, dist, distH, dlog, face, feetCell, now, sameCell } from "./util.js";
const IRON = "minecraft:iron_ingot";
function golemCenter(g) {
    const l = g.location;
    return { x: l.x, y: l.y + 1.4, z: l.z };
}
/** Reactive only: a nearby golem the hunter hasn't sworn off, and enough blocks to get out of its reach. */
export function golemScan(rt) {
    const t = now();
    if (t - rt.lastGolemScan < 4)
        return undefined;
    rt.lastGolemScan = t;
    let list;
    try {
        list = rt.e.dimension.getEntities({ type: "minecraft:iron_golem", location: rt.e.location, maxDistance: CFG.GOLEM_DETECT });
    }
    catch {
        return undefined;
    }
    for (const g of list) {
        const until = rt.ignoredGolems.get(g.id);
        if (until !== undefined && until > t)
            continue;
        if (buildingCount(rt.s) < CFG.GOLEM_PILLAR) {
            rt.ignoredGolems.set(g.id, t + 200); // no blocks to pillar with: leave it alone for now
            continue;
        }
        return g;
    }
    return undefined;
}
export function startGolem(rt, g) {
    const t = now();
    rt.golem = {
        id: g.id,
        phase: "approach",
        since: t,
        height: CFG.GOLEM_PILLAR,
        climbed: 0,
        climbT: 0,
        lastHit: t,
        after: "giveup",
        placed: [],
    };
    rt.mover.reset();
    dlog(`${rt.s.name} goes after an iron golem`);
}
/** Is the hunter still in a golem fight it should see through (overrides fleeing at low health)? */
export function golemBusy(rt) {
    const G = rt.golem;
    if (!G)
        return false;
    if (G.phase !== "approach")
        return true;
    return rt.s.hp > CFG.LOW_HP && alive(world.getEntity(G.id));
}
function endGolem(rt, how, golemLoc) {
    const G = rt.golem;
    if (G) {
        // "reengage": it only wandered off, look for it again soon. Otherwise leave it alone for a while.
        rt.ignoredGolems.set(G.id, now() + (how === "reengage" ? 60 : CFG.GOLEM_IGNORE));
    }
    rt.golem = undefined;
    rt.mover.reset();
    if (how === "giveup" && golemLoc)
        rt.retreat = { from: golemLoc, until: now() + 200, dist: 16 };
}
/** Standable spot with open space above (no leaves/ceiling to bonk into while pillaring). */
function openColumn(rt, x, y, z, h) {
    const dim = rt.e.dimension;
    if (!standable(classify(blockIdAt(dim, { x, y: y - 1, z }))))
        return false;
    for (let dy = 0; dy <= h + 2; dy++) {
        const c = classify(blockIdAt(dim, { x, y: y + dy, z }));
        if (c !== AIR && c !== PASS)
            return false;
    }
    return true;
}
function pickPillarSpot(rt, h) {
    const f = feetCell(rt.e.location);
    if (openColumn(rt, f.x, f.y, f.z, h))
        return f;
    let best = f;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
            for (const dy of [0, -1, 1]) {
                if (!openColumn(rt, f.x + dx, f.y + dy, f.z + dz, h))
                    continue;
                const score = -Math.hypot(dx, dz) - Math.abs(dy) * 0.5;
                if (score > bestScore) {
                    bestScore = score;
                    best = { x: f.x + dx, y: f.y + dy, z: f.z + dz };
                }
            }
        }
    }
    return best;
}
/** Start (or restart) building up from where the hunter is. */
function beginPillar(rt, quick = false) {
    const G = rt.golem;
    if (!G)
        return;
    G.spot = quick ? feetCell(rt.e.location) : pickPillarSpot(rt, G.height);
    G.phase = quick || sameCell(G.spot, feetCell(rt.e.location)) ? "pillar" : "reposition";
    G.since = now();
    G.climbed = 0;
    G.climbT = 0;
    G.top = undefined;
    rt.mover.reset();
}
function startDescend(rt, after) {
    const G = rt.golem;
    if (!G)
        return;
    G.after = after;
    G.phase = "descend";
    G.since = now();
    G.top = undefined;
}
/**
 * Fast pillar: every few ticks put a block under its feet and step up onto it.
 * "done" once the pillar is tall enough, "fail" if it can't go any higher.
 */
function climbTick(rt) {
    const G = rt.golem;
    const e = rt.e;
    if (!grounded(e)) {
        // knocked back or still settling: wait until it lands
        if (now() - G.since > 60)
            return "fail";
        return "working";
    }
    if (G.climbed >= G.height)
        return "done";
    rt.hand = peekBuildingBlock(rt.s) ?? rt.hand;
    holdStill(rt);
    if (++G.climbT < CFG.GOLEM_CLIMB_TICKS)
        return "working";
    const f = feetCell(e.location);
    // clear head room first (leaves, a low ceiling)
    for (const up of [2, 3]) {
        const c = { x: f.x, y: f.y + up, z: f.z };
        const hc = classify(blockIdAt(e.dimension, c));
        if (hc === SOLID)
            return mineTick(rt, c) === "fail" ? "fail" : "working";
        if (hc === HARD || hc === HAZARD)
            return "fail";
    }
    if (buildingCount(rt.s) <= 0)
        return "fail";
    // center on the column before placing
    const l = e.location;
    if (Math.hypot(f.x + 0.5 - l.x, f.z + 0.5 - l.z) > 0.2) {
        try {
            e.teleport({ x: f.x + 0.5, y: l.y, z: f.z + 0.5 });
        }
        catch {
            /* ignore */
        }
    }
    if (!placeBlock(rt, f))
        return "fail";
    G.placed.push(f);
    G.climbed++;
    G.climbT = 0;
    G.since = now();
    try {
        e.teleport({ x: f.x + 0.5, y: f.y + 1, z: f.z + 0.5 });
        e.clearVelocity();
    }
    catch {
        /* ignore */
    }
    swing(rt);
    return G.climbed >= G.height ? "done" : "working";
}
/** Stay exactly on the pillar top: undo knockback, notice if it was knocked off or the pillar broke. */
function holdTop(rt) {
    const G = rt.golem;
    const top = G.top;
    const e = rt.e;
    if (!top)
        return "off";
    if (!standable(classify(blockIdAt(e.dimension, { x: top.x, y: top.y - 1, z: top.z }))))
        return "off"; // pillar got broken under it
    const l = e.location;
    const dh = Math.hypot(top.x + 0.5 - l.x, top.z + 0.5 - l.z);
    if (dh < 0.3 && l.y >= top.y - 0.2) {
        try {
            const v = e.getVelocity();
            e.applyImpulse({ x: -v.x, y: 0, z: -v.z });
        }
        catch {
            /* ignore */
        }
        return "on";
    }
    if (dh > 1.6 || l.y < top.y - 1.3)
        return "off";
    try {
        e.teleport({ x: top.x + 0.5, y: top.y, z: top.z + 0.5 });
        e.clearVelocity();
    }
    catch {
        /* ignore */
    }
    return "on";
}
/** Its own blocks left in the world (knocked off mid-climb, rebuilt elsewhere) that are close enough to take back. */
function leftovers(rt) {
    const G = rt.golem;
    const dim = rt.e.dimension;
    const pos = rt.e.location;
    G.placed = G.placed.filter((c) => isPlaceableBlock(blockIdAt(dim, c)) && dist(pos, center(c)) < 10);
    return G.placed;
}
/** Pillar up out of the golem's reach, hit it from above, climb down and take its iron (and the blocks back). */
export function golemMode(rt) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const G = rt.golem;
    if (!G)
        return;
    const t = now();
    const e = rt.e;
    const golem = world.getEntity(G.id);
    const gAlive = alive(golem);
    const g = rt.s.gear;
    if (G.phase !== "pillar")
        rt.hand = weaponItem(g) || toolItem("pickaxe", g.pickaxe);
    const done = G.phase === "descend" || G.phase === "cleanup" || G.phase === "collect";
    if (gAlive && golem && !done)
        G.deathLoc = { ...golem.location };
    if (!gAlive && !done) {
        if (G.deathLoc)
            startDescend(rt, "collect");
        else {
            endGolem(rt, "done");
            return;
        }
    }
    const gl = gAlive && golem ? golem.location : undefined;
    if (gl && G.phase !== "descend" && G.phase !== "cleanup")
        face(e, golemCenter(golem));
    switch (G.phase) {
        case "approach": {
            if (!gl)
                return;
            const d = distH(e.location, gl);
            let heading = 0;
            try {
                const v = golem.getVelocity();
                heading = (v.x * (e.location.x - gl.x) + v.z * (e.location.z - gl.z)) / (d || 1);
            }
            catch {
                heading = 0;
            }
            if (d <= CFG.GOLEM_BUILD_DIST || (heading > 0.05 && d <= CFG.GOLEM_DETECT)) {
                // get up first, hit it after: never trade blows on the ground
                beginPillar(rt);
                return;
            }
            if (t - G.since > 200) {
                endGolem(rt, "reengage");
                return;
            }
            rt.mover.go(rt, goalNear(gl, CFG.GOLEM_BUILD_DIST - 2, -2, 2), `golem:${Math.floor(gl.x / 2)},${Math.floor(gl.z / 2)}`, {
                speed: CFG.RUN_SPEED,
                canDig: false,
                reserve: CFG.GOLEM_PILLAR_MAX,
            });
            rt.mover.tick(rt);
            return;
        }
        case "reposition": {
            const sp = G.spot ?? feetCell(e.location);
            const l = e.location;
            const dx = sp.x + 0.5 - l.x;
            const dz = sp.z + 0.5 - l.z;
            const dh = Math.hypot(dx, dz);
            if ((dh < 0.3 && grounded(e)) || t - G.since > 16) {
                G.phase = "pillar";
                G.since = t;
                holdStill(rt);
                return;
            }
            if (dh >= 0.05)
                setVelH(e, (dx / dh) * Math.min(CFG.RUN_SPEED, dh), (dz / dh) * Math.min(CFG.RUN_SPEED, dh));
            if (sp.y > Math.floor(l.y + 0.5) && e.isOnGround)
                jump(e);
            return;
        }
        case "pillar": {
            if (golem && gAlive)
                scriptedHit(rt, golem, G.climbed >= 2 ? CFG.GOLEM_REACH : CFG.SCRIPT_REACH); // poke it on the way up
            const r = climbTick(rt);
            if (r === "done" || (r === "fail" && G.climbed >= 3)) {
                G.phase = "poke";
                G.top = feetCell(e.location);
                G.lastHit = t;
                G.farSince = undefined;
                return;
            }
            if (r === "fail") {
                // can't get high enough here: back off from the golem instead of fighting it on the ground
                dlog(`${rt.s.name} can't pillar here — backing off`);
                G.deathLoc = undefined;
                startDescend(rt, "giveup");
            }
            return;
        }
        case "poke": {
            if (holdTop(rt) === "off") {
                // knocked off (or the pillar was broken): build right back up where it landed
                dlog(`${rt.s.name} got knocked off — rebuilding`);
                if (buildingCount(rt.s) > 0)
                    beginPillar(rt, true);
                else
                    endGolem(rt, "giveup", gl ? { ...gl } : undefined);
                return;
            }
            if (!golem || !gl)
                return;
            if (scriptedHit(rt, golem, CFG.GOLEM_REACH))
                G.lastHit = t;
            const dH = distH(e.location, gl);
            if (dH > 10) {
                if (G.farSince === undefined)
                    G.farSince = t;
                if (t - G.farSince > CFG.GOLEM_WANDER_TIMEOUT) {
                    dlog(`${rt.s.name}: golem wandered off — climbing down`);
                    startDescend(rt, "reengage");
                }
            }
            else {
                G.farSince = undefined;
                // close by but never hittable (other level, behind something): stop wasting time, but only
                // climb down once it's a safe distance away (or it has been ages)
                const stale = t - G.lastHit;
                if ((stale > CFG.GOLEM_NOHIT_TIMEOUT && dH > 5) || stale > CFG.GOLEM_NOHIT_TIMEOUT * 2) {
                    dlog(`${rt.s.name} can't hit the golem — backing off`);
                    startDescend(rt, "giveup");
                }
            }
            return;
        }
        case "descend": {
            if (descendOnce(rt, G.placed) === "done" || t - G.since > 200) {
                G.phase = "cleanup";
                G.since = t;
                G.target = undefined;
                rt.mover.reset();
            }
            return;
        }
        case "cleanup": {
            // take back any of its blocks still standing nearby (skip it if the golem is still around)
            const left = gAlive ? [] : leftovers(rt);
            if (left.length === 0 || t - G.since > 240) {
                if (G.after === "collect" && G.deathLoc) {
                    G.phase = "collect";
                    G.since = t;
                }
                else {
                    endGolem(rt, G.after, gl ? { ...gl } : { ...e.location });
                }
                return;
            }
            const tg = left[0];
            const f = feetCell(e.location);
            if (goalMine(tg).test(f.x, f.y, f.z)) {
                if (mineTick(rt, tg, true) !== "working")
                    G.placed.shift();
                return;
            }
            rt.mover.go(rt, goalMine(tg), "golemblock:" + tg.x + "," + tg.y + "," + tg.z, { speed: CFG.WALK_SPEED, noPlace: true });
            const st = rt.mover.tick(rt);
            if (st === "failed")
                G.placed.shift();
            return;
        }
        case "collect": {
            const loc = G.deathLoc;
            if (!loc) {
                endGolem(rt, "done");
                return;
            }
            rt.mover.go(rt, goalNear(loc, 1.5, -2, 2), "collect:" + G.id, { speed: CFG.RUN_SPEED });
            const st = rt.mover.tick(rt);
            pickupItems(rt, e.location, 2.5, (id) => id === IRON);
            if (st === "arrived" || st === "failed" || t - G.since > 200) {
                const n = pickupItems(rt, loc, 4, (id) => id === IRON);
                if (n > 0)
                    dlog(`${rt.s.name} took ${n} iron from the golem`);
                endGolem(rt, "done");
            }
            return;
        }
    }
}
/** The golem landed a hit. Get up out of its reach (or higher) instead of running on the ground. */
export function onGolemHitHunter(rt, golem) {
    const gl = { ...golem.location };
    const G = rt.golem;
    const blocks = buildingCount(rt.s);
    if (G && G.id === golem.id) {
        switch (G.phase) {
            case "approach":
            case "reposition":
                if (blocks > 0) {
                    beginPillar(rt, true);
                    return;
                }
                break;
            case "pillar":
                return; // keep climbing
            case "poke":
                // it can still reach us up here: go one higher
                if (G.height < CFG.GOLEM_PILLAR_MAX && blocks > 0) {
                    G.height++;
                    G.phase = "pillar";
                    G.since = now();
                    G.climbT = CFG.GOLEM_CLIMB_TICKS;
                    dlog(`${rt.s.name} still in golem reach — building higher`);
                }
                return;
            default:
                // climbing down / collecting while it's alive: back up again
                if (blocks > 0) {
                    G.deathLoc = undefined;
                    beginPillar(rt, true);
                    return;
                }
        }
    }
    else if (!G && blocks >= CFG.GOLEM_PILLAR) {
        // a golem jumped it: fight back from a pillar right here
        startGolem(rt, golem);
        beginPillar(rt, true);
        return;
    }
    // no blocks to get away with: run
    rt.ignoredGolems.set(golem.id, now() + CFG.GOLEM_IGNORE);
    rt.golem = undefined;
    rt.mover.reset();
    rt.threatId = golem.id;
    rt.retreat = { from: gl, until: now() + 200, dist: 16 };
    dlog(`${rt.s.name} got hit by a golem — retreating`);
}
export function onGolemDied(rt, id, loc) {
    const G = rt.golem;
    if (!G || G.id !== id)
        return;
    if (loc)
        G.deathLoc = loc;
    startDescend(rt, "collect");
}
