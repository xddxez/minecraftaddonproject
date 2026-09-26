import { world } from "@minecraft/server";
import { holdStill, jump, pickupItems, setAI, setBlocking, setVelH } from "./actions.js";
import { AIR, PASS, classify, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { toolItem, weaponItem } from "./items.js";
import { goalNear } from "./pathfind.js";
import { descendOnce, grounded, pillarOnce, scriptedHit } from "./fight.js";
import { buildingCount } from "./session.js";
import { alive, blockIdAt, dist, dlog, face, feetCell, now } from "./util.js";
const IRON = "minecraft:iron_ingot";
function golemCenter(g) {
    const l = g.location;
    return { x: l.x, y: l.y + 1.4, z: l.z };
}
/** Reactive only: a golem within 7 blocks that the hunter hasn't sworn off. */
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
            rt.ignoredGolems.set(g.id, t + 400); // no blocks to pillar with: leave it alone for now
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
        baseY: feetCell(rt.e.location).y,
        height: 0,
        lastHit: t,
        after: "retreat",
        pillar: { jumpT: 0, fromY: 0 },
        placed: [],
    };
    rt.mover.reset();
    dlog(`${rt.s.name} goes after an iron golem`);
}
function endGolem(rt, retreatFrom) {
    const G = rt.golem;
    if (G)
        rt.ignoredGolems.set(G.id, now() + CFG.GOLEM_IGNORE);
    rt.golem = undefined;
    rt.mover.reset();
    if (retreatFrom)
        rt.retreat = { from: retreatFrom, until: now() + 200 };
}
/** Standable spot with open space above (no leaves/ceiling to bonk into while pillaring). */
function openColumn(rt, x, y, z) {
    const dim = rt.e.dimension;
    if (!standable(classify(blockIdAt(dim, { x, y: y - 1, z }))))
        return false;
    for (let dy = 0; dy <= CFG.GOLEM_PILLAR + 2; dy++) {
        const c = classify(blockIdAt(dim, { x, y: y + dy, z }));
        if (c !== AIR && c !== PASS)
            return false;
    }
    return true;
}
function pickPillarSpot(rt, golemLoc) {
    const f = feetCell(rt.e.location);
    if (openColumn(rt, f.x, f.y, f.z))
        return f;
    let best = f;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
            for (const dy of [0, -1, 1]) {
                if (!openColumn(rt, f.x + dx, f.y + dy, f.z + dz))
                    continue;
                const score = -Math.hypot(dx, dz) + 0.3 * Math.hypot(f.x + dx - golemLoc.x, f.z + dz - golemLoc.z);
                if (score > bestScore) {
                    bestScore = score;
                    best = { x: f.x + dx, y: f.y + dy, z: f.z + dz };
                }
            }
        }
    }
    return best;
}
function beginPillar(rt, golemLoc) {
    const G = rt.golem;
    if (!G)
        return;
    G.spot = pickPillarSpot(rt, golemLoc);
    G.phase = "reposition";
    G.since = now();
    rt.mover.reset();
}
/** Pillar 4 up, poke the golem from above with reach, take its iron. */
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
    if (gAlive && golem && G.phase !== "descend" && G.phase !== "collect")
        G.deathLoc = { ...golem.location };
    if (!gAlive && G.phase !== "descend" && G.phase !== "collect") {
        if (G.deathLoc) {
            G.after = "collect";
            G.phase = "descend";
        }
        else {
            endGolem(rt);
            return;
        }
    }
    switch (G.phase) {
        case "approach": {
            if (!golem)
                return;
            const gl = golem.location;
            face(e, golemCenter(golem));
            const d = dist(e.location, gl);
            if (G.watchD === undefined || G.watchT === undefined) {
                G.watchD = d;
                G.watchT = t;
            }
            const watched = t - G.watchT >= 8;
            let heading = 0;
            try {
                const v = golem.getVelocity();
                const dl = Math.hypot(e.location.x - gl.x, e.location.z - gl.z) || 1;
                heading = (v.x * (e.location.x - gl.x) + v.z * (e.location.z - gl.z)) / dl;
            }
            catch {
                heading = 0;
            }
            const coming = heading > 0.03 || (watched && d < G.watchD - 0.4);
            if (coming || d <= CFG.GOLEM_PROVOKE_DIST) {
                // it is coming for us (or we're close enough to start it): swing once and build up
                scriptedHit(rt, golem, CFG.SCRIPT_REACH);
                beginPillar(rt, gl);
                return;
            }
            if (t - G.since > 200) {
                endGolem(rt);
                return;
            }
            if (!watched) {
                holdStill(rt);
                return;
            }
            // it isn't coming: walk up and pick the fight
            rt.mover.go(rt, goalNear(gl, 3, -2, 2), `golem:${Math.floor(gl.x / 2)},${Math.floor(gl.z / 2)}`, {
                speed: CFG.RUN_SPEED,
                canDig: false,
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
            if ((dh < 0.25 && grounded(e)) || t - G.since > 30) {
                G.phase = "pillar";
                G.baseY = feetCell(e.location).y;
                holdStill(rt);
                return;
            }
            if (dh >= 0.25)
                setVelH(e, (dx / dh) * Math.min(CFG.RUN_SPEED, dh), (dz / dh) * Math.min(CFG.RUN_SPEED, dh));
            if (sp.y > Math.floor(l.y + 0.5) && e.isOnGround)
                jump(e);
            return;
        }
        case "pillar": {
            if (golem) {
                face(e, golemCenter(golem));
                scriptedHit(rt, golem, CFG.SCRIPT_REACH); // poke it on the way up
            }
            if (G.placed.length >= CFG.GOLEM_PILLAR) {
                G.phase = "poke";
                G.lastHit = t;
                return;
            }
            const r = pillarOnce(rt, G.pillar, G.placed);
            if (r === "fail") {
                if (G.placed.length >= 2) {
                    G.phase = "poke";
                    G.lastHit = t;
                }
                else {
                    G.after = "retreat";
                    G.phase = "descend";
                }
            }
            return;
        }
        case "poke": {
            holdStill(rt);
            if (!golem)
                return;
            face(e, golemCenter(golem));
            if (scriptedHit(rt, golem, CFG.GOLEM_REACH))
                G.lastHit = t;
            if (t - G.lastHit > CFG.GOLEM_NOHIT_TIMEOUT) {
                dlog(`${rt.s.name} can't hit the golem — backing off`);
                G.deathLoc = undefined;
                G.after = "retreat";
                G.phase = "descend";
            }
            return;
        }
        case "descend": {
            if (descendOnce(rt, G.placed) === "done") {
                if (G.after === "collect" && G.deathLoc) {
                    G.phase = "collect";
                    G.since = t;
                }
                else {
                    endGolem(rt, golem && alive(golem) ? { ...golem.location } : { ...e.location });
                }
            }
            return;
        }
        case "collect": {
            const loc = G.deathLoc;
            if (!loc) {
                endGolem(rt);
                return;
            }
            rt.mover.go(rt, goalNear(loc, 1.5, -2, 2), "collect:" + G.id, { speed: CFG.WALK_SPEED });
            const st = rt.mover.tick(rt);
            pickupItems(rt, e.location, 2.5, (id) => id === IRON);
            if (st === "arrived" || st === "failed" || t - G.since > 200) {
                const n = pickupItems(rt, loc, 4, (id) => id === IRON);
                if (n > 0)
                    dlog(`${rt.s.name} took ${n} iron from the golem`);
                endGolem(rt);
            }
            return;
        }
    }
}
/** The golem landed a hit: abandon the fight, jump off the pillar and get away from it. */
export function onGolemHitHunter(rt, golem) {
    const gl = { ...golem.location };
    rt.ignoredGolems.set(golem.id, now() + CFG.GOLEM_IGNORE);
    if (rt.golem && rt.golem.placed.length > 0) {
        try {
            const l = rt.e.location;
            const dx = l.x - gl.x;
            const dz = l.z - gl.z;
            const len = Math.hypot(dx, dz) || 1;
            rt.e.applyImpulse({ x: (dx / len) * 0.6, y: 0.35, z: (dz / len) * 0.6 });
        }
        catch {
            /* ignore */
        }
    }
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
    G.after = "collect";
    G.phase = "descend";
}
