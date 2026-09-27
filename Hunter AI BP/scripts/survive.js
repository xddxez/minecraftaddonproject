import { world } from "@minecraft/server";
import { holdStill, inWater, jump, mineTick, placeBlock, runAway, setAI, setBlocking, setVelH } from "./actions.js";
import { AIR, LAVA_SET, PASS, SOLID, classify, replaceable, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { descendOnce, grounded, pillarOnce } from "./fight.js";
import { weaponItem } from "./items.js";
import { goalAway } from "./pathfind.js";
import { buildingCount, peekBuildingBlock } from "./session.js";
import { alive, blockIdAt, center, dist, distH, dlog, face, feetCell, now } from "./util.js";
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** A golem that hurt us and is still around: keep well away from it too while fleeing. */
function threatGolem(rt) {
    if (!rt.threatId)
        return undefined;
    const g = world.getEntity(rt.threatId);
    if (!alive(g))
        return undefined;
    return { ...g.location };
}
/** Low health: run away from the player (and from any golem that hurt it), then build a hiding pillar. */
export function fleeMode(rt, p) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const e = rt.e;
    const pl = p.location;
    rt.hand = weaponItem(rt.s.gear) || undefined;
    const golem = threatGolem(rt);
    const far = distH(e.location, pl) >= CFG.FLEE_DIST && (!golem || distH(e.location, golem) >= 20);
    if (far && e.isOnGround && !inWater(e)) {
        startHide(rt);
        return;
    }
    const away = [{ at: pl, d: CFG.FLEE_DIST + 2 }];
    if (golem)
        away.push({ at: golem, d: 24 });
    const gk = golem ? `${Math.floor(golem.x / 6)},${Math.floor(golem.z / 6)}` : "-";
    rt.mover.go(rt, goalAway(away, true), `flee:${Math.floor(pl.x / 4)},${Math.floor(pl.z / 4)}:${gk}`, {
        speed: CFG.ESCAPE_SPEED,
    });
    const st = rt.mover.tick(rt);
    if (st === "planning")
        runAway(rt, pl, CFG.ESCAPE_SPEED); // don't stand there while it thinks
    if (st === "moving") {
        rt.fleeFails = 0;
    }
    else if (st === "failed") {
        rt.fleeFails++;
        const d = dist(e.location, pl);
        if (rt.fleeFails >= 2 && d <= 4) {
            rt.corneredUntil = now() + 100; // nowhere to run and they're right here: fight back
            rt.fleeFails = 0;
            dlog(`${rt.s.name} is cornered`);
        }
        else if (rt.fleeFails >= 2 && d > 6 && e.isOnGround) {
            startHide(rt); // can't get further away, but they're not on top of it: hide right here
        }
    }
}
function openColumn(dim, x, y, z, h) {
    if (!standable(classify(blockIdAt(dim, { x, y: y - 1, z }))))
        return false;
    for (let dy = 0; dy <= h + 2; dy++) {
        const c = classify(blockIdAt(dim, { x, y: y + dy, z }));
        if (c !== AIR && c !== PASS)
            return false;
    }
    return true;
}
function canBurrow(dim, fl) {
    if (classify(blockIdAt(dim, fl)) !== SOLID)
        return false;
    if (!standable(classify(blockIdAt(dim, { x: fl.x, y: fl.y - 1, z: fl.z }))))
        return false;
    for (const [dx, dz] of DIRS)
        if (LAVA_SET.has(blockIdAt(dim, { x: fl.x + dx, y: fl.y, z: fl.z + dz })))
            return false;
    return true;
}
/** Cells that box in the top of the pillar: both body levels on 4 sides, plus a roof. */
function boxCells(f) {
    const out = [{ x: f.x, y: f.y + 2, z: f.z }];
    for (const [dx, dz] of DIRS)
        out.push({ x: f.x + dx, y: f.y + 1, z: f.z + dz });
    for (const [dx, dz] of DIRS)
        out.push({ x: f.x + dx, y: f.y, z: f.z + dz });
    return out;
}
export function startHide(rt) {
    const blocks = buildingCount(rt.s);
    const t = now();
    // pillar first (out of reach), then whatever is left boxes in the top (9 blocks for a full box)
    const height = Math.max(0, Math.min(CFG.HIDE_HEIGHT, blocks - 1));
    rt.hide = {
        phase: blocks >= 3 ? "spot" : "burrow",
        since: t,
        pillar: { jumpT: 0, fromY: 0 },
        pillarPlaced: [],
        height,
        wallCells: [],
        wallPlaced: [],
        i: 0,
        lastHeal: t,
        breached: false,
        burrowed: 0,
    };
    rt.mover.reset();
    dlog(`${rt.s.name} is going to hide (${blocks} blocks)`);
}
/** Run → pillar up → box in the top → regenerate → open up → come back down. */
export function hideMode(rt, p) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const H = rt.hide;
    if (!H)
        return;
    const t = now();
    const e = rt.e;
    const dim = e.dimension;
    if (p && (H.phase === "heal" || H.phase === "wall")) {
        try {
            face(e, p.getHeadLocation());
        }
        catch {
            /* ignore */
        }
    }
    switch (H.phase) {
        case "spot": {
            // find a column with open sky close by
            if (!H.spot) {
                const f = feetCell(e.location);
                H.spot = f;
                let best = 99;
                for (let dx = -2; dx <= 2; dx++) {
                    for (let dz = -2; dz <= 2; dz++) {
                        for (const dy of [0, -1, 1]) {
                            if (!openColumn(dim, f.x + dx, f.y + dy, f.z + dz, H.height + 1))
                                continue;
                            const d = Math.hypot(dx, dz) + Math.abs(dy);
                            if (d < best) {
                                best = d;
                                H.spot = { x: f.x + dx, y: f.y + dy, z: f.z + dz };
                            }
                        }
                    }
                }
            }
            const sp = H.spot;
            const l = e.location;
            const dx = sp.x + 0.5 - l.x;
            const dz = sp.z + 0.5 - l.z;
            const dh = Math.hypot(dx, dz);
            if ((dh < 0.25 && grounded(e)) || t - H.since > 30) {
                H.phase = H.height >= 1 ? "pillar" : "wall";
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
            if (H.pillarPlaced.length >= H.height) {
                H.phase = "wall";
                return;
            }
            if (pillarOnce(rt, H.pillar, H.pillarPlaced) === "fail")
                H.phase = "wall";
            return;
        }
        case "wall": {
            holdStill(rt);
            if (t - rt.lastHurt < 10 && t - H.since > 20) {
                H.breached = true;
                return;
            }
            if (!grounded(e))
                return;
            if (H.wallCells.length === 0)
                H.wallCells = boxCells(feetCell(e.location));
            if (t % 2 !== 0)
                return;
            while (H.i < H.wallCells.length) {
                const c = H.wallCells[H.i++];
                if (!replaceable(blockIdAt(dim, c)))
                    continue;
                if (buildingCount(rt.s) <= 0)
                    break;
                rt.hand = peekBuildingBlock(rt.s) ?? rt.hand;
                face(e, center(c));
                if (placeBlock(rt, c))
                    H.wallPlaced.push(c);
                return;
            }
            H.phase = "heal";
            H.lastHeal = t;
            dlog(`${rt.s.name} is hiding ${H.pillarPlaced.length} blocks up`);
            return;
        }
        case "heal": {
            holdStill(rt);
            // shot, or someone towered up to it: this hideout isn't safe
            if (t - rt.lastHurt < 10) {
                H.breached = true;
                dlog(`${rt.s.name} got hurt in its hideout`);
                return;
            }
            // the player broke in?
            if (p) {
                const opened = H.wallPlaced.some((c) => replaceable(blockIdAt(dim, c)));
                let near = false;
                try {
                    near = dist(e.location, p.location) <= 6;
                }
                catch {
                    near = false;
                }
                if (opened && near) {
                    H.breached = true;
                    dlog(`${rt.s.name}'s hideout was broken open`);
                    return;
                }
            }
            const h = e.getComponent("minecraft:health");
            const hp = h ? h.currentValue : 20;
            if (hp < CFG.RECOVER_HP) {
                if (h && t - H.lastHeal >= CFG.HEAL_EVERY) {
                    H.lastHeal = t;
                    try {
                        h.setCurrentValue(Math.min(h.effectiveMax, hp + 1));
                        dim.spawnParticle("minecraft:heart_particle", e.getHeadLocation());
                    }
                    catch {
                        /* ignore */
                    }
                }
                return;
            }
            H.phase = "open";
            dlog(`${rt.s.name} healed up and is coming down`);
            return;
        }
        case "open": {
            const next = H.wallPlaced.find((c) => classify(blockIdAt(dim, c)) === SOLID);
            if (!next) {
                if (H.pillarPlaced.length > 0)
                    H.phase = "down";
                else
                    rt.hide = undefined;
                return;
            }
            if (mineTick(rt, next) !== "working")
                H.wallPlaced = H.wallPlaced.filter((c) => c !== next);
            return;
        }
        case "down": {
            if (descendOnce(rt, H.pillarPlaced) === "done")
                rt.hide = undefined;
            return;
        }
        case "burrow": {
            // not enough blocks for a pillar: dig down two and put a lid on it
            holdStill(rt);
            if (!grounded(e))
                return;
            const f = feetCell(e.location);
            if (H.burrowed < 2) {
                const fl = { x: f.x, y: f.y - 1, z: f.z };
                if (canBurrow(dim, fl)) {
                    if (mineTick(rt, fl) === "done")
                        H.burrowed++;
                    return;
                }
                H.burrowed = 2;
            }
            H.wallCells = boxCells(f);
            H.phase = "wall";
            return;
        }
    }
}
/** Get away from something (a golem that hit it) — without running into the player when hurt. */
export function retreatMode(rt, p) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const R = rt.retreat;
    if (!R)
        return;
    const d = R.dist ?? 16;
    const away = [{ at: R.from, d }];
    if (p && rt.s.hp <= CFG.LOW_HP)
        away.push({ at: p.location, d: CFG.FLEE_DIST });
    const pk = away.length > 1 ? `${Math.floor(p.location.x / 6)},${Math.floor(p.location.z / 6)}` : "-";
    rt.mover.go(rt, goalAway(away, true), `retreat:${Math.floor(R.from.x / 3)},${Math.floor(R.from.z / 3)},${d}:${pk}`, {
        speed: CFG.ESCAPE_SPEED,
        noPlace: true,
    });
    const st = rt.mover.tick(rt);
    if (st === "planning")
        runAway(rt, R.from, CFG.ESCAPE_SPEED);
    if (st === "arrived" || now() >= R.until)
        rt.retreat = undefined;
}
