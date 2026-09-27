import { ItemStack } from "@minecraft/server";
import { holdStill } from "./actions.js";
import { CHEST_BLOCKS, knownBlockTypes } from "./blocks.js";
import { goalMine } from "./pathfind.js";
import { itemValue } from "./pickup.js";
import { ScanJob } from "./scan.js";
import { collect, invAdd } from "./session.js";
import { absorbGear } from "./items.js";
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
/** Open the chest: fill it if nobody ever opened it, take the useful stuff. */
function openChest(rt, p) {
    const s = rt.s;
    const R = s.run;
    const dim = rt.e.dimension;
    sound(dim, "random.chestopen", center(p), 0.8, 1);
    let taken = 0;
    try {
        const b = dim.getBlock(p);
        const c = b?.getComponent("minecraft:inventory")?.container;
        if (!c)
            return;
        if (c.emptySlotsCount === c.size) {
            // first to open it: the structure's loot is generated now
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
            // (and some junk it leaves behind, like any structure chest has — which also marks it as opened)
            try {
                c.setItem((slot++ * 7) % c.size, new ItemStack(JUNK[Math.floor(Math.random() * JUNK.length)], rand(1, 4)));
            }
            catch {
                /* ignore */
            }
        }
        for (let i = 0; i < c.size; i++) {
            const it = c.getItem(i);
            if (!it)
                continue;
            if (itemValue(rt, it.typeId) <= 0 && it.typeId !== "minecraft:diamond")
                continue;
            c.setItem(i, undefined);
            if (isBuildingItem(it.typeId))
                for (let k = 0; k < it.amount; k++)
                    collect(s, it.typeId);
            else if (it.typeId === "minecraft:flint_and_steel")
                s.gear.fns = true;
            else
                invAdd(s, it.typeId, it.amount);
            taken += it.amount;
        }
    }
    catch {
        /* ignore */
    }
    if (taken > 0) {
        sound(dim, "random.pop", rt.e.location, 0.6, 1.2);
        dlog(`${s.name} looted a chest (${taken} items)`);
    }
    absorbGear(s); // looted swords / armor go on right away (and count as owned)
    checkOwned(s);
    sound(dim, "random.chestclosed", center(p), 0.8, 1);
}
/**
 * Chests close by: go loot them. Returns true while it's busy with one.
 */
export function lootTask(rt, radius = 24) {
    const RR = rt.runner;
    const R = rt.s.run;
    if (!RR || !R)
        return false;
    const t = now();
    const dim = rt.e.dimension;
    if (RR.loot) {
        const L = RR.loot;
        const id = blockIdAt(dim, L.pos);
        if (!CHEST_BLOCKS.includes(id) || t - L.since > 500) {
            R.looted.push(key(rt, L.pos));
            RR.loot = undefined;
            return false;
        }
        RR.task = "looting a chest";
        if (dist(rt.e.getHeadLocation(), center(L.pos)) <= 4) {
            holdStill(rt);
            face(rt.e, center(L.pos));
            if (t - L.since < 4)
                return true;
            openChest(rt, L.pos);
            R.looted.push(key(rt, L.pos));
            RR.loot = undefined;
            return true;
        }
        rt.mover.go(rt, goalMine(L.pos), `chest:${ckey(L.pos)}`, { speed: CFG.RUN_SPEED });
        if (rt.mover.tick(rt) === "failed") {
            R.looted.push(key(rt, L.pos));
            RR.loot = undefined;
        }
        else
            L.since = Math.min(L.since, t);
        return true;
    }
    if (!RR.lootScan) {
        if (t - RR.lastLootScan < 200)
            return false;
        RR.lastLootScan = t;
        chestTypes = chestTypes ?? knownBlockTypes(CHEST_BLOCKS);
        const pos = rt.e.location;
        const y = Math.floor(pos.y);
        const done = new Set(R.looted);
        RR.lootScan = new ScanJob(dim, pos, chestTypes, radius, Math.max(dim.heightRange.min, y - 16), Math.min(dim.heightRange.max, y + 12), (q) => !done.has(`${dim.id}|${ckey(q)}`) && !isPlayerChest(dim.id, q));
    }
    if (!RR.lootScan.step(2))
        return false;
    const hit = RR.lootScan.results[0];
    RR.lootScan = undefined;
    if (hit)
        RR.loot = { pos: hit, since: t };
    return false;
}
