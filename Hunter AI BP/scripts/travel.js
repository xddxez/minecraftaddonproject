import { world } from "@minecraft/server";
import { setVelH } from "./actions.js";
import { CFG } from "./config.js";
import { pillarOnce } from "./fight.js";
import { goalNear } from "./pathfind.js";
import { buildingCount } from "./session.js";
import { clamp, distH, dlog, now, run } from "./util.js";
/**
 * Keeping the Speedrunner's part of the world running when no player is near it (Bedrock only
 * simulates chunks around players): it keeps a ticking area centred on itself and moves it along.
 */
function short(id) {
    return id.replace(/[^a-z0-9]/gi, "").slice(-8);
}
export function areaName(s, slot = 0) {
    return `hr${slot}_${short(s.id)}`;
}
export function preloadName(s) {
    return `hp_${short(s.id)}`;
}
function dropArea(dimId, name) {
    if (!name)
        return;
    try {
        run(world.getDimension(dimId), `tickingarea remove ${name}`);
    }
    catch {
        /* ignore */
    }
}
/**
 * Keep a ticking area around `at`. Once the mob has walked far enough, a new one goes up around it
 * first and the old one only comes down a few seconds later — its chunk never unloads in between.
 */
export function ensureArea(s, dim, at) {
    const t = now();
    const A = s.area;
    if (A?.old && t >= (A.oldUntil ?? 0)) {
        dropArea(A.old.dim, A.old.name);
        A.old = undefined;
    }
    if (A && A.name && A.dim === dim.id && Math.hypot(A.x - at.x, A.z - at.z) < CFG.AREA_RECENTER)
        return;
    if (A?.old || (A?.retryAt !== undefined && t < A.retryAt))
        return; // (still handing over / world full)
    const sameDim = !!A && A.dim === dim.id && !!A.name;
    const slot = sameDim ? 1 - (A.slot ?? 0) : 0;
    const name = areaName(s, slot);
    const x = Math.floor(at.x);
    const y = clamp(Math.floor(at.y), dim.heightRange.min, dim.heightRange.max - 1);
    const z = Math.floor(at.z);
    run(dim, `tickingarea remove ${name}`);
    const ok = run(dim, `tickingarea add circle ${x} ${y} ${z} ${CFG.AREA_RADIUS} ${name}`);
    if (!ok) {
        // the world is out of ticking areas (10 max): keep what it has, try again later
        if (A)
            A.retryAt = t + 200;
        else
            s.area = { dim: dim.id, x, z, name: "", retryAt: t + 200 };
        return;
    }
    if (A && A.name && !sameDim)
        dropArea(A.dim, A.name);
    s.area = { dim: dim.id, x, z, name, slot, old: sameDim ? { dim: A.dim, name: A.name } : undefined, oldUntil: t + 60 };
}
export function removeArea(s) {
    const A = s.area;
    if (!A)
        return;
    s.area = undefined;
    dropArea(A.dim, A.name);
    if (A.old)
        dropArea(A.old.dim, A.old.name);
}
/** Load the chunks around a destination before going there (another dimension, a respawn point...). */
export function preload(s, dim, at) {
    const name = preloadName(s);
    run(dim, `tickingarea remove ${name}`);
    run(dim, `tickingarea add circle ${Math.floor(at.x)} ${clamp(Math.floor(at.y), dim.heightRange.min, dim.heightRange.max - 1)} ${Math.floor(at.z)} 2 ${name} true`);
}
export function dropPreload(s) {
    for (const id of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
        try {
            run(world.getDimension(id), `tickingarea remove ${preloadName(s)}`);
        }
        catch {
            /* ignore */
        }
    }
}
export function isLoaded(dim, at) {
    try {
        const y = clamp(Math.floor(at.y), dim.heightRange.min, dim.heightRange.max - 1);
        return dim.getBlock({ x: Math.floor(at.x), y, z: Math.floor(at.z) }) !== undefined;
    }
    catch {
        return false;
    }
}
/**
 * Walk (digging, bridging, swimming) toward a far-away point, one leg at a time.
 * Returns "arrived" within `r` blocks, "failed" if it keeps getting nowhere.
 */
export function travelTo(rt, dest, key, opts = {}) {
    const R = rt.runner;
    const pos = rt.e.location;
    const d = distH(pos, dest);
    const r = opts.r ?? 2;
    const dyTol = opts.dy ?? 2.5;
    if (d <= r && Math.abs(dest.y - pos.y) <= dyTol)
        return "arrived";
    // pathing up out of a mine kept failing: tower straight up instead (digging through whatever's above)
    if (R?.climb) {
        const C = R.climb;
        if (pos.y >= C.toY - 0.5 || now() - C.since > 1200 || buildingCount(rt.s) <= 0) {
            R.climb = undefined;
            rt.mover.reset();
        }
        else {
            if (pillarOnce(rt, C.pillar, C.placed) === "fail")
                R.climb = undefined;
            return "moving";
        }
    }
    let wp = dest;
    let leg = key;
    let radius = r;
    let lo = -Math.floor(dyTol + 0.01);
    let hi = Math.floor(dyTol + 0.01);
    if (d > 28) {
        // next leg: ~24 blocks their way; any height that's reasonably close to the line
        const k = 24 / d;
        wp = { x: pos.x + (dest.x - pos.x) * k, y: pos.y + clamp(dest.y - pos.y, -6, 6), z: pos.z + (dest.z - pos.z) * k };
        leg = `${key}:${Math.round(wp.x / 6)},${Math.round(wp.z / 6)}`;
        radius = 4;
        // (any ground down in a valley counts: otherwise it built a bridge out to a spot in mid-air)
        lo = -24;
        hi = 10;
    }
    // (the goal is tested on block centres: keep it a bit inside `r` so "there" really is within r)
    rt.mover.go(rt, goalNear(wp, Math.max(0.55, radius - 0.7), lo, hi), leg, {
        speed: opts.speed ?? CFG.RUN_SPEED,
        canDig: opts.canDig ?? true,
        noPlace: opts.noPlace,
    });
    const f0 = rt.mover.fails;
    const st = rt.mover.tick(rt);
    if (R) {
        if (rt.mover.fails > f0)
            R.travelFails++;
        else if (st === "moving" && now() % 40 === 0)
            R.travelFails = Math.max(0, R.travelFails - 1);
        if (R.travelFails > 8) {
            R.travelFails = 0;
            if (dest.y - pos.y > 3 && !R.climb && buildingCount(rt.s) > 0) {
                R.climb = { toY: Math.min(dest.y, pos.y + 24), since: now(), pillar: { jumpT: 0, fromY: 0 }, placed: [] };
                dlog(`${rt.s.name} is towering up out of here`);
                return "moving";
            }
            dlog(`${rt.s.name} can't get to ${Math.round(dest.x)},${Math.round(dest.y)},${Math.round(dest.z)}`);
            return "failed";
        }
    }
    if (st === "arrived" && d <= r + 1) {
        if (d <= r)
            return "arrived";
        // the last half block by hand
        const dx = dest.x - pos.x;
        const dz = dest.z - pos.z;
        const len = Math.hypot(dx, dz) || 1;
        setVelH(rt.e, (dx / len) * CFG.WALK_SPEED, (dz / len) * CFG.WALK_SPEED);
    }
    return "moving";
}
/** Keep heading in one direction (searching for something). Turns when it can't go on. */
export function exploreTick(rt, key) {
    const s = rt.s;
    const RS = s.run;
    const R = rt.runner;
    if (!RS || !R)
        return;
    if (!RS.dir) {
        const a = Math.random() * Math.PI * 2;
        RS.dir = { x: Math.cos(a), z: Math.sin(a) };
    }
    const pos = rt.e.location;
    if (!R.exploreFrom)
        R.exploreFrom = { ...pos };
    const far = { x: pos.x + RS.dir.x * 40, y: pos.y, z: pos.z + RS.dir.z * 40 };
    const st = travelTo(rt, far, `explore:${key}:${Math.round(RS.dir.x * 10)},${Math.round(RS.dir.z * 10)}`, { r: 6, dy: 12 });
    if (st === "failed") {
        const a = Math.atan2(RS.dir.z, RS.dir.x) + (Math.random() < 0.5 ? 1 : -1) * (Math.PI / 3 + Math.random() * Math.PI / 3);
        RS.dir = { x: Math.cos(a), z: Math.sin(a) };
    }
    const moved = distH(pos, R.exploreFrom);
    if (moved >= 30) {
        R.exploreLegs++;
        R.exploreFrom = { ...pos };
    }
}
export function resetExplore(rt) {
    if (!rt.runner)
        return;
    rt.runner.exploreLegs = 0;
    rt.runner.exploreFrom = undefined;
}
