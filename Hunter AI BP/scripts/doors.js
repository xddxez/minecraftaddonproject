import { dist, now, sound } from "./util.js";
/**
 * Doors and houses.
 * - Bots open wooden doors to walk through them (like a player clicking them) and close them again
 *   behind themselves.
 * - The Players' houses are protected: no bot ever digs through a house, mines its blocks for
 *   materials, or smashes the chest inside.
 */
export function isWoodDoor(id) {
    return !!id && id.endsWith("_door") && !id.includes("iron");
}
function setOpen(dim, c, open) {
    for (const y of [c.y, c.y + 1, c.y - 1]) {
        try {
            const b = dim.getBlock({ x: c.x, y, z: c.z });
            if (!b || !isWoodDoor(b.typeId))
                continue;
            const p = b.permutation;
            if (p.getState("open_bit") === open)
                continue;
            b.setPermutation(p.withState("open_bit", open));
        }
        catch {
            /* ignore */
        }
    }
}
/** Open the door in this cell (if it's a closed wooden door). */
export function openDoorAt(rt, c) {
    const dim = rt.e.dimension;
    let b;
    try {
        b = dim.getBlock(c);
    }
    catch {
        return;
    }
    if (!b || !isWoodDoor(b.typeId))
        return;
    try {
        if (b.permutation.getState("open_bit"))
            return;
    }
    catch {
        /* ignore */
    }
    setOpen(dim, c, true);
    sound(dim, "random.door_open", c, 0.8, 1);
    rt.openDoors = rt.openDoors ?? [];
    rt.openDoors.push({ dim: dim.id, c: { x: c.x, y: c.y, z: c.z }, t: now() });
}
/** Close the doors it opened once it's through. */
export function doorTick(rt) {
    const L = rt.openDoors;
    if (!L || L.length === 0)
        return;
    const t = now();
    for (let i = L.length - 1; i >= 0; i--) {
        const d = L[i];
        if (t - d.t < 12)
            continue;
        const here = rt.e.dimension.id === d.dim;
        if (here && dist(rt.e.location, { x: d.c.x + 0.5, y: d.c.y, z: d.c.z + 0.5 }) < 1.6 && t - d.t < 200)
            continue;
        L.splice(i, 1);
        if (!here)
            continue;
        setOpen(rt.e.dimension, d.c, false);
        sound(rt.e.dimension, "random.door_close", d.c, 0.8, 1);
    }
}
// ---------------------------------------------------------------- protected houses
const houses = new Map(); // owner id → box
/** Keep this house safe from every bot (called while its owner is around). */
export function protectHouse(owner, H) {
    if (!H)
        return;
    const b = houses.get(owner);
    if (b && b.x0 === H.x - 1 && b.y0 === H.y - 1 && b.z0 === H.z - 1 && b.dim === H.dim && b.y1 === H.y + (H.h ?? 8))
        return;
    houses.set(owner, { dim: H.dim, x0: H.x - 1, y0: H.y - 1, z0: H.z - 1, x1: H.x + 7, y1: H.y + (H.h ?? 8), z1: H.z + 7 });
}
// ---------------------------------------------------------------- clan bases
const zones = new Map(); // clan id → box
/** A clan's base area: nobody digs or builds in it except through the clan's own plans. */
export function setClanZone(id, box) {
    if (box)
        zones.set(id, box);
    else
        zones.delete(id);
}
export function clanZones() {
    return zones;
}
/** The clan whose base this block belongs to (undefined: nobody's). */
export function inClanZone(dimId, x, y, z) {
    for (const [id, b] of zones) {
        if (b.dim === dimId && x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1 && z >= b.z0 && z <= b.z1)
            return id;
    }
    return undefined;
}
/** Any clan base within `r` blocks (a quick check so far-away path searches skip the zone tests). */
export function anyZoneNear(dimId, at, r) {
    for (const b of zones.values()) {
        if (b.dim === dimId && at.x >= b.x0 - r && at.x <= b.x1 + r && at.z >= b.z0 - r && at.z <= b.z1 + r)
            return true;
    }
    return false;
}
export function isProtected(dimId, x, y, z) {
    if (zones.size > 0 && inClanZone(dimId, x, y, z) !== undefined)
        return true;
    if (houses.size === 0)
        return false;
    for (const b of houses.values()) {
        if (b.dim === dimId && x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1 && z >= b.z0 && z <= b.z1)
            return true;
    }
    return false;
}
