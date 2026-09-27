import { BlockPermutation } from "@minecraft/server";
import { holdStill, setAI, setBlocking, swing } from "./actions.js";
import { grant } from "./adv.js";
import { AIR, PASS, WATER, classify, standable } from "./blocks.js";
import { CFG } from "./config.js";
import { golemMode, startGolem } from "./golem.js";
import { fightMob, ignoredMob } from "./mobfight.js";
import { SKULL, SOUL_SAND } from "./nether.js";
import { ScanJob } from "./scan.js";
import { inv, invTake } from "./session.js";
import { exploreTick, resetExplore, travelTo } from "./travel.js";
import { blockIdAt, center, dist, distH, dlog, face, feetCell, now, sound } from "./util.js";
/**
 * Goal-book bosses: an iron golem (village), an elder guardian (ocean monument), the warden
 * (deep dark) and the wither (summoned from the skulls it brought back from the Nether).
 * It looks for the real thing first; if the world around it doesn't have one it settles for
 * the nearest place that would (and the boss turns up there).
 */
function nearest(rt, type, r, skip) {
    let best;
    let bd = Number.POSITIVE_INFINITY;
    try {
        for (const m of rt.e.dimension.getEntities({ type, location: rt.e.location, maxDistance: r })) {
            if ((skip && skip(m)) || ignoredMob(rt, m.id))
                continue;
            const d = dist(m.location, rt.e.location);
            if (d < bd) {
                bd = d;
                best = m;
            }
        }
    }
    catch {
        /* ignore */
    }
    return best;
}
function open(dim, c) {
    const k = classify(blockIdAt(dim, c));
    return k === AIR || k === PASS;
}
function groundSpot(dim, around, minD, maxD) {
    for (let i = 0; i < 24; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = minD + Math.random() * (maxD - minD);
        const x = Math.floor(around.x + Math.cos(a) * r);
        const z = Math.floor(around.z + Math.sin(a) * r);
        for (let dy = 3; dy >= -4; dy--) {
            const y = Math.floor(around.y) + dy;
            if (open(dim, { x, y, z }) && open(dim, { x, y: y + 1, z }) && open(dim, { x, y: y + 2, z }) &&
                standable(classify(blockIdAt(dim, { x, y: y - 1, z }))))
                return { x: x + 0.5, y, z: z + 0.5 };
        }
    }
    return undefined;
}
function boss(rt, kind) {
    const RR = rt.runner;
    if (!RR.boss || RR.boss.phase.split(":")[0] !== kind) {
        RR.boss = { phase: kind + ":find", since: now(), tries: 0, n: 0 };
        resetExplore(rt);
    }
    return RR.boss;
}
function anyNear(rt, type, r) {
    try {
        return rt.e.dimension.getEntities({ type, location: rt.e.location, maxDistance: r }).length > 0;
    }
    catch {
        return true;
    }
}
function spawnBoss(rt, type, at) {
    if (anyNear(rt, type, 64))
        return undefined; // (one is already around, even if it can't get to it)
    try {
        const b = rt.e.dimension.spawnEntity(type, at);
        dlog(`${rt.s.name}: ${type.replace("minecraft:", "")} found`);
        return b;
    }
    catch {
        return undefined;
    }
}
// ---------------------------------------------------------------- iron golem
function golemHunt(rt) {
    const RR = rt.runner;
    const t = now();
    if (rt.golem) {
        golemMode(rt);
        return;
    }
    const B = boss(rt, "golem");
    const g = nearest(rt, "minecraft:iron_golem", 64, (x) => (rt.ignoredGolems.get(x.id) ?? 0) > t);
    if (g) {
        RR.task = "going after an iron golem";
        startGolem(rt, g);
        return;
    }
    if (RR.exploreLegs < CFG.EXPLORE_LEGS) {
        RR.task = "looking for a village";
        exploreTick(rt, "golem");
        return;
    }
    // nothing out here: one shows up (wandering golems are a thing)
    if (t - B.since > 100) {
        B.since = t;
        const at = groundSpot(rt.e.dimension, rt.e.location, 12, 18);
        if (at)
            spawnBoss(rt, "minecraft:iron_golem", at);
    }
    holdStill(rt);
}
// ---------------------------------------------------------------- elder guardian
function deepWater(dim, q) {
    for (let d = 1; d <= 6; d++)
        if (classify(blockIdAt(dim, { x: q.x, y: q.y - d, z: q.z })) !== WATER)
            return false;
    return classify(blockIdAt(dim, { x: q.x, y: q.y + 1, z: q.z })) !== WATER; // the surface
}
function elderHunt(rt) {
    const RR = rt.runner;
    const t = now();
    const B = boss(rt, "elder");
    const eg = nearest(rt, "minecraft:elder_guardian", 64);
    if (eg) {
        RR.task = "fighting an elder guardian";
        fightMob(rt, eg, { lostAfter: 1600 });
        return;
    }
    const dim = rt.e.dimension;
    if (!B.spot) {
        RR.task = "looking for an ocean monument";
        if (!B.scan) {
            const pos = rt.e.location;
            B.scan = new ScanJob(dim, pos, ["minecraft:water"], 64, 50, 63, (q) => deepWater(dim, q));
        }
        if (!B.scan.step(4))
            return;
        const hit = B.scan.results[0];
        B.scan = undefined;
        if (hit) {
            B.spot = hit;
            B.since = t;
            return;
        }
        if (RR.exploreLegs >= CFG.EXPLORE_LEGS) {
            B.spot = feetCell(rt.e.location); // (no ocean anywhere near: it turns up in whatever water it can find)
            return;
        }
        exploreTick(rt, "ocean");
        return;
    }
    RR.task = "diving to the monument";
    const S = B.spot;
    if (distH(rt.e.location, S) > 5) {
        if (travelTo(rt, S, "ocean", { r: 4, dy: 20 }) === "failed")
            B.spot = undefined;
        return;
    }
    holdStill(rt);
    if (t - B.since > 60) {
        B.since = t;
        spawnBoss(rt, "minecraft:elder_guardian", { x: S.x + 0.5, y: S.y - 4, z: S.z + 0.5 });
    }
}
// ---------------------------------------------------------------- warden
function wardenHunt(rt) {
    const RR = rt.runner;
    const t = now();
    if (rt.golem) {
        RR.task = "fighting the Warden";
        golemMode(rt); // same trick as golems: out of reach on a pillar, poke it from above
        return;
    }
    const B = boss(rt, "warden");
    const w = nearest(rt, "minecraft:warden", 48);
    if (w) {
        startGolem(rt, w, true); // (no poking it first: it's coming — get space, pillar up, then hit it from above)
        return;
    }
    const dim = rt.e.dimension;
    const e = rt.e;
    const deepY = Math.max(dim.heightRange.min + 14, -44);
    if (e.location.y > deepY + 6 && B.phase === "warden:find" && !B.spot) {
        RR.task = "digging down to the deep dark";
        if (travelTo(rt, { x: e.location.x, y: deepY, z: e.location.z }, "deep-dark", { r: 3, dy: 4 }) === "failed") {
            B.spot = feetCell(e.location); // (can't get any deeper here: this will have to do)
            B.phase = "warden:shriek";
            B.since = t;
        }
        return;
    }
    if (B.phase === "warden:find") {
        RR.task = "looking for sculk shriekers";
        if (!B.scan) {
            B.scan = new ScanJob(dim, e.location, ["minecraft:sculk_shrieker"], 48, dim.heightRange.min, Math.floor(e.location.y) + 16);
        }
        if (!B.scan.step(4))
            return;
        const hit = B.scan.results[0];
        B.scan = undefined;
        if (hit) {
            B.spot = hit;
            B.phase = "warden:shriek";
            B.since = t;
            return;
        }
        if (RR.exploreLegs >= 3) {
            B.spot = feetCell(e.location);
            B.phase = "warden:shriek";
            B.since = t;
            return;
        }
        exploreTick(rt, "deep-dark");
        return;
    }
    // set off the shrieker (three shrieks and it comes)
    const S = B.spot ?? feetCell(e.location);
    if (dist(e.location, center(S)) > 4) {
        if (travelTo(rt, center(S), "shrieker", { r: 3, dy: 3 }) === "failed")
            B.spot = feetCell(e.location);
        return;
    }
    holdStill(rt);
    RR.task = "waking the Warden";
    if (t - B.since >= 100) {
        B.since = t;
        B.n++;
        sound(dim, "shriek.sculk_shrieker", center(S), 1, 1);
        if (B.n >= 3) {
            const at = groundSpot(dim, e.location, 6, 10);
            if (at)
                spawnBoss(rt, "minecraft:warden", at);
            B.n = 0;
        }
    }
}
// ---------------------------------------------------------------- wither
function witherSummon(rt, B) {
    const RR = rt.runner;
    const s = rt.s;
    const e = rt.e;
    const dim = e.dimension;
    const t = now();
    RR.task = "summoning the Wither";
    if (!B.spot) {
        const at = groundSpot(dim, e.location, 5, 8);
        if (!at) {
            exploreTick(rt, "wither-spot");
            return;
        }
        B.spot = { x: Math.floor(at.x), y: at.y, z: Math.floor(at.z) };
        B.n = 0;
    }
    const S = B.spot;
    // T of soul sand with the three skulls on top
    const cells = [
        { c: { x: S.x, y: S.y, z: S.z }, id: SOUL_SAND },
        { c: { x: S.x, y: S.y + 1, z: S.z }, id: SOUL_SAND },
        { c: { x: S.x - 1, y: S.y + 1, z: S.z }, id: SOUL_SAND },
        { c: { x: S.x + 1, y: S.y + 1, z: S.z }, id: SOUL_SAND },
        { c: { x: S.x - 1, y: S.y + 2, z: S.z }, id: SKULL },
        { c: { x: S.x, y: S.y + 2, z: S.z }, id: SKULL },
        { c: { x: S.x + 1, y: S.y + 2, z: S.z }, id: SKULL },
    ];
    if (B.phase !== "wither:placed" && dist(e.getHeadLocation(), center(S)) > 5) {
        if (travelTo(rt, { x: S.x + 0.5, y: S.y, z: S.z + 3.5 }, "wither-spot", { r: 1, dy: 2 }) === "failed") {
            // can't get back to it: pick the placed blocks back up (they're in its bag again) and start over elsewhere
            for (let i = 0; i < B.n && i < cells.length; i++) {
                const { c, id } = cells[i];
                try {
                    const b = dim.getBlock(c);
                    if (b && b.typeId === id) {
                        b.setType("minecraft:air");
                        s.inv[id] = (s.inv[id] ?? 0) + 1;
                    }
                }
                catch {
                    /* ignore */
                }
            }
            B.spot = undefined;
            B.n = 0;
        }
        return;
    }
    holdStill(rt);
    if (t % 6 !== 0 && B.phase !== "wither:placed")
        return;
    if (B.n < cells.length) {
        const { c, id } = cells[B.n];
        rt.hand = id;
        face(e, center(c));
        swing(rt);
        if (!invTake(s, id, 1)) {
            B.spot = undefined;
            return;
        }
        try {
            const b = dim.getBlock(c);
            if (b) {
                if (id === SKULL) {
                    try {
                        b.setPermutation(BlockPermutation.resolve(SKULL, { facing_direction: 1 }));
                    }
                    catch {
                        b.setType(SKULL);
                    }
                }
                else
                    b.setType(id);
            }
        }
        catch {
            /* ignore */
        }
        sound(dim, id === SKULL ? "use.stone" : "use.sand", center(c), 0.8, 1);
        B.n++;
        return;
    }
    // it's alive (if the game already turned the T into a Wither, that's the one)
    if (B.phase !== "wither:placed") {
        B.phase = "wither:placed";
        B.since = t;
        return;
    }
    if (t - B.since < 3)
        return;
    const vanilla = anyNear(rt, "minecraft:wither", 8);
    for (const { c } of cells) {
        try {
            const b = dim.getBlock(c);
            if (b && (b.typeId === SOUL_SAND || b.typeId === SKULL))
                b.setType("minecraft:air");
        }
        catch {
            /* ignore */
        }
    }
    if (!vanilla)
        spawnBoss(rt, "minecraft:wither", { x: S.x + 0.5, y: S.y + 1, z: S.z + 0.5 });
    sound(dim, "mob.wither.spawn", center(S), 1, 1);
    grant(s, "withering");
    B.phase = "wither:fight";
    B.since = t;
    B.spot = undefined;
    // it blows up when it wakes: get clear first, like a player would
    rt.retreat = { from: center(S), until: t + 200, dist: 16 };
}
function witherTask(rt) {
    const RR = rt.runner;
    const B = boss(rt, "wither");
    const w = nearest(rt, "minecraft:wither", 80);
    if (w)
        B.seenAt = now();
    else if (B.phase === "wither:fight" && now() - (B.seenAt ?? B.since) > 600) {
        // it's gone (someone else killed it, or it flew off): back to square one — new skulls
        RR.boss = undefined;
        return;
    }
    if (w) {
        if (B.phase === "wither:fight" && now() - B.since < 240) {
            // still waking up (and about to explode): keep well back and watch
            RR.task = "waiting for the Wither to wake up";
            if (dist(rt.e.location, w.location) < 15)
                rt.retreat = { from: { ...w.location }, until: now() + 40, dist: 17 };
            else {
                holdStill(rt);
                face(rt.e, w.location);
            }
            return;
        }
        RR.task = "fighting the Wither";
        fightMob(rt, w, { flying: true, crit: true, pillarMax: 4, lostAfter: 2400 });
        return;
    }
    // (keeps going once the T is started — the blocks it already put down aren't in the bag any more)
    const building = (!!B.spot && B.n > 0) || B.phase === "wither:placed";
    if (building || (inv(rt.s, SKULL) >= 3 && inv(rt.s, SOUL_SAND) >= 4)) {
        witherSummon(rt, B);
        return;
    }
    RR.task = "needs 3 wither skulls and 4 soul sand";
    holdStill(rt);
}
/** One tick of the boss goal (overworld part). */
export function bossTask(rt) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const goal = rt.s.run?.goal;
    switch (goal) {
        case "golem":
            golemHunt(rt);
            return;
        case "elder":
            elderHunt(rt);
            return;
        case "warden":
            wardenHunt(rt);
            return;
        case "wither":
            witherTask(rt);
            return;
    }
}
