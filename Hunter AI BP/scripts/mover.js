import { holdStill, inWater, jump, mineTick, placeBlock, setVelH, toolsOf, waterPush } from "./actions.js";
import { HARD, HAZARD, SOLID, classify, enterable, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { BRIDGE, DIGDOWN, DROP, PILLAR, PathJob, SWIM, UP, WALK } from "./pathfind.js";
import { buildingCount, peekBuildingBlock } from "./session.js";
import { blockIdAt, distH, face, feetCell, now, yawTo } from "./util.js";
function requiredCells(p, s) {
    switch (s.kind) {
        case UP:
            return [{ x: p.x, y: p.y + 2, z: p.z }, { x: s.x, y: s.y, z: s.z }, { x: s.x, y: s.y + 1, z: s.z }];
        case DROP:
            return [{ x: s.x, y: p.y, z: s.z }, { x: s.x, y: p.y + 1, z: s.z }];
        case DIGDOWN:
            return [{ x: p.x, y: p.y - 1, z: p.z }];
        case PILLAR:
            return [{ x: p.x, y: p.y + 2, z: p.z }, { x: p.x, y: p.y + 3, z: p.z }];
        default:
            return [{ x: s.x, y: s.y, z: s.z }, { x: s.x, y: s.y + 1, z: s.z }];
    }
}
/** Follows A* paths: walks, jumps, drops, digs through blocks, bridges gaps and pillars up. */
export class Mover {
    constructor() {
        this.path = [];
        this.i = 0;
        this.prev = { x: 0, y: 0, z: 0 };
        this.jobKey = "";
        this.pathKey = "";
        this.reached = false;
        this.status = "idle";
        this.speed = CFG.WALK_SPEED;
        this.canDig = true;
        this.fails = 0;
        this.failUntil = 0;
        this.lastOpts = { canDig: true, blocks: 0, tools: { pickaxe: 0, axe: 0, shovel: 0 } };
        this.bestD = Number.POSITIVE_INFINITY;
        this.noProgress = 0;
        this.stepT = 0;
        this.moveT = 0;
        this.pillarJump = 0;
        this.pillarFromY = 0;
        /** Why the last path attempt failed (for /scriptevent hunter:debug). */
        this.failReason = "";
    }
    reset() {
        this.path = [];
        this.i = 0;
        this.job = undefined;
        this.jobKey = "";
        this.pathKey = "";
        this.status = "idle";
        this.resetStep();
    }
    resetStep() {
        this.bestD = Number.POSITIVE_INFINITY;
        this.noProgress = 0;
        this.stepT = 0;
        this.moveT = 0;
        this.pillarJump = 0;
    }
    /** Request a path. Calling again with the same key keeps the current plan. */
    go(rt, goal, key, opts = {}) {
        this.speed = opts.speed ?? CFG.WALK_SPEED;
        this.canDig = opts.canDig ?? true;
        if (!opts.force) {
            if (this.job && key === this.jobKey)
                return;
            if (!this.job && key === this.pathKey && this.status === "moving")
                return;
            if (!this.job && key === this.pathKey && this.status === "failed" && now() < this.failUntil)
                return;
        }
        const start = feetCell(rt.e.location);
        this.lastGoal = goal;
        this.lastOpts = {
            canDig: this.canDig,
            // keep a few blocks back (golem pillar, emergency walls) unless told to spend everything
            blocks: opts.noPlace ? 0 : Math.max(0, buildingCount(rt.s) - (opts.reserve ?? CFG.BLOCK_RESERVE)),
            tools: toolsOf(rt.s.gear),
        };
        this.job = new PathJob(rt.e.dimension, start, goal, this.lastOpts);
        this.jobKey = key;
        if (this.status !== "moving")
            this.status = "planning";
    }
    tick(rt) {
        if (this.job && this.job.step(CFG.ASTAR_PER_TICK)) {
            const job = this.job;
            this.pathKey = this.jobKey;
            this.job = undefined;
            this.jobKey = "";
            if (job.path && job.path.length > 0) {
                this.path = job.path;
                this.i = 0;
                this.prev = job.start;
                this.reached = job.reached;
                this.status = "moving";
                this.resetStep();
                // The hunter may have kept walking while this was computed: join the new path at the
                // cell it is standing in right now, or plan again from here if it isn't on it.
                const pos = rt.e.location;
                const here = feetCell(pos);
                if (!(here.x === job.start.x && here.z === job.start.z && here.y === job.start.y)) {
                    const wet = inWater(rt.e); // floating bobs up and down, so be looser vertically in water
                    const tolY = wet ? 2.5 : 0.8;
                    let joined = here.x === job.start.x && here.z === job.start.z && wet && Math.abs(here.y - job.start.y) <= 3;
                    for (let j = 0; j < this.path.length; j++) {
                        const st = this.path[j];
                        if (st.x === here.x && st.z === here.z && Math.abs(st.y - pos.y) < tolY) {
                            this.prev = st;
                            this.i = j + 1;
                            joined = true;
                        }
                    }
                    if (!joined) {
                        // standing right next to the path: step onto the closest plain walking cell
                        let best = -1;
                        for (let j = 0; j < this.path.length; j++) {
                            const st = this.path[j];
                            if (st.kind !== WALK || Math.abs(st.x - here.x) > 1 || Math.abs(st.z - here.z) > 1 || st.y !== here.y)
                                continue;
                            best = j;
                        }
                        if (best >= 0) {
                            this.prev = { x: here.x, y: here.y, z: here.z, kind: WALK };
                            this.i = best;
                            joined = true;
                        }
                    }
                    if (!joined && this.lastGoal) {
                        this.path = [];
                        this.status = "planning";
                        this.job = new PathJob(rt.e.dimension, here, this.lastGoal, this.lastOpts);
                        this.jobKey = this.pathKey;
                        this.drift(rt);
                        return this.status;
                    }
                }
                if (this.i >= this.path.length)
                    this.status = this.reached ? "arrived" : "partial";
            }
            else if (job.reached) {
                this.path = [];
                this.status = "arrived";
            }
            else {
                this.path = [];
                this.status = "failed";
                this.failReason = "no path";
                this.fails++;
                this.failUntil = now() + 20;
            }
        }
        if (this.status === "moving")
            return this.follow(rt);
        if (this.status === "planning" || (this.status === "failed" && now() < this.failUntil))
            this.drift(rt);
        return this.status;
    }
    /**
     * No path yet (still thinking, or the last one failed): keep walking straight at the goal
     * instead of standing still, as long as the next block is safe to walk into.
     */
    drift(rt) {
        const e = rt.e;
        const tg = this.lastGoal?.target;
        if (!tg || now() < rt.knockUntil) {
            holdStill(rt);
            return;
        }
        const pos = e.location;
        const dx = tg.x - pos.x;
        const dz = tg.z - pos.z;
        const dh = Math.hypot(dx, dz);
        if (dh < 1.2) {
            holdStill(rt);
            return;
        }
        const ux = dx / dh;
        const uz = dz / dh;
        const f = feetCell(pos);
        const nx = Math.floor(pos.x + ux * 0.8);
        const nz = Math.floor(pos.z + uz * 0.8);
        const dim = e.dimension;
        const cls = (y) => classify(blockIdAt(dim, { x: nx, y, z: nz }));
        let ok = false;
        let up = false;
        if (enterable(cls(f.y)) && enterable(cls(f.y + 1))) {
            // flat or a short drop onto something solid
            for (let d = 1; d <= CFG.MAX_DROP + 1; d++) {
                const c = cls(f.y - d);
                if (c === HAZARD)
                    break;
                if (standable(c)) {
                    ok = true;
                    break;
                }
                if (!enterable(c))
                    break;
            }
        }
        else if (standable(cls(f.y)) && enterable(cls(f.y + 1)) && enterable(cls(f.y + 2)) &&
            enterable(classify(blockIdAt(dim, { x: f.x, y: f.y + 2, z: f.z })))) {
            ok = true; // one block step up
            up = true;
        }
        if (!ok || inWater(e)) {
            holdStill(rt);
            return;
        }
        const spd = Math.min(this.speed, dh);
        setVelH(e, ux * spd, uz * spd);
        try {
            e.setRotation({ x: 0, y: yawTo(pos, { x: tg.x, y: pos.y, z: tg.z }) });
        }
        catch {
            /* ignore */
        }
        if (up && e.isOnGround)
            jump(e);
    }
    fail(rt, why = "blocked") {
        this.failReason = why;
        holdStill(rt);
        this.status = "failed";
        this.fails++;
        this.failUntil = now() + 10;
        this.path = [];
        return "failed";
    }
    advance(rt) {
        this.prev = this.path[this.i];
        this.i++;
        this.resetStep();
        if (this.i >= this.path.length) {
            this.status = this.reached ? "arrived" : "partial";
            holdStill(rt);
            return this.status;
        }
        return "moving";
    }
    /** Steer toward the next cell. Returns horizontal distance to it. */
    moveToward(rt, s, speed) {
        const e = rt.e;
        const pos = e.location;
        const tx = s.x + 0.5;
        const tz = s.z + 0.5;
        const dx = tx - pos.x;
        const dz = tz - pos.z;
        const dh = Math.hypot(dx, dz);
        if (now() < rt.knockUntil)
            return dh;
        const wet = inWater(e);
        const spd = wet ? Math.max(speed, CFG.BOAT_SPEED) : speed;
        if (dh > 0.08) {
            // full speed between nodes, only ease in on the last one
            const last = this.i >= this.path.length - 1;
            const k = (last ? Math.min(spd, dh) : spd) / dh;
            if (wet)
                waterPush(e, dx * k, dz * k, s.y);
            else
                setVelH(e, dx * k, dz * k);
            try {
                e.setRotation({ x: 0, y: yawTo(pos, { x: tx, y: pos.y, z: tz }) });
            }
            catch {
                /* ignore */
            }
        }
        else if (wet) {
            waterPush(e, 0, 0, s.y);
        }
        else {
            holdStill(rt);
        }
        return dh;
    }
    reachedStep(s, p, dh, dy) {
        if (s.kind === DROP)
            return dh < 0.55 && dy < 0.4;
        if (s.kind === UP)
            return dh < 0.5 && dy > -0.35;
        if (s.kind === SWIM && s.y !== p.y)
            return dh < 0.6 && Math.abs(dy) < 0.6;
        if (s.kind === SWIM)
            return dh < 0.45 && dy > -3 && dy < 1.5; // keep going while it floats up
        return dh < 0.4 && Math.abs(dy) < 0.8;
    }
    follow(rt, depth = 0) {
        const e = rt.e;
        if (this.i >= this.path.length) {
            holdStill(rt);
            this.status = this.reached ? "arrived" : "partial";
            return this.status;
        }
        const s = this.path[this.i];
        const p = this.prev;
        const pos = e.location;
        const dim = e.dimension;
        this.stepT++;
        if (distH(pos, { x: s.x + 0.5, y: 0, z: s.z + 0.5 }) > 3.2 && distH(pos, { x: p.x + 0.5, y: 0, z: p.z + 0.5 }) > 3.2) {
            return this.fail(rt, "drifted");
        }
        // 1) clear the way (dig), never touch hazards
        for (const c of requiredCells(p, s)) {
            const cl = classify(blockIdAt(dim, c));
            if (cl === HAZARD || cl === HARD)
                return this.fail(rt, "hazard");
            if (cl === SOLID) {
                if (!this.canDig)
                    return this.fail(rt, "no dig");
                if (mineTick(rt, c) === "fail")
                    return this.fail(rt, "mine");
                this.noProgress = 0;
                return "moving";
            }
        }
        // 2) moves that need a block placed
        if (s.kind === BRIDGE) {
            const fl = { x: s.x, y: s.y - 1, z: s.z };
            if (!standable(classify(blockIdAt(dim, fl)))) {
                holdStill(rt);
                rt.hand = peekBuildingBlock(rt.s) ?? rt.hand;
                face(e, { x: fl.x + 0.5, y: fl.y + 0.5, z: fl.z + 0.5 });
                if (!placeBlock(rt, fl))
                    return this.fail(rt, "bridge");
                return "moving";
            }
        }
        if (s.kind === PILLAR)
            return this.pillarStep(rt, p);
        if (s.kind === DIGDOWN) {
            this.moveToward(rt, s, 0.1);
            if (pos.y <= s.y + 0.3 && (e.isOnGround || inWater(e)))
                return this.advance(rt);
            if (this.stepT > 50)
                return this.fail(rt, "digdown");
            return "moving";
        }
        // 3) walk / step up / drop / swim — already there? then go straight on to the next step
        const dy = pos.y - s.y;
        if (this.reachedStep(s, p, Math.hypot(s.x + 0.5 - pos.x, s.z + 0.5 - pos.z), dy)) {
            const st = this.advance(rt);
            return st === "moving" && depth < 2 ? this.follow(rt, depth + 1) : st;
        }
        if (++this.moveT > 100)
            return this.fail(rt, "slow step"); // one step should never take 5 seconds of walking
        const dh = this.moveToward(rt, s, this.speed);
        if (s.kind === UP && e.isOnGround && dh < 1.5 && pos.y < s.y - 0.3)
            jump(e);
        if (s.kind === SWIM && s.y !== p.y)
            waterPush(e, 0, 0, s.y + (s.y > p.y ? 1 : -1));
        let falling = false;
        try {
            falling = Math.abs(e.getVelocity().y) > 0.1;
        }
        catch {
            /* ignore */
        }
        if (dh < this.bestD - 0.04 || falling) {
            this.bestD = Math.min(this.bestD, dh);
            this.noProgress = 0;
        }
        else {
            this.noProgress++;
        }
        if (this.noProgress === 20 && e.isOnGround)
            jump(e);
        if (this.noProgress > 50)
            return this.fail(rt, "stuck");
        return "moving";
    }
    /** Jump and place a block underneath (vanilla-style pillaring). */
    pillarStep(rt, p) {
        const e = rt.e;
        rt.hand = peekBuildingBlock(rt.s) ?? rt.hand;
        const pos = e.location;
        if (this.pillarJump === 0) {
            if (!e.isOnGround && !inWater(e)) {
                holdStill(rt);
                if (this.stepT > 40)
                    return this.fail(rt, "pillar air");
                return "moving";
            }
            const dx = p.x + 0.5 - pos.x;
            const dz = p.z + 0.5 - pos.z;
            if (Math.hypot(dx, dz) > 0.3 && this.stepT < 20) {
                setVelH(e, dx * 0.5, dz * 0.5);
                return "moving";
            }
            holdStill(rt);
            jump(e, 0.46);
            this.pillarJump = 1;
            this.pillarFromY = pos.y;
            return "moving";
        }
        this.pillarJump++;
        if (pos.y >= this.pillarFromY + 1.02 || this.pillarJump > 14) {
            if (this.pillarJump > 14) {
                try {
                    e.teleport({ x: p.x + 0.5, y: p.y + 1.05, z: p.z + 0.5 });
                }
                catch {
                    /* ignore */
                }
            }
            if (!placeBlock(rt, { x: p.x, y: p.y, z: p.z }))
                return this.fail(rt, "pillar place");
            this.pillarJump = 0;
            try {
                e.teleport({ x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 }); // land on the new block right away
            }
            catch {
                /* ignore */
            }
            return this.advance(rt);
        }
        return "moving";
    }
}
