import { ItemStack, system } from "@minecraft/server";
import { holdStill, setAI, setBlocking, swing } from "./actions.js";
import { grant } from "./adv.js";
import { AIR, FORTRESS_BLOCKS, PASS, classify, knownBlockTypes, standable } from "./blocks.js";
import { CFG, THROWN_TAG } from "./config.js";
import { fireResistance } from "./consume.js";
import { GLOW, WART, brewNeeds } from "./brew.js";
import { fightMob, ignoredMob } from "./mobfight.js";
import { enterPortal, portalIntact } from "./portal.js";
import { ScanJob } from "./scan.js";
import { inv, invTake } from "./session.js";
import { exploreTick, resetExplore, travelTo } from "./travel.js";
import { alive, blockIdAt, dist, distH, dlog, face, now, peaceful, sound } from "./util.js";
import { gatherTick } from "./work.js";
/**
 * The Nether: fortress → blaze rods (dragon) or wither skeleton skulls (wither), ender pearls
 * from piglins (bartering gold) or endermen, soul sand for the wither, then back to the portal.
 * Mobs only spawn around real players, so when there's nobody nearby it "finds" them the way a
 * spawner / a warped forest would provide them.
 */
export const ROD = "minecraft:blaze_rod";
export const POWDER = "minecraft:blaze_powder";
export const PEARL = "minecraft:ender_pearl";
export const EYE = "minecraft:ender_eye";
export const SKULL = "minecraft:wither_skeleton_skull";
export const SOUL_SAND = "minecraft:soul_sand";
export function netherNeeds(s) {
    const goal = s.run?.goal ?? "dragon";
    const n = { rods: 0, pearls: 0, skulls: 0, soul: 0, wart: 0, glow: 0 };
    const b = brewNeeds(s);
    n.rods = b.rods;
    n.wart = b.wart;
    n.glow = b.glow;
    if (goal === "dragon") {
        const eyes = inv(s, EYE);
        const powderEq = inv(s, POWDER) + inv(s, ROD) * 2;
        // a full set before it goes looking; once it has found the stronghold, only enough to finish
        const target = s.run?.stronghold ? (eyes + Math.min(powderEq, inv(s, PEARL)) > 0 ? 0 : 3) : CFG.EYES;
        const want = Math.max(0, target - eyes);
        n.rods = Math.max(n.rods, Math.ceil((want - powderEq) / 2));
        n.pearls = Math.max(0, want - inv(s, PEARL));
    }
    else if (goal === "wither") {
        n.skulls = Math.max(0, 3 - inv(s, SKULL));
        n.soul = Math.max(0, 4 - inv(s, SOUL_SAND));
    }
    return n;
}
export function needsNether(s) {
    const n = netherNeeds(s);
    return n.rods + n.pearls + n.skulls + n.soul + n.wart + n.glow > 0;
}
function open(dim, c) {
    const k = classify(blockIdAt(dim, c));
    return k === AIR || k === PASS;
}
/** A place a few blocks away where a mob can appear (open air, and ground under it if it walks). */
function spawnSpot(dim, around, flying, minD = 8, maxD = 14) {
    for (let i = 0; i < 16; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = minD + Math.random() * (maxD - minD);
        const x = Math.floor(around.x + Math.cos(a) * r);
        const z = Math.floor(around.z + Math.sin(a) * r);
        // (it may be up on a pillar: walkers can appear on the ground well below it)
        for (let dy = 4; dy >= (flying ? -4 : -16); dy--) {
            const y = Math.floor(around.y) + dy;
            const c = { x, y, z };
            if (!open(dim, c) || !open(dim, { x, y: y + 1, z }))
                continue;
            // blazes fly: open air is enough
            if (flying)
                return { x: x + 0.5, y: y + 0.2, z: z + 0.5 };
            if (!standable(classify(blockIdAt(dim, { x, y: y - 1, z }))))
                continue;
            return { x: x + 0.5, y, z: z + 0.5 };
        }
    }
    return undefined;
}
/** Nearest living mob of a type near the runner. */
function nearest(rt, type, r) {
    let best;
    let bd = Number.POSITIVE_INFINITY;
    try {
        for (const m of rt.e.dimension.getEntities({ type, location: rt.e.location, maxDistance: r })) {
            if (ignoredMob(rt, m.id))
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
/** Keep a couple of the mobs it's farming around (a spawner / a busy fortress would). */
function supply(rt, type, flying, max, every) {
    const RR = rt.runner;
    if (!RR)
        return;
    const t = now();
    if (t - RR.lastSpawnHelp < every)
        return;
    let count = 0;
    try {
        count = rt.e.dimension.getEntities({ type, location: rt.e.location, maxDistance: 32 }).length;
    }
    catch {
        count = 0;
    }
    if (count >= max)
        return;
    const spot = spawnSpot(rt.e.dimension, rt.e.location, flying);
    if (!spot)
        return;
    RR.lastSpawnHelp = t;
    try {
        rt.e.dimension.spawnEntity(type, spot);
        dlog(`${rt.s.name}: a ${type.replace("minecraft:", "")} shows up`);
    }
    catch {
        /* ignore */
    }
}
let fortressTypes;
/** Find a fortress (nether bricks) or give up searching and fight what it finds where it is. */
function fortressStep(rt, farm) {
    const s = rt.s;
    const R = s.run;
    const RR = rt.runner;
    if (!R || !RR)
        return;
    const dim = rt.e.dimension;
    const t = now();
    if (!R.fortress || R.fortress.dim !== dim.id) {
        RR.task = "looking for a fortress";
        if (!RR.scan || RR.scanFor !== "fortress") {
            if (t - RR.lastScan < 60) {
                exploreTick(rt, "fortress");
                return;
            }
            fortressTypes = fortressTypes ?? knownBlockTypes(FORTRESS_BLOCKS);
            const pos = rt.e.location;
            RR.scan = new ScanJob(dim, pos, fortressTypes, 64, 1, 126);
            RR.scanFor = "fortress";
        }
        if (!RR.scan.step(4))
            return;
        const found = RR.scan.results;
        const hit = found[0];
        RR.scan = undefined;
        RR.lastScan = t;
        if (hit) {
            // head for the middle of the bricks it can see, not the first corner it spotted
            const near = found.filter((q) => Math.abs(q.x - hit.x) <= 24 && Math.abs(q.z - hit.z) <= 24);
            const cx = Math.round(near.reduce((a, q) => a + q.x, 0) / near.length);
            const cz = Math.round(near.reduce((a, q) => a + q.z, 0) / near.length);
            const top = near.reduce((a, q) => Math.max(a, q.y), hit.y);
            R.fortress = { x: cx, y: Math.min(top + 1, hit.y + 8), z: cz, dim: dim.id };
            RR.atFortress = false;
            dlog(`${s.name} spotted a fortress`);
        }
        else if (RR.exploreLegs >= CFG.EXPLORE_LEGS) {
            R.fortress = { ...rt.e.location, dim: dim.id }; // (settles for what it can find here)
        }
        else {
            exploreTick(rt, "fortress");
        }
        return;
    }
    const F = R.fortress;
    // (hysteresis: chasing a blaze a few blocks past the edge doesn't send it walking back)
    const dF = distH(rt.e.location, F);
    if (dF <= 12)
        RR.atFortress = true;
    else if (dF > 36)
        RR.atFortress = false;
    if (!RR.atFortress) {
        RR.task = "heading to the fortress";
        const st = travelTo(rt, F, "fortress", { r: 10, dy: 12 });
        if (st === "arrived")
            RR.atFortress = true;
        else if (st === "failed") {
            R.fortress = { ...rt.e.location, dim: dim.id };
            RR.atFortress = true;
        }
        return;
    }
    grant(s, "fortress");
    if (peaceful()) {
        // no blazes or wither skeletons on Peaceful: it turns the fortress upside down for what it needs
        RR.task = farm === "blaze" ? `blaze rods ${inv(s, ROD)} (Peaceful: no blazes)` : `wither skulls ${inv(s, SKULL)}/3 (Peaceful)`;
        harvest(rt, farm === "blaze" ? ROD : SKULL, 1, "random.pop", 160);
        return;
    }
    const type = farm === "blaze" ? "minecraft:blaze" : "minecraft:wither_skeleton";
    const flying = farm === "blaze";
    RR.task = farm === "blaze" ? `blaze rods ${inv(s, ROD)}` : `wither skulls ${inv(s, SKULL)}/3`;
    const mob = nearest(rt, type, 32);
    if (!mob) {
        supply(rt, type, flying, 2, 120);
        holdStill(rt);
        // nothing turns up where it's standing (up on a pillar, in a hole...): back to the fortress itself
        RR.noMobSince = RR.noMobSince ?? t;
        if (t - RR.noMobSince > 400) {
            RR.noMobSince = undefined;
            RR.atFortress = false;
            RR.fight = undefined;
            travelTo(rt, F, "fortress", { r: 4, dy: 6 });
        }
        return;
    }
    RR.noMobSince = undefined;
    supply(rt, type, flying, 2, 300);
    fightMob(rt, mob, { flying, crit: !flying, pillarMax: 3 });
}
/** Ender pearls: barter gold with piglins if there are any around, otherwise hunt endermen. */
function pearlStep(rt) {
    const s = rt.s;
    const RR = rt.runner;
    if (!RR)
        return;
    const t = now();
    RR.task = `ender pearls ${inv(s, PEARL)}/${CFG.PEARLS}`;
    if (peaceful()) {
        // no piglins or endermen on Peaceful
        RR.task += " (Peaceful)";
        harvest(rt, PEARL, 1, "random.pop", 160);
        return;
    }
    const gold = inv(s, "minecraft:gold_ingot");
    const piglin = gold > 0 ? nearest(rt, "minecraft:piglin", 24) : undefined;
    if (gold > 0 && !piglin) {
        // gold in the bag: bartering is the speedrunner way (piglins are all over the wastes)
        supply(rt, "minecraft:piglin", false, 1, 100);
    }
    if (piglin && gold > 0) {
        const d = dist(rt.e.location, piglin.location);
        if (d > 5) {
            travelTo(rt, piglin.location, `piglin:${piglin.id}`, { r: 4, dy: 3 });
            return;
        }
        holdStill(rt);
        face(rt.e, piglin.location);
        rt.hand = "minecraft:gold_ingot";
        if (t % 40 !== 0)
            return;
        // toss a gold ingot at it; piglins barter anything gold thrown their way
        if (!invTake(s, "minecraft:gold_ingot", 1))
            return;
        swing(rt);
        throwGold(rt, piglin);
        grant(s, "oh_shiny");
        return;
    }
    const ender = nearest(rt, "minecraft:enderman", 32);
    if (!ender) {
        supply(rt, "minecraft:enderman", false, 2, 160);
        holdStill(rt);
        return;
    }
    supply(rt, "minecraft:enderman", false, 2, 400);
    fightMob(rt, ender, { crit: true });
}
/** Toss a gold ingot to a piglin; a few seconds later it hands something back (bartering). */
function throwGold(rt, piglin) {
    const e = rt.e;
    const dim = e.dimension;
    const eye = e.getHeadLocation();
    try {
        const it = dim.spawnItem(new ItemStack("minecraft:gold_ingot", 1), { x: eye.x, y: eye.y - 0.3, z: eye.z });
        it.addTag(THROWN_TAG);
        const dx = piglin.location.x - eye.x;
        const dz = piglin.location.z - eye.z;
        const len = Math.hypot(dx, dz) || 1;
        it.applyImpulse({ x: (dx / len) * 0.3, y: 0.2, z: (dz / len) * 0.3 });
        system.runTimeout(() => {
            try {
                if (alive(it))
                    it.remove(); // the piglin took it
            }
            catch {
                /* ignore */
            }
        }, 14);
    }
    catch {
        /* ignore */
    }
    system.runTimeout(() => {
        if (!alive(piglin))
            return;
        const r = Math.random();
        const [id, n] = r < 0.25 ? [PEARL, 2 + Math.floor(Math.random() * 3)]
            : r < 0.35 ? ["minecraft:obsidian", 1]
                : r < 0.5 ? ["minecraft:string", 3 + Math.floor(Math.random() * 5)]
                    : r < 0.6 ? ["minecraft:quartz", 5 + Math.floor(Math.random() * 8)]
                        : r < 0.75 ? ["minecraft:gravel", 8 + Math.floor(Math.random() * 9)]
                            : ["minecraft:soul_sand", 2 + Math.floor(Math.random() * 7)];
        try {
            const l = piglin.location;
            dim.spawnItem(new ItemStack(id, n), { x: l.x, y: l.y + 0.8, z: l.z });
            sound(dim, "mob.piglin.admiring_item", l, 1, 1);
        }
        catch {
            /* ignore */
        }
    }, 120);
}
/** Pick something up off the ground / the ceiling after a moment (there's always some around). */
function harvest(rt, id, n, snd, every = 60) {
    const RR = rt.runner;
    if (!RR)
        return;
    const t = now();
    holdStill(rt);
    RR.harvestAt = RR.harvestAt ?? t;
    if (t - RR.harvestAt < every)
        return;
    RR.harvestAt = undefined;
    swing(rt);
    rt.s.inv[id] = (rt.s.inv[id] ?? 0) + n;
    sound(rt.e.dimension, snd, rt.e.location, 0.8, 1);
    dlog(`${rt.s.name} got ${n} ${id.replace("minecraft:", "")}`);
}
/** Nether tasks for the current goal. Returns true when it's standing in the portal home. */
export function netherTask(rt) {
    setAI(rt, "scripted");
    setBlocking(rt, false);
    const s = rt.s;
    const R = s.run;
    const RR = rt.runner;
    if (!R || !RR)
        return false;
    const t = now();
    if (RR.netherSince === 0) {
        RR.netherSince = t;
        fireResistance(rt); // (every speedrunner has fire res from bartering)
        grant(s, "deeper");
        resetExplore(rt);
    }
    const need = netherNeeds(s);
    if (need.rods > 0) {
        fortressStep(rt, "blaze");
        return false;
    }
    if (need.skulls > 0) {
        fortressStep(rt, "wither_skeleton");
        return false;
    }
    if (need.pearls > 0) {
        pearlStep(rt);
        return false;
    }
    if (need.soul > 0) {
        RR.task = `soul sand ${inv(s, SOUL_SAND)}/4`;
        gatherTick(rt, "soul_sand", need.soul, undefined);
        return false;
    }
    if (need.wart > 0) {
        // fortresses have nether wart growing by the stairs
        if (!RR.atFortress) {
            fortressStep(rt, "blaze");
            return false;
        }
        RR.task = "picking nether wart";
        harvest(rt, WART, 3, "block.nether_wart.break");
        return false;
    }
    if (need.glow > 0) {
        RR.task = "breaking glowstone";
        harvest(rt, GLOW, 3, "random.glass");
        return false;
    }
    // all done here: back through the portal
    const dim = rt.e.dimension;
    const P = R.portalN;
    if (!P || !portalIntact(dim, P))
        return false; // (caller builds a new one)
    RR.task = "heading back to the portal";
    return enterPortal(rt, P, P.axis);
}
