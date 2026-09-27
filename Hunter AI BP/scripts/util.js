import { Difficulty, system, world } from "@minecraft/server";
export const now = () => system.currentTick;
let peace = { t: -999, v: false };
/** Peaceful: no hostile mobs at all (no blazes, endermen, Warden, Elder Guardian or Wither). */
export function peaceful() {
    const t = now();
    if (t - peace.t < 100)
        return peace.v;
    let v = false;
    try {
        v = world.getDifficulty() === Difficulty.Peaceful;
    }
    catch {
        v = false;
    }
    peace = { t, v };
    return v;
}
export function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
export function distH(a, b) {
    return Math.hypot(a.x - b.x, a.z - b.z);
}
export function cellOf(p) {
    return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
}
/** The block cell the entity stands in. The +0.5 handles slabs, farmland, soul sand, etc. */
export function feetCell(p) {
    return { x: Math.floor(p.x), y: Math.floor(p.y + 0.5), z: Math.floor(p.z) };
}
export function center(b) {
    return { x: b.x + 0.5, y: b.y + 0.5, z: b.z + 0.5 };
}
export function sameCell(a, b) {
    return a.x === b.x && a.y === b.y && a.z === b.z;
}
export function ckey(b) {
    return `${b.x},${b.y},${b.z}`;
}
export function alive(e) {
    if (!e)
        return false;
    try {
        return e.isValid();
    }
    catch {
        return false;
    }
}
export function yawTo(from, to) {
    return (Math.atan2(-(to.x - from.x), to.z - from.z) * 180) / Math.PI;
}
export function pitchTo(from, to) {
    const h = Math.hypot(to.x - from.x, to.z - from.z);
    return (-Math.atan2(to.y - from.y, h) * 180) / Math.PI;
}
/** Turn the entity toward a point. */
export function face(e, target, level = false) {
    try {
        const eye = e.getHeadLocation();
        e.setRotation({ x: level ? 0 : pitchTo(eye, target), y: yawTo(eye, target) });
    }
    catch {
        /* ignore */
    }
}
export function sound(dim, id, loc, volume = 1, pitch = 1) {
    try {
        dim.playSound(id, loc, { volume, pitch });
    }
    catch {
        /* unknown sound ids are harmless */
    }
}
export function run(target, command) {
    try {
        const r = target.runCommand(command);
        return !r || typeof r.successCount !== "number" || r.successCount > 0;
    }
    catch {
        return false;
    }
}
export function randInt(lo, hi) {
    return lo + Math.floor(Math.random() * (hi - lo + 1));
}
export function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}
export function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}
/** Block type at a position, or "" if it can't be read (unloaded / out of world). */
export function blockIdAt(dim, p) {
    try {
        const b = dim.getBlock(p);
        return b ? b.typeId : "";
    }
    catch {
        return "";
    }
}
let debugOn = false;
export function setDebug(on) {
    debugOn = on;
}
export function isDebug() {
    return debugOn;
}
export function dlog(msg) {
    if (!debugOn)
        return;
    try {
        world.sendMessage(`§8[Hunter] §7${msg}`);
    }
    catch {
        /* ignore */
    }
}
