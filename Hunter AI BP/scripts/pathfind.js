import { AIR, HAZARD, LAVA_SET, PASS, SOLID, WATER, breakTicks, classify, standable } from "./blocks.js";
import { CFG } from "./config.js";
// Move kinds
export const WALK = 0;
export const UP = 1;
export const DROP = 2;
export const BRIDGE = 3;
export const DIGDOWN = 4;
export const PILLAR = 5;
export const SWIM = 6;
/** Stand within r blocks (horizontal) of a point, with feet between dyMin..dyMax of its block y. */
export function goalNear(p, r, dyMin = -1, dyMax = 1) {
    const ty = Math.floor(p.y);
    const vd = (y) => {
        const dy = y - ty;
        return dy < dyMin ? dyMin - dy : dy > dyMax ? dy - dyMax : 0;
    };
    return {
        target: { x: p.x, y: p.y, z: p.z },
        test: (x, y, z) => vd(y) === 0 && Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) <= r,
        h: (x, y, z) => Math.max(0, Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) - r) + vd(y) * 1.2,
    };
}
/** Stand where the block b can be mined (next to it, or it is just below / above within reach). */
export function goalMine(b) {
    return {
        target: { x: b.x + 0.5, y: b.y, z: b.z + 0.5 },
        test: (x, y, z) => {
            const dx = b.x - x;
            const dz = b.z - z;
            const dy = b.y - y;
            if (Math.abs(dx) > 1 || Math.abs(dz) > 1 || dy < -1 || dy > 3)
                return false;
            return !(dx === 0 && dz === 0 && (dy === 0 || dy === 1));
        },
        h: (x, y, z) => {
            const dh = Math.max(0, Math.hypot(b.x - x, b.z - z) - 1);
            const dy = b.y - y;
            return dh + (dy < -1 ? -1 - dy : dy > 3 ? dy - 3 : 0) * 1.2;
        },
    };
}
/** Get at least d blocks (horizontal) away from a point. */
export function goalFar(from, d) {
    return {
        test: (x, _y, z) => Math.hypot(x + 0.5 - from.x, z + 0.5 - from.z) >= d,
        h: (x, _y, z) => Math.max(0, d - Math.hypot(x + 0.5 - from.x, z + 0.5 - from.z)),
    };
}
/** Cached block reads for one search. */
export class BlockView {
    constructor(dim, ox, oy, oz) {
        this.dim = dim;
        this.ox = ox;
        this.oy = oy;
        this.oz = oz;
        this.cache = new Map();
    }
    id(x, y, z) {
        const k = ((x - this.ox + 1024) * 2048 + (y - this.oy + 1024)) * 2048 + (z - this.oz + 1024);
        const hit = this.cache.get(k);
        if (hit !== undefined)
            return hit;
        let t = "";
        try {
            const b = this.dim.getBlock({ x, y, z });
            t = b ? b.typeId : "";
        }
        catch {
            t = "";
        }
        this.cache.set(k, t);
        return t;
    }
    cls(x, y, z) {
        return classify(this.id(x, y, z));
    }
}
const INF = Number.POSITIVE_INFINITY;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/**
 * Incremental A* over block cells. Costs are roughly "time": walking is cheap,
 * digging costs its real break time, so the result is the quickest route —
 * tunnelling straight through when that beats walking around.
 */
export class PathJob {
    constructor(dim, start, goal, opts) {
        this.goal = goal;
        this.opts = opts;
        this.done = false;
        this.reached = false;
        this.path = null;
        this.heap = [];
        this.gScore = new Map();
        this.parent = new Map();
        this.kindOf = new Map();
        this.closed = new Set();
        this.expanded = 0;
        this.start = { x: start.x, y: start.y, z: start.z };
        this.view = new BlockView(dim, start.x, start.y, start.z);
        this.maxNodes = opts.maxNodes ?? CFG.ASTAR_MAX_NODES;
        this.startKey = this.key(start.x, start.y, start.z);
        this.startH = goal.h(start.x, start.y, start.z);
        this.gScore.set(this.startKey, 0);
        this.heapPush({ k: this.startKey, x: start.x, y: start.y, z: start.z, g: 0, f: this.startH, used: 0 });
    }
    key(x, y, z) {
        return ((x - this.start.x + 1024) * 2048 + (y - this.start.y + 1024)) * 2048 + (z - this.start.z + 1024);
    }
    decode(k) {
        const z = (k % 2048) - 1024 + this.start.z;
        const t = Math.floor(k / 2048);
        const y = (t % 2048) - 1024 + this.start.y;
        const x = Math.floor(t / 2048) - 1024 + this.start.x;
        return { x, y, z };
    }
    /** Run up to `budget` node expansions. Returns true when finished. */
    step(budget, maxMs = 3) {
        if (this.done)
            return true;
        const t0 = Date.now();
        let cnt = 0;
        while (budget-- > 0) {
            if ((++cnt & 15) === 0 && Date.now() - t0 > maxMs)
                return false;
            const n = this.heapPop();
            if (!n) {
                this.finish(false);
                return true;
            }
            if (this.closed.has(n.k))
                continue;
            if (n.g > (this.gScore.get(n.k) ?? INF))
                continue;
            this.closed.add(n.k);
            if (this.goal.test(n.x, n.y, n.z)) {
                this.finish(true, n.k);
                return true;
            }
            const h = this.goal.h(n.x, n.y, n.z);
            if (!this.best || h < this.best.h)
                this.best = { k: n.k, h };
            if (++this.expanded >= this.maxNodes) {
                this.finish(false);
                return true;
            }
            this.expand(n);
        }
        return false;
    }
    finish(reached, k) {
        this.done = true;
        this.reached = reached;
        let endK = reached ? k : undefined;
        if (!reached && this.best && this.best.k !== this.startKey && this.best.h < this.startH - 1)
            endK = this.best.k;
        if (endK === undefined) {
            this.path = reached ? [] : null;
            return;
        }
        const steps = [];
        let cur = endK;
        let guard = 0;
        while (cur !== this.startKey && guard++ < 5000) {
            const p = this.decode(cur);
            steps.push({ x: p.x, y: p.y, z: p.z, kind: this.kindOf.get(cur) ?? WALK });
            const par = this.parent.get(cur);
            if (par === undefined)
                break;
            cur = par;
        }
        steps.reverse();
        this.path = steps;
    }
    lavaNear(x, y, z) {
        const v = this.view;
        return (LAVA_SET.has(v.id(x, y + 1, z)) ||
            LAVA_SET.has(v.id(x + 1, y, z)) ||
            LAVA_SET.has(v.id(x - 1, y, z)) ||
            LAVA_SET.has(v.id(x, y, z + 1)) ||
            LAVA_SET.has(v.id(x, y, z - 1)));
    }
    /** Extra cost to occupy a cell (0 = free, INF = impossible, otherwise digging time). */
    enterCost(x, y, z) {
        const id = this.view.id(x, y, z);
        const c = classify(id);
        if (c === AIR || c === PASS)
            return 0;
        if (c === WATER)
            return 0.3;
        if (c !== SOLID || !this.opts.canDig)
            return INF;
        if (this.lavaNear(x, y, z))
            return INF;
        return 1 + breakTicks(id, this.opts.tools) / 4.5;
    }
    push(x, y, z, g, kind, used, parentKey) {
        const k = this.key(x, y, z);
        if (this.closed.has(k))
            return;
        const old = this.gScore.get(k);
        if (old !== undefined && old <= g)
            return;
        this.gScore.set(k, g);
        this.parent.set(k, parentKey);
        this.kindOf.set(k, kind);
        this.heapPush({ k, x, y, z, g, f: g + this.goal.h(x, y, z), used });
    }
    expand(n) {
        const v = this.view;
        const { x, y, z, g, used } = n;
        const canPlace = used < this.opts.blocks;
        const floorC = v.cls(x, y - 1, z);
        const hereC = v.cls(x, y, z);
        const headroom = this.enterCost(x, y + 2, z);
        for (const [dx, dz] of DIRS) {
            const nx = x + dx;
            const nz = z + dz;
            const cF = this.enterCost(nx, y, nz);
            const cH = this.enterCost(nx, y + 1, nz);
            if (cF < INF && cH < INF) {
                const floorId = v.id(nx, y - 1, nz);
                const fc = classify(floorId);
                const feetC = v.cls(nx, y, nz);
                if (standable(fc) || feetC === WATER) {
                    this.push(nx, y, nz, g + 1 + cF + cH + (feetC === WATER ? 0.4 : 0), feetC === WATER ? SWIM : WALK, used, n.k);
                }
                else if (fc === HAZARD) {
                    // bridge over lava / fire by covering it
                    if (canPlace && (LAVA_SET.has(floorId) || floorId === "minecraft:fire" || floorId === "minecraft:soul_fire")) {
                        this.push(nx, y, nz, g + 6 + cF + cH, BRIDGE, used + 1, n.k);
                    }
                }
                else {
                    // open floor: fall (max 3 blocks onto ground, any depth into water)
                    for (let d = 1; d <= 24; d++) {
                        const c = v.cls(nx, y - d, nz);
                        if (c === WATER) {
                            this.push(nx, y - d, nz, g + 1 + cF + cH + d * 0.4, DROP, used, n.k);
                            break;
                        }
                        if (c !== AIR && c !== PASS)
                            break;
                        const below = v.cls(nx, y - d - 1, nz);
                        if (standable(below)) {
                            if (d <= CFG.MAX_DROP)
                                this.push(nx, y - d, nz, g + 1 + cF + cH + d * 0.5, DROP, used, n.k);
                            break;
                        }
                        if (below === HAZARD)
                            break;
                    }
                    // or bridge across it
                    if (canPlace && (fc === AIR || fc === PASS || fc === WATER)) {
                        this.push(nx, y, nz, g + 6 + cF + cH, BRIDGE, used + 1, n.k);
                    }
                }
            }
            // step up one block
            if (headroom < INF && standable(v.cls(nx, y, nz))) {
                const a = this.enterCost(nx, y + 1, nz);
                const b = this.enterCost(nx, y + 2, nz);
                if (a < INF && b < INF)
                    this.push(nx, y + 1, nz, g + 1.6 + headroom + a + b, UP, used, n.k);
            }
        }
        // dig straight down
        if (floorC === SOLID && this.opts.canDig && !this.lavaNear(x, y - 1, z)) {
            const dc = 1 + breakTicks(v.id(x, y - 1, z), this.opts.tools) / 4.5;
            for (let d = 1; d <= CFG.MAX_DROP; d++) {
                if (d > 1) {
                    const c = v.cls(x, y - d, z);
                    if (c === WATER) {
                        this.push(x, y - d, z, g + 1 + dc + d * 0.4, DIGDOWN, used, n.k);
                        break;
                    }
                    if (c !== AIR && c !== PASS)
                        break;
                }
                const below = v.cls(x, y - d - 1, z);
                if (standable(below)) {
                    this.push(x, y - d, z, g + 1 + dc + (d - 1) * 0.5, DIGDOWN, used, n.k);
                    break;
                }
                if (below === HAZARD)
                    break;
            }
        }
        // pillar up (jump and place a block underneath) — needs room for the jump too
        if (canPlace && standable(floorC) && (hereC === AIR || hereC === PASS) && headroom < INF) {
            const jumpRoom = this.enterCost(x, y + 3, z);
            if (jumpRoom < INF)
                this.push(x, y + 1, z, g + 4 + headroom + jumpRoom, PILLAR, used + 1, n.k);
        }
        // swim up / down
        if (hereC === WATER) {
            const up = v.cls(x, y + 1, z);
            if ((up === WATER || up === AIR || up === PASS) && headroom < INF)
                this.push(x, y + 1, z, g + 1 + headroom, SWIM, used, n.k);
            if (floorC === WATER)
                this.push(x, y - 1, z, g + 1, SWIM, used, n.k);
        }
    }
    // ---- binary heap on f
    heapPush(n) {
        const h = this.heap;
        h.push(n);
        let i = h.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (h[p].f <= n.f)
                break;
            h[i] = h[p];
            i = p;
        }
        h[i] = n;
    }
    heapPop() {
        const h = this.heap;
        if (h.length === 0)
            return undefined;
        const top = h[0];
        const last = h.pop();
        if (h.length > 0) {
            let i = 0;
            const len = h.length;
            for (;;) {
                const l = 2 * i + 1;
                const r = l + 1;
                let m = i;
                let mf = last.f;
                if (l < len && h[l].f < mf) {
                    m = l;
                    mf = h[l].f;
                }
                if (r < len && h[r].f < mf)
                    m = r;
                if (m === i)
                    break;
                h[i] = h[m];
                i = m;
            }
            h[i] = last;
        }
        return top;
    }
}
