import { BlockVolume } from "@minecraft/server";
/** Enough to choose from: nobody uses more than the nearest couple of dozen. */
const MAX_RESULTS = 32;
/** `accept` checks read blocks: never run more than this many of them in one tick. */
const ACCEPT_PER_TICK = 120;
/**
 * Finds the nearest blocks of some types, spread over several ticks.
 * Scans 16×16×16 chunks of space nearest-first using the engine's fast block filter; inside a
 * chunk the matches are checked nearest-first too, a limited number per tick (a chunk of stone
 * has thousands of matches).
 */
export class ScanJob {
    constructor(dim, c, types, radius, yMin, yMax, accept) {
        this.dim = dim;
        this.c = c;
        this.types = types;
        this.yMin = yMin;
        this.yMax = yMax;
        this.accept = accept;
        this.results = [];
        this.done = false;
        this.cubes = [];
        this.i = 0;
        this.bestD = Number.POSITIVE_INFINITY;
        this.pending = [];
        this.pi = 0;
        if (types.length === 0 || yMax < yMin) {
            this.done = true;
            return;
        }
        const S = 16;
        const x0 = Math.floor(c.x) - radius;
        const z0 = Math.floor(c.z) - radius;
        for (let x = x0; x < c.x + radius; x += S) {
            for (let z = z0; z < c.z + radius; z += S) {
                for (let y = yMin; y <= yMax; y += S) {
                    const cx = x + S / 2;
                    const cy = Math.min(y + S / 2, yMax);
                    const cz = z + S / 2;
                    const d = Math.hypot(cx - c.x, cy - c.y, cz - c.z);
                    if (Math.hypot(cx - c.x, cz - c.z) - 12 > radius)
                        continue;
                    this.cubes.push({ x, y, z, d });
                }
            }
        }
        this.cubes.sort((a, b) => a.d - b.d);
    }
    dist(p) {
        return Math.hypot(p.x + 0.5 - this.c.x, p.y + 0.5 - this.c.y, p.z + 0.5 - this.c.z);
    }
    /** Scan up to `budget` cubes. Returns true when finished. */
    step(budget, maxMs = 3) {
        const t0 = Date.now();
        let checks = 0;
        while (!this.done) {
            if (Date.now() - t0 > maxMs)
                break;
            // matches from the last cube still to be checked (nearest first)
            if (this.pi < this.pending.length) {
                if (checks >= ACCEPT_PER_TICK)
                    break;
                const p = this.pending[this.pi++];
                if (this.accept) {
                    checks++;
                    if (!this.accept(p))
                        continue;
                }
                this.results.push(p);
                const d = this.dist(p);
                if (d < this.bestD)
                    this.bestD = d;
                if (this.results.length >= MAX_RESULTS)
                    this.finish();
                continue;
            }
            if (budget-- <= 0)
                break;
            if (this.i >= this.cubes.length) {
                this.finish();
                break;
            }
            const cb = this.cubes[this.i++];
            // nothing in this cube can beat what we already found
            if (this.results.length > 0 && cb.d - 14 > this.bestD) {
                this.finish();
                break;
            }
            this.pending = [];
            this.pi = 0;
            try {
                const vol = new BlockVolume({ x: cb.x, y: cb.y, z: cb.z }, { x: cb.x + 15, y: Math.min(cb.y + 15, this.yMax), z: cb.z + 15 });
                const list = this.dim.getBlocks(vol, { includeTypes: this.types }, true);
                for (const loc of list.getBlockLocationIterator())
                    this.pending.push({ x: loc.x, y: loc.y, z: loc.z });
            }
            catch {
                /* unloaded area or unknown type — skip */
            }
            if (this.pending.length > 1)
                this.pending.sort((a, b) => this.dist(a) - this.dist(b));
        }
        return this.done;
    }
    finish() {
        this.done = true;
        this.pending = [];
        this.results.sort((a, b) => this.dist(a) - this.dist(b));
    }
}
