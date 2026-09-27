import { world } from "@minecraft/server";
import { alive, dlog, now, run } from "./util.js";
/**
 * Replays. Every bot is recorded as it plays: where it was, where it looked, what it held and wore,
 * when it swung and when it crouched. From the book you can watch any of them again: a "ghost" of
 * the bot (same name, same skin, same gear) re-plays exactly what it did, where it did it.
 *
 * - Recent: the last few minutes, frame by frame (every 2 ticks, kept for 10 minutes).
 * - Whole run: a coarser track (every second) of the entire run; a Speedrunner's winning run is
 *   saved with the world, so it can be watched even after a restart (played back sped up).
 */
export const GHOST_ID = "hunter:ghost";
const FINE_EVERY = 2;
const FINE_MAX = 6000; // 10 minutes
const COARSE_EVERY = 20;
const COARSE_MAX = 7200; // 2 hours
const SAVED_MAX = 1400; // frames kept for a saved winning run (fits one world property)
const SLOTS = {
    main: "slot.weapon.mainhand",
    off: "slot.weapon.offhand",
    head: "slot.armor.head",
    chest: "slot.armor.chest",
    legs: "slot.armor.legs",
    feet: "slot.armor.feet",
};
/** session id → { name, skin, fine: Frame[], coarse: Frame[] } */
const recs = new Map();
/** Running playbacks. */
const plays = [];
function frameOf(rt, t) {
    const e = rt.e;
    const l = e.location;
    let rot = { x: 0, y: 0 };
    try {
        rot = e.getRotation();
    }
    catch {
        /* ignore */
    }
    return {
        t,
        d: e.dimension.id,
        x: Math.round(l.x * 100) / 100,
        y: Math.round(l.y * 100) / 100,
        z: Math.round(l.z * 100) / 100,
        yaw: Math.round(rot.y),
        pitch: Math.round(rot.x),
        eq: { ...rt.eq },
        sw: rt.lastSwingAnim > t - FINE_EVERY,
        cr: !!rt.crouch,
    };
}
/** Called every tick for every bot (cheap: one small object every 2 ticks). */
export function recordTick(rt) {
    const t = now();
    if (t % FINE_EVERY !== 0)
        return;
    let R = recs.get(rt.s.id);
    if (!R) {
        R = { name: rt.s.name, skin: rt.s.skin ?? 0, kind: rt.s.kind ?? "hunter", fine: [], coarse: [] };
        recs.set(rt.s.id, R);
    }
    R.name = rt.s.name;
    R.skin = rt.s.skin ?? 0;
    let f;
    try {
        f = frameOf(rt, t);
    }
    catch {
        return;
    }
    R.fine.push(f);
    if (R.fine.length > FINE_MAX)
        R.fine.splice(0, R.fine.length - FINE_MAX);
    if (t % COARSE_EVERY === 0) {
        R.coarse.push(f);
        if (R.coarse.length > COARSE_MAX)
            R.coarse.splice(0, R.coarse.length - COARSE_MAX);
    }
}
/** What can be watched (for the book). */
export function replayList() {
    const out = [];
    for (const [id, R] of recs) {
        if (R.fine.length < 10)
            continue;
        out.push({ id, name: R.name, kind: R.kind, seconds: Math.round((R.fine.length * FINE_EVERY) / 20), run: R.coarse.length * COARSE_EVERY / 20 });
    }
    for (const w of savedRuns())
        out.push({ id: w.id, name: w.name, kind: "win", seconds: 0, run: w.seconds, win: w });
    return out;
}
// ---------------------------------------------------------------- saved winning runs
const SAVED_DP = "hunter:replays";
function savedRuns() {
    try {
        const raw = world.getDynamicProperty(SAVED_DP);
        return typeof raw === "string" ? JSON.parse(raw) : [];
    }
    catch {
        return [];
    }
}
/** A Speedrunner beat the game: keep its whole run (the last 3 wins are kept). */
export function saveWinningRun(s, label) {
    const R = recs.get(s.id);
    if (!R || R.coarse.length < 5)
        return;
    let frames = R.coarse;
    const step = Math.ceil(frames.length / SAVED_MAX);
    if (step > 1)
        frames = frames.filter((_, i) => i % step === 0);
    // compact: [t, dim(0 ow / 1 nether / 2 end), x, y, z, yaw, main hand]
    const dims = ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"];
    const hands = [];
    const packed = frames.map((f) => {
        let h = hands.indexOf(f.eq.main ?? "");
        if (h < 0) {
            hands.push(f.eq.main ?? "");
            h = hands.length - 1;
        }
        return [f.t - frames[0].t, Math.max(0, dims.indexOf(f.d)), Math.round(f.x * 10) / 10, Math.round(f.y * 10) / 10, Math.round(f.z * 10) / 10, f.yaw, h];
    });
    const last = frames[frames.length - 1].eq;
    const entry = {
        id: "win:" + s.id + ":" + now(),
        name: s.name,
        label,
        skin: s.skin ?? 0,
        seconds: Math.round((frames[frames.length - 1].t - frames[0].t) / 20),
        armor: { head: last.head, chest: last.chest, legs: last.legs, feet: last.feet, off: last.off },
        hands,
        f: packed,
    };
    const all = [entry, ...savedRuns()].slice(0, 3);
    // (one property holds ~32k characters: drop the oldest until it fits)
    while (all.length > 0) {
        const json = JSON.stringify(all);
        if (json.length < 32000) {
            try {
                world.setDynamicProperty(SAVED_DP, json);
            }
            catch {
                /* ignore */
            }
            return;
        }
        if (all.length === 1) {
            entry.f = entry.f.filter((_, i) => i % 2 === 0);
            continue;
        }
        all.pop();
    }
}
// ---------------------------------------------------------------- playback
/**
 * Start watching: `id` is a bot's session id (seconds = how far back) or a saved winning run's id.
 * Returns a line to tell the viewer.
 */
export function startReplay(viewer, id, seconds, speed = 1) {
    let frames;
    let name;
    let skin = 0;
    const R = recs.get(id);
    if (R) {
        const src = seconds > 600 ? R.coarse : R.fine;
        const from = now() - seconds * 20;
        frames = src.filter((f) => f.t >= from);
        name = R.name;
        skin = R.skin;
    }
    else {
        const w = savedRuns().find((x) => x.id === id);
        if (!w)
            return "§7That replay isn't there any more.";
        const dims = ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"];
        frames = w.f.map((p) => ({ t: p[0], d: dims[p[1]], x: p[2], y: p[3], z: p[4], yaw: p[5], pitch: 0, eq: { ...w.armor, main: w.hands[p[6]] ?? "" }, sw: false, cr: false }));
        name = w.name;
        skin = w.skin ?? 0;
    }
    if (!frames || frames.length < 2)
        return "§7Nothing recorded for that yet.";
    const f0 = frames[0];
    let ghost;
    try {
        ghost = world.getDimension(f0.d).spawnEntity(GHOST_ID, { x: f0.x, y: f0.y, z: f0.z });
    }
    catch {
        return "§7Couldn't start the replay there (that spot isn't loaded) — go closer and try again.";
    }
    try {
        ghost.nameTag = `§7▶ ${name} §8(replay)`;
        ghost.triggerEvent(skin === 1 ? "hunter:skin_alex" : "hunter:skin_steve");
    }
    catch {
        /* ignore */
    }
    plays.push({ ghost, frames, i: 0, t0: now(), start: f0.t, speed, eq: {}, cr: false, viewer: viewer.id });
    // watching from creative / spectator: go and stand next to it
    try {
        const mode = String(viewer.getGameMode()).toLowerCase();
        if (mode === "creative" || mode === "spectator")
            viewer.teleport({ x: f0.x + 3, y: f0.y + 2, z: f0.z + 3 }, { dimension: world.getDimension(f0.d) });
    }
    catch {
        /* ignore */
    }
    dlog(`replay of ${name} started (${frames.length} frames)`);
    return `§7Replay of §b${name}§7 started at §f${Math.round(f0.x)} ${Math.round(f0.y)} ${Math.round(f0.z)}§7 (${f0.d.replace("minecraft:", "")})${speed > 1 ? ` §8— ${speed}x speed` : ""}`;
}
/** Every tick: move the ghosts along their recordings. */
export function replayTick() {
    if (plays.length === 0)
        return;
    const t = now();
    for (let k = plays.length - 1; k >= 0; k--) {
        const P = plays[k];
        if (!alive(P.ghost)) {
            plays.splice(k, 1);
            continue;
        }
        const at = P.start + (t - P.t0) * P.speed;
        while (P.i < P.frames.length - 1 && P.frames[P.i + 1].t <= at)
            P.i++;
        if (P.i >= P.frames.length - 1) {
            end(P, "§7Replay finished.");
            plays.splice(k, 1);
            continue;
        }
        const a = P.frames[P.i];
        const b = P.frames[P.i + 1];
        const k2 = b.t > a.t ? Math.min(1, (at - a.t) / (b.t - a.t)) : 0;
        const pos = { x: a.x + (b.x - a.x) * k2, y: a.y + (b.y - a.y) * k2, z: a.z + (b.z - a.z) * k2 };
        try {
            const opts = { rotation: { x: a.pitch, y: a.yaw } };
            if (P.ghost.dimension.id !== a.d)
                opts.dimension = world.getDimension(a.d);
            P.ghost.teleport(pos, opts);
        }
        catch {
            /* ignore */
        }
        // gear, swings, crouching
        for (const slot in SLOTS) {
            const want = a.eq?.[slot] ?? "";
            if (P.eq[slot] === want)
                continue;
            P.eq[slot] = want;
            run(P.ghost, `replaceitem entity @s ${SLOTS[slot]} 0 ${want || "air"}`);
        }
        if (a.sw) {
            try {
                P.ghost.playAnimation("animation.hunter.swing", { blendOutTime: 0.05 });
            }
            catch {
                /* ignore */
            }
        }
        if (a.cr !== P.cr) {
            P.cr = a.cr;
            try {
                P.ghost.setProperty("hunter:crouch", a.cr);
            }
            catch {
                /* ignore */
            }
        }
    }
}
function end(P, msg) {
    try {
        P.ghost.remove();
    }
    catch {
        /* ignore */
    }
    for (const p of world.getAllPlayers()) {
        if (p.id !== P.viewer)
            continue;
        try {
            p.sendMessage(msg);
        }
        catch {
            /* ignore */
        }
    }
}
/** Stop every replay (and clear out ghosts left over from before a restart). */
export function stopReplays() {
    for (const P of plays.splice(0))
        end(P, "§7Replay stopped.");
    for (const d of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
        try {
            for (const g of world.getDimension(d).getEntities({ type: GHOST_ID }))
                g.remove();
        }
        catch {
            /* ignore */
        }
    }
}
/** A ghost left over from before a restart (or a stopped replay): not ours any more. */
export function strayGhost(e) {
    try {
        return e.typeId === GHOST_ID && !plays.some((P) => P.ghost.id === e.id);
    }
    catch {
        return false;
    }
}
