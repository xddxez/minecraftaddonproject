import { isProtected } from "./doors.js";
import { EntityDamageCause, system } from "@minecraft/server";
import { breakBlock, holdStill, swing } from "./actions.js";
import { AIR, PASS, classify, standable } from "./blocks.js";
import { setBlastproof } from "./crystal.js";
import { dealDamage } from "./fight.js";
import { fightMob } from "./mobfight.js";
import { plankIds } from "./planner.js";
import { ScanJob } from "./scan.js";
import { inv, invAdd, invSum, invTake, logIds } from "./session.js";
import { exploreTick, travelTo } from "./travel.js";
import { alive, blockIdAt, center, dist, dlog, face, feetCell, now, sound } from "./util.js";
import { stationNear, workTick } from "./work.js";
/**
 * Beds, the speedrunner's dragon killer: in the End a bed blows up when you try to sleep in it.
 * It takes the beds out of a village (break them), or kills sheep for wool and crafts its own
 * (3 wool + 3 planks). Then, when the dragon comes down onto the portal, it puts a bed right next
 * to its head and "sleeps".
 */
export const BED = "minecraft:bed";
const WOOL = "minecraft:white_wool";
const WANT = 4;
/** How long it spends looking for beds / sheep before it just goes without. */
const SEARCH_TICKS = 3600;
export function wantsBeds(s) {
    const R = s.run;
    return !!R && R.goal === "dragon" && !R.skipBeds && inv(s, BED) < WANT && !(R.won ?? []).includes("dragon");
}
function woolCount(s) {
    return invSum(s, Object.keys(s.inv).filter((k) => k.endsWith("_wool")));
}
function takeWool(s, n) {
    for (const id of Object.keys(s.inv).filter((k) => k.endsWith("_wool"))) {
        while (n > 0 && invTake(s, id, 1))
            n--;
    }
}
/** One step of getting beds. Returns true while it's busy with that. */
export function bedTask(rt) {
    const s = rt.s;
    const R = s.run;
    const RR = rt.runner;
    if (!R || !RR || !wantsBeds(s))
        return false;
    const t = now();
    R.bedSince = R.bedSince ?? t;
    // enough wool for one: craft it (at a table, like a player)
    if (woolCount(s) >= 3) {
        RR.task = "crafting a bed";
        const planks = plankIds(s);
        if (invSum(s, planks) < 3) {
            if (logIds(s).length === 0 && invSum(s, planks) === 0) {
                RR.bedLogs = true;
                workTick(rt, { t: "gather", res: "log", count: 1 }, undefined);
                return true;
            }
            workTick(rt, { t: "craft_planks", logs: 1 }, undefined);
            return true;
        }
        if (!stationNear(rt, "table")) {
            workTick(rt, inv(s, "minecraft:crafting_table") > 0 ? { t: "place_table" } : { t: "craft_table" }, undefined);
            return true;
        }
        const plank = planks.find((p) => inv(s, p) >= 3) ?? planks[0];
        if (inv(s, plank) < 3) {
            // (mixed planks: fine, a bed takes any)
            let need = 3;
            for (const p of planks) {
                const k = Math.min(need, inv(s, p));
                invTake(s, p, k);
                need -= k;
            }
            invAdd(s, plank, 3);
        }
        takeWool(s, 3);
        invAdd(s, WOOL, 3);
        workTick(rt, { t: "craft_item", out: BED, outCount: 1, uses: { [WOOL]: 3, [plank]: 3 }, table: true, label: "crafting a bed" }, undefined);
        return true;
    }
    if (t - R.bedSince > SEARCH_TICKS) {
        R.skipBeds = true; // (good enough: crystals and a sword it is)
        dlog(`${s.name} gives up on beds`);
        return false;
    }
    // a bed nearby (a village): take it
    const B = RR.bedTarget;
    if (B) {
        if (blockIdAt(rt.e.dimension, B) !== BED || t - (RR.bedTargetAt ?? t) > 600) {
            RR.bedTarget = undefined;
            return true;
        }
        RR.task = `taking beds from a village (${inv(s, BED)}/${WANT})`;
        if (dist(rt.e.getHeadLocation(), center(B)) <= 4.2) {
            holdStill(rt);
            face(rt.e, center(B));
            RR.bedHits = (RR.bedHits ?? 0) + 1;
            if (RR.bedHits % 4 === 1)
                swing(rt);
            if (RR.bedHits < 8)
                return true;
            RR.bedHits = 0;
            takeBed(rt, B);
            RR.bedTarget = undefined;
            return true;
        }
        if (travelTo(rt, center(B), `bed:${B.x},${B.y},${B.z}`, { r: 2.5, dy: 3 }) === "failed")
            RR.bedTarget = undefined;
        return true;
    }
    // villages and sheep are up on the surface: get out of the mine first
    const surf = surfaceAt(rt);
    // (once it starts heading up it keeps going until it's out: no flip-flopping at the edge)
    const below = surf !== undefined ? surf - rt.e.location.y : 0;
    if (below > 6 && t - R.bedSince < SEARCH_TICKS - 600 && !RR.surfacing)
        RR.surfacing = { since: t };
    if (RR.surfacing && (below <= 1.5 || t - RR.surfacing.since > 900))
        RR.surfacing = undefined;
    if (RR.surfacing) {
        RR.task = "heading up to look for beds";
        if (travelTo(rt, { x: rt.e.location.x, y: surf, z: rt.e.location.z }, "bed-surface", { r: 4, dy: 1 }) !== "failed")
            return true;
        RR.surfacing = undefined;
    }
    // sheep: wool
    const sheep = nearestSheep(rt);
    if (sheep) {
        RR.task = `hunting sheep for beds (wool ${woolCount(s)}/3)`;
        fightMob(rt, sheep, { crit: false, lostAfter: 300 });
        return true;
    }
    if (!RR.bedScan) {
        if (t - (RR.lastBedScan ?? -9999) < 100) {
            RR.task = "looking for a village or sheep (beds)";
            exploreTick(rt, "beds");
            return true;
        }
        RR.lastBedScan = t;
        const l = rt.e.location;
        const y = Math.floor(l.y);
        const dim = rt.e.dimension;
        RR.bedScan = new ScanJob(dim, l, [BED], 48, Math.max(dim.heightRange.min, y - 12), Math.min(dim.heightRange.max, y + 12), (q) => !isProtected(dim.id, q.x, q.y, q.z));
    }
    RR.task = "looking for a village or sheep (beds)";
    if (!RR.bedScan.step(2)) {
        holdStill(rt);
        return true;
    }
    const hit = RR.bedScan.results[0];
    RR.bedScan = undefined;
    if (hit) {
        RR.bedTarget = hit;
        RR.bedTargetAt = t;
    }
    else
        exploreTick(rt, "beds");
    return true;
}
export function surfaceAt(rt) {
    try {
        const l = rt.e.location;
        const top = rt.e.dimension.getTopmostBlock({ x: Math.floor(l.x), z: Math.floor(l.z) });
        return top ? top.y + 1 : undefined;
    }
    catch {
        return undefined;
    }
}
function nearestSheep(rt) {
    try {
        let best;
        let bd = 48;
        for (const m of rt.e.dimension.getEntities({ type: "minecraft:sheep", location: rt.e.location, maxDistance: 48 })) {
            const d = dist(m.location, rt.e.location);
            if (d < bd) {
                bd = d;
                best = m;
            }
        }
        return best;
    }
    catch {
        return undefined;
    }
}
/** Break a bed (both halves go) and keep it. */
function takeBed(rt, B) {
    const dim = rt.e.dimension;
    // the other half first (quietly), then the one it's looking at
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const o = { x: B.x + dx, y: B.y, z: B.z + dz };
        if (blockIdAt(dim, o) === BED) {
            try {
                dim.getBlock(o)?.setType("minecraft:air");
            }
            catch {
                /* ignore */
            }
            break;
        }
    }
    breakBlock(rt, B, BED);
    // (the bed item it just knocked loose goes straight into its bag)
    system.runTimeout(() => {
        try {
            for (const it of dim.getEntities({ type: "minecraft:item", location: center(B), maxDistance: 2 })) {
                if (it.getComponent("minecraft:item")?.itemStack.typeId === BED)
                    it.remove();
            }
        }
        catch {
            /* ignore */
        }
    }, 2);
    invAdd(rt.s, BED, 1);
    sound(dim, "random.pop", center(B), 0.6, 1.2);
    dlog(`${rt.s.name} took a bed (${inv(rt.s, BED)})`);
}
/** A sheep it killed: one wool. */
export function onSheepKilled(rt) {
    if (wantsBeds(rt.s))
        invAdd(rt.s, WOOL, 1);
}
// ---------------------------------------------------------------- in the End
/**
 * The dragon is down on the portal and it's right next to it: bed goes down by the head, it
 * "sleeps", boom. Returns true when it used a bed this tick.
 */
export function bedBlast(rt, dragon, fountainAt) {
    const s = rt.s;
    const t = now();
    if (inv(s, BED) < 1 || t - (rt.lastBed ?? -9999) < 30)
        return false;
    let dl;
    try {
        dl = dragon.location;
    }
    catch {
        return false;
    }
    // perched: low, over the fountain
    if (Math.hypot(dl.x - fountainAt.x, dl.z - fountainAt.z) > 7 || dl.y > fountainAt.y + 7)
        return false;
    const e = rt.e;
    if (dist(e.location, dl) > 6.5) {
        // run in to the edge of the portal, right under its head
        const dx0 = e.location.x - fountainAt.x;
        const dz0 = e.location.z - fountainAt.z;
        const len = Math.hypot(dx0, dz0) || 1;
        const to = { x: fountainAt.x + (dx0 / len) * 3.5, y: e.location.y, z: fountainAt.z + (dz0 / len) * 3.5 };
        if (rt.runner)
            rt.runner.task = "running in with a bed";
        return travelTo(rt, to, "bed-approach", { r: 1.2, dy: 5 }) !== "failed";
    }
    const dim = e.dimension;
    const f = feetCell(e.location);
    // a free spot between it and the dragon, on the ground, not where it's standing
    const dx = Math.sign(Math.round(dl.x - e.location.x));
    const dz = Math.sign(Math.round(dl.z - e.location.z));
    let spot;
    for (const [ox, oz] of [[dx, dz], [dx, 0], [0, dz], [dx * 2, dz * 2]]) {
        if (ox === 0 && oz === 0)
            continue;
        const c = { x: f.x + ox, y: f.y, z: f.z + oz };
        if (classify(blockIdAt(dim, c)) !== AIR && classify(blockIdAt(dim, c)) !== PASS)
            continue;
        if (!standable(classify(blockIdAt(dim, { x: c.x, y: c.y - 1, z: c.z }))))
            continue;
        spot = c;
        break;
    }
    if (!spot)
        return false;
    rt.lastBed = t;
    invTake(s, BED, 1);
    holdStill(rt);
    face(e, center(spot));
    rt.handHold = { item: BED, until: t + 10 };
    swing(rt);
    try {
        dim.getBlock(spot)?.setType(BED);
    }
    catch {
        /* ignore */
    }
    setBlastproof(rt, 30);
    const at = center(spot);
    system.runTimeout(() => {
        try {
            dim.getBlock(spot)?.setType("minecraft:air");
            dim.createExplosion(at, 5, { causesFire: true, breaksBlocks: false });
        }
        catch {
            /* ignore */
        }
        // a bed right by its head takes a big chunk out of it (the blast counts as ours)
        if (alive(dragon) && dist(dragon.location, at) < 9)
            dealDamage(rt, dragon, 24, EntityDamageCause.blockExplosion);
        dlog(`${s.name} bed-blasted the dragon`);
    }, 6);
    return true;
}
