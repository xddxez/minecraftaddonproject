import { BUILDING_ITEMS, STONE_MATERIALS, isBuildingItem, isLog } from "./blocks.js";
import { CFG } from "./config.js";
import { emptyGear, randomName } from "./items.js";
export function newSession(id, targetId, targetName, dim, loc) {
    return {
        id,
        targetId,
        targetName,
        dim,
        loc: { x: loc.x, y: loc.y, z: loc.z },
        name: randomName(),
        hp: 20,
        inv: {},
        gear: emptyGear(),
        deaths: 0,
    };
}
/** Death wipes everything: the next hunter starts from nothing. */
export function resetForRespawn(s) {
    s.inv = {};
    s.gear = emptyGear();
    s.name = randomName();
    s.hp = 20;
    s.table = undefined;
    s.furnace = undefined;
    s.entityId = undefined;
    s.missingSince = undefined;
    s.pending = undefined;
    s.waterRetryAt = undefined;
    s.deaths++;
}
// ---------------------------------------------------------------- inventory
export function inv(s, id) {
    return s.inv[id] ?? 0;
}
export function invAdd(s, id, n = 1) {
    if (n <= 0)
        return;
    s.inv[id] = (s.inv[id] ?? 0) + n;
}
export function invTake(s, id, n = 1) {
    const have = s.inv[id] ?? 0;
    if (have < n)
        return false;
    if (have === n)
        delete s.inv[id];
    else
        s.inv[id] = have - n;
    return true;
}
export function invSum(s, ids) {
    let t = 0;
    for (const id of ids)
        t += s.inv[id] ?? 0;
    return t;
}
/** Take n items spread across several types (in order). All-or-nothing. */
export function invTakeAny(s, ids, n) {
    if (invSum(s, ids) < n)
        return false;
    let left = n;
    for (const id of ids) {
        const take = Math.min(left, s.inv[id] ?? 0);
        if (take > 0)
            invTake(s, id, take);
        left -= take;
        if (left <= 0)
            break;
    }
    return true;
}
export function logIds(s) {
    return Object.keys(s.inv).filter((id) => isLog(id) && (s.inv[id] ?? 0) > 0);
}
export function logCount(s) {
    return invSum(s, logIds(s));
}
export function stoneCount(s) {
    return invSum(s, STONE_MATERIALS);
}
export function buildingCount(s) {
    return invSum(s, BUILDING_ITEMS);
}
/** The block it would place next (without using it up). */
export function peekBuildingBlock(s) {
    for (const id of BUILDING_ITEMS)
        if ((s.inv[id] ?? 0) > 0)
            return id;
    return undefined;
}
/** Remove one building block from the stockpile and return its id. */
export function takeBuildingBlock(s) {
    for (const id of BUILDING_ITEMS) {
        if ((s.inv[id] ?? 0) > 0) {
            invTake(s, id, 1);
            return id;
        }
    }
    return undefined;
}
/** Add a mined drop. Building blocks are capped per type so it doesn't hoard stacks of cobblestone. */
export function collect(s, id) {
    if (isBuildingItem(id) && inv(s, id) >= CFG.STOCKPILE_MAX)
        return;
    invAdd(s, id, 1);
}
