import { isWoodDoor, openDoorAt } from "./doors.js";
import { holdStill, inWater, jump, mineTick, placeBlock, setVelH, toolsOf, waterPush } from "./actions.js";
import { HARD, HAZARD, SOLID, WATER as WATER_CLS, classify, enterable, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { BRIDGE, DIGDOWN, DROP, PILLAR, PathJob, SWIM, UP, WALK, terrainCost } from "./pathfind.js";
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
            if (s.x !== p.x && s.z !== p.z && s.y === p.y) {
                // diagonal: the two corner cells have to stay clear too
                return [{ x: s.x, y: s.y, z: s.z }, { x: s.x, y: s.y + 1, z: s.z },
                    { x: s.x, y: s.y, z: p.z }, { x: s.x, y: s.y + 1, z: p.z },
                    { x: p.x, y: s.y, z: s.z }, { x: p.x, y: s.y + 1, z: s.z }];
            }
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
        this.jobStart = 0;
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
        this.queued = undefined;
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
            if (this.job && key === this.jobKey) {
                this.queued = undefined;
                return;
            }
            if (!this.job && key === this.pathKey && this.status === "moving")
                return;
            if (!this.job && key === this.pathKey && this.status === "failed" && now() < this.failUntil)
                return;
            if (this.job && now() - this.jobStart < CFG.ASTAR_FINISH) {
                // Still working out the last request (the player moved again): finish that search
                // first instead of throwing it away, then plan for the new spot.
                this.queued = { goal, key, opts };
                return;
            }
        }
        this.startJob(rt, goal, key, opts);
    }
    startJob(rt, goal, key, opts) {
        this.queued = undefined;
        const start = feetCell(rt.e.location);
        const tools = toolsOf(rt.s.gear);
        const canDig = opts.canDig ?? true;
        let hScale = 1;
        if (canDig && goal.target) {
            // underground the straight line is solid rock: expect digging costs so the search heads
            // straight through instead of flooding the whole area
            hScale = Math.max(1, 0.85 * terrainCost(rt.e.dimension, { x: start.x + 0.5, y: start.y, z: start.z + 0.5 }, goal.target, tools));
        }
        this.lastGoal = goal;
        this.lastOpts = {
            canDig,
            blocks: opts.noPlace ? 0 : buildingCount(rt.s),
            tools,
            weight: opts.weight ?? CFG.ASTAR_WEIGHT,
            hScale,
        };
        this.job = new PathJob(rt.e.dimension, start, goal, this.lastOpts);
        this.jobKey = key;
        this.jobStart = now();
        if (this.status !== "moving")
            this.status = "planning";
    }
    tick(rt) {
        if (this.job && this.job.step(CFG.ASTAR_PER_TICK, CFG.ASTAR_MS)) {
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
                    for (let j = 0; j < Math.min(12, this.path.length); j++) {
                        const st = this.path[j];
                        if (st.x === here.x && st.z === here.z && Math.abs(st.y - pos.y) < tolY) {
                            this.prev = st;
                            this.i = j + 1;
                            joined = true;
                        }
                    }
                    if (!joined) {
                        // not exactly on it: join at a walking step right next to where it stands
                        for (let j = 0; j < Math.min(12, this.path.length); j++) {
                            const st = this.path[j];
                            if ((st.kind === WALK || st.kind === SWIM) && Math.abs(st.x - here.x) + Math.abs(st.z - here.z) === 1 &&
                                st.y === here.y && classify(blockIdAt(rt.e.dimension, st)) <= WATER_CLS &&
                                classify(blockIdAt(rt.e.dimension, { x: st.x, y: st.y + 1, z: st.z })) <= WATER_CLS) {
                                this.prev = here;
                                this.i = j;
                                joined = true;
                                break;
                            }
                        }
                    }
                    if (!joined && this.lastGoal) {
                        this.path = [];
                        this.status = "planning";
                        if (this.queued) {
                            const q = this.queued;
                            this.startJob(rt, q.goal, q.key, q.opts);
                        }
                        else {
                            this.job = new PathJob(rt.e.dimension, here, this.lastGoal, this.lastOpts);
                            this.jobKey = this.pathKey;
                            this.jobStart = now();
                        }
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
            // a newer request came in while that search ran: plan it now (keep walking the old path meanwhile)
            if (!this.job && this.queued) {
                const q = this.queued;
                if (q.key !== this.pathKey || this.status !== "moving")
                    this.startJob(rt, q.goal, q.key, q.opts);
                else
                    this.queued = undefined;
            }
        }
        if (this.status === "moving") {
            const st = this.follow(rt);
            // the old path ran out while the new search is still going: that's not "arrived" at the new goal
            if (this.job && (st === "arrived" || st === "partial")) {
                this.status = "planning";
                return "planning";
            }
            return st;
        }
        if (this.status === "planning" || (this.status === "failed" && now() < this.failUntil))
            this.drift(rt);
        return this.status;
    }
    /**
     * No path yet (still thinking, or the last one just failed): keep running straight at the goal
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
        if (dh < 1.2 || inWater(e)) {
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
            // flat, or a short drop onto something solid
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
        if (!ok) {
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
    /**
     * Sprint-jump along straight, flat, open stretches of the path: 30 second bursts
     * (CFG.SPRINT_JUMP_TIME), then a short breather of plain sprinting (CFG.SPRINT_JUMP_REST).
     */
    sprintJump(rt, s, p) {
        if (s.kind !== WALK || this.speed < CFG.WALK_SPEED || now() < rt.knockUntil)
            return false;
        const t = now();
        if (t < (rt.sjRestUntil ?? 0))
            return false;
        const dx = Math.sign(s.x - p.x);
        const dz = Math.sign(s.z - p.z);
        if (dx === 0 && dz === 0)
            return false;
        const dim = rt.e.dimension;
        // the next few steps keep going the same way on the same level, with room overhead for the jump
        for (let k = 0; k < 3; k++) {
            const a = this.path[this.i + k];
            if (!a || a.kind !== WALK || a.y !== s.y)
                return false;
            const prev = k === 0 ? p : this.path[this.i + k - 1];
            if (Math.sign(a.x - prev.x) !== dx || Math.sign(a.z - prev.z) !== dz)
                return false;
            if (!enterable(classify(blockIdAt(dim, { x: a.x, y: a.y + 2, z: a.z }))))
                return false;
        }
        if (!enterable(classify(blockIdAt(dim, { x: p.x, y: p.y + 2, z: p.z }))))
            return false;
        // a new burst starts after a pause in running; bursts last 30 seconds
        if (rt.sjSince === undefined || t - (rt.sjLast ?? -999) > 60)
            rt.sjSince = t;
        rt.sjLast = t;
        if (t - rt.sjSince > CFG.SPRINT_JUMP_TIME) {
            rt.sjRestUntil = t + CFG.SPRINT_JUMP_REST;
            rt.sjSince = undefined;
            return false;
        }
        return true;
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
        if (s.kind === WALK)
            return dh < 0.45 && dy > -0.8 && dy < 1.4; // (mid sprint-jump counts too)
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
        // 0) doors on the way: open them
        for (const c of requiredCells(p, s))
            if (isWoodDoor(blockIdAt(dim, c)))
                openDoorAt(rt, c);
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
        const sj = this.sprintJump(rt, s, p);
        const dh = this.moveToward(rt, s, sj ? Math.max(this.speed, CFG.SPRINT_JUMP_SPEED) : this.speed);
        if (sj && e.isOnGround && !inWater(e))
            jump(e, 0.42); // sprint-jumping, like a player running somewhere
        if (s.kind === UP && e.isOnGround && dh < 1.5 && pos.y < s.y - 0.3)
            jump(e);
        // climbing out of water onto a bank: hop up like a player does
        else if (s.kind === UP && dh < 1.3 && pos.y < s.y + 0.05 && inWater(e))
            jump(e, 0.42);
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
