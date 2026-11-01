import { checkHouse, outfitTask, requestTask, towerTask, unstuckTick } from "./player2.js";
import { surfaceAt } from "./beds.js";
import { protectHouse } from "./doors.js";
import { say } from "./sessions.js";
import { world } from "@minecraft/server";
import { holdStill } from "./actions.js";
import { grant } from "./adv.js";
import { blueprint, buildTick, craftParts, ensureStation, findSite, HOUSE_ITEMS, houseNeeds, storeItems, takeBack, woolCount } from "./house.js";
import { lootTask } from "./loot.js";
import { fightMob } from "./mobfight.js";
import { myWolf, petTick, tameTask } from "./pets.js";
import { runnerPlan } from "./runplan.js";
import { ScanJob } from "./scan.js";
import { inv, stoneCount } from "./session.js";
import { mateOf, stayWithMate } from "./team.js";
import { clanEnemy, clanHome, clanIdle, clanTalk, clanTask } from "./clans.js";
import { friendIdle, friendTask } from "./friend.js";
import { CFG } from "./config.js";
import { engageRunner } from "./sessions.js";
import { travelTo } from "./travel.js";
import { COOKS_INTO } from "./vitals.js";
import { alive, blockIdAt, center, dist, distH, dlog, face, now } from "./util.js";
import { gatherTick, stationNear, workStep, workTick } from "./work.js";
/**
 * The "Player": a bot that just plays Minecraft, forever.
 *   gear up (wood → stone → iron) → build a house (classic villager style) → diamonds and full
 *   diamond gear → tame a wolf → raid a pillager outpost → and then keep going on long trips
 *   (looting whatever it finds, mining more diamonds), coming home to store its loot and to
 *   shelter at night.
 * Two Players team up: they stay within 30 blocks of each other, share a house, split their stuff
 * every 5 minutes and look out for each other.
 */
const I = HOUSE_ITEMS;
const NIGHT = [13000, 23000];
function isNight() {
    try {
        const t = world.getTimeOfDay();
        return t >= NIGHT[0] && t < NIGHT[1];
    }
    catch {
        return false;
    }
}
/** The house it lives in: its clan's keep, its own, or its partner's. */
export function homeOf(s) {
    const ch = clanHome(s);
    if (ch)
        return ch;
    if (s.home)
        return s.home;
    const m = mateOf(s);
    return m?.home?.built ? m.home : undefined;
}
function task(rt, label) {
    if (rt.runner)
        rt.runner.task = label;
    if (rt.s.life)
        rt.s.life.phase = label;
}
/** One tick of living. `foe` = someone it's fighting (handled by the brain before this). */
export function lifeTask(rt, foe, recover) {
    const s = rt.s;
    const L = (s.life = s.life ?? { phase: "start" });
    const t = now();
    petTick(rt);
    if (s.home)
        protectHouse(s.id, s.home);
    if (rt.runner && /^building its house/.test(rt.runner.task ?? "") && s.home?.built)
        rt.runner.task = "playing";
    unstuckTick(rt);
    // clan war: enemy clan members near its base / on a raid / right next to it
    if (t % 20 === 0 && !rt.runner?.engage) {
        const enemy = clanEnemy(rt);
        if (enemy)
            engageRunner(rt, enemy);
    }
    // a clan chief is talking to it (asking it to join)
    if (clanTalk(rt))
        return;
    // a player's Friend: its player comes first (close by, protected, handed the diamonds and iron)
    if (friendTask(rt))
        return;
    if (recover(rt))
        return;
    // animals within 15 blocks: food
    if (huntAnimals(rt))
        return;
    // raw meat and some coal: cook it (cooked food fills twice as much)
    if (cookTask(rt))
        return;
    // its job in the clan (chief, guard, builder, miner, assassin)
    if (clanTask(rt))
        return;
    // teamed up: never more than 30 blocks from its partner
    if (stayWithMate(rt))
        return;
    const H = homeOf(s);
    if (s.home)
        checkHouse(rt, s.home);
    // a real player asked for something (diamonds / iron gear)
    if (requestTask(rt))
        return;
    // back from the dead: its stuff in the chest at home comes back out
    if (H?.built && L.needRestock) {
        if (goHome(rt, H, "going home for its stuff")) {
            takeBack(rt, H);
            L.needRestock = false;
        }
        return;
    }
    // chests close by (villages, shipwrecks, outposts): smash and loot
    if (lootTask(rt, L.trip ? 32 : 20))
        return;
    // night: home to the house (if it has one close enough)
    if (H?.built && isNight() && H.dim === rt.e.dimension.id && distH(rt.e.location, H) < 250) {
        if (goHome(rt, H, "heading home for the night")) {
            task(rt, "at home for the night");
            if (t - (L.lastStore ?? -9999) > 1200) {
                L.lastStore = t;
                storeItems(rt, H);
            }
            holdStill(rt);
        }
        return;
    }
    const g = s.gear;
    const ironReady = g.pickaxe >= 3 && g.sword >= 3;
    // 1) the house: once it has iron tools (a Player whose partner has one moves in with them)
    if (ironReady && !H?.built && !(s.teamRole === "help" && mateOf(s)) && s.clan === undefined) {
        houseTask(rt);
        return;
    }
    // iron armor and tools for everyone (bots and real players) once it has its own
    if (s.clan !== undefined && ironReady && Math.min(g.helmet, g.chest, g.legs, g.feet) >= 3 && outfitTask(rt))
        return;
    // a 50-block skyscraper next to its house
    if (H?.built && L.raided && s.clan === undefined && !s.friendOf && towerTask(rt, s.home))
        return;
    // a wolf, whenever it has bones and there's one around (bones: from skeletons)
    if (tameTask(rt))
        return;
    // a pillager outpost: it keeps an eye out for one; once it has iron gear, it raids it
    if (!L.raided && s.clan === undefined && !s.friendOf) {
        outpostLook(rt);
        // (full iron armor, an iron sword and a shield at least: pillagers hit hard)
        const raidReady = g.sword >= 3 && g.shield && Math.min(g.helmet, g.chest, g.legs, g.feet) >= 3;
        if (L.outpost && raidReady && outpostTask(rt))
            return;
    }
    // 10 minutes on the surface, then up to 15 underground, and around again
    if (surfaceCycle(rt))
        return;
    // 2) gear (diamonds!)
    task(rt, "gearing up");
    if (workStep(rt, foe, runnerPlan))
        return;
    // 4) store loot when the bag gets heavy
    if (H?.built && bagHeavy(s)) {
        if (goHome(rt, H, "taking its loot home")) {
            storeItems(rt, H);
            L.lastStore = t;
        }
        return;
    }
    // 6) adventures: long trips out and back, mining diamonds in between (clan members stay at their base)
    if (s.clan !== undefined && clanIdle(rt))
        return;
    if (s.friendOf && friendIdle(rt))
        return; // (a Friend doesn't go off exploring: it stays with its player)
    adventureTask(rt, H);
}
// ---------------------------------------------------------------- the surface / underground cycle
function inSurfaceTime(s) {
    let t;
    try {
        t = world.getAbsoluteTime();
    }
    catch {
        t = now();
    }
    let h = 0;
    for (let i = 0; i < s.id.length; i++)
        h = (h * 31 + s.id.charCodeAt(i)) % 100000;
    const loop = CFG.SURFACE_TICKS + CFG.UNDERGROUND_TICKS;
    return (t + h * 97) % loop < CFG.SURFACE_TICKS;
}
/**
 * Surface time (10 minutes of every 25): it comes up out of any mine and does surface things; mining
 * for iron, gold and diamonds waits for the underground part of the cycle. True while it's busy with that.
 */
function surfaceCycle(rt) {
    const s = rt.s;
    if (s.friendOf || s.clanRole === "miner" || !inSurfaceTime(s))
        return false;
    const t = now();
    const surf = surfaceAt(rt);
    if (surf !== undefined && surf > rt.e.location.y + 6) {
        task(rt, "heading up to the surface for a while");
        if (travelTo(rt, { x: rt.e.location.x, y: surf, z: rt.e.location.z }, "surface-cycle", { r: 4, dy: 3 }) !== "failed")
            return true;
    }
    if (t < (rt.surfPlanAt ?? 0))
        return !!rt.surfBusy && surfaceWork(rt);
    rt.surfPlanAt = t + 100;
    const plan = runnerPlan(s, stationNear(rt, "table"), stationNear(rt, "furnace"), t);
    rt.surfBusy = plan.t === "gather" && (plan.res === "iron" || plan.res === "diamond" || plan.res === "gold");
    return rt.surfBusy && surfaceWork(rt);
}
/** Up top, waiting for underground time: wood for later. */
function surfaceWork(rt) {
    task(rt, "surface time: chopping wood");
    workTick(rt, { t: "gather", res: "log", count: 16 }, undefined);
    return true;
}
// ---------------------------------------------------------------- animals (food)
const ANIMALS = ["minecraft:cow", "minecraft:pig", "minecraft:sheep", "minecraft:chicken", "minecraft:rabbit", "minecraft:mooshroom"];
/** An animal within 15 blocks gets hunted (one every half minute or so: food, leather, wool). */
function huntAnimals(rt) {
    const t = now();
    const L = rt.s.life;
    if (rt.prey) {
        const m = world.getEntity(rt.prey.id);
        if (m && alive(m) && t - rt.prey.since < 300) {
            task(rt, `hunting a ${m.typeId.replace("minecraft:", "")}`);
            const r = fightMob(rt, m, { crit: false, lostAfter: 200, crystals: false });
            if (r === "fighting")
                return true;
        }
        rt.prey = undefined;
        L.lastHunt = t;
        return false;
    }
    if (t % 20 !== 0 || t - (L.lastHunt ?? -9999) < 600)
        return false;
    // (knights don't leave their chief's side for a cow; nobody wanders off hunting on a raid)
    if (rt.s.clanRole === "knight" || rt.talk || rt.recruit)
        return false;
    let best;
    let bd = CFG.ANIMAL_RANGE;
    try {
        for (const type of ANIMALS) {
            for (const m of rt.e.dimension.getEntities({ type, location: rt.e.location, maxDistance: CFG.ANIMAL_RANGE })) {
                const d = dist(m.location, rt.e.location);
                if (d < bd) {
                    bd = d;
                    best = m;
                }
            }
        }
    }
    catch {
        return false;
    }
    if (!best)
        return false;
    rt.prey = { id: best.id, since: t };
    return true;
}
function cookTask(rt) {
    const s = rt.s;
    const L = s.life;
    const t = now();
    if (s.clanRole === "knight" || rt.talk || rt.recruit || t < (L.cookAgainAt ?? 0))
        return false;
    const raw = Object.keys(COOKS_INTO).find((id) => inv(s, id) > 0);
    const rawCount = Object.keys(COOKS_INTO).reduce((a, id) => a + inv(s, id), 0);
    if (!raw || (rawCount < 3 && !L.cookSince) || inv(s, "minecraft:coal") < 1) {
        L.cookSince = undefined;
        return false;
    }
    L.cookSince = L.cookSince ?? t;
    if (t - L.cookSince > 1200) {
        L.cookSince = undefined;
        L.cookAgainAt = t + 3600; // (couldn't get a furnace going: eat it raw for now)
        return false;
    }
    task(rt, "cooking food");
    if (!ensureStation(rt, "furnace"))
        return true;
    workTick(rt, { t: "smelt", count: inv(s, raw), input: raw, output: COOKS_INTO[raw], fuel: 1 }, undefined);
    return true;
}
function bagHeavy(s) {
    const n = Object.values(s.inv).reduce((a, b) => a + b, 0);
    return n > 400;
}
/** Walk home (to the middle of the house). True once it's there. */
function goHome(rt, H, label) {
    const mid = { x: H.x + 3.5, y: H.y + 1, z: H.z + 3.5 };
    if (H.dim !== rt.e.dimension.id)
        return false;
    if (dist(rt.e.location, mid) <= 2.5)
        return true;
    task(rt, label);
    if (travelTo(rt, mid, "home", { r: 2, dy: 2 }) === "failed")
        return true; // (can't get in: do it from here)
    return false;
}
// ---------------------------------------------------------------- the house
function houseTask(rt) {
    const s = rt.s;
    const L = s.life;
    if (!s.home) {
        const site = findSite(rt);
        if (!site) {
            task(rt, "looking for a spot for a house");
            travelTo(rt, { x: rt.e.location.x + 16, y: rt.e.location.y, z: rt.e.location.z }, "house-site", { r: 4, dy: 6 });
            return;
        }
        s.home = { ...site, i: 0, built: false, cleared: false };
        dlog(`${s.name} picked a spot for its house at ${site.x},${site.y},${site.z}`);
    }
    const H = s.home;
    // raw materials first
    // (what's still to go up: the blocks already placed are done)
    const need = houseNeeds(H.i);
    const left = (id) => Math.max(0, (need[id] ?? 0) - inv(s, id));
    const logsHave = Object.keys(s.inv).filter((k) => k.endsWith("_log") || k.endsWith("_stem")).reduce((a, k) => a + inv(s, k), 0);
    const planksHave = Object.keys(s.inv).filter((k) => k.endsWith("_planks")).reduce((a, k) => a + inv(s, k), 0);
    const planksNeeded = (need[I.planks] ?? 0) + Math.ceil(left(I.stairs) / 4) * 6 + (left(I.door) > 0 ? 2 : 0) + (left(I.chest) > 0 ? 8 : 0) +
        (left(I.table) > 0 ? 4 : 0) + (left(I.bed) > 0 ? 3 : 0);
    const logsNeeded = (need[I.log] ?? 0) + Math.ceil(Math.max(0, planksNeeded - planksHave) / 4);
    if (logsHave < logsNeeded) {
        task(rt, `chopping wood for its house (${logsHave}/${logsNeeded})`);
        workTick(rt, { t: "gather", res: "log", count: logsNeeded - logsHave }, undefined);
        return;
    }
    const cobbleNeeded = left(I.cobble) + (left(I.furnace) > 0 ? 8 : 0);
    if (stoneCount(s) < cobbleNeeded) {
        task(rt, "getting cobblestone for its house");
        workTick(rt, { t: "gather", res: "stone", count: cobbleNeeded - stoneCount(s) }, undefined);
        return;
    }
    // glass: sand in a furnace
    if (left(I.glass) > 0) {
        const sand = inv(s, "minecraft:sand");
        if (sand < left(I.glass)) {
            task(rt, "digging sand for windows");
            gatherTick(rt, "sand", left(I.glass) - sand, undefined);
            return;
        }
        else if (inv(s, "minecraft:coal") < 1) {
            task(rt, "getting coal");
            workTick(rt, { t: "gather", res: "coal", count: 2 }, undefined);
            return;
        }
        else {
            task(rt, "making glass for the windows");
            if (!ensureStation(rt, "furnace"))
                return;
            workTick(rt, { t: "smelt", count: left(I.glass), input: "minecraft:sand", output: I.glass, fuel: 1 }, undefined);
            return;
        }
    }
    // wool for the bed (sheep) — not forever
    if (inv(s, I.bed) < 1 && woolCount(s) < 3 && !L.noBed) {
        L.bedSince = L.bedSince ?? now();
        const sheep = nearest(rt, "minecraft:sheep", 48);
        if (sheep && now() - L.bedSince < 6000) {
            task(rt, `getting wool for a bed (${woolCount(s)}/3)`);
            fightMob(rt, sheep, { crit: false, lostAfter: 300 });
            return;
        }
        if (now() - L.bedSince > 3000)
            L.noBed = true; // (no sheep around: the bed comes later)
    }
    if (craftParts(rt, H.i)) {
        task(rt, "crafting the parts for its house");
        return;
    }
    const st = buildTick(rt, H);
    if (st === "missing") {
        // something ran out: the bed / glass are optional, the rest it goes and gets
        const b = currentBlock(H);
        if (b && (b.item === I.bed || b.item === I.torch || b.item === I.glass)) {
            H.i++;
            return;
        }
        if (b && (b.item === I.table || b.item === I.furnace || b.item === I.chest || b.item === I.door))
            return; // (craftParts makes those next tick)
        dlog(`${s.name} ran out of ${b?.item} building its house`);
        H.shortOf = b?.item;
        if (b?.item === I.cobble) {
            workTick(rt, { t: "gather", res: "stone", count: 16 }, undefined);
            return;
        }
        workTick(rt, { t: "gather", res: "log", count: 4 }, undefined);
        return;
    }
    if (st === "done") {
        H.built = true;
        s.run.spawn = { x: H.x + 3.5, y: H.y + 1, z: H.z + 3.5, dim: H.dim };
        grant(s, "home");
        dlog(`${s.name} finished its house`);
    }
}
function currentBlock(H) {
    return blueprint()[H.i];
}
function nearest(rt, type, r) {
    try {
        let best;
        let bd = r;
        for (const m of rt.e.dimension.getEntities({ type, location: rt.e.location, maxDistance: r })) {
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
// ---------------------------------------------------------------- pillager outposts
/**
 * Outposts are dark oak and birch towers with a chest at the top. It scans for birch planks next to
 * dark oak logs while travelling; once it finds one: pillagers (an outpost always has a few
 * around), fight them all, loot the chest.
 */
function outpostTask(rt) {
    const s = rt.s;
    const L = s.life;
    const t = now();
    if (L.outpost) {
        const O = L.outpost;
        // the ground next to the tower
        if (!O.at) {
            try {
                const top = rt.e.dimension.getTopmostBlock({ x: O.x + 6, z: O.z + 2 });
                O.at = { x: O.x + 6.5, y: (top?.y ?? O.y) + 1, z: O.z + 2.5 };
            }
            catch {
                O.at = { x: O.x + 6.5, y: O.y, z: O.z + 2.5 };
            }
        }
        // (gets there first: up out of the mine and over to the tower; then it's the fight until it's
        // well away again)
        const dO = dist(rt.e.location, O.at);
        if (dO <= 6 && Math.abs(rt.e.location.y - O.at.y) <= 3)
            O.there = true;
        else if (dO > 28)
            O.there = false;
        if (!O.there) {
            task(rt, "raiding a pillager outpost");
            const st = travelTo(rt, O.at, "outpost", { r: 3, dy: 2 });
            if (st === "arrived")
                O.there = true;
            else if (st === "failed")
                L.outpost = undefined;
            return true;
        }
        if (!O.spawned) {
            O.spawned = true;
            // (the game keeps pillagers around an outpost: tops them up if there are hardly any)
            const already = nearest(rt, "minecraft:pillager", 40) ? 2 : 0;
            for (let i = already; i < 4; i++) {
                try {
                    const x = O.x + 6 + (i % 2) * 2;
                    const z = O.z + 6 - i * 2;
                    const top = rt.e.dimension.getTopmostBlock({ x, z });
                    rt.e.dimension.spawnEntity("minecraft:pillager", { x: x + 0.5, y: (top?.y ?? O.y) + 1, z: z + 0.5 });
                }
                catch {
                    /* ignore */
                }
            }
            O.since = t;
        }
        const left = t - O.since < 3600 ? nearest(rt, "minecraft:pillager", 40) : undefined; // (gives up on ones it can't reach)
        if (left || t - O.since < 40) {
            if (!left) {
                holdStill(rt);
                return true;
            }
            task(rt, "fighting pillagers at the outpost");
            fightMob(rt, left, { crit: true, lostAfter: 400 });
            return true;
        }
        // cleared: grab the loot (the chest search runs next tick), done
        L.raided = true;
        L.outpost = undefined;
        grant(s, "outpost");
        dlog(`${s.name} raided an outpost`);
        return false;
    }
    return false;
}
/** Keeps an eye out for an outpost (a slow background scan around it, wherever it goes). */
function outpostLook(rt) {
    const s = rt.s;
    const L = s.life;
    const t = now();
    if (L.outpost)
        return;
    if (!L.outpostScan) {
        if (t - (L.lastOutpostScan ?? -9999) < 200)
            return;
        L.lastOutpostScan = t;
        const l = rt.e.location;
        const dim = rt.e.dimension;
        const y = Math.floor(l.y);
        L.outpostScan = new ScanJob(dim, l, ["minecraft:birch_planks"], 64, Math.max(dim.heightRange.min, y - 16), Math.min(dim.heightRange.max, y + 32), (q) => {
            for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
                if (blockIdAt(dim, { x: q.x + dx, y: q.y, z: q.z + dz }) === "minecraft:dark_oak_log")
                    return true;
            }
            return false;
        });
    }
    if (!L.outpostScan.step(2))
        return;
    const hit = L.outpostScan.results[0];
    L.outpostScan = undefined;
    if (hit) {
        L.outpost = { x: hit.x, y: hit.y, z: hit.z };
        dlog(`${s.name} spotted a pillager outpost`);
        say(`<${s.name}> there's a pillager outpost over there`);
    }
}
// ---------------------------------------------------------------- adventures
function adventureTask(rt, H) {
    const s = rt.s;
    const L = s.life;
    const t = now();
    const g = s.gear;
    // between trips: a few more diamonds for the chest
    if (!L.trip && g.pickaxe >= 3 && inv(s, "minecraft:diamond") < 3 && (L.diamondRuns ?? 0) < 3 && t - (L.lastDiamondRun ?? -9999) > 12000) {
        task(rt, "mining for diamonds");
        const before = inv(s, "minecraft:diamond");
        gatherTick(rt, "diamond", 3 - before, undefined);
        if (inv(s, "minecraft:diamond") >= 3) {
            L.diamondRuns = (L.diamondRuns ?? 0) + 1;
            L.lastDiamondRun = t;
        }
        return;
    }
    if (!L.trip) {
        const a = Math.random() * Math.PI * 2;
        const far = 200 + Math.random() * 200;
        const from = H ?? rt.e.location;
        L.trip = { x: from.x + Math.cos(a) * far, z: from.z + Math.sin(a) * far, since: t, back: false };
        try {
            world.sendMessage(`<${s.name}> going exploring`);
        }
        catch {
            /* ignore */
        }
    }
    const T = L.trip;
    const tooLong = t - T.since > 9600;
    // (trips are over land: out of the mine first)
    const surf = surfaceAt(rt);
    if (surf !== undefined && surf > rt.e.location.y + 6 && t - T.since < 3000) {
        task(rt, "heading up to the surface");
        if (travelTo(rt, { x: rt.e.location.x, y: surf, z: rt.e.location.z }, "trip-surface", { r: 4, dy: 3 }) !== "failed")
            return;
    }
    if (!T.back) {
        task(rt, `travelling (${Math.round(distH(rt.e.location, T))} blocks to go)`);
        const st = travelTo(rt, { x: T.x, y: rt.e.location.y, z: T.z }, "trip", { r: 8, dy: 64 });
        if (st === "arrived" || st === "failed" || tooLong) {
            T.back = true;
            T.since = t;
        }
        return;
    }
    if (!H) {
        L.trip = undefined; // (no home: it just picks somewhere new)
        return;
    }
    if (goHome(rt, H, "heading home")) {
        storeItems(rt, H);
        L.trip = undefined;
        L.lastStore = t;
    }
    else if (t - T.since > 12000)
        L.trip = undefined;
}
/** A Player died: next time home, it takes its things back out of the chest. */
export function onPlayerDied(s) {
    if (s.life)
        s.life.needRestock = true;
}
export { myWolf };
