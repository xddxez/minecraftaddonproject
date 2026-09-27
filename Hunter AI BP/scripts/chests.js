import { world } from "@minecraft/server";
/**
 * Chests that belong to players (they placed or opened them). A Speedrunner loots structure chests
 * it finds on its own, never your base.
 */
const DP = "hunter:player_chests";
const MAX = 300;
let keys;
let order = [];
function load() {
    if (keys)
        return keys;
    keys = new Set();
    try {
        const raw = world.getDynamicProperty(DP);
        if (typeof raw === "string" && raw.length > 0) {
            order = JSON.parse(raw).filter((k) => typeof k === "string");
            for (const k of order)
                keys.add(k);
        }
    }
    catch {
        order = [];
    }
    return keys;
}
function chestKey(dimId, p) {
    return `${dimId}|${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
}
export function markPlayerChest(dimId, p) {
    const set = load();
    const k = chestKey(dimId, p);
    if (set.has(k))
        return;
    set.add(k);
    order.push(k);
    if (order.length > MAX)
        for (const old of order.splice(0, order.length - MAX))
            set.delete(old);
    try {
        world.setDynamicProperty(DP, JSON.stringify(order));
    }
    catch {
        /* ignore */
    }
}
export function isPlayerChest(dimId, p) {
    return load().has(chestKey(dimId, p));
}
