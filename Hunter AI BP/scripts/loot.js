import { isProtected } from "./doors.js";
import { ItemStack } from "@minecraft/server";
import { breakBlock, holdStill, swing } from "./actions.js";
import { CHEST_BLOCKS, knownBlockTypes } from "./blocks.js";
import { goalMine, goalNear } from "./pathfind.js";
import { itemValue, takeItem } from "./pickup.js";
import { ScanJob } from "./scan.js";
import { collect, invAdd } from "./session.js";
import { absorbGear, toolItem } from "./items.js";
import { isBuildingItem } from "./blocks.js";
import { CFG } from "./config.js";
import { blockIdAt, center, ckey, dist, dlog, face, now, sound } from "./util.js";
import { checkOwned } from "./adv.js";
import { isPlayerChest } from "./chests.js";
/**
 * Looting chests (villages, shipwrecks, ruined portals...) the way a speedrunner does: walk over,
 * open it, take what's useful, leave the rest. A structure chest nobody has opened yet gets its
 * loot rolled when the Speedrunner is the first to open it.
 */
let chestTypes;
const LOOT = [
    { id: "minecraft:iron_ingot", p: 0.45, n: [1, 5] },
    { id: "minecraft:gold_ingot", p: 0.3, n: [1, 5] },
    { id: "minecraft:diamond", p: 0.14, n: [1, 2] },
    { id: "minecraft:obsidian", p: 0.18, n: [1, 4] },
    { id: "minecraft:flint_and_steel", p: 0.08, n: [1, 1] },
    { id: "minecraft:golden_apple", p: 0.1, n: [1, 1] },
    { id: "minecraft:bread", p: 0.4, n: [1, 3] },
    { id: "minecraft:string", p: 0.2, n: [1, 4] },
    { id: "minecraft:flint", p: 0.2, n: [1, 3] },
    { id: "minecraft:coal", p: 0.3, n: [1, 6] },
    { id: "minecraft:ender_pearl", p: 0.06, n: [1, 2] },
    { id: "minecraft:apple", p: 0.2, n: [1, 2] },
];
const JUNK = ["minecraft:rotten_flesh", "minecraft:wheat", "minecraft:bone"];
function key(rt, p) {
    return `${rt.e.dimension.id}|${ckey(p)}`;
}
function rand(a, b) {
    return a + Math.floor(Math.random() * (b - a + 1));
}
/** A structure chest nobody has opened yet: its loot is generated now (the game does it on first open). */
function fillIfFresh(rt, p) {
    const R = rt.s.run;
    try {
        const b = rt.e.dimension.getBlock(p);
        const c = b?.getComponent("minecraft:inventory")?.container;
        if (!c || c.emptySlotsCount !== c.size)
            return;
        const bonus = R?.goal === "diamond" ? 0.15 : 0;
        let slot = 0;
        for (const r of LOOT) {
            if (Math.random() >= r.p + (r.id === "minecraft:diamond" ? bonus : 0))
                continue;
            try {
                c.setItem((slot++ * 7) % c.size, new ItemStack(r.id, rand(r.n[0], r.n[1])));
            }
            catch {
                /* ignore */
            }
        }
        try {
            c.setItem((slot++ * 7) % c.size, new ItemStack(JUNK[Math.floor(Math.random() * JUNK.length)], rand(1, 4)));
        }
        catch {
            /* ignore */
        }
    }
    catch {
        /* ignore */
    }
}
/** Smash the chest: everything inside spills out, and it grabs the good stuff off the ground. */
function smashChest(rt, p) {
    fillIfFresh(rt, p);
    const dim = rt.e.dimension;
    breakBlock(rt, p);
    sound(dim, "dig.wood", center(p), 1, 1);
    rt.lootGrab = { at: center(p), until: now() + 120 };
    dlog(`${rt.s.name} smashed a chest open`);
}
/** Right after smashing a chest: pick up the good things lying around it (junk stays on the floor). */
function grabTick(rt) {
    const G = rt.lootGrab;
    if (!G)
        return false;
    const t = now();
    if (t > G.until) {
        rt.lootGrab = undefined;
        absorbGear(rt.s); // looted swords / armor go on right away (and count as owned)
        checkOwned(rt.s);
        return false;
    }
    let items = [];
    try {
        items = rt.e.dimension.getEntities({ type: "minecraft:item", location: G.at, maxDistance: 5 });
    }
    catch {
        items = [];
    }
    let target;
    let bd = 99;
    for (const it of items) {
        let id = "";
        try {
            id = it.getComponent("minecraft:item")?.itemStack.typeId ?? "";
        }
        catch {
            continue;
        }
        if (itemValue(rt, id) <= 0 && id !== "minecraft:diamond")
            continue;
        const d = dist(rt.e.location, it.location);
        if (d <= 1.7) {
            takeItem(rt, it);
            continue;
        }
        if (d < bd) {
            bd = d;
            target = it;
        }
    }
    if (!target) {
        if (t - (G.until - 120) > 20)
            G.until = Math.min(G.until, t + 5); // nothing (else) worth taking
        holdStill(rt);
        return true;
    }
    rt.mover.go(rt, goalNear(target.location, 0.8, -1, 1), `grab:${target.id}`, { speed: CFG.WALK_SPEED });
    rt.mover.tick(rt);
    return true;
}
/**
 * Chests close by: go and smash them open. Returns true while it's busy with one. (Chests players
 * placed or opened are theirs: left alone.) Works for all of them: Speedrunner, Hunter and Player.
 */
export function lootTask(rt, radius = 24) {
    const RR = rt.runner;
    const s = rt.s;
    const looted = s.run?.looted ?? (s.looted = s.looted ?? []);
    if (looted.length > 60)
        looted.splice(0, looted.length - 60);
    const t = now();
    const dim = rt.e.dimension;
    if (grabTick(rt)) {
        if (RR)
            RR.task = "grabbing the loot";
        return true;
    }
    if (rt.loot) {
        const L = rt.loot;
        const id = blockIdAt(dim, L.pos);
        if (!CHEST_BLOCKS.includes(id) || t - L.since > 500) {
            looted.push(key(rt, L.pos));
            rt.loot = undefined;
            return false;
        }
        if (RR)
            RR.task = "looting a chest";
        if (dist(rt.e.getHeadLocation(), center(L.pos)) <= 4) {
            holdStill(rt);
            face(rt.e, center(L.pos));
            rt.hand = rt.s.gear.axe ? toolItem("axe", rt.s.gear.axe) : rt.hand;
            L.hits = (L.hits ?? 0) + 1;
            if (L.hits % 5 === 1)
                swing(rt);
            if (L.hits < 16)
                return true;
            looted.push(key(rt, L.pos));
            rt.loot = undefined;
            smashChest(rt, L.pos);
            return true;
        }
        rt.mover.go(rt, goalMine(L.pos), `chest:${ckey(L.pos)}`, { speed: CFG.RUN_SPEED });
        if (rt.mover.tick(rt) === "failed") {
            looted.push(key(rt, L.pos));
            rt.loot = undefined;
        }
        else
            L.since = Math.min(L.since, t);
        return true;
    }
    if (!rt.lootScan) {
        if (t - (rt.lastLootScan ?? -9999) < 200)
            return false;
        rt.lastLootScan = t;
        chestTypes = chestTypes ?? knownBlockTypes(CHEST_BLOCKS);
        const pos = rt.e.location;
        const y = Math.floor(pos.y);
        const done = new Set(looted);
        rt.lootScan = new ScanJob(dim, pos, chestTypes, radius, Math.max(dim.heightRange.min, y - 16), Math.min(dim.heightRange.max, y + 12), (q) => !done.has(`${dim.id}|${ckey(q)}`) && !isPlayerChest(dim.id, q) && !ownChest(rt, q) && !isProtected(dim.id, q.x, q.y, q.z));
    }
    if (!rt.lootScan.step(2))
        return false;
    const hit = rt.lootScan.results[0];
    rt.lootScan = undefined;
    if (hit)
        rt.loot = { pos: hit, since: t };
    return false;
}
/** Its own storage chest (the Player's house): never smashed. */
function ownChest(rt, q) {
    const H = rt.s.home;
    return !!H?.chest && H.chest.x === q.x && H.chest.y === q.y && H.chest.z === q.z;
}
