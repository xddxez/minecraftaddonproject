import { holdStill, inWater, mineTick, placeBlock, setAI, setBlocking } from "./actions.js";
import { LAVA_SET, SOLID, classify, replaceable, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { weaponItem } from "./items.js";
import { goalFar } from "./pathfind.js";
import { buildingCount } from "./session.js";
import { blockIdAt, center, dist, distH, dlog, face, feetCell, now, sameCell } from "./util.js";
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** Low health: run until 20 blocks away. */
export function fleeMode(rt, p) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const e = rt.e;
    const pl = p.location;
    rt.hand = weaponItem(rt.s.gear) || undefined;
    if (distH(e.location, pl) >= CFG.FLEE_DIST && e.isOnGround && !inWater(e)) {
        startWall(rt);
        return;
    }
    rt.mover.go(rt, goalFar(pl, CFG.FLEE_DIST + 2), `flee:${Math.floor(pl.x / 4)},${Math.floor(pl.z / 4)}`, {
        speed: CFG.RUN_SPEED,
    });
    const st = rt.mover.tick(rt);
    if (st === "moving") {
        rt.fleeFails = 0;
    }
    else if (st === "failed") {
        rt.fleeFails++;
        if (rt.fleeFails >= 2 && dist(e.location, pl) <= 4) {
            rt.corneredUntil = now() + 100; // nowhere to run: fight back
            rt.fleeFails = 0;
            dlog(`${rt.s.name} is cornered`);
        }
    }
}
function wallCells(f) {
    const out = [];
    for (const [dx, dz] of DIRS)
        out.push({ x: f.x + dx, y: f.y + 1, z: f.z + dz });
    out.push({ x: f.x, y: f.y + 2, z: f.z });
    for (const [dx, dz] of DIRS)
        out.push({ x: f.x + dx, y: f.y, z: f.z + dz });
    return out;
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
export function startWall(rt) {
    const f = feetCell(rt.e.location);
    rt.wall = {
        cells: wallCells(f),
        placed: [],
        i: 0,
        built: false,
        lastHeal: now(),
        breaking: false,
        breached: false,
        burrowed: 0,
    };
    rt.mover.reset();
    try {
        rt.e.teleport({ x: f.x + 0.5, y: rt.e.location.y, z: f.z + 0.5 });
    }
    catch {
        /* ignore */
    }
    dlog(`${rt.s.name} is walling itself in`);
}
/** Box itself in with stored blocks, heal, then break out and take the blocks back. */
export function walledMode(rt, p) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    holdStill(rt);
    const W = rt.wall;
    if (!W)
        return;
    const t = now();
    const e = rt.e;
    const dim = e.dimension;
    if (!W.built) {
        // Not enough blocks for the whole box? Dig down first: it gets blocks and the ground becomes the walls.
        if (W.i === 0 && W.burrowed < 2) {
            const need = W.cells.filter((c) => replaceable(blockIdAt(dim, c))).length;
            if (need > buildingCount(rt.s)) {
                const f = feetCell(e.location);
                const fl = { x: f.x, y: f.y - 1, z: f.z };
                if (e.isOnGround && canBurrow(dim, fl)) {
                    const r = mineTick(rt, fl);
                    if (r === "done") {
                        W.burrowed++;
                        W.cells = wallCells(fl);
                    }
                    if (r !== "fail")
                        return;
                }
                else if (!e.isOnGround) {
                    return;
                }
                W.burrowed = 2;
            }
        }
        if (!e.isOnGround)
            return;
        if (t % 3 !== 0)
            return;
        while (W.i < W.cells.length) {
            const c = W.cells[W.i++];
            if (!replaceable(blockIdAt(dim, c)))
                continue;
            face(e, center(c));
            if (placeBlock(rt, c))
                W.placed.push(c);
            return;
        }
        W.built = true;
        return;
    }
    if (!W.breaking && p) {
        const opened = W.placed.some((c) => replaceable(blockIdAt(dim, c)));
        let near = false;
        try {
            near = dist(e.location, p.location) <= 6;
        }
        catch {
            near = false;
        }
        if (opened && near) {
            W.breached = true;
            dlog(`${rt.s.name}'s shelter was broken open`);
            return;
        }
    }
    if (!W.breaking) {
        const h = e.getComponent("minecraft:health");
        const hp = h ? h.currentValue : 20;
        if (hp < CFG.RECOVER_HP) {
            if (h && t - W.lastHeal >= CFG.HEAL_EVERY) {
                W.lastHeal = t;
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
        W.breaking = true;
        dlog(`${rt.s.name} healed up and is breaking out`);
    }
    const next = W.placed.find((c) => classify(blockIdAt(dim, c)) === SOLID);
    if (!next) {
        rt.wall = undefined;
        return;
    }
    if (mineTick(rt, next, true) !== "working")
        W.placed = W.placed.filter((c) => !sameCell(c, next));
}
/** Get away from something (a golem that hit it). */
export function retreatMode(rt) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const R = rt.retreat;
    if (!R)
        return;
    const d = R.dist ?? 16;
    rt.mover.go(rt, goalFar(R.from, d), `retreat:${Math.floor(R.from.x / 3)},${Math.floor(R.from.z / 3)},${d}`, {
        speed: CFG.RUN_SPEED,
    });
    const st = rt.mover.tick(rt);
    if (st === "arrived" || now() >= R.until)
        rt.retreat = undefined;
}
