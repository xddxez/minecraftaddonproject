import { BlockVolume } from "@minecraft/server";
/**
 * Finds the nearest blocks of some types, spread over several ticks.
 * Scans 16×16×16 chunks of space nearest-first using the engine's fast block filter.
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
    /** Scan up to `budget` cubes. Returns true when finished. */
    step(budget, maxMs = 3) {
        const t0 = Date.now();
        while (!this.done && budget-- > 0) {
            if (Date.now() - t0 > maxMs)
                break;
            if (this.i >= this.cubes.length) {
                this.done = true;
                break;
            }
            const cb = this.cubes[this.i++];
            // nothing in this cube can beat what we already found
            if (this.results.length > 0 && cb.d - 14 > this.bestD) {
                this.done = true;
                break;
            }
            try {
                const vol = new BlockVolume({ x: cb.x, y: cb.y, z: cb.z }, { x: cb.x + 15, y: Math.min(cb.y + 15, this.yMax), z: cb.z + 15 });
                const list = this.dim.getBlocks(vol, { includeTypes: this.types }, true);
                for (const loc of list.getBlockLocationIterator()) {
                    const p = { x: loc.x, y: loc.y, z: loc.z };
                    if (this.accept && !this.accept(p))
                        continue;
                    this.results.push(p);
                    const d = Math.hypot(p.x + 0.5 - this.c.x, p.y + 0.5 - this.c.y, p.z + 0.5 - this.c.z);
                    if (d < this.bestD)
                        this.bestD = d;
                }
            }
            catch {
                /* unloaded area or unknown type — skip */
            }
        }
        if (this.done) {
            const c = this.c;
            const dd = (p) => Math.hypot(p.x + 0.5 - c.x, p.y + 0.5 - c.y, p.z + 0.5 - c.z);
            this.results.sort((a, b) => dd(a) - dd(b));
        }
        return this.done;
    }
}
