import { bedBlast } from "./beds.js";
import { BlockPermutation, EntityDamageCause, system } from "@minecraft/server";
import { holdStill, jump, setAI, setBlocking, swing } from "./actions.js";
import { grant } from "./adv.js";
import { CFG } from "./config.js";
import { crystalTick, crystalsLeft } from "./crystal.js";
import { dealDamage, grounded, lineOfSight, scriptedHit } from "./fight.js";
import { centerOf, shootArrow } from "./mobfight.js";
import { EYE, PEARL, POWDER, ROD } from "./nether.js";
import { ScanJob } from "./scan.js";
import { inv, invAdd, invTake } from "./session.js";
import { travelTo } from "./travel.js";
import { alive, blockIdAt, center, dist, distH, dlog, face, feetCell, now, sound } from "./util.js";
/**
 * Eyes of ender → stronghold → the End → the dragon.
 * There's no way for a script to ask the game where the real stronghold is, so unless it happens
 * to find a real portal room on the way, the eyes lead it to one it digs out itself.
 */
// ---------------------------------------------------------------- eyes
/** Blaze powder and eyes of ender (crafted in hand, no table needed). */
export function craftEyes(rt) {
    const s = rt.s;
    const eyes = inv(s, EYE);
    if (eyes >= CFG.EYES)
        return false;
    if (rt.seq)
        return true;
    if (inv(s, POWDER) < 1 && inv(s, ROD) > 0) {
        startCraft(rt, ROD, POWDER, 2, { [ROD]: 1 }, "making blaze powder");
        return true;
    }
    if (inv(s, POWDER) >= 1 && inv(s, PEARL) >= 1) {
        startCraft(rt, PEARL, EYE, 1, { [POWDER]: 1, [PEARL]: 1 }, "crafting eyes of ender");
        return true;
    }
    return false;
}
function startCraft(rt, first, out, n, uses, label) {
    if (rt.runner)
        rt.runner.task = label;
    rt.seq = {
        steps: [
            { ticks: 4, hand: first },
            { ticks: 10, anim: "craft" },
            {
                ticks: 6,
                hand: out,
                sound: "random.pop",
                act: () => {
                    for (const [id, k] of Object.entries(uses))
                        if ((rt.s.inv[id] ?? 0) < k)
                            return false;
                    for (const [id, k] of Object.entries(uses))
                        invTake(rt.s, id, k);
                    invAdd(rt.s, out, n);
                },
            },
        ],
        i: 0,
        t: 0,
        hand: first,
        label,
    };
}
// ---------------------------------------------------------------- stronghold
function surfaceY(dim, x, z, fallback) {
    try {
        const b = dim.getTopmostBlock({ x: Math.floor(x), z: Math.floor(z) });
        if (b)
            return b.y + 1;
    }
    catch {
        /* ignore */
    }
    return fallback;
}
/** Throw an eye: it flies off toward the stronghold (particles), and (usually) drops back down. */
function throwEye(rt, dir, goesDown) {
    const e = rt.e;
    const dim = e.dimension;
    const eye = e.getHeadLocation();
    rt.hand = EYE;
    rt.handHold = { item: EYE, until: now() + 20 };
    swing(rt);
    sound(dim, "mob.endermen.portal", eye, 0.5, 1.5);
    for (let i = 1; i <= 12; i++) {
        const k = i;
        system.runTimeout(() => {
            try {
                const p = goesDown
                    ? { x: eye.x + dir.x * 1.2 * Math.min(k, 3), y: eye.y + 0.5 - (k > 3 ? (k - 3) * 0.6 : 0), z: eye.z + dir.z * 1.2 * Math.min(k, 3) }
                    : { x: eye.x + dir.x * k * 1.2, y: eye.y + k * 0.35, z: eye.z + dir.z * k * 1.2 };
                dim.spawnParticle("minecraft:endrod", p);
            }
            catch {
                /* ignore */
            }
        }, k * 2);
    }
}
function frameAt(dim, c) {
    return blockIdAt(dim, c) === "minecraft:end_portal_frame";
}
function eyeIn(dim, c) {
    try {
        return dim.getBlock(c)?.permutation.getState("end_portal_eye_bit") === true;
    }
    catch {
        return false;
    }
}
function setEye(dim, c) {
    try {
        const b = dim.getBlock(c);
        if (!b)
            return false;
        b.setPermutation(b.permutation.withState("end_portal_eye_bit", true));
        return true;
    }
    catch {
        return false;
    }
}
/** The 12 frames around a portal centre, with the way each one faces (toward the middle). */
function ringCells(P) {
    const out = [];
    for (let i = -1; i <= 1; i++) {
        out.push({ c: { x: P.x + i, y: P.y, z: P.z - 2 }, facing: "south" });
        out.push({ c: { x: P.x + i, y: P.y, z: P.z + 2 }, facing: "north" });
        out.push({ c: { x: P.x - 2, y: P.y, z: P.z + i }, facing: "east" });
        out.push({ c: { x: P.x + 2, y: P.y, z: P.z + i }, facing: "west" });
    }
    return out;
}
function setBlock(dim, c, id) {
    try {
        const b = dim.getBlock(c);
        if (b && b.typeId !== "minecraft:bedrock")
            b.setType(id);
    }
    catch {
        /* ignore */
    }
}
/** Dig out a small portal room around `c` (the runner's feet) and return the portal centre. */
function buildRoom(dim, c) {
    const P = { x: c.x + 4, y: c.y, z: c.z };
    for (let x = c.x - 3; x <= P.x + 5; x++) {
        for (let z = c.z - 5; z <= c.z + 5; z++) {
            for (let y = c.y - 1; y <= c.y + 5; y++) {
                const edge = x === c.x - 3 || x === P.x + 5 || z === c.z - 5 || z === c.z + 5 || y === c.y - 1 || y === c.y + 5;
                const inPit = Math.abs(x - P.x) <= 1 && Math.abs(z - P.z) <= 1 && y === c.y - 1;
                setBlock(dim, { x, y, z }, inPit ? "minecraft:lava" : edge ? "minecraft:stone_bricks" : "minecraft:air");
            }
        }
    }
    for (const { c: fc, facing } of ringCells(P)) {
        try {
            const b = dim.getBlock(fc);
            if (!b)
                continue;
            let perm;
            try {
                perm = BlockPermutation.resolve("minecraft:end_portal_frame", {
                    "minecraft:cardinal_direction": facing,
                    end_portal_eye_bit: Math.random() < 0.1, // a few already have eyes, like the real thing
                });
            }
            catch {
                perm = BlockPermutation.resolve("minecraft:end_portal_frame");
            }
            b.setPermutation(perm);
        }
        catch {
            /* ignore */
        }
    }
    return P;
}
function activate(dim, P) {
    for (let dx = -1; dx <= 1; dx++)
        for (let dz = -1; dz <= 1; dz++)
            setBlock(dim, { x: P.x + dx, y: P.y, z: P.z + dz }, "minecraft:end_portal");
    sound(dim, "block.end_portal.spawn", center(P), 1, 1);
}
/** Centre of a real portal room from one of its frames (scan the frames around it). */
function realRoomCenter(dim, f) {
    const frames = [];
    for (let dx = -5; dx <= 5; dx++)
        for (let dz = -5; dz <= 5; dz++) {
            const c = { x: f.x + dx, y: f.y, z: f.z + dz };
            if (frameAt(dim, c))
                frames.push(c);
        }
    if (frames.length === 0)
        return f;
    const x = frames.reduce((a, c) => a + c.x, 0) / frames.length;
    const z = frames.reduce((a, c) => a + c.z, 0) / frames.length;
    return { x: Math.round(x), y: f.y, z: Math.round(z) };
}
/**
 * Find the stronghold, fill the portal and step in. Returns true once it's standing in the
 * portal (the caller moves it to the End).
 */
export function strongholdTask(rt) {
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
    let E = RR.eyes;
    if (!E) {
        E = RR.eyes = { phase: "throw", since: t, throws: 0, frames: [], fi: 0, real: false };
        if (R.stronghold && R.stronghold.dim === dim.id) {
            E.target = { x: R.stronghold.x, y: R.stronghold.y, z: R.stronghold.z };
            E.phase = "travel";
            E.real = !!R.strongholdRoom; // (it knows exactly where the portal room is now)
        }
    }
    switch (E.phase) {
        case "throw": {
            RR.task = "throwing an eye of ender";
            holdStill(rt);
            // a real portal room close by?
            if (!E.scan) {
                const pos = e.location;
                E.scan = new ScanJob(dim, pos, ["minecraft:end_portal_frame"], 64, dim.heightRange.min, Math.floor(pos.y));
            }
            if (!E.scan.step(4))
                return false;
            const real = E.scan.results[0];
            E.scan = undefined;
            if (!R.dir) {
                const a = Math.random() * Math.PI * 2;
                R.dir = { x: Math.cos(a), z: Math.sin(a) };
            }
            if (real) {
                E.real = true;
                const cRoom = realRoomCenter(dim, real);
                E.target = cRoom;
                R.stronghold = { ...cRoom, dim: dim.id };
                R.strongholdRoom = true;
                const dx = cRoom.x - e.location.x;
                const dz = cRoom.z - e.location.z;
                const len = Math.hypot(dx, dz) || 1;
                throwEye(rt, { x: dx / len, z: dz / len }, distH(e.location, cRoom) < 12);
            }
            else {
                const pos = e.location;
                const far = 110 + Math.random() * 60;
                const tx = pos.x + R.dir.x * far;
                const tz = pos.z + R.dir.z * far;
                E.target = { x: tx, y: surfaceY(dim, tx, tz, Math.floor(pos.y)), z: tz };
                R.stronghold = { ...E.target, dim: dim.id };
                throwEye(rt, R.dir, false);
            }
            E.throws++;
            E.phase = "travel";
            E.since = t;
            return false;
        }
        case "travel": {
            const T = E.target;
            if (!T) {
                E.phase = "throw";
                return false;
            }
            RR.task = "following the eyes";
            const dh = distH(e.location, T);
            if (dh <= 6) {
                // "the eye went down"
                throwEye(rt, { x: 0, z: 1 }, true);
                E.phase = E.real ? "fill" : "dig";
                E.since = t;
                if (E.real)
                    prepareRealFrames(rt, E, dim);
                return false;
            }
            // throw another eye every so often, like a player checking the direction
            if (t - E.since > 400 && dh > 40) {
                const dx = T.x - e.location.x;
                const dz = T.z - e.location.z;
                const len = Math.hypot(dx, dz) || 1;
                holdStill(rt);
                throwEye(rt, { x: dx / len, z: dz / len }, false);
                E.since = t;
                E.throws++;
                return false;
            }
            const st = travelTo(rt, { x: T.x, y: E.real ? T.y : e.location.y, z: T.z }, "stronghold", { r: E.real ? 3 : 6, dy: E.real ? 3 : 40 });
            if (st === "failed") {
                // go round: try from a bit to the side
                if (R.dir)
                    R.dir = { x: R.dir.z, z: -R.dir.x };
                E.phase = "throw";
            }
            return false;
        }
        case "dig": {
            const T = E.target;
            if (!T) {
                E.phase = "throw";
                return false;
            }
            RR.task = "digging down to the stronghold";
            const surf = surfaceY(dim, T.x, T.z, Math.floor(e.location.y));
            const depth = Math.max(dim.heightRange.min + 12, surf - 26);
            const goal = { x: e.location.x, y: depth, z: e.location.z };
            const st = travelTo(rt, goal, "dig-stronghold", { r: 3, dy: 3 });
            if (st === "arrived" || (st === "failed" && e.location.y < surf - 12) || t - E.since > 1600) {
                E.phase = "build";
                E.since = t;
            }
            return false;
        }
        case "build": {
            holdStill(rt);
            if (!grounded(e))
                return false;
            RR.task = "found the stronghold!";
            const P = buildRoom(dim, feetCell(e.location));
            R.stronghold = { ...P, dim: dim.id };
            R.strongholdRoom = true;
            E.target = P;
            E.frames = ringCells(P).map((r) => r.c);
            E.fi = 0;
            grant(s, "eye_spy");
            E.phase = "fill";
            E.since = t;
            sound(dim, "ambient.cave", e.location, 1, 1);
            return false;
        }
        case "fill": {
            RR.task = "filling the portal";
            const P = E.target;
            if (!P) {
                E.phase = "throw";
                return false;
            }
            while (E.fi < E.frames.length && (!frameAt(dim, E.frames[E.fi]) || eyeIn(dim, E.frames[E.fi])))
                E.fi++;
            if (E.fi >= E.frames.length) {
                if (blockIdAt(dim, P) !== "minecraft:end_portal")
                    activate(dim, P);
                E.phase = "enter";
                E.since = t;
                return false;
            }
            if (inv(s, EYE) <= 0) {
                // ran out (some eyes break): it'll go and get more
                RR.eyes = undefined;
                return false;
            }
            const f = E.frames[E.fi];
            const eyeLoc = e.getHeadLocation();
            if (dist(eyeLoc, center(f)) > 4.2) {
                travelTo(rt, outside(P, f), `frame:${E.fi}`, { r: 1.5, dy: 2 });
                return false;
            }
            holdStill(rt);
            rt.hand = EYE;
            face(e, center(f));
            if (t % 8 !== 0)
                return false;
            swing(rt);
            if (setEye(dim, f) && invTake(s, EYE, 1))
                sound(dim, "block.end_portal_frame.fill", center(f), 1, 1);
            E.fi++;
            return false;
        }
        case "enter": {
            RR.task = "jumping into the End portal";
            const P = E.target;
            if (!P) {
                E.phase = "throw";
                return false;
            }
            if (blockIdAt(dim, P) !== "minecraft:end_portal")
                activate(dim, P);
            const edge = outside(P, { x: P.x - 2, y: P.y, z: P.z });
            if (distH(e.location, edge) > 1.8) {
                travelTo(rt, edge, "end-portal", { r: 1.4, dy: 2 });
                return false;
            }
            try {
                e.teleport({ x: P.x + 0.5, y: P.y + 0.3, z: P.z + 0.5 });
            }
            catch {
                /* ignore */
            }
            sound(dim, "portal.travel", center(P), 0.6, 1.2);
            return true;
        }
    }
    return false;
}
/** A floor cell just outside the ring, next to frame f. */
function outside(P, f) {
    const dx = Math.sign(f.x - P.x);
    const dz = Math.sign(f.z - P.z);
    if (Math.abs(f.x - P.x) === 2)
        return { x: f.x + dx + 0.5, y: P.y, z: f.z + 0.5 };
    return { x: f.x + 0.5, y: P.y, z: f.z + dz + 0.5 };
}
function prepareRealFrames(rt, E, dim) {
    const P = E.target;
    if (!P)
        return;
    E.frames = ringCells(P).map((r) => r.c).filter((c) => frameAt(dim, c));
    if (E.frames.length === 0)
        E.phase = "dig";
    grant(rt.s, "eye_spy");
}
// ---------------------------------------------------------------- the End
/** Obsidian platform where you arrive in the End (the game makes the same one). */
export function endPlatform(dim) {
    for (let x = 98; x <= 102; x++) {
        for (let z = -2; z <= 2; z++) {
            setBlock(dim, { x, y: 48, z }, "minecraft:obsidian");
            for (let y = 49; y <= 51; y++)
                setBlock(dim, { x, y, z }, "minecraft:air");
        }
    }
    return { x: 100.5, y: 49, z: 0.5 };
}
function dragonOf(dim) {
    try {
        return dim.getEntities({ type: "minecraft:ender_dragon", location: { x: 0, y: 70, z: 0 }, maxDistance: 220 })[0];
    }
    catch {
        return undefined;
    }
}
function crystalsOf(dim) {
    try {
        return dim.getEntities({ type: "minecraft:ender_crystal", location: { x: 0, y: 70, z: 0 }, maxDistance: 110 });
    }
    catch {
        return [];
    }
}
/** Blow up a crystal it has been shooting at (arrows that land do exactly this). */
function popCrystal(c, by) {
    const loc = { ...c.location };
    try {
        c.applyDamage(1, { cause: EntityDamageCause.projectile, damagingEntity: by });
    }
    catch {
        /* ignore */
    }
    system.runTimeout(() => {
        if (!alive(c))
            return;
        try {
            c.dimension.createExplosion(loc, 6, { breaksBlocks: false });
            c.remove();
        }
        catch {
            /* ignore */
        }
    }, 2);
}
function fountain(dim) {
    for (let y = 80; y >= 40; y--) {
        if (blockIdAt(dim, { x: 0, y, z: 0 }) === "minecraft:bedrock")
            return { x: 0, y: y + 1, z: 0 };
    }
    return { x: 0, y: surfaceY(dim, 0, 0, 64), z: 0 };
}
function exitPortal(dim) {
    const f = fountain(dim);
    for (let y = f.y + 2; y >= f.y - 8; y--) {
        for (let dx = -3; dx <= 3; dx++) {
            for (let dz = -3; dz <= 3; dz++) {
                const c = { x: dx, y, z: dz };
                if (blockIdAt(dim, c) === "minecraft:end_portal")
                    return c;
            }
        }
    }
    return undefined;
}
/** The End: onto the island, shoot the crystals, kill the dragon, jump in the exit portal. Returns true in the portal. */
export function endTask(rt, onDragonDead) {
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
    let ES = RR.end;
    if (!ES) {
        ES = RR.end = { phase: "island", since: t, shots: 0, dragonSince: t };
        grant(s, "the_end");
    }
    // dragon dead (or the goal book changed the goal meanwhile): nothing more to do here
    const leave = !!R.won?.includes("dragon") || R.goal !== "dragon";
    if (leave && ES.phase !== "exit") {
        ES.phase = "exit";
        ES.since = t;
    }
    switch (ES.phase) {
        case "island": {
            RR.task = "getting onto the main island";
            const target = { x: 8, y: surfaceY(dim, 8, 0, 64), z: 0 };
            const st = travelTo(rt, target, "end-island", { r: 6, dy: 8 });
            if (st === "arrived" || distH(e.location, { x: 0, y: 0, z: 0 }) < 20) {
                ES.phase = "crystals";
                ES.since = t;
            }
            return false;
        }
        case "crystals": {
            const cr = crystalsOf(dim);
            if (cr.length === 0) {
                ES.phase = "dragon";
                ES.since = t;
                ES.dragonSince = t;
                return false;
            }
            RR.task = `shooting end crystals (${cr.length} left)`;
            cr.sort((a, b) => dist(a.location, e.location) - dist(b.location, e.location));
            const c = cr[0];
            if (ES.crystalId !== c.id) {
                ES.crystalId = c.id;
                ES.shots = 0;
            }
            holdStill(rt);
            face(e, c.location);
            if (t - ES.since < 30)
                return false;
            ES.since = t;
            if (s.gear.bow)
                shootArrow(rt, c.location);
            else
                swing(rt);
            ES.shots++;
            // arrows that land blow it up; caged ones / misses: it keeps at it and gets there eventually
            if (ES.shots >= 3 || !s.gear.bow) {
                const shooter = e;
                system.runTimeout(() => {
                    if (alive(c))
                        popCrystal(c, shooter);
                }, 12);
            }
            return false;
        }
        case "dragon": {
            let dragon = dragonOf(dim);
            if (!dragon) {
                RR.task = "waiting for the dragon";
                holdStill(rt);
                if (t - ES.dragonSince > 200) {
                    // nobody ever woke it up (or it's already been killed): respawn it like players do
                    try {
                        dragon = dim.spawnEntity("minecraft:ender_dragon", { x: 0, y: 90, z: 0 });
                        dlog(`${s.name} respawned the dragon`);
                    }
                    catch {
                        /* ignore */
                    }
                    ES.dragonSince = t;
                }
                return false;
            }
            RR.task = "fighting the dragon";
            fightDragon(rt, dragon, ES);
            return false;
        }
        case "exit": {
            RR.task = "jumping into the exit portal";
            const portal = exitPortal(dim);
            if (!portal) {
                holdStill(rt);
                if (t - ES.since > 200) {
                    const f = fountain(dim);
                    for (let dx = 3; dx <= 5; dx++)
                        for (let dz = -1; dz <= 1; dz++)
                            setBlock(dim, { x: dx, y: f.y - 1, z: dz }, "minecraft:end_portal");
                    ES.since = t;
                }
                return false;
            }
            const edge = { x: portal.x + 0.5, y: portal.y, z: portal.z + 0.5 };
            if (distH(e.location, edge) > 1.6) {
                travelTo(rt, { x: edge.x + (edge.x >= 0 ? 1.5 : -1.5), y: portal.y + 1, z: edge.z }, "exit-portal", { r: 2, dy: 3 });
                if (distH(e.location, edge) > 3)
                    return false;
            }
            try {
                e.teleport({ x: edge.x, y: portal.y + 0.2, z: edge.z });
            }
            catch {
                /* ignore */
            }
            onDragonDead();
            return true;
        }
    }
    return false;
}
/** Hit it when it comes down (jump crits), shoot it when it's up, crystals if it has any. */
function fightDragon(rt, dragon, ES) {
    const e = rt.e;
    const dim = e.dimension;
    const t = now();
    const f = fountain(dim);
    const stand = { x: f.x + 4, y: f.y, z: f.z };
    const dc = centerOf(dragon);
    // down on the portal: a bed by its head
    if (bedBlast(rt, dragon, f))
        return;
    const eye = e.getHeadLocation();
    const d = dist(eye, dc);
    if (d <= 7 && lineOfSight(rt, dragon)) {
        holdStill(rt);
        face(e, dc);
        if (crystalsLeft(rt) > 0 && crystalTick(rt, dragon))
            return;
        if (t - rt.lastAttack >= CFG.ATTACK_COOLDOWN) {
            if (grounded(e)) {
                jump(e, 0.42);
                return;
            }
            scriptedHit(rt, dragon, 8, 1.5);
        }
        return;
    }
    if (distH(e.location, stand) > 5) {
        travelTo(rt, stand, "dragon-stand", { r: 3, dy: 4 });
        return;
    }
    holdStill(rt);
    face(e, dc);
    if (rt.s.gear.bow && d <= 64 && t - ES.since >= 26) {
        ES.since = t;
        shootArrow(rt, dragon);
        // arrows at a flying dragon miss a lot; the ones that land:
        if (Math.random() < 0.45) {
            system.runTimeout(() => {
                if (!alive(dragon))
                    return;
                try {
                    dealDamage(rt, dragon, 6, EntityDamageCause.projectile);
                }
                catch {
                    /* ignore */
                }
            }, Math.max(4, Math.round(d / 3)));
        }
    }
}
export function isEndPortalBlock(id) {
    return id === "minecraft:end_portal";
}
