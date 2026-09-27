import { BlockPermutation, BlockVolume } from "@minecraft/server";
import { holdStill, mineTick, setAI, setBlocking, setVelH, swing } from "./actions.js";
import { AIR, HARD, HAZARD, LAVA_SET, PASS, SOLID, WATER, classify, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { goalMine } from "./pathfind.js";
import { ScanJob } from "./scan.js";
import { invAdd, invTake } from "./session.js";
import { exploreTick, resetExplore, travelTo } from "./travel.js";
import { blockIdAt, center, ckey, dist, distH, dlog, face, feetCell, now, sound } from "./util.js";
/**
 * Getting to the Nether like a speedrunner: find a lava pool, pour water on it, mine the
 * obsidian, build the frame, light it with flint and steel, and walk through.
 */
const OBSIDIAN = "minecraft:obsidian";
/** Cells of a portal whose bottom-left frame corner is `o`. */
export function frameCells(o, axis) {
    const at = (w, h) => (axis === "x" ? { x: o.x + w, y: o.y + h, z: o.z } : { x: o.x, y: o.y + h, z: o.z + w });
    return [at(1, 0), at(2, 0), at(0, 1), at(0, 2), at(0, 3), at(3, 1), at(3, 2), at(3, 3), at(1, 4), at(2, 4)];
}
export function interiorCells(o, axis) {
    const out = [];
    for (let h = 1; h <= 3; h++) {
        for (let w = 1; w <= 2; w++)
            out.push(axis === "x" ? { x: o.x + w, y: o.y + h, z: o.z } : { x: o.x, y: o.y + h, z: o.z + w });
    }
    return out;
}
/** Where to stand in front of the portal (the side facing +z / +x). */
export function frontCell(o, axis) {
    return axis === "x" ? { x: o.x + 1, y: o.y + 1, z: o.z + 1 } : { x: o.x + 1, y: o.y + 1, z: o.z + 1 };
}
export function portalIntact(dim, p) {
    if (!p || dim.id !== p.dim)
        return false;
    const id = blockIdAt(dim, interiorCells(p, p.axis)[0]);
    return id === "minecraft:portal" || id === ""; // ("" = not loaded from here: it's still there, go back to it)
}
function setPortal(dim, o, axis) {
    let perm;
    try {
        perm = BlockPermutation.resolve("minecraft:portal", { portal_axis: axis });
    }
    catch {
        perm = undefined;
    }
    for (const c of interiorCells(o, axis)) {
        try {
            const b = dim.getBlock(c);
            if (!b)
                continue;
            if (perm)
                b.setPermutation(perm);
            else
                b.setType("minecraft:portal");
        }
        catch {
            /* ignore */
        }
    }
}
/**
 * Build a ready, lit portal (and a floor in front of it) at `o` — used on the far side, where the
 * game would generate one for a player.
 */
export function buildPortalAt(dim, o, axis, floor = "minecraft:obsidian") {
    const at = (w, h, d) => axis === "x" ? { x: o.x + w, y: o.y + h, z: o.z + d } : { x: o.x + d, y: o.y + h, z: o.z + w };
    const set = (c, id, keepSolid = false) => {
        try {
            const b = dim.getBlock(c);
            if (!b || b.typeId === "minecraft:bedrock")
                return;
            if (keepSolid && standable(classify(b.typeId)) && classify(b.typeId) !== HAZARD)
                return;
            b.setType(id);
        }
        catch {
            /* ignore */
        }
    };
    for (let w = -1; w <= 4; w++) {
        for (const d of [-1, 0, 1]) {
            // floor level with the frame's bottom on both sides, air above
            if (d !== 0)
                set(at(w, 0, d), floor, true);
            set(at(w, -1, d), floor, true);
            for (let h = d === 0 ? 0 : 1; h <= 4; h++)
                set(at(w, h, d), "minecraft:air");
        }
    }
    for (const c of frameCells(o, axis))
        set(c, OBSIDIAN);
    set(at(0, 0, 0), OBSIDIAN);
    set(at(3, 0, 0), OBSIDIAN);
    setPortal(dim, o, axis);
}
/** Feet height on the surface above `at` (undefined if it can't tell). */
function surfaceTop(dim, at) {
    if (dim.id !== "minecraft:overworld")
        return undefined;
    try {
        const b = dim.getTopmostBlock({ x: Math.floor(at.x), z: Math.floor(at.z) });
        return b ? b.y + 1 : undefined;
    }
    catch {
        return undefined;
    }
}
/** Room for a 4×5 frame at o (solid ground under the bottom row, space above). */
function siteOk(dim, o, axis, strict) {
    for (let w = 0; w <= 3; w++) {
        const g = axis === "x" ? { x: o.x + w, y: o.y - 1, z: o.z } : { x: o.x, y: o.y - 1, z: o.z + w };
        if (!standable(classify(blockIdAt(dim, g))))
            return false;
        for (let h = 0; h <= 4; h++) {
            const c = axis === "x" ? { x: o.x + w, y: o.y + h, z: o.z } : { x: o.x, y: o.y + h, z: o.z + w };
            const k = classify(blockIdAt(dim, c));
            if (k === HAZARD || k === HARD || k === WATER)
                return false;
            if (strict && k !== AIR && k !== PASS)
                return false;
        }
    }
    // a place to stand in front
    const f = frontCell(o, axis);
    const fk = classify(blockIdAt(dim, f));
    return standable(classify(blockIdAt(dim, { x: f.x, y: f.y - 1, z: f.z }))) && (fk === AIR || fk === PASS);
}
function findSite(rt) {
    const dim = rt.e.dimension;
    const f = feetCell(rt.e.location);
    for (const strict of [true, false]) {
        for (let r = 2; r <= 6; r++) {
            for (let dx = -r; dx <= r; dx++) {
                for (let dz = -r; dz <= r; dz++) {
                    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r)
                        continue;
                    for (const dy of [0, -1, 1]) {
                        for (const axis of ["x", "z"]) {
                            const o = { x: f.x + dx, y: f.y + dy, z: f.z + dz };
                            if (siteOk(dim, o, axis, strict))
                                return { ...o, axis };
                        }
                    }
                }
            }
        }
    }
    return undefined;
}
function isSourceLava(dim, p) {
    try {
        const b = dim.getBlock(p);
        if (!b || !LAVA_SET.has(b.typeId))
            return false;
        const depth = b.permutation.getState("liquid_depth");
        return depth === undefined || depth === 0;
    }
    catch {
        return false;
    }
}
/** A dry block next to the lava to stand on while pouring. */
function standSpot(dim, lava) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const c = { x: lava.x + dx, y: lava.y, z: lava.z + dz };
        const up = { x: c.x, y: c.y + 1, z: c.z };
        const k = classify(blockIdAt(dim, c));
        if (standable(k) && classify(blockIdAt(dim, up)) !== HAZARD)
            return true;
    }
    return false;
}
/**
 * Pour water: lava sources near the target turn into obsidian (and the flowing lava next to them
 * into cobblestone, so mining it afterwards is safe). Returns the new obsidian blocks.
 */
function castObsidian(rt, lava, want) {
    const dim = rt.e.dimension;
    const out = [];
    const above = { x: lava.x, y: lava.y + 1, z: lava.z };
    sound(dim, "bucket.empty_water", center(above), 1, 1);
    for (let dy = 0; dy >= -1; dy--) {
        for (let dx = -3; dx <= 3; dx++) {
            for (let dz = -3; dz <= 3; dz++) {
                const c = { x: lava.x + dx, y: lava.y + dy, z: lava.z + dz };
                const id = blockIdAt(dim, c);
                if (!LAVA_SET.has(id))
                    continue;
                const src = isSourceLava(dim, c);
                const near = Math.abs(dx) <= 2 && Math.abs(dz) <= 2;
                try {
                    if (src && near && out.length < want) {
                        dim.getBlock(c)?.setType(OBSIDIAN);
                        out.push(c);
                    }
                    else if (near || Math.abs(dx) <= 3) {
                        // everything else close by hardens too (like water flowing over it)
                        dim.getBlock(c)?.setType(src ? OBSIDIAN : "minecraft:cobblestone");
                    }
                }
                catch {
                    /* ignore */
                }
            }
        }
    }
    sound(dim, "random.fizz", center(lava), 1, 1);
    try {
        dim.spawnParticle("minecraft:large_explosion", center(above)); // steam puff
    }
    catch {
        /* ignore */
    }
    const f = feetCell(rt.e.location);
    out.sort((a, b) => dist(a, f) - dist(b, f));
    return out;
}
function lavaNext(dim, c) {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
        if (LAVA_SET.has(blockIdAt(dim, { x: c.x + dx, y: c.y + dy, z: c.z + dz })))
            return true;
    }
    return false;
}
function startBuild(rt) {
    const P = { phase: "find", since: now(), obs: [], i: 0, tries: 0 };
    if (rt.runner)
        rt.runner.portal = P;
    resetExplore(rt);
    return P;
}
/** Walk into a lit portal. Returns true once it's standing in it (the caller does the transfer). */
export function enterPortal(rt, o, axis) {
    const e = rt.e;
    const inner = interiorCells(o, axis)[0];
    const ic = { x: inner.x + 0.5, y: inner.y, z: inner.z + 0.5 };
    const front = frontCell(o, axis);
    const pos = e.location;
    const dIn = distH(pos, ic);
    if (dIn <= 0.8 && Math.abs(pos.y - ic.y) < 1.2) {
        holdStill(rt);
        try {
            e.teleport(ic);
        }
        catch {
            /* ignore */
        }
        sound(e.dimension, "portal.travel", ic, 0.6, 1);
        return true;
    }
    const fc = { x: front.x + 0.5, y: front.y, z: front.z + 0.5 };
    const dF = distH(pos, fc);
    if ((dF <= 2.5 || dIn <= 1.6) && Math.abs(pos.y - fc.y) < 0.6) {
        // right there: line up in front of it, then step straight in
        const to = dF > 0.45 && dIn > 1.15 ? fc : ic;
        const dx = to.x - pos.x;
        const dz = to.z - pos.z;
        const len = Math.hypot(dx, dz) || 1;
        const sp = Math.min(CFG.WALK_SPEED, len);
        setVelH(e, (dx / len) * sp, (dz / len) * sp);
        face(e, { x: ic.x, y: ic.y + 1, z: ic.z });
        return false;
    }
    travelTo(rt, { x: front.x + 0.5, y: front.y, z: front.z + 0.5 }, `portal:${ckey(o)}`, { r: 1, dy: 0.5 });
    return false;
}
/**
 * Overworld → Nether. Returns true when it's standing in the portal (the caller moves it over).
 */
export function netherPortalTask(rt) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const s = rt.s;
    const R = s.run;
    const RR = rt.runner;
    if (!R || !RR)
        return false;
    const e = rt.e;
    const dim = e.dimension;
    const t = now();
    // a portal it built earlier is still there: just use it
    if (R.portalOW && portalIntact(dim, R.portalOW)) {
        RR.task = "going through the portal";
        return enterPortal(rt, R.portalOW, R.portalOW.axis);
    }
    let P = RR.portal ?? startBuild(rt);
    const obs = s.inv[OBSIDIAN] ?? 0;
    if (obs >= 10 && (P.phase === "find" || P.phase === "cast" || P.phase === "mine")) {
        P.phase = "site";
        P.since = t;
    }
    switch (P.phase) {
        case "find": {
            RR.task = "looking for lava (portal)";
            holdStill(rt);
            if (!P.scan) {
                const pos = e.location;
                const y = Math.floor(pos.y);
                P.scan = new ScanJob(dim, pos, ["minecraft:lava"], 40, Math.max(dim.heightRange.min, y - 24), Math.min(dim.heightRange.max, y + 48), (q) => isSourceLava(dim, q) && standSpot(dim, q));
            }
            if (!P.scan.step(4))
                return false;
            const found = P.scan.results[0];
            P.scan = undefined;
            if (found) {
                P.lava = found;
                P.phase = "cast";
                P.since = t;
                dlog(`${s.name} found lava for a portal at ${ckey(found)}`);
                return false;
            }
            P.tries++;
            if (P.tries > 3) {
                // no lava around: loot what a ruined portal would have (speedrunners take whatever works)
                invAdd(s, OBSIDIAN, CFG.OBSIDIAN - obs);
                sound(dim, "random.chestopen", e.location, 1, 1);
                dlog(`${s.name} found obsidian`);
                P.phase = "site";
                P.since = t;
                return false;
            }
            P.phase = "cast"; // explore a bit then look again
            P.lava = undefined;
            P.since = t;
            return false;
        }
        case "cast": {
            if (!P.lava) {
                RR.task = "looking for lava (portal)";
                exploreTick(rt, "lava");
                if (t - P.since > 200) {
                    P.phase = "find";
                    P.since = t;
                }
                return false;
            }
            RR.task = "making obsidian";
            const lava = P.lava;
            if (!LAVA_SET.has(blockIdAt(dim, lava))) {
                P.phase = "find";
                P.lava = undefined;
                return false;
            }
            const eye = e.getHeadLocation();
            if (dist(eye, center(lava)) <= 4.5) {
                holdStill(rt);
                rt.hand = "minecraft:water_bucket";
                face(e, center(lava));
                if (t - P.since < 6)
                    return false;
                swing(rt);
                P.obs = castObsidian(rt, lava, CFG.OBSIDIAN + 2);
                P.phase = "mine";
                P.since = t;
                return false;
            }
            rt.mover.go(rt, goalMine(lava), `lava:${ckey(lava)}`, { speed: CFG.RUN_SPEED });
            const st = rt.mover.tick(rt);
            if (st === "failed" || t - P.since > 600) {
                P.phase = "find";
                P.lava = undefined;
                P.tries++;
            }
            return false;
        }
        case "mine": {
            RR.task = "mining obsidian";
            while (P.obs.length > 0 && blockIdAt(dim, P.obs[0]) !== OBSIDIAN)
                P.obs.shift();
            const next = P.obs.find((c) => !lavaNext(dim, c));
            if (!next) {
                // mined all it safely can: more lava or build with what it has
                P.phase = (s.inv[OBSIDIAN] ?? 0) >= 10 ? "site" : "find";
                P.since = t;
                return false;
            }
            const eye = e.getHeadLocation();
            if (dist(eye, center(next)) <= 4.5) {
                const r = mineTick(rt, next);
                if (r === "fail")
                    P.obs = P.obs.filter((c) => c !== next);
                return false;
            }
            rt.mover.go(rt, goalMine(next), `obs:${ckey(next)}`, { speed: CFG.WALK_SPEED });
            if (rt.mover.tick(rt) === "failed")
                P.obs = P.obs.filter((c) => c !== next);
            return false;
        }
        case "site": {
            RR.task = "building a nether portal";
            // down in a mine: portals go up on the surface (room to build, and it's where it'll come back to)
            const top = surfaceTop(dim, e.location);
            if (top !== undefined && top > e.location.y + 3 && t - P.since < 2400) {
                RR.task = "heading up to build a portal";
                if (travelTo(rt, { x: e.location.x, y: top, z: e.location.z }, "portal-surface", { r: 4, dy: 3 }) !== "failed")
                    return false;
                P.since = t - 2400; // (can't get up there: build down here)
            }
            const site = t - (P.siteAt ?? -99) >= 20 ? findSite(rt) : undefined;
            if (!site) {
                if (t - (P.siteAt ?? -99) >= 20)
                    P.siteAt = t;
                exploreTick(rt, "portal-site");
                if (t - P.since > 300)
                    P.since = t;
                return false;
            }
            P.site = site;
            P.phase = "frame";
            P.i = 0;
            P.since = t;
            return false;
        }
        case "frame": {
            RR.task = "building a nether portal";
            const site = P.site;
            if (!site) {
                P.phase = "site";
                return false;
            }
            const cells = frameCells(site, site.axis);
            const front = frontCell(site, site.axis);
            const eye = e.getHeadLocation();
            // stand in front of it while building
            if (distH(e.location, { x: front.x + 0.5, y: 0, z: front.z + 0.5 }) > 2.2) {
                travelTo(rt, { x: front.x + 0.5, y: front.y, z: front.z + 0.5 }, `frame:${ckey(site)}`, { r: 1.5, dy: 1.5 });
                return false;
            }
            holdStill(rt);
            if (P.i >= cells.length) {
                P.phase = "light";
                P.since = t;
                return false;
            }
            if (t % 3 !== 0)
                return false;
            const c = cells[P.i];
            const k = classify(blockIdAt(dim, c));
            if (blockIdAt(dim, c) === OBSIDIAN) {
                P.i++;
                return false;
            }
            if (k === SOLID) {
                mineTick(rt, c); // something in the way
                return false;
            }
            rt.hand = OBSIDIAN;
            face(e, center(c));
            if (dist(eye, center(c)) > 5.5) {
                travelTo(rt, center(c), `framecell:${ckey(c)}`, { r: 2, dy: 3 });
                return false;
            }
            if (!invTake(s, OBSIDIAN, 1)) {
                P.phase = "find";
                return false;
            }
            try {
                dim.getBlock(c)?.setType(OBSIDIAN);
            }
            catch {
                invAdd(s, OBSIDIAN, 1);
                return false;
            }
            swing(rt);
            sound(dim, "use.stone", center(c), 0.8, 1);
            P.i++;
            // anything left inside the frame has to go
            for (const ic of interiorCells(site, site.axis)) {
                if (classify(blockIdAt(dim, ic)) === SOLID) {
                    try {
                        dim.getBlock(ic)?.setType("minecraft:air");
                    }
                    catch {
                        /* ignore */
                    }
                }
            }
            return false;
        }
        case "light": {
            const site = P.site;
            if (!site) {
                P.phase = "site";
                return false;
            }
            RR.task = "lighting the portal";
            holdStill(rt);
            const bottom = interiorCells(site, site.axis)[0];
            rt.hand = "minecraft:flint_and_steel";
            face(e, center(bottom));
            if (t - P.since < 10)
                return false;
            swing(rt);
            sound(dim, "fire.ignite", center(bottom), 1, 1);
            setPortal(dim, site, site.axis);
            R.portalOW = { x: site.x, y: site.y, z: site.z, dim: dim.id, axis: site.axis };
            P.phase = "enter";
            P.since = t;
            dlog(`${s.name} lit a nether portal`);
            return false;
        }
        case "enter": {
            if (!R.portalOW || !portalIntact(dim, R.portalOW)) {
                P.phase = "site";
                return false;
            }
            RR.task = "going through the portal";
            return enterPortal(rt, R.portalOW, R.portalOW.axis);
        }
    }
    return false;
}
/** Room for the portal the game would generate: ground under the frame, open space where it goes. */
function arrivalOk(dim, o) {
    for (let w = 0; w <= 3; w++) {
        if (!standable(classify(blockIdAt(dim, { x: o.x + w, y: o.y - 1, z: o.z }))))
            return false;
        for (let h = 0; h <= 4; h++) {
            for (const d of [0, 1]) {
                const k = classify(blockIdAt(dim, { x: o.x + w, y: o.y + h, z: o.z + d }));
                if (k !== AIR && k !== PASS)
                    return false;
            }
        }
    }
    for (let w = -1; w <= 4; w++) {
        for (const d of [-1, 0, 1]) {
            if (LAVA_SET.has(blockIdAt(dim, { x: o.x + w, y: o.y - 1, z: o.z + d })) ||
                LAVA_SET.has(blockIdAt(dim, { x: o.x + w, y: o.y, z: o.z + d })))
                return false;
        }
    }
    return true;
}
/**
 * A lit portal already standing near `at` (the game made one when a player came through, or it's
 * one it built before): use that instead of putting up a second one. Returns its frame corner.
 */
export function existingPortal(dim, at) {
    const x0 = Math.floor(at.x);
    const y0 = Math.floor(at.y);
    const z0 = Math.floor(at.z);
    let best;
    let bd = Number.POSITIVE_INFINITY;
    try {
        const vol = new BlockVolume({ x: x0 - 16, y: Math.max(dim.heightRange.min, y0 - 16), z: z0 - 16 }, { x: x0 + 16, y: Math.min(dim.heightRange.max, y0 + 16), z: z0 + 16 });
        for (const c of dim.getBlocks(vol, { includeTypes: ["minecraft:portal"] }, true).getBlockLocationIterator()) {
            const d = Math.hypot(c.x - x0, c.y - y0, c.z - z0);
            if (d < bd) {
                bd = d;
                best = { x: c.x, y: c.y, z: c.z };
            }
        }
    }
    catch {
        return undefined;
    }
    if (!best)
        return undefined;
    const isP = (c) => blockIdAt(dim, c) === "minecraft:portal";
    const axis = isP({ x: best.x + 1, y: best.y, z: best.z }) || isP({ x: best.x - 1, y: best.y, z: best.z }) ? "x" : "z";
    // walk to the bottom-left portal block; the frame corner is one further out
    const c = { ...best };
    for (let i = 0; i < 24 && isP({ x: c.x, y: c.y - 1, z: c.z }); i++)
        c.y--;
    for (let i = 0; i < 24; i++) {
        const n = axis === "x" ? { x: c.x - 1, y: c.y, z: c.z } : { x: c.x, y: c.y, z: c.z - 1 };
        if (!isP(n))
            break;
        c.x = n.x;
        c.z = n.z;
    }
    const o = axis === "x" ? { x: c.x - 1, y: c.y - 1, z: c.z } : { x: c.x, y: c.y - 1, z: c.z - 1 };
    // somewhere to step out onto
    const f = frontCell(o, axis);
    const under = { x: f.x, y: f.y - 1, z: f.z };
    if (!standable(classify(blockIdAt(dim, under)))) {
        try {
            dim.getBlock(under)?.setType(dim.id === "minecraft:nether" ? "minecraft:netherrack" : "minecraft:cobblestone");
        }
        catch {
            /* ignore */
        }
    }
    return { ...o, dim: dim.id, axis };
}
/** Where a fresh portal goes on the other side (near `at`), with a floor in front of it. */
export function arrivalPortal(dim, at) {
    const x0 = Math.floor(at.x);
    const z0 = Math.floor(at.z);
    const minY = dim.id === "minecraft:nether" ? 32 : dim.heightRange.min + 8;
    const maxY = dim.id === "minecraft:nether" ? 110 : dim.heightRange.max - 8;
    // the nearest spot with ground and room (like the game looks for one) — within reason: solid
    // netherrack all around would mean tens of thousands of block reads in one tick
    let budget = 1500;
    for (let r = 0; r <= 12 && budget > 0; r += 2) {
        for (let dx = -r; dx <= r && budget > 0; dx += 2) {
            for (let dz = -r; dz <= r && budget > 0; dz += 2) {
                if (Math.max(Math.abs(dx), Math.abs(dz)) !== r)
                    continue;
                for (let y = Math.min(maxY, Math.floor(at.y) + 16); y >= Math.max(minY, Math.floor(at.y) - 24) && budget > 0; y--) {
                    const o = { x: x0 + dx, y, z: z0 + dz };
                    budget--;
                    if (arrivalOk(dim, o))
                        return { ...o, dim: dim.id, axis: "x" };
                }
            }
        }
    }
    // nothing suitable (lava sea, solid rock...): make room at a sensible height
    const y = Math.max(minY, Math.min(maxY, Math.floor(at.y)));
    return { x: x0, y, z: z0, dim: dim.id, axis: "x" };
}
