import { world } from "@minecraft/server";
import { holdStill, jump, pickupItems, runAway, setAI, setBlocking, setVelH } from "./actions.js";
import { AIR, PASS, classify, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { ownClanGolem } from "./clans.js";
import { descendOnce, grounded, pillarOnce, scriptedHit } from "./fight.js";
import { toolItem, weaponItem } from "./items.js";
import { goalFar, goalNear } from "./pathfind.js";
import { buildingCount } from "./session.js";
import { alive, blockIdAt, dist, distH, dlog, face, feetCell, now, sameCell } from "./util.js";
const IRON = "minecraft:iron_ingot";
function golemCenter(g) {
    const l = g.location;
    return { x: l.x, y: l.y + 1.4, z: l.z };
}
// ---------------------------------------------------------------- is it coming for us?
/**
 * The entity file has a sensor that flips `hunter:golem_alert` whenever an iron golem within
 * 16 blocks has a target. There is no stable API to read a mob's target, so we combine that
 * signal with whether the golem is actually heading our way.
 */
export function readAlert(rt) {
    try {
        if (rt.e.getProperty("hunter:golem_alert") === true) {
            rt.golemAlertAt = now();
            rt.e.setProperty("hunter:golem_alert", false);
        }
    }
    catch {
        /* ignore */
    }
}
export function isHostile(rt, id) {
    const tr = rt.golemTrack.get(id);
    return !!tr && tr.hostileUntil > now();
}
export function markHostile(rt, id, ticks = 400) {
    const t = now();
    const tr = rt.golemTrack.get(id) ?? { d: 99, t, hostileUntil: 0 };
    tr.hostileUntil = Math.max(tr.hostileUntil, t + ticks);
    rt.golemTrack.set(id, tr);
}
/** Update what we know about one golem: is it coming for us? */
function watchGolem(rt, g, t) {
    const pos = rt.e.location;
    const gl = g.location;
    const d = dist(pos, gl);
    const tr = rt.golemTrack.get(g.id) ?? { d, t, hostileUntil: 0 };
    let heading = 0;
    try {
        const v = g.getVelocity();
        const dh = Math.hypot(pos.x - gl.x, pos.z - gl.z) || 1;
        heading = (v.x * (pos.x - gl.x) + v.z * (pos.z - gl.z)) / dh;
    }
    catch {
        heading = 0;
    }
    // did the golem itself move toward us since last time? (not us walking up to it)
    let closing = false;
    if (tr.gx !== undefined && tr.gz !== undefined && t - tr.t <= 12) {
        const before = Math.hypot(pos.x - tr.gx, pos.z - tr.gz);
        closing = before - Math.hypot(pos.x - gl.x, pos.z - gl.z) > 0.25;
    }
    const alert = t - rt.golemAlertAt <= 20;
    if (alert && (heading > 0.03 || closing || d <= 6))
        tr.hostileUntil = Math.max(tr.hostileUntil, t + 200);
    tr.d = d;
    tr.t = t;
    tr.gx = gl.x;
    tr.gz = gl.z;
    rt.golemTrack.set(g.id, tr);
    return tr;
}
/**
 * Look around for golems. Returns the golem to deal with right now: an angry one within 16
 * blocks (always first), or a calm one within 7 blocks (to go and pick a fight with).
 */
/** Still short of iron gear (sword, pickaxe, bucket, chestplate) and ingots: a golem is quick iron. */
export function needsIron(s) {
    const g = s.gear;
    const short = g.sword < 3 || g.pickaxe < 3 || g.bucket < 1 || (s.kind !== "runner" && g.chest < 3);
    return short && (s.inv[IRON] ?? 0) < 12;
}
/** `wide`: allowed to look far out for a calm golem when it needs iron (not while its target is close). */
export function golemScan(rt, wide = true) {
    const t = now();
    if (t - rt.lastGolemScan < 4)
        return undefined;
    rt.lastGolemScan = t;
    readAlert(rt);
    // needing iron, it goes looking for golems much further out
    const detect = wide && needsIron(rt.s) ? CFG.GOLEM_IRON_DETECT : CFG.GOLEM_DETECT;
    let list;
    try {
        list = rt.e.dimension.getEntities({ type: "minecraft:iron_golem", location: rt.e.location, maxDistance: Math.max(CFG.GOLEM_SCAN, detect) });
    }
    catch {
        return undefined;
    }
    let pick;
    let pickScore = Number.POSITIVE_INFINITY;
    for (const g of list) {
        if (ownClanGolem(rt.s, g))
            continue; // (its own clan's guard)
        const tr = watchGolem(rt, g, t);
        const d = tr.d;
        const hostile = tr.hostileUntil > t;
        // gave up on this one (couldn't reach it from the pillar): leave it be unless it's right on us
        if ((rt.ignoredGolems.get(g.id) ?? 0) > t && !(hostile && d <= 5))
            continue;
        if (!hostile && d > detect)
            continue; // calm and not close: leave it alone
        const score = d - (hostile ? 100 : 0);
        if (score < pickScore) {
            pickScore = score;
            pick = g;
        }
    }
    if (rt.golemTrack.size > 24)
        for (const [k, v] of rt.golemTrack)
            if (t - v.t > 600)
                rt.golemTrack.delete(k);
    return pick;
}
// ---------------------------------------------------------------- the fight
export function startGolem(rt, g, angry = false) {
    const t = now();
    const hostile = angry || isHostile(rt, g.id);
    rt.golem = {
        id: g.id,
        phase: hostile ? "backoff" : "provoke",
        since: t,
        baseY: feetCell(rt.e.location).y,
        height: 0,
        lastHit: t,
        after: "retreat",
        pillar: { jumpT: 0, fromY: 0 },
        placed: [],
    };
    rt.mover.reset();
    dlog(`${rt.s.name}: ${hostile ? "a golem is coming for it — backing off to pillar" : "going to anger a golem"}`);
}
function endGolem(rt, opts = {}) {
    const G = rt.golem;
    if (G && opts.ignore)
        rt.ignoredGolems.set(G.id, now() + CFG.GOLEM_IGNORE);
    rt.golem = undefined;
    rt.mover.reset();
    if (opts.retreatFrom)
        rt.retreat = { from: opts.retreatFrom, until: now() + 200, dist: 16 };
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
/** Dry ground to stand on (not water: you can't jump-build out of water). */
function dryCell(rt, x, y, z) {
    const dim = rt.e.dimension;
    if (!standable(classify(blockIdAt(dim, { x, y: y - 1, z }))))
        return false;
    for (const dy of [0, 1]) {
        const c = classify(blockIdAt(dim, { x, y: y + dy, z }));
        if (c !== AIR && c !== PASS)
            return false;
    }
    return true;
}
/** Where to build: an open column close by (no leaves to bonk into), else any dry spot. */
function pickPillarSpot(rt, golemLoc) {
    const f = feetCell(rt.e.location);
    if (openColumn(rt, f.x, f.y, f.z))
        return f;
    let best;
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
    if (best)
        return best;
    if (dryCell(rt, f.x, f.y, f.z))
        return f; // it will dig through whatever is overhead
    for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
            for (const dy of [0, 1, -1])
                if (dryCell(rt, f.x + dx, f.y + dy, f.z + dz))
                    return { x: f.x + dx, y: f.y + dy, z: f.z + dz };
        }
    }
    return undefined;
}
function beginPillar(rt, golemLoc) {
    const G = rt.golem;
    if (!G)
        return;
    const t = now();
    const spot = pickPillarSpot(rt, golemLoc);
    rt.mover.reset();
    if (!spot) {
        // in water / nowhere to build: keep running
        G.tries = (G.tries ?? 0) + 1;
        if (G.tries > 3) {
            endGolem(rt, { retreatFrom: { ...golemLoc } });
            return;
        }
        G.phase = "backoff";
        G.fleeFrom = { ...golemLoc };
        G.since = t;
        return;
    }
    G.spot = spot;
    G.phase = "reposition";
    G.since = t;
}
/** Another angry golem close by? (keep fighting from the pillar instead of climbing down) */
function nextAngryGolem(rt, exceptId) {
    try {
        for (const g of rt.e.dimension.getEntities({ type: "minecraft:iron_golem", location: rt.e.location, maxDistance: 10 })) {
            if (g.id !== exceptId && isHostile(rt, g.id))
                return g;
        }
    }
    catch {
        /* ignore */
    }
    return undefined;
}
/**
 * Anger it (if it isn't already coming), run a few blocks to get a head start,
 * pillar 4 up where it can't reach, poke it to death from above, take the iron.
 */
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
        if (G.phase === "poke" || G.phase === "pillar" || G.phase === "lower") {
            const next = nextAngryGolem(rt, G.id);
            if (next) {
                G.id = next.id; // another one is coming: stay up here
                G.lastHit = t;
                return;
            }
        }
        if (G.deathLoc && G.placed.length > 0) {
            G.after = "collect";
            G.phase = "descend";
        }
        else if (G.deathLoc) {
            G.phase = "collect";
            G.since = t;
        }
        else {
            endGolem(rt);
            return;
        }
    }
    switch (G.phase) {
        case "provoke": {
            // A golem close by that isn't after us (yet). Golems go for monsters that come near, so first
            // just show up a few blocks away; if it still ignores us, walk up and hit it.
            if (!golem)
                return;
            const gl = golem.location;
            face(e, golemCenter(golem));
            if (t % 2 === 0) {
                readAlert(rt);
                watchGolem(rt, golem, t);
            }
            if (isHostile(rt, G.id)) {
                G.phase = "backoff";
                G.since = t;
                rt.mover.reset();
                return;
            }
            if (t - G.since > 200) {
                endGolem(rt, { ignore: true });
                return;
            }
            const d = distH(e.location, gl);
            const waited = G.watchT ?? 0;
            if (d <= 6 && waited < 20) {
                G.watchT = waited + 1; // standing in its face: give it a moment to notice
                holdStill(rt);
                return;
            }
            if (scriptedHit(rt, golem, CFG.SCRIPT_REACH)) {
                markHostile(rt, G.id);
                dlog(`${rt.s.name} angered a golem`);
                G.phase = "backoff";
                G.since = t;
                rt.mover.reset();
                return;
            }
            rt.mover.go(rt, goalNear(gl, waited >= 20 ? 2.5 : 5.5, -2, 2), `golem:${Math.floor(gl.x / 2)},${Math.floor(gl.z / 2)}`, {
                speed: CFG.RUN_SPEED,
                noPlace: true,
            });
            rt.mover.tick(rt);
            return;
        }
        case "backoff": {
            // "go a bit far": get a head start before building up
            if (!golem)
                return;
            const gl = golem.location;
            const d = distH(e.location, gl);
            if (d >= CFG.GOLEM_BACKOFF || t - G.since > 100) {
                beginPillar(rt, gl);
                return;
            }
            // run from where it was when this leg started (a fixed goal: no re-planning while it follows)
            const from = (G.fleeFrom ?? (G.fleeFrom = { ...gl }));
            rt.mover.go(rt, goalFar(from, CFG.GOLEM_BACKOFF + 4, true), `backoff:${Math.floor(from.x)},${Math.floor(from.z)}`, {
                speed: CFG.ESCAPE_SPEED,
                noPlace: true,
            });
            const st = rt.mover.tick(rt);
            if (st === "planning")
                runAway(rt, gl, CFG.ESCAPE_SPEED); // never stand still next to it
            if (st === "failed" || st === "arrived" || st === "partial") {
                if (d >= CFG.GOLEM_BACKOFF - 2)
                    beginPillar(rt, gl);
                else {
                    G.fleeFrom = { ...gl }; // it kept up: keep running from where it is now
                    rt.mover.reset();
                }
            }
            return;
        }
        case "reposition": {
            const sp = G.spot ?? feetCell(e.location);
            const l = e.location;
            const dx = sp.x + 0.5 - l.x;
            const dz = sp.z + 0.5 - l.z;
            const dh = Math.hypot(dx, dz);
            if ((dh < 0.25 && grounded(e)) || t - G.since > 20) {
                G.phase = "pillar";
                G.since = t;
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
                if (scriptedHit(rt, golem, CFG.SCRIPT_REACH))
                    markHostile(rt, G.id); // poke it on the way up
            }
            // high enough: about 4 blocks above wherever the golem is standing (at least 2 above the
            // ground here, even if it's down in a hole or a pond)
            const want = Math.max((golem ? Math.floor(golem.location.y + 0.5) : G.baseY) + CFG.GOLEM_PILLAR + (G.extra ?? 0), G.baseY + 2);
            if (G.pillar.jumpT === 0 && G.placed.length > 0 && grounded(e) &&
                (feetCell(e.location).y >= want || G.placed.length >= CFG.GOLEM_PILLAR + 4)) {
                G.phase = "poke";
                G.lastHit = Math.max(G.lastHit, t - CFG.GOLEM_NOHIT_TIMEOUT / 2);
                return;
            }
            const r = pillarOnce(rt, G.pillar, G.placed);
            if (r === "done")
                G.since = t;
            if (r === "fail" || t - G.since > 100) {
                if (G.placed.length >= 3) {
                    G.phase = "poke";
                    if (r === "fail")
                        G.lastHit = t; // (a stuck build doesn't reset the give-up timer)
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
            // knocked sideways on the pillar top: step right back onto the middle of it
            if (G.placed.length > 0 && grounded(e) === false) {
                const top = G.placed[G.placed.length - 1];
                const l = e.location;
                const off = Math.hypot(top.x + 0.5 - l.x, top.z + 0.5 - l.z);
                if (off > 0.35 && off < 1.6 && l.y >= top.y + 0.5) {
                    try {
                        e.teleport({ x: top.x + 0.5, y: top.y + 1, z: top.z + 0.5 });
                        e.clearVelocity();
                    }
                    catch {
                        /* ignore */
                    }
                }
            }
            if (!golem)
                return;
            face(e, golemCenter(golem));
            if (golem.typeId === "minecraft:warden") {
                // 500 health and a sonic boom every few seconds: it's a race. Swing the moment the sword is
                // ready — from the ground, then jump, and the next one lands on the way down as a critical
                // (like a player spam-critting from a pillar)
                if (t - rt.lastAttack >= CFG.ATTACK_COOLDOWN) {
                    let vy = 0;
                    try {
                        vy = e.getVelocity().y;
                    }
                    catch {
                        vy = 0;
                    }
                    if (grounded(e)) {
                        if (scriptedHit(rt, golem, CFG.GOLEM_REACH))
                            G.lastHit = t;
                        if (t - (G.jumpAt ?? -99) > 8) {
                            jump(e, 0.42);
                            G.jumpAt = t;
                        }
                    }
                    else if (vy < -0.04 && scriptedHit(rt, golem, CFG.GOLEM_REACH, 1.5)) {
                        G.lastHit = t;
                    }
                }
            }
            else if (scriptedHit(rt, golem, CFG.GOLEM_REACH)) {
                G.lastHit = t;
                markHostile(rt, G.id);
            }
            // The golem climbed something or dropped into a hole: keep ~4 blocks above its feet
            // (high enough that it can't reach, low enough to reach it).
            if (t % 5 === 0 && grounded(e)) {
                const f = feetCell(e.location);
                const gy = Math.floor(golem.location.y + 0.5);
                if (f.y < gy + CFG.GOLEM_PILLAR - 1 && buildingCount(rt.s) > 0 && G.placed.length < CFG.GOLEM_PILLAR + 6) {
                    G.phase = "pillar"; // it got higher: build up again right away
                    G.since = t;
                    return;
                }
                const below = { x: f.x, y: f.y - 1, z: f.z };
                if (t - G.lastHit > 40 && f.y > Math.max(gy + CFG.GOLEM_PILLAR + (G.extra ?? 0), G.baseY + 2) && G.placed.some((c) => sameCell(c, below))) {
                    G.lowerTo = f.y - 1;
                    G.phase = "lower";
                    return;
                }
            }
            if (t - G.lastHit > CFG.GOLEM_NOHIT_TIMEOUT) {
                dlog(`${rt.s.name} can't hit the golem — backing off`);
                G.deathLoc = undefined;
                G.after = "retreat";
                G.phase = "descend";
            }
            return;
        }
        case "lower": {
            // step down one block of the pillar
            if (golem)
                face(e, golemCenter(golem));
            if (grounded(e) && feetCell(e.location).y <= (G.lowerTo ?? -999)) {
                G.phase = "poke";
                return;
            }
            if (descendOnce(rt, G.placed) === "done")
                G.phase = "poke";
            return;
        }
        case "descend": {
            if (descendOnce(rt, G.placed) === "done") {
                if (G.after === "collect" && G.deathLoc) {
                    G.phase = "collect";
                    G.since = t;
                }
                else {
                    endGolem(rt, { ignore: true, retreatFrom: golem && alive(golem) ? { ...golem.location } : undefined });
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
            rt.mover.go(rt, goalNear(loc, 1.5, -2, 2), "collect:" + G.id, { speed: CFG.WALK_SPEED, noPlace: true });
            const st = rt.mover.tick(rt);
            pickupItems(rt, e.location, 2.5, (id) => id === IRON);
            if (st === "arrived" || st === "failed" || t - G.since > 200) {
                const n = pickupItems(rt, loc, 6, (id) => id === IRON);
                if (n > 0)
                    dlog(`${rt.s.name} took ${n} iron from the golem`);
                endGolem(rt);
            }
            return;
        }
    }
}
/** The golem landed a hit: jump off, get away, and deal with it again from a distance. */
export function onGolemHitHunter(rt, golem) {
    const gl = { ...golem.location };
    markHostile(rt, golem.id, 600);
    // already up its pillar and still got reached: don't jump down into it — build one higher
    const G = rt.golem;
    if (G && G.id === golem.id && G.placed.length >= 2 && rt.s.hp > 6 && buildingCount(rt.s) > 0 &&
        (G.phase === "poke" || G.phase === "pillar" || G.phase === "lower") && (G.extra ?? 0) < 3) {
        G.extra = (G.extra ?? 0) + 1;
        G.phase = "pillar";
        G.since = now();
        dlog(`${rt.s.name} still in golem reach — building higher`);
        return;
    }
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
    if (rt.hide)
        rt.hide.breached = true; // its hideout isn't safe from this golem
    rt.mover.reset();
    rt.threatId = golem.id;
    rt.golemCooldownUntil = now() + CFG.GOLEM_REENGAGE;
    rt.retreat = { from: gl, until: now() + CFG.GOLEM_REENGAGE, dist: 12 };
    dlog(`${rt.s.name} got hit by a golem — retreating`);
}
export function onGolemDied(rt, id, loc) {
    const G = rt.golem;
    if (!G || G.id !== id)
        return;
    if (loc)
        G.deathLoc = loc;
}
/** Something hit this golem (e.g. the hunter): it will be after the hunter now. */
export function onGolemHurtBy(rt, golemId) {
    markHostile(rt, golemId);
}
export { buildingCount };
