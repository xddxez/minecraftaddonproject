import { anyZoneNear, inClanZone, isProtected } from "./doors.js";
import { AIR, HARD, HAZARD, LAVA_SET, PASS, SOLID, WATER, breakTicks, classify, standable } from "./blocks.js";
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
        test: (x, y, z) => vd(y) === 0 && Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) <= r,
        h: (x, y, z) => Math.max(0, Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) - r) + vd(y) * 1.2,
        target: { x: p.x, y: ty, z: p.z },
    };
}
/** Stand where the block b can be mined (next to it, or it is just below / above within reach). */
export function goalMine(b) {
    return {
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
        target: { x: b.x + 0.5, y: b.y, z: b.z + 0.5 },
    };
}
/** Get at least d blocks (horizontal) away from a point (on dry land if `dry`). */
export function goalFar(from, d, dry = false) {
    return {
        test: (x, _y, z) => Math.hypot(x + 0.5 - from.x, z + 0.5 - from.z) >= d,
        h: (x, _y, z) => Math.max(0, d - Math.hypot(x + 0.5 - from.x, z + 0.5 - from.z)),
        dry,
    };
}
/** Get at least `d` blocks away (horizontally) from every one of several points (on dry land if `dry`). */
export function goalAway(points, dry = false) {
    const short = (x, z) => {
        let s = 0;
        for (const q of points)
            s += Math.max(0, q.d - Math.hypot(x + 0.5 - q.at.x, z + 0.5 - q.at.z));
        return s;
    };
    return {
        test: (x, _y, z) => short(x, z) === 0,
        h: (x, _y, z) => short(x, z),
        dry,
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
/**
 * How expensive is the straight line from a to b? Samples the cells a 2-high body would have to
 * pass through. Used to scale the heuristic: underground the search then heads straight through
 * the rock instead of flooding every nearby cell (that was what made it slow to dig to a player).
 */
export function terrainCost(dim, a, b, tools) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    const n = Math.max(1, Math.min(24, Math.floor(len)));
    let sum = 0;
    let cnt = 0;
    const seen = new Set();
    for (let i = 1; i <= n; i++) {
        const k = i / (n + 1);
        const x = Math.floor(a.x + dx * k);
        const y = Math.floor(a.y + dy * k);
        const z = Math.floor(a.z + dz * k);
        const key = x + "," + y + "," + z;
        if (seen.has(key))
            continue;
        seen.add(key);
        cnt++;
        let step = 1;
        for (const yy of [y, y + 1]) {
            let id = "";
            try {
                id = dim.getBlock({ x, y: yy, z })?.typeId ?? "";
            }
            catch {
                id = "";
            }
            const c = classify(id);
            if (c === SOLID)
                step += 1 + Math.min(12, breakTicks(id, tools) / 4.5);
            else if (c === HAZARD || c === HARD)
                step += 2; // has to go around
            else if (c === WATER)
                step += 0.3;
        }
        sum += step;
    }
    return cnt > 0 ? sum / cnt : 1;
}
const INF = Number.POSITIVE_INFINITY;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAGS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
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
        this.noZones = inClanZone(dim.id, start.x, start.y, start.z) === undefined && !anyZoneNear(dim.id, start, 160);
        this.hw = Math.max(1, (opts.weight ?? 1) * (opts.hScale ?? 1));
        this.startKey = this.key(start.x, start.y, start.z);
        this.startH = goal.h(start.x, start.y, start.z);
        this.gScore.set(this.startKey, 0);
        this.heapPush({ k: this.startKey, x: start.x, y: start.y, z: start.z, g: 0, f: this.startH * this.hw, used: 0 });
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
    step(budget, maxMs = CFG.ASTAR_MS) {
        if (this.done)
            return true;
        const t0 = Date.now();
        let cnt = 0;
        while (budget-- > 0) {
            // check the clock often: in the real game every uncached block read costs real time
            if ((++cnt & 3) === 0 && Date.now() - t0 > maxMs)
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
            if (this.goal.test(n.x, n.y, n.z) && (!this.goal.dry || this.dryAt(n.x, n.y, n.z))) {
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
        // a path that doesn't get all the way there never ends out on a half-built bridge or pillar
        // (that's what left bots standing on a lone block in mid-air): cut it back to solid ground
        if (!reached)
            while (steps.length > 0 && (steps[steps.length - 1].kind === BRIDGE || steps[steps.length - 1].kind === PILLAR))
                steps.pop();
        this.path = steps;
    }
    /** Feet and head cell both open air (no digging, no water). */
    open2(x, y, z) {
        const a = this.view.cls(x, y, z);
        const b = this.view.cls(x, y + 1, z);
        return (a === AIR || a === PASS) && (b === AIR || b === PASS);
    }
    dryAt(x, y, z) {
        const c = this.view.cls(x, y, z);
        return (c === AIR || c === PASS) && standable(this.view.cls(x, y - 1, z));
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
            return this.goal.dry ? 2 : 0.3;
        if (c !== SOLID || !this.opts.canDig)
            return INF;
        if (isProtected(this.view.dim.id, x, y, z))
            return INF; // (someone's house: never dug through)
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
        // tiny bias toward deeper nodes breaks ties in favour of finishing the current line
        this.heapPush({ k, x, y, z, g, f: g + this.goal.h(x, y, z) * this.hw - g * 1e-4, used });
    }
    expand(n) {
        const v = this.view;
        const { x, y, z, g, used } = n;
        // (never builds pillars or bridges inside a clan's base)
        const canPlace = used < this.opts.blocks && (this.noZones || inClanZone(this.view.dim.id, x, y, z) === undefined);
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
                        this.push(nx, y, nz, g + 1 + CFG.BRIDGE_COST * 2 + cF + cH, BRIDGE, used + 1, n.k);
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
                    // or bridge straight across it (cheap enough that it crosses a ravine instead of walking around)
                    if (canPlace && (fc === AIR || fc === PASS || fc === WATER)) {
                        this.push(nx, y, nz, g + 1 + CFG.BRIDGE_COST + cF + cH, BRIDGE, used + 1, n.k);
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
        // diagonal walking — only where the body fits past both corners without digging, so it never
        // clips a corner (no diagonal bridging: that's what had it building out into thin air)
        for (const [dx, dz] of DIAGS) {
            const nx = x + dx;
            const nz = z + dz;
            if (!this.open2(nx, y, nz) || !this.open2(x + dx, y, z) || !this.open2(x, y, z + dz))
                continue;
            if (standable(v.cls(nx, y - 1, nz)))
                this.push(nx, y, nz, g + 1.414, WALK, used, n.k);
        }
        // dig straight down
        if (floorC === SOLID && this.opts.canDig && !this.lavaNear(x, y - 1, z) && !isProtected(v.dim.id, x, y - 1, z)) {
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
        // pillar up (jump and place a block underneath) — needs room for the jump too. Standing on a block
        // this path already placed (pillar / bridge) counts as solid ground, so it can keep pillaring.
        const kindHere = this.kindOf.get(n.k);
        const onPlaced = kindHere === PILLAR || kindHere === BRIDGE;
        if (canPlace && (standable(floorC) || onPlaced) && (hereC === AIR || hereC === PASS) && headroom < INF) {
            const jumpRoom = this.enterCost(x, y + 3, z);
            if (jumpRoom < INF)
                this.push(x, y + 1, z, g + CFG.PILLAR_COST + headroom + jumpRoom, PILLAR, used + 1, n.k);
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
