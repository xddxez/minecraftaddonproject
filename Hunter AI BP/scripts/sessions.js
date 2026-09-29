import { EquipmentSlot, GameMode, ItemStack, system, world } from "@minecraft/server";
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui";
import { AIR, HARD, HAZARD, LAVA_SET, PASS, WATER, classify, standable } from "./blocks.js";
import { checkOwned } from "./adv.js";
import { takeMateAlong, teamTick } from "./team.js";
import { onPlayerDied } from "./life.js";
import { replayTick, stopReplays } from "./replay.js";
import { createRT, tickHunter } from "./brain.js";
import { BOOK_ID, CFG, DEATH_TAG, DP_SESSION, ENTITY_ID, PLAYER_ID, RUNNER_ID, RUNNER_TAG, SESSION_DP_PREFIX, TARGET_TAG, THROWN_TAG, WORLD_DP, WORLD_GOAL_DP, WORLD_INDEX_DP, } from "./config.js";
import { endPlatform } from "./endgame.js";
import { KITS, PLAN, applyGoal, armorItem, bucketItem, goalTier, toolItem } from "./items.js";
import { dimLabel, offStep, playersIn, startOff, worthShowing } from "./offscreen.js";
import { arrivalPortal, buildPortalAt, existingPortal, frontCell, portalIntact } from "./portal.js";
import { formatTime, setTransferHook } from "./runner.js";
import { RUN_GOALS, RUN_GOAL_LABEL, applyKit, buildingCount, invAdd, newPlayerSession, newRunSession, newSession, resetForRespawn, takeBuildingBlock, } from "./session.js";
import { dropPreload, ensureArea, isLoaded, preload, removeArea } from "./travel.js";
import { clanName, onClanDeath } from "./clans.js";
import { isPaused } from "./admin.js";
import { alive, blockIdAt, clamp, dist, distH, dlog, face, isDebug, now, sound } from "./util.js";
const sessions = new Map();
const runtimes = new Map();
const towerTicks = new Map();
const leashAt = new Map();
/** Who each hunter is after this tick (for the target tag the built-in melee AI uses). */
const currentTarget = new Map();
/** Kit menus that are open right now (session id → tick shown), and when to retry a busy player. */
const menuOpen = new Map();
const menuRetry = new Map();
const countdownShown = new Map();
/** Speedrunner → the player it's fighting right now. */
const runnerTargets = new Map();
/** What a Speedrunner was in the middle of when its chunk unloaded (picked up again when it loads). */
const parkedRunner = new Map();
/** What every Speedrunner has to do to win (the goal book changes it). */
let globalGoal = "dragon";
let dirty = false;
let lastSave = 0;
let loaded = false;
export function markDirty() {
    dirty = true;
}
function newId() {
    return "h" + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
}
// ---------------------------------------------------------------- persistence
/** What's in each session's property right now (only changed sessions get written). */
const savedJson = new Map();
let savedIndex = "";
let legacyCleared = false;
function readSaved() {
    const out = [];
    try {
        const idx = world.getDynamicProperty(WORLD_INDEX_DP);
        if (typeof idx === "string" && idx.length > 0) {
            savedIndex = idx;
            for (const id of JSON.parse(idx)) {
                const raw = world.getDynamicProperty(SESSION_DP_PREFIX + id);
                if (typeof raw !== "string")
                    continue;
                try {
                    out.push(JSON.parse(raw));
                    savedJson.set(id, raw);
                }
                catch {
                    /* that one is corrupt: skip it */
                }
            }
            return out;
        }
        // saved by an older version: everything in one property
        const raw = world.getDynamicProperty(WORLD_DP);
        if (typeof raw === "string" && raw.length > 0)
            out.push(...JSON.parse(raw));
    }
    catch {
        /* corrupt data: start clean */
    }
    return out;
}
export function loadSessions() {
    try {
        {
            const arr = readSaved();
            const t = now();
            for (const s of arr) {
                if (!s || typeof s.id !== "string")
                    continue;
                s.inv = s.inv ?? {};
                s.deaths = s.deaths ?? 0;
                // tick counters start over when the world loads: re-base every saved timer
                if (s.respawnAt !== undefined)
                    s.respawnAt = t + CFG.RESPAWN_DELAY;
                if (s.pending)
                    s.pending.since = t;
                s.missingSince = undefined;
                s.waterRetryAt = undefined;
                s.leashGraceUntil = undefined;
                if (s.startAt !== undefined) {
                    s.startAt = t + CFG.COUNTDOWN * 20;
                    s.leashGraceUntil = s.startAt + 600;
                }
                if (s.run?.deathLoc)
                    s.run.deathLoc.at = t;
                if (s.run?.off) {
                    s.run.off.since = t;
                    s.run.off.nextAt = t + 100;
                    s.run.off.seenSince = undefined;
                }
                if (s.area) {
                    s.area.oldUntil = 0; // (tick counter restarted: finish any hand-over right away)
                    s.area.retryAt = undefined;
                }
                if (s.kind === undefined)
                    s.kind = "hunter";
                sessions.set(s.id, s);
            }
        }
    }
    catch {
        /* corrupt data: start clean */
    }
    try {
        const g = world.getDynamicProperty(WORLD_GOAL_DP);
        if (typeof g === "string" && RUN_GOALS.includes(g))
            globalGoal = g;
    }
    catch {
        /* ignore */
    }
    loaded = true;
}
function save(force = false) {
    if (!dirty && !force)
        return;
    const t = now();
    if (!force && t - lastSave < 100)
        return;
    lastSave = t;
    dirty = false;
    const ids = [];
    for (const s of sessions.values()) {
        ids.push(s.id);
        if (s.run && s.run.looted.length > 60)
            s.run.looted.splice(0, s.run.looted.length - 60);
        const json = JSON.stringify(s);
        if (savedJson.get(s.id) === json)
            continue;
        try {
            world.setDynamicProperty(SESSION_DP_PREFIX + s.id, json);
            savedJson.set(s.id, json);
        }
        catch {
            /* ignore */
        }
    }
    for (const id of [...savedJson.keys()]) {
        if (sessions.has(id))
            continue;
        try {
            world.setDynamicProperty(SESSION_DP_PREFIX + id, undefined);
        }
        catch {
            /* ignore */
        }
        savedJson.delete(id);
    }
    const idx = JSON.stringify(ids);
    if (idx !== savedIndex) {
        try {
            world.setDynamicProperty(WORLD_INDEX_DP, idx);
            savedIndex = idx;
        }
        catch {
            /* ignore */
        }
    }
    if (!legacyCleared) {
        legacyCleared = true;
        try {
            if (world.getDynamicProperty(WORLD_DP) !== undefined)
                world.setDynamicProperty(WORLD_DP, undefined);
        }
        catch {
            /* ignore */
        }
    }
}
// ---------------------------------------------------------------- lookups
export function rtForEntityId(id) {
    for (const rt of runtimes.values())
        if (rt.s.entityId === id)
            return rt;
    return undefined;
}
export function allRuntimes() {
    return runtimes.values();
}
export function allSessions() {
    return sessions.values();
}
export function runtimeOf(sessionId) {
    return runtimes.get(sessionId);
}
export function say(msg) {
    broadcast(msg);
}
/** Either of our mobs (Hunter or Speedrunner). */
export function isHunterEntity(e) {
    try {
        return e.typeId === ENTITY_ID || e.typeId === RUNNER_ID || e.typeId === PLAYER_ID;
    }
    catch {
        return false;
    }
}
export function isRunnerEntity(e) {
    try {
        return e.typeId === RUNNER_ID;
    }
    catch {
        return false;
    }
}
/** Someone in creative or spectator is watching: then mobs never teleport. */
function watchersOnline() {
    for (const p of world.getAllPlayers()) {
        try {
            const m = p.getGameMode();
            if (m === GameMode.creative || m === GameMode.spectator)
                return true;
        }
        catch {
            /* ignore */
        }
    }
    return false;
}
/** Only players actually playing can be hunted: never spectators or creative mode. */
export function huntable(p) {
    try {
        const m = p.getGameMode();
        return m === GameMode.survival || m === GameMode.adventure;
    }
    catch {
        return true;
    }
}
/**
 * Who this hunter is after. Its original target while they're in survival/adventure; if they are
 * spectating, in creative or offline, the closest player who is actually playing.
 */
function targetOf(s) {
    // the closest one: a real player (playing, not creative/spectator), a Player bot or a Speedrunner
    const cands = world.getAllPlayers().filter((pl) => huntable(pl) && playerAlive(pl));
    for (const rt of runtimes.values())
        if ((rt.s.kind === "runner" || rt.s.kind === "player") && alive(rt.e))
            cands.push(rt.e);
    let p;
    let best = Number.POSITIVE_INFINITY;
    for (const c of cands) {
        let d;
        try {
            d = c.dimension.id === s.dim ? distH(c.location, s.loc) : 1e6 + distH(c.location, s.loc);
        }
        catch {
            continue;
        }
        // (a little stickiness so it doesn't flip between two at the same distance)
        if (c.id === currentTarget.get(s.id))
            d -= 6;
        if (d < best) {
            best = d;
            p = c;
        }
    }
    if (p)
        currentTarget.set(s.id, p.id);
    else
        currentTarget.delete(s.id);
    return p;
}
/** The closest Speedrunner (same dimension first) for a Hunter with no players to hunt. */
function runnerPrey(s) {
    let best;
    let bd = Number.POSITIVE_INFINITY;
    for (const rt of runtimes.values()) {
        if (rt.s.kind !== "runner" || !alive(rt.e))
            continue;
        let d;
        try {
            d = rt.e.dimension.id === s.dim ? distH(rt.e.location, s.loc) : 1e6;
        }
        catch {
            continue;
        }
        if (d < bd) {
            bd = d;
            best = rt.e;
        }
    }
    return best;
}
/** Tag exactly the players (and bots) some mob is after (the built-in melee AI only attacks tagged ones). */
function syncTargetTags() {
    const want = new Set(currentTarget.values());
    const wantR = new Set(runnerTargets.values());
    const tagged = [...world.getAllPlayers()];
    for (const rt of runtimes.values())
        if (alive(rt.e))
            tagged.push(rt.e);
    for (const pl of tagged) {
        try {
            for (const [tag, set] of [[TARGET_TAG, want], [RUNNER_TAG, wantR]]) {
                const has = pl.hasTag(tag);
                if (set.has(pl.id) && !has)
                    pl.addTag(tag);
                else if (!set.has(pl.id) && has)
                    pl.removeTag(tag);
            }
        }
        catch {
            /* ignore */
        }
    }
}
function playerAlive(p) {
    try {
        const h = p.getComponent("minecraft:health");
        return !h || h.currentValue > 0;
    }
    catch {
        return false;
    }
}
// ---------------------------------------------------------------- spawning
function safeBlockFor(dimId) {
    if (dimId === "minecraft:nether")
        return "minecraft:netherrack";
    if (dimId === "minecraft:the_end")
        return "minecraft:end_stone";
    return "minecraft:cobblestone";
}
/** A spot with solid ground and 2 blocks of air at x,z — searched near height cy. */
function scanColumn(dim, x, z, cy) {
    // closest to the spot first (inside a house: its floor, not its roof)
    const ys = [];
    for (let k = 0; k <= 20; k++) {
        if (k <= 10)
            ys.push(cy + k);
        if (k > 0)
            ys.push(cy - k);
    }
    for (const y of ys) {
        const feetId = blockIdAt(dim, { x, y, z });
        if (feetId === "")
            return undefined; // not loaded
        const f = classify(feetId);
        if (f !== AIR && f !== PASS)
            continue;
        const h = classify(blockIdAt(dim, { x, y: y + 1, z }));
        if (h !== AIR && h !== PASS)
            continue;
        const floorId = blockIdAt(dim, { x, y: y - 1, z });
        if (!standable(classify(floorId)))
            continue;
        return y;
    }
    return undefined;
}
/** Somewhere ~distance blocks from the player, preferring behind them (out of view). */
function findSpot(dim, c, distance, p) {
    let startA = Math.random() * Math.PI * 2;
    if (p) {
        try {
            const v = p.getViewDirection();
            startA = Math.atan2(-v.z, -v.x);
        }
        catch {
            /* ignore */
        }
    }
    for (let i = 0; i < 12; i++) {
        const a = startA + (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 6);
        const x = Math.floor(c.x + Math.cos(a) * distance);
        const z = Math.floor(c.z + Math.sin(a) * distance);
        const y = scanColumn(dim, x, z, Math.floor(c.y));
        if (y !== undefined)
            return { x: x + 0.5, y, z: z + 0.5 };
    }
    return undefined;
}
/** No good ground found (lava lake, void...): pick a loaded spot anyway — secureLanding makes it safe. */
function forcedSpot(dim, c, distance) {
    for (let i = 0; i < 8; i++) {
        const a = Math.random() * Math.PI * 2;
        const x = Math.floor(c.x + Math.cos(a) * distance);
        const z = Math.floor(c.z + Math.sin(a) * distance);
        const y = Math.floor(c.y);
        if (blockIdAt(dim, { x, y, z }) === "")
            continue;
        return { x: x + 0.5, y, z: z + 0.5 };
    }
    return undefined;
}
/** Guarantee a block under the hunter and no lava around it — it can always save itself. */
function secureLanding(dim, spot, s) {
    const x = Math.floor(spot.x);
    const y = Math.floor(spot.y);
    const z = Math.floor(spot.z);
    const put = (p) => {
        try {
            const b = dim.getBlock(p);
            if (!b)
                return;
            const id = takeBuildingBlock(s) ?? safeBlockFor(dim.id);
            b.setType(id);
        }
        catch {
            /* ignore */
        }
    };
    for (const dy of [0, 1]) {
        const cell = { x, y: y + dy, z };
        const id = blockIdAt(dim, cell);
        const c = classify(id);
        if (c === HAZARD || (c !== AIR && c !== PASS && c !== HARD && c !== WATER)) {
            try {
                dim.getBlock(cell)?.setType("minecraft:air");
            }
            catch {
                /* ignore */
            }
        }
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const side = { x: x + dx, y: y + dy, z: z + dz };
            if (LAVA_SET.has(blockIdAt(dim, side)))
                put(side);
        }
    }
    const floor = { x, y: y - 1, z };
    const fid = blockIdAt(dim, floor);
    const fc = classify(fid);
    if (!standable(fc) || fc === HAZARD)
        put(floor);
}
/** Real ground at the wanted distance if possible, else a bit closer. */
function findSpotNear(dim, p, distance) {
    for (const d of [distance, distance * 0.8, distance * 0.6, distance * 0.4, 12]) {
        const spot = findSpot(dim, p.location, d, p);
        if (spot)
            return spot;
    }
    return undefined;
}
function spawnFor(s, p, distance, reason) {
    const dim = p.dimension;
    // following through a portal: always land ~50 blocks out (a block goes under it if that's lava/void)
    let spot = reason === "dimension" ? findSpot(dim, p.location, distance, p) : findSpotNear(dim, p, distance);
    let forced = false;
    if (!spot) {
        spot = forcedSpot(dim, p.location, distance);
        forced = spot !== undefined;
    }
    if (!spot)
        return false;
    secureLanding(dim, spot, s);
    if (forced && buildingCount(s) < 48) {
        // dropped over lava / void: it brought blocks so it can bridge its way out
        invAdd(s, safeBlockFor(dim.id), 48 - buildingCount(s));
    }
    let e;
    try {
        e = dim.spawnEntity(ENTITY_ID, spot);
    }
    catch {
        return false;
    }
    try {
        e.setDynamicProperty(DP_SESSION, s.id);
        e.nameTag = s.name;
    }
    catch {
        /* ignore */
    }
    applySkin(e, s);
    s.entityId = e.id;
    s.dim = dim.id;
    s.loc = { x: spot.x, y: spot.y, z: spot.z };
    s.missingSince = undefined;
    s.leashGraceUntil = reason === "dimension" ? now() + 400 : undefined;
    if (reason === "start")
        beginCountdown(s);
    const hp = s.hp;
    if (reason !== "respawn" && hp > 0 && hp < 20) {
        system.runTimeout(() => {
            try {
                const h = e.getComponent("minecraft:health");
                if (h)
                    h.setCurrentValue(Math.max(1, Math.min(h.effectiveMax, hp)));
            }
            catch {
                /* ignore */
            }
        }, 2);
    }
    runtimes.set(s.id, createRT(s, e));
    markDirty();
    dlog(`${s.name} spawned (${reason}) ${Math.round(distance)} blocks from ${p.name}`);
    if (reason === "respawn" || reason === "start") {
        try {
            p.sendMessage(`§7A hunter named §c${s.name}§7 is coming for you...`);
        }
        catch {
            /* ignore */
        }
    }
    return true;
}
/** Never lose the player: pop back in behind them. */
function leash(rt, p, far) {
    const t = now();
    if (rt.hide && far < 96)
        return; // healing up in its hideout: let it finish first
    if (t - (leashAt.get(rt.s.id) ?? 0) < 40)
        return;
    leashAt.set(rt.s.id, t);
    const spot = findSpotNear(p.dimension, p, CFG.LEASH_TP_DIST);
    if (!spot)
        return;
    secureLanding(p.dimension, spot, rt.s);
    try {
        rt.e.teleport(spot);
    }
    catch {
        return;
    }
    rt.mover.reset();
    rt.mining = undefined;
    rt.seq = undefined;
    rt.gather = undefined;
    rt.golem = undefined;
    rt.hide = undefined;
    rt.tower = undefined;
    rt.retreat = undefined;
    rt.airMaxY = spot.y;
    dlog(`${rt.s.name} caught up with ${p.name}`);
}
function removeEntity(e) {
    try {
        e.remove();
    }
    catch {
        /* ignore */
    }
}
// ---------------------------------------------------------------- kit menu & start countdown
const KIT_LABEL = {
    normal: "§aNormal§r",
    hard: "§6Hard§r (diamond)",
    impossible: "§4Impossible§r (netherite)",
};
function broadcast(msg) {
    try {
        world.sendMessage(msg);
    }
    catch {
        /* ignore */
    }
}
/** 10 second countdown before a new hunter moves (it stands still and can't be hurt meanwhile). */
function beginCountdown(s) {
    s.startAt = now() + CFG.COUNTDOWN * 20;
    s.leashGraceUntil = s.startAt + 600; // don't yank it right onto the player after the head start
    countdownShown.delete(s.id);
    markDirty();
}
function countdownTick(s, t) {
    if (s.startAt === undefined)
        return;
    const left = Math.ceil((s.startAt - t) / 20);
    if (left > 0) {
        if (countdownShown.get(s.id) === left)
            return;
        countdownShown.set(s.id, left);
        const color = left <= 3 ? "§c" : "§e";
        for (const pl of world.getAllPlayers()) {
            try {
                pl.onScreenDisplay.setTitle(`${color}${left}`, {
                    fadeInDuration: 0,
                    stayDuration: 18,
                    fadeOutDuration: 4,
                    subtitle: s.kind === "runner" ? `§7${s.name} is about to start a speedrun...` : `§7${s.name} is getting ready...`,
                });
                pl.playSound(left <= 3 ? "note.pling" : "note.hat", { pitch: left <= 3 ? 1.5 : 1, volume: 1 });
            }
            catch {
                /* ignore */
            }
        }
        return;
    }
    s.startAt = undefined;
    countdownShown.delete(s.id);
    markDirty();
    const runner = s.kind === "runner";
    for (const pl of world.getAllPlayers()) {
        try {
            pl.onScreenDisplay.setTitle(runner ? "§bGO!" : "§4RUN!", {
                fadeInDuration: 0,
                stayDuration: 30,
                fadeOutDuration: 10,
                subtitle: runner ? `§7${s.name}'s run has started — ${RUN_GOAL_LABEL[s.run?.goal ?? "dragon"]}` : `§c${s.name} is hunting you`,
            });
            pl.playSound(runner ? "random.levelup" : "raid.horn", { volume: 1, pitch: 1 });
        }
        catch {
            /* ignore */
        }
    }
}
function chooseKit(s, kit) {
    if (!s.awaitingKit)
        return;
    s.awaitingKit = false;
    applyKit(s, kit);
    menuOpen.delete(s.id);
    menuRetry.delete(s.id);
    broadcast(`§7Hunter §c${s.name}§7 — kit: ${KIT_LABEL[kit]}`);
    // spawned from an egg: it is already standing there, start counting down now
    // (started with the command: the countdown starts once it has arrived)
    if (!s.pending)
        beginCountdown(s);
    markDirty();
    save(true);
}
/** Ask the nearest player which kit the new hunter gets. */
function kitMenuTick(s, t) {
    if (!s.awaitingKit || menuOpen.has(s.id) || t < (menuRetry.get(s.id) ?? 0))
        return;
    // whoever is closest to where it appeared (that's who used the spawn egg / typed the command)
    let viewer;
    let best = Number.POSITIVE_INFINITY;
    for (const pl of world.getAllPlayers()) {
        const d = pl.dimension.id === s.dim ? distH(pl.location, s.loc) : 1e6;
        if (d < best) {
            best = d;
            viewer = pl;
        }
    }
    if (!viewer) {
        chooseKit(s, "normal");
        return;
    }
    menuOpen.set(s.id, t);
    const form = new ActionFormData()
        .title("§l§cHunter Difficulty")
        .body(`Pick what §c${s.name}§r spawns with.\n\nThe hunt starts 10 seconds after you choose.`)
        .button("§2Normal\n§8Starts with nothing")
        .button("§6Hard\n§8Full diamond gear")
        .button("§4Impossible\n§8Full netherite gear");
    form
        .show(viewer)
        .then((r) => {
        menuOpen.delete(s.id);
        if (!sessions.has(s.id) || !s.awaitingKit)
            return;
        if (r.canceled) {
            if (r.cancelationReason === FormCancelationReason.UserBusy) {
                menuRetry.set(s.id, now() + 10); // chat or another screen open: ask again in a moment
                return;
            }
            chooseKit(s, "normal"); // closed without picking
            return;
        }
        chooseKit(s, KITS[r.selection ?? 0] ?? "normal");
    })
        .catch(() => {
        menuOpen.delete(s.id);
        menuRetry.set(s.id, now() + 40);
    });
}
// ---------------------------------------------------------------- main loop
function tickSession(s, t) {
    if (s.kind === "runner" || s.kind === "player") {
        tickRunnerSession(s, t);
        return;
    }
    const p = targetOf(s);
    if (s.awaitingKit)
        kitMenuTick(s, t);
    if (s.respawnAt !== undefined) {
        if (t >= s.respawnAt && p && t % 10 === 0) {
            if (spawnFor(s, p, CFG.RESPAWN_DIST, "respawn"))
                s.respawnAt = undefined;
        }
        return;
    }
    if (s.pending) {
        if (!p || s.awaitingKit)
            return;
        if (t - s.pending.since < 20 || t % 10 !== 0)
            return; // let chunks load
        if (spawnFor(s, p, s.pending.dist, s.pending.reason)) {
            s.pending = undefined;
        }
        else if (++s.pending.tries > 12) {
            s.pending.dist = Math.max(12, s.pending.dist - 10);
            s.pending.tries = 0;
        }
        return;
    }
    const e = s.entityId ? world.getEntity(s.entityId) : undefined;
    if (!alive(e)) {
        runtimes.delete(s.id);
        if (!p)
            return;
        if (watchersOnline()) {
            s.missingSince = undefined; // somebody's watching: it waits where it is
            return;
        }
        if (s.missingSince === undefined)
            s.missingSince = t;
        if (t - s.missingSince >= CFG.MISSING_RECOVER) {
            // unloaded (player flew/teleported away): bring it back near them
            s.missingSince = undefined;
            s.pending = { dist: CFG.MISSING_RECOVER_DIST, since: t - 20, reason: "recover", tries: 0 };
            markDirty();
        }
        return;
    }
    s.missingSince = undefined;
    let rt = runtimes.get(s.id);
    if (!rt || rt.e.id !== e.id) {
        rt = createRT(s, e);
        runtimes.set(s.id, rt);
    }
    countdownTick(s, t);
    const frozen = !!s.awaitingKit || (s.startAt !== undefined && t < s.startAt) || isPaused("hunter");
    if (p && !frozen) {
        if (e.dimension.id !== p.dimension.id) {
            // player changed dimension: follow them, landing ~50 blocks away
            dlog(`${s.name} follows ${p.name} into ${p.dimension.id.replace("minecraft:", "")}`);
            removeEntity(e);
            runtimes.delete(s.id);
            s.entityId = undefined;
            s.pending = { dist: CFG.DIM_FOLLOW_DIST, since: t, reason: "dimension", tries: 0 };
            markDirty();
            return;
        }
        // catch-up teleport only when nobody's watching from creative/spectator (they keep it loaded)
        const graced = s.leashGraceUntil !== undefined && t < s.leashGraceUntil;
        const far = distH(e.location, p.location);
        if (far > (graced ? 60 : CFG.LEASH_MAX) && !watchersOnline())
            leash(rt, p, far);
    }
    const near = p && p.dimension.id === e.dimension.id ? p : undefined;
    tickHunter(rt, near, p ? towerTicks.get(p.id) : undefined, frozen);
    if (t % 20 === 0)
        markDirty();
    if (isDebug() && t % 10 === 0) {
        const shownTo = p ?? world.getAllPlayers()[0];
        try {
            shownTo?.onScreenDisplay.setActionBar(`§c${s.name} §7${rt.mode} | ${rt.planLabel} | hp ${Math.round(s.hp)} | blocks ${buildingCount(s)}` +
                (p ? ` | → ${p.name}` : " | no target"));
        }
        catch {
            /* ignore */
        }
    }
}
export function tickAll() {
    if (!loaded)
        return;
    const t = now();
    for (const s of sessions.values()) {
        try {
            tickSession(s, t);
        }
        catch (err) {
            dlog(`error: ${String(err)}`);
        }
    }
    if (t % 10 === 0)
        syncTargetTags();
    teamTick(t);
    replayTick();
    if (t % CFG.HUD_EVERY === 0)
        runnerHud();
    save();
}
// ---------------------------------------------------------------- entity events
/** Called for every hunter entity that spawns or loads. Keeps exactly one live hunter per session. */
export function reconcile(e) {
    if (!loaded || !alive(e))
        return;
    let sid;
    try {
        sid = e.getDynamicProperty(DP_SESSION);
    }
    catch {
        return;
    }
    if (typeof sid !== "string") {
        adoptNew(e);
        return;
    }
    const s = sessions.get(sid);
    if (!s || s.respawnAt !== undefined || s.pending) {
        removeEntity(e); // session was stopped, or already being replaced
        return;
    }
    const off = s.run?.off;
    const stray = !!s.strays?.includes(e.id);
    if (off || stray) {
        // the body it left behind when that dimension stopped: somebody walked up to it — it carries on
        // from right there (while it's still over there), otherwise it's an old copy
        if (!off || !stray || e.dimension.id !== off.dim) {
            removeEntity(e);
            return;
        }
        s.run.off = undefined;
        s.strays = s.strays.filter((x) => x !== e.id);
        dlog(`${s.name} picks up where it left off`);
    }
    if (s.entityId && s.entityId !== e.id) {
        const cur = world.getEntity(s.entityId);
        if (alive(cur)) {
            removeEntity(e); // stale copy from an old chunk
            return;
        }
    }
    s.entityId = e.id;
    s.missingSince = undefined;
    try {
        e.nameTag = s.name;
    }
    catch {
        /* ignore */
    }
}
/**
 * Spawned from a spawn egg or /summon: start a fresh hunt. It hunts the nearest player who is
 * actually playing, and whoever spawned it picks the kit first (then a 10 second countdown).
 */
function adoptNew(e) {
    if (isRunnerEntity(e)) {
        adoptRunner(e);
        return;
    }
    if (e.typeId === PLAYER_ID) {
        adoptPlayer(e);
        return;
    }
    let target;
    let best = Number.POSITIVE_INFINITY;
    const players = world.getAllPlayers();
    const pool = players.some(huntable) ? players.filter(huntable) : players;
    for (const pl of pool) {
        if (pl.dimension.id !== e.dimension.id)
            continue;
        const d = distH(pl.location, e.location);
        if (d < best) {
            best = d;
            target = pl;
        }
    }
    const s = newSession(newId(), target?.id ?? "", target?.name ?? "", e.dimension.id, e.location);
    s.entityId = e.id;
    s.awaitingKit = true;
    sessions.set(s.id, s);
    try {
        e.setDynamicProperty(DP_SESSION, s.id);
        e.nameTag = s.name;
    }
    catch {
        /* ignore */
    }
    applySkin(e, s);
    runtimes.set(s.id, createRT(s, e));
    markDirty();
    save(true);
    dlog(`new hunter ${s.name} → ${target?.name ?? "nobody yet"}`);
}
function dropEverything(dim, loc, s) {
    const items = [];
    for (const [id, n] of Object.entries(s.inv))
        if (n > 0)
            items.push([id, n]);
    const g = s.gear;
    for (const slot of ["sword", "pickaxe", "axe", "shovel"])
        if (g[slot])
            items.push([toolItem(slot, g[slot]), 1]);
    for (const slot of ["helmet", "chest", "legs", "feet"])
        if (g[slot])
            items.push([armorItem(slot, g[slot]), 1]);
    if (g.shield)
        items.push(["minecraft:shield", 1]);
    if (g.bow)
        items.push(["minecraft:bow", 1]);
    if (g.fns)
        items.push(["minecraft:flint_and_steel", 1]);
    const b = bucketItem(g);
    if (b)
        items.push([b, 1]);
    const at = { x: loc.x, y: loc.y + 0.5, z: loc.z };
    for (const [id, n] of items) {
        let max = 64;
        try {
            max = new ItemStack(id, 1).maxAmount || 64; // ender pearls stack to 16, tools to 1...
        }
        catch {
            continue; // unknown item id
        }
        let left = n;
        while (left > 0) {
            const k = Math.min(left, max);
            left -= k;
            try {
                const it = dim.spawnItem(new ItemStack(id, k), at);
                if (s.kind === "hunter" || !s.kind)
                    it.addTag(DEATH_TAG);
            }
            catch {
                /* ignore */
            }
        }
    }
}
/** Death: drop everything, then a brand-new hunter starts over ~30 blocks from the player. */
export function onHunterDied(dead) {
    let id = "";
    try {
        id = dead.id;
    }
    catch {
        return;
    }
    const s = [...sessions.values()].find((x) => x.entityId === id);
    if (!s)
        return;
    let loc = s.loc;
    try {
        loc = { ...dead.location };
    }
    catch {
        /* use last known */
    }
    let dim;
    try {
        dim = world.getDimension(s.dim);
    }
    catch {
        return;
    }
    dropEverything(dim, loc, s);
    if (s.kind === "runner" || s.kind === "player") {
        // Speedrunners get one life; Players get 3 (a clan whose chief died: no more respawns)
        if (s.kind === "player") {
            onClanDeath(s);
            // a player's Friend always comes back; a clanless bot has only the one life
            if (s.friendOf)
                s.lives = 3;
            else if (s.clan === undefined)
                s.lives = 0;
            else
                s.lives = (s.lives ?? 3) - 1;
        }
        if (s.kind === "runner" || s.lives <= 0) {
            retire(s, s.kind === "runner" ? `§c${s.name} died — Speedrunners don't respawn.` : s.clan === undefined ? `§c${s.name} died — clanless, no second life.` : `§c${s.name} is out of lives.`);
            return;
        }
        if (!s.friendOf)
            broadcast(`§7${s.name} has §f${s.lives}§7 ${s.lives === 1 ? "life" : "lives"} left`);
        onRunnerDied(s, loc, dim);
        return;
    }
    const p = targetOf(s);
    const oldName = s.name;
    resetForRespawn(s);
    runtimes.delete(s.id);
    s.respawnAt = now() + CFG.RESPAWN_DELAY;
    markDirty();
    save(true);
    if (p) {
        try {
            p.sendMessage(`§7${oldName} was slain. §cAnother hunter will be here soon.`);
        }
        catch {
            /* ignore */
        }
    }
}
export function onPlayerTowered(p) {
    towerTicks.set(p.id, now());
}
// ---------------------------------------------------------------- commands
/** /scriptevent hunter:start [normal|hard|impossible] — without a kit, a menu asks for one. */
export function startHunt(p, kit) {
    const s = newSession(newId(), p.id, p.name, p.dimension.id, p.location);
    s.pending = { dist: CFG.RESPAWN_DIST, since: now() - 20, reason: "start", tries: 0 };
    if (kit)
        applyKit(s, kit);
    else
        s.awaitingKit = true;
    sessions.set(s.id, s);
    markDirty();
    save(true);
}
export function stopAll() {
    stopReplays();
    for (const s of sessions.values()) {
        const e = s.entityId ? world.getEntity(s.entityId) : undefined;
        if (alive(e))
            removeEntity(e);
        removeArea(s);
        dropPreload(s);
    }
    for (const dimId of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
        for (const type of [ENTITY_ID, RUNNER_ID, PLAYER_ID]) {
            try {
                for (const e of world.getDimension(dimId).getEntities({ type }))
                    removeEntity(e);
            }
            catch {
                /* ignore */
            }
        }
    }
    runnerTargets.clear();
    parkedRunner.clear();
    sessions.clear();
    runtimes.clear();
    currentTarget.clear();
    menuOpen.clear();
    menuRetry.clear();
    countdownShown.clear();
    for (const p of world.getAllPlayers()) {
        try {
            p.removeTag(TARGET_TAG);
            p.removeTag(RUNNER_TAG);
        }
        catch {
            /* ignore */
        }
    }
    markDirty();
    save(true);
}
/** Testing helper: give every hunter the gear up to a tier (1 wood … 4 diamond) plus some blocks. */
export function skipToTier(tier) {
    let n = 0;
    for (const s of sessions.values()) {
        for (const g of PLAN)
            if (goalTier(g) <= tier)
                applyGoal(g, s.gear);
        if (tier >= 3)
            s.gear.bucket = 2;
        invAdd(s, "minecraft:dirt", 32);
        n++;
    }
    markDirty();
    return n;
}
export function statusLines() {
    const out = [];
    for (const s of sessions.values()) {
        if (s.kind === "player") {
            const rt = runtimes.get(s.id);
            const state = s.respawnAt !== undefined ? "respawning" : s.pending ? "on its way" : rt ? rt.runner?.task || rt.mode : "not loaded";
            out.push(`§a${s.name}§7 [player] ${state} | hp ${Math.round(s.hp)} | deaths ${s.deaths}${s.home?.built ? " | has a house" : ""}${s.clan !== undefined ? " | clan " + clanName(s.clan) + " §7" + (s.clanRole ?? "") : ""} | lives ${s.lives ?? 3}`);
            continue;
        }
        if (s.kind === "runner") {
            const rt = runtimes.get(s.id);
            const R = s.run;
            const state = s.respawnAt !== undefined ? "respawning"
                : R?.off ? `in ${dimLabel(R.off.dim)} (nobody there to see it): ${R.off.task}`
                    : s.pending ? `travelling (${s.pending.reason})` : rt ? rt.runner?.task || rt.mode : "not loaded";
            out.push(`§b${s.name}§7 [speedrunner] ${R ? RUN_GOAL_LABEL[R.goal] : ""} | ${formatTime(R?.elapsed ?? 0)} | ${state} | hp ${Math.round(s.hp)} | deaths ${s.deaths}`);
            continue;
        }
        const rt = runtimes.get(s.id);
        const state = s.awaitingKit ? "waiting for kit" : s.respawnAt !== undefined ? "respawning"
            : s.pending ? `arriving (${s.pending.reason})` : rt ? rt.mode : "not loaded";
        out.push(`§c${s.name}§7 → ${s.targetName || "?"} | ${state} | ${rt?.planLabel ?? ""} | hp ${Math.round(s.hp)} | ` +
            `kit ${s.kit ?? "?"} | deaths ${s.deaths}`);
    }
    if (out.length === 0)
        out.push("§7No hunters or speedrunners. Use a spawn egg, /scriptevent hunter:start or /scriptevent hunter:runner");
    return out;
}
export function playSoundAt(e, id) {
    try {
        sound(e.dimension, id, e.location, 1, 1);
    }
    catch {
        /* ignore */
    }
}
export function reconcileAll() {
    for (const dimId of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
        for (const type of [ENTITY_ID, RUNNER_ID, PLAYER_ID]) {
            try {
                for (const e of world.getDimension(dimId).getEntities({ type }))
                    reconcile(e);
            }
            catch {
                /* ignore */
            }
        }
    }
}
// ================================================================ Speedrunners
export function getGlobalGoal() {
    return globalGoal;
}
export function runnerCount() {
    let n = 0;
    for (const s of sessions.values())
        if (s.kind === "runner")
            n++;
    return n;
}
/** The goal book: every Speedrunner switches to this goal (keeping its gear). */
export function setRunnerGoal(goal) {
    globalGoal = goal;
    try {
        world.setDynamicProperty(WORLD_GOAL_DP, goal);
    }
    catch {
        /* ignore */
    }
    for (const s of sessions.values()) {
        if (s.kind !== "runner" || !s.run)
            continue;
        s.run.goal = goal;
        s.run.dir = undefined;
        const rt = runtimes.get(s.id);
        if (rt?.runner) {
            rt.runner.boss = undefined;
            rt.runner.fight = undefined;
            rt.runner.eyes = undefined;
            rt.runner.portal = undefined;
        }
    }
    broadcast(`§bSpeedrunner goal: §f${RUN_GOAL_LABEL[goal]}`);
    markDirty();
    save(true);
}
/** Hand a player the goal book (unless they already carry one). */
export function giveBook(p) {
    if (!p)
        return;
    try {
        const inv = p.getComponent("minecraft:inventory")?.container;
        if (!inv)
            return;
        for (let i = 0; i < inv.size; i++)
            if (inv.getItem(i)?.typeId === BOOK_ID)
                return;
        inv.addItem(new ItemStack(BOOK_ID, 1));
    }
    catch {
        /* ignore */
    }
}
/** Steve or Alex (the same one every time it respawns or goes through a portal). */
function applySkin(e, s) {
    try {
        e.triggerEvent(s.skin === 1 ? "hunter:skin_alex" : "hunter:skin_steve");
    }
    catch {
        /* ignore */
    }
}
function nearestPlayer(dimId, at) {
    let best;
    let bd = Number.POSITIVE_INFINITY;
    for (const pl of world.getAllPlayers()) {
        if (pl.dimension.id !== dimId)
            continue;
        const d = dist(pl.location, at);
        if (d < bd) {
            bd = d;
            best = pl;
        }
    }
    return best;
}
/** Spawned from its egg / summoned: a new run starts (10 second countdown, like the Hunter). */
function adoptRunner(e) {
    const s = newRunSession(newId(), e.dimension.id, e.location, globalGoal);
    s.entityId = e.id;
    sessions.set(s.id, s);
    try {
        e.setDynamicProperty(DP_SESSION, s.id);
        e.nameTag = s.name;
    }
    catch {
        /* ignore */
    }
    applySkin(e, s);
    runtimes.set(s.id, createRT(s, e));
    beginCountdown(s);
    s.leashGraceUntil = undefined;
    broadcast(`§e${s.name} joined the game`);
    giveBook(nearestPlayer(e.dimension.id, e.location));
    markDirty();
    save(true);
}
/** Spawned from its egg: a new survival Player (no countdown: it just starts living). */
function adoptPlayer(e) {
    const s = newPlayerSession(newId(), e.dimension.id, e.location);
    s.entityId = e.id;
    sessions.set(s.id, s);
    try {
        e.setDynamicProperty(DP_SESSION, s.id);
        e.nameTag = s.name;
    }
    catch {
        /* ignore */
    }
    applySkin(e, s);
    runtimes.set(s.id, createRT(s, e));
    broadcast(`§e${s.name} joined the game`);
    markDirty();
    save(true);
}
/** /scriptevent hunter:player (or the book) — a survival Player appears in front of you. */
export function startPlayer(p, friend = false) {
    const s = newPlayerSession(newId(), p.dimension.id, p.location);
    if (friend) {
        // Friend + AI: this player's companion (follows, protects, gives, builds — always respawns)
        s.friendOf = p.id;
        s.friendName = p.name;
    }
    let spot = p.location;
    try {
        const v = p.getViewDirection();
        spot = { x: p.location.x + v.x * 5, y: p.location.y, z: p.location.z + v.z * 5 };
    }
    catch {
        /* ignore */
    }
    s.run.spawn = { ...s.run.spawn, x: spot.x, z: spot.z };
    s.pending = { dist: 0, since: now(), reason: "start", tries: 0, dim: p.dimension.id, at: spot };
    sessions.set(s.id, s);
    markDirty();
    save(true);
}
/** Every real player in the world gets a starter kit from a Player bot (once each). */
function welcomeAll(bot) {
    for (const p of world.getAllPlayers())
        welcomePlayer(p, bot);
}
const KITTED_DP = "hunter:kitted";
const kitCooldown = new Map();
/**
 * A real player asked the Player bots for something: "diamond" (4-5 of them go mining and bring
 * some back) or "armor" (they make sure this player gets iron armor and tools).
 */
export function requestFromPlayers(p, what) {
    const bots = [...sessions.values()].filter((x) => x.kind === "player" && x.life)
        .map((x) => ({ x, d: x.dim === p.dimension.id ? dist(x.loc, p.location) : 1e7 }))
        .sort((a, b) => a.d - b.d).slice(0, what === "diamond" ? 5 : 2);
    if (bots.length === 0) {
        try {
            p.sendMessage("§7No Player bots around (spawn one with the book or /scriptevent hunter:player).");
        }
        catch {
            /* ignore */
        }
        return;
    }
    for (const { x } of bots) {
        x.life.request = { pid: p.id, name: p.name, what, count: what === "diamond" ? 2 : 0, since: now() };
        broadcast(`<${x.name}> ${what === "diamond" ? `on it ${p.name}, going to mine you some diamonds` : `I'll make you some iron gear ${p.name}`}`);
    }
}
/** A real player joined: a Player bot hands them a basic kit (iron, stone tools, a shield, blocks, food). */
export function welcomePlayer(p, bot, asked = false) {
    if (!asked)
        return false; // (only when they ask for it in chat)
    let kitted = [];
    try {
        const raw = world.getDynamicProperty(KITTED_DP);
        kitted = typeof raw === "string" ? JSON.parse(raw) : [];
    }
    catch {
        kitted = [];
    }
    if (kitted.includes(p.id) && now() - (kitCooldown.get(p.id) ?? -99999) < 12000) {
        try {
            p.sendMessage("§7You got a kit a little while ago — ask again in a few minutes.");
        }
        catch {
            /* ignore */
        }
        return false;
    }
    kitCooldown.set(p.id, now());
    // the closest Player bot does it
    if (!bot) {
        let bd = Number.POSITIVE_INFINITY;
        for (const s of sessions.values()) {
            if (s.kind !== "player")
                continue;
            const d = s.dim === p.dimension.id ? dist(s.loc, p.location) : 1e7;
            if (d < bd) {
                bd = d;
                bot = s;
            }
        }
    }
    if (!bot) {
        try {
            p.sendMessage("§7No Player bots around to give you a kit (spawn one with the book or /scriptevent hunter:player).");
        }
        catch {
            /* ignore */
        }
        return false;
    }
    /** @type {[string, number][]} */
    const kit = [
        ["minecraft:iron_ingot", 6], ["minecraft:stone_sword", 1], ["minecraft:stone_pickaxe", 1], ["minecraft:stone_axe", 1],
        ["minecraft:wooden_shovel", 1], ["minecraft:shield", 1], ["minecraft:cobblestone", 32], ["minecraft:oak_planks", 16],
        ["minecraft:bread", 8], ["minecraft:torch", 8],
    ];
    const brt = runtimes.get(bot.id);
    let tossed = false;
    try {
        // right there: it tosses the stuff over; otherwise it arrives in the inventory
        if (brt && alive(brt.e) && brt.e.dimension.id === p.dimension.id && dist(brt.e.location, p.location) < 24) {
            face(brt.e, p.getHeadLocation());
            for (const [id, n] of kit) {
                const it = p.dimension.spawnItem(new ItemStack(id, n), { x: p.location.x, y: p.location.y + 0.5, z: p.location.z });
                try {
                    it.addTag(THROWN_TAG); // (theirs now: the bots leave it alone)
                }
                catch {
                    /* ignore */
                }
            }
            tossed = true;
        }
        else {
            const c = p.getComponent("minecraft:inventory")?.container;
            for (const [id, n] of kit) {
                const left = c?.addItem(new ItemStack(id, n));
                if (left)
                    p.dimension.spawnItem(left, p.location);
            }
        }
    }
    catch {
        return false;
    }
    kitted.push(p.id);
    try {
        world.setDynamicProperty(KITTED_DP, JSON.stringify(kitted.slice(-200)));
    }
    catch {
        /* ignore */
    }
    broadcast(`<${bot.name}> welcome ${p.name}! ${tossed ? "here, take this" : "left you a starter kit"}: iron, stone tools, a shield, blocks and food`);
    return true;
}
/** /scriptevent hunter:runner — a Speedrunner appears a few blocks in front of you. */
export function startRunner(p) {
    const s = newRunSession(newId(), p.dimension.id, p.location, globalGoal);
    let spot = p.location;
    try {
        const v = p.getViewDirection();
        spot = { x: p.location.x + v.x * 5, y: p.location.y, z: p.location.z + v.z * 5 };
    }
    catch {
        /* ignore */
    }
    s.run.spawn = { ...s.run.spawn, x: spot.x, z: spot.z };
    s.pending = { dist: 0, since: now(), reason: "start", tries: 0, dim: p.dimension.id, at: spot };
    sessions.set(s.id, s);
    giveBook(p);
    markDirty();
    save(true);
}
/** Ground to stand on at (or right around) a spot — like a player's spawn point: never down a hole. */
function groundAt(dim, at, s) {
    const x = Math.floor(at.x);
    const z = Math.floor(at.z);
    const cy = Math.floor(at.y);
    for (let r = 0; r <= 4; r++) {
        for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
                if (Math.max(Math.abs(dx), Math.abs(dz)) !== r)
                    continue;
                const y = scanColumn(dim, x + dx, z + dz, cy);
                if (y !== undefined && y >= cy - 6)
                    return { x: x + dx + 0.5, y, z: z + dz + 0.5 };
            }
        }
    }
    try {
        const top = dim.getTopmostBlock({ x, z });
        if (top && top.y + 1 < dim.heightRange.max && Math.abs(top.y + 1 - cy) <= 12)
            return { x: x + 0.5, y: top.y + 1, z: z + 0.5 };
    }
    catch {
        /* ignore */
    }
    const spot = { x: x + 0.5, y: clamp(Math.floor(at.y), dim.heightRange.min + 2, dim.heightRange.max - 3), z: z + 0.5 };
    secureLanding(dim, spot, s);
    return spot;
}
function frontOf(o, axis) {
    const f = frontCell(o, axis);
    return { x: f.x + 0.5, y: f.y, z: f.z + 0.5 };
}
/** Get the other side ready (portal, End platform, spawn point) and return where it appears. */
function arrive(s, dim, at, reason) {
    const R = s.run;
    switch (reason) {
        case "to_nether": {
            if (R.portalN && portalIntact(dim, R.portalN))
                return frontOf(R.portalN, R.portalN.axis);
            const found = existingPortal(dim, at);
            if (found) {
                R.portalN = found;
                return frontOf(found, found.axis);
            }
            const o = arrivalPortal(dim, at);
            buildPortalAt(dim, o, o.axis, "minecraft:netherrack");
            R.portalN = o;
            return frontOf(o, o.axis);
        }
        case "to_overworld": {
            if (R.portalOW && portalIntact(dim, R.portalOW))
                return frontOf(R.portalOW, R.portalOW.axis);
            const found = existingPortal(dim, at);
            if (found) {
                R.portalOW = found;
                return frontOf(found, found.axis);
            }
            const o = arrivalPortal(dim, at);
            buildPortalAt(dim, o, o.axis, "minecraft:cobblestone");
            R.portalOW = o;
            return frontOf(o, o.axis);
        }
        case "to_end":
            return endPlatform(dim);
        default:
            return groundAt(dim, at, s);
    }
}
/**
 * Its spawn point, moved to the Overworld's if it's in the End (the exit portal sends you home) or
 * somewhere nobody is (a dimension without players doesn't run).
 */
function homeSpawn(R) {
    if (R.spawn.dim === "minecraft:overworld")
        return R.spawn;
    if (R.spawn.dim !== "minecraft:the_end" && playersIn(R.spawn.dim))
        return R.spawn;
    let sp = { x: 0.5, y: 80, z: 0.5 };
    try {
        const d = world.getDefaultSpawnLocation();
        sp = { x: d.x + 0.5, y: d.y > 320 ? 80 : d.y, z: d.z + 0.5 };
    }
    catch {
        /* ignore */
    }
    R.spawn = { ...sp, dim: "minecraft:overworld" };
    return R.spawn;
}
/** Arriving somewhere (another dimension, respawn, first spawn from the command). */
function runnerPending(s, t) {
    const P = s.pending;
    const R = s.run;
    let dim;
    try {
        dim = world.getDimension(P.dim ?? R.spawn.dim);
    }
    catch {
        return;
    }
    if ((P.reason === "respawn" || P.reason === "exit") && (P.dim ?? R.spawn.dim) !== "minecraft:overworld" && !playersIn(dim.id)) {
        const sp = homeSpawn(R);
        P.dim = sp.dim;
        P.at = { x: sp.x, y: sp.y, z: sp.z };
        P.tries = 0;
        return;
    }
    const at = P.at ?? R.spawn;
    if ((P.reason === "to_nether" || P.reason === "to_end") && !playersIn(dim.id)) {
        // nobody over there: that dimension isn't running at all
        s.pending = undefined;
        dropPreload(s);
        startOff(s, dim.id, P.reason, at, t);
        markDirty();
        save(true);
        return;
    }
    if (P.tries === 0) {
        preload(s, dim, at);
        P.tries = 1;
        P.since = t;
    }
    if (!isLoaded(dim, at)) {
        if (t - P.since > 1200)
            P.tries = 0; // try the ticking area again
        return;
    }
    if (t - P.since < 10 || t % 5 !== 0)
        return;
    const spot = arrive(s, dim, at, P.reason);
    let e;
    try {
        e = dim.spawnEntity(s.kind === "player" ? PLAYER_ID : RUNNER_ID, spot);
    }
    catch {
        return;
    }
    try {
        e.setDynamicProperty(DP_SESSION, s.id);
        e.nameTag = s.name;
    }
    catch {
        /* ignore */
    }
    applySkin(e, s);
    s.entityId = e.id;
    s.dim = dim.id;
    s.loc = { ...spot };
    const reason = P.reason;
    s.pending = undefined;
    const hp = s.hp;
    if (reason !== "respawn" && hp > 0 && hp < 20) {
        system.runTimeout(() => {
            try {
                const h = e.getComponent("minecraft:health");
                if (h)
                    h.setCurrentValue(Math.max(1, Math.min(h.effectiveMax, hp)));
            }
            catch {
                /* ignore */
            }
        }, 2);
    }
    runtimes.set(s.id, createRT(s, e));
    dropPreload(s);
    ensureArea(s, dim, spot);
    if (reason === "start") {
        if (s.kind !== "player")
            beginCountdown(s);
        broadcast(`§e${s.name} joined the game`);
    }
    markDirty();
    dlog(`${s.name} arrived (${reason}) in ${dim.id.replace("minecraft:", "")}`);
}
/** Portal travel: it steps in, and comes out on the other side once that's loaded. */
function runnerTransfer(rt, reason) {
    const s = rt.s;
    const R = s.run;
    if (!R)
        return;
    // (its partner, right behind it, goes through too)
    takeMateAlong(rt, reason, runnerTransfer);
    const loc = rt.e.location;
    let dimId = "minecraft:overworld";
    let at = R.spawn;
    switch (reason) {
        case "to_nether":
            dimId = "minecraft:nether";
            at = R.portalN ?? { x: loc.x / 8, y: clamp(loc.y, 40, 100), z: loc.z / 8 };
            break;
        case "to_overworld":
            dimId = "minecraft:overworld";
            at = R.portalOW ?? { x: loc.x * 8, y: 70, z: loc.z * 8 };
            break;
        case "to_end":
            dimId = "minecraft:the_end";
            at = { x: 100, y: 49, z: 0 };
            break;
        case "exit": {
            const sp = homeSpawn(R);
            dimId = sp.dim;
            at = sp;
            break;
        }
    }
    try {
        rt.e.dimension.spawnParticle("minecraft:huge_explosion_emitter", loc);
    }
    catch {
        /* ignore */
    }
    sound(rt.e.dimension, "mob.endermen.portal", loc, 0.6, 0.8);
    try {
        rt.e.remove();
    }
    catch {
        /* ignore */
    }
    runtimes.delete(s.id);
    runnerTargets.delete(s.id);
    parkedRunner.delete(s.id);
    s.entityId = undefined;
    s.pending = { dist: 0, since: now(), reason, tries: 0, dim: dimId, at: { x: at.x, y: at.y, z: at.z } };
    removeArea(s);
    markDirty();
    save(true);
}
setTransferHook(runnerTransfer);
/** A survival player got within 5 blocks (or hit it): fight them until they're 10+ blocks away. */
export function engageRunner(rt, p) {
    if (!rt.runner || !huntable(p))
        return;
    if (rt.runner.engage?.id === p.id && rt.runner.engage.hit)
        return;
    rt.runner.engage = { id: p.id, since: now(), hit: true };
}
const ARMOR_MAT = { leather: 1, chainmail: 2, golden: 2, iron: 3, diamond: 4, netherite: 5 };
/** Armor tier of each piece someone is wearing (0 = nothing). Players: what they wear; our mobs: their gear. */
function armorOf(ent) {
    try {
        if (ent.typeId !== "minecraft:player") {
            const ort = rtForEntityId(ent.id);
            const g = ort?.s.gear;
            return g ? [g.helmet, g.chest, g.legs, g.feet] : [0, 0, 0, 0];
        }
        const eq = ent.getComponent("minecraft:equippable");
        return [EquipmentSlot.Head, EquipmentSlot.Chest, EquipmentSlot.Legs, EquipmentSlot.Feet].map((slot) => {
            const id = eq?.getEquipment(slot)?.typeId ?? "";
            const m = /minecraft:(\w+?)_(helmet|chestplate|leggings|boots)/.exec(id);
            return m ? ARMOR_MAT[m[1]] ?? 0 : 0;
        });
    }
    catch {
        return [0, 0, 0, 0];
    }
}
/**
 * Sizing somebody up: a full set of netherite beats anything short of full diamond, so it stays away
 * from them (unless it has diamond itself). Iron and below: it fights them all the same.
 */
function outclassed(rt, foe) {
    const theirs = armorOf(foe);
    if (!theirs.every((t) => t >= 5))
        return false;
    const g = rt.s.gear;
    return Math.min(g.helmet, g.chest, g.legs, g.feet) < 4;
}
/** Keep away from someone it can't beat (running off like a player would). */
function avoid(rt, foe, t) {
    const RR = rt.runner;
    if (!rt.retreat || t >= rt.retreat.until - 10)
        rt.retreat = { from: { ...foe.location }, until: t + 60, dist: 20 };
    if (RR && RR.avoiding !== foe.id) {
        RR.avoiding = foe.id;
        let who = "";
        try {
            who = foe.typeId === "minecraft:player" ? foe.name : foe.nameTag;
        }
        catch {
            who = "";
        }
        broadcast(`<${rt.s.name}> ${who ? who + " is " : ""}in full netherite... nope`);
        dlog(`${rt.s.name} won't fight ${who || "them"}: full netherite`);
    }
    RR && (RR.engage = undefined);
}
function runnerFoe(rt, t) {
    const RR = rt.runner;
    if (!RR)
        return undefined;
    const e = rt.e;
    const pick = (f) => {
        if (!outclassed(rt, f))
            return f;
        avoid(rt, f, t);
        return undefined;
    };
    if (RR.engage) {
        // (a player, or a Hunter that came for it)
        const p = world.getEntity(RR.engage.id);
        if (!alive(p) || !huntable(p) || !playerAlive(p) || p.dimension.id !== e.dimension.id) {
            RR.engage = undefined;
        }
        else {
            const d = dist(e.location, p.location);
            // somebody who just hit it (an arrow from far away...) gets chased down for a while first
            const revenge = !!RR.engage.hit && t - RR.engage.since < 200 && d < 40;
            if (d > CFG.DISENGAGE_DIST && !revenge) {
                RR.engage.farSince = RR.engage.farSince ?? t;
                if (t - RR.engage.farSince > 40) {
                    RR.engage = undefined;
                    dlog(`${rt.s.name} is back to its run`);
                }
            }
            else
                RR.engage.farSince = undefined;
            if (RR.engage)
                return pick(p);
        }
    }
    for (const pl of world.getAllPlayers()) {
        // (a survival Player isn't looking for a fight: only if someone hits it)
        if (rt.s.kind === "player")
            break;
        if (pl.dimension.id !== e.dimension.id || !huntable(pl) || !playerAlive(pl))
            continue;
        if (dist(e.location, pl.location) <= CFG.ENGAGE_DIST) {
            RR.engage = { id: pl.id, since: t };
            dlog(`${rt.s.name} is fighting ${pl.name}`);
            return pick(pl);
        }
    }
    // a Hunter that's after it and got close: fight it off
    for (const hr of runtimes.values()) {
        if (hr.s.kind === "runner" || currentTarget.get(hr.s.id) !== e.id || !alive(hr.e))
            continue;
        try {
            if (hr.e.dimension.id === e.dimension.id && dist(e.location, hr.e.location) <= CFG.ENGAGE_DIST + 2) {
                RR.engage = { id: hr.e.id, since: t };
                dlog(`${rt.s.name} is fighting off ${hr.s.name}`);
                return pick(hr.e);
            }
        }
        catch {
            /* ignore */
        }
    }
    return undefined;
}
function tickRunnerSession(s, t) {
    const R = s.run;
    if (!R)
        return;
    if (s.respawnAt !== undefined) {
        if (s.kind === "player" && (s.lives ?? 3) <= 0) {
            retire(s, `§c${s.name} won't be back — their clan chief is dead.`);
            return;
        }
        if (t < s.respawnAt)
            return;
        s.respawnAt = undefined;
        s.pending = { dist: 0, since: t, reason: "respawn", tries: 0, dim: R.spawn.dim, at: R.spawn };
    }
    if (R.off) {
        offTick(s, t);
        return;
    }
    if (s.pending) {
        runnerPending(s, t);
        return;
    }
    const e = s.entityId ? world.getEntity(s.entityId) : undefined;
    const here = alive(e);
    // everybody left the Nether / the End: the game stops running that dimension, so the rest of
    // the trip plays out in the background
    const where = here ? e.dimension.id : s.dim;
    if (where !== "minecraft:overworld" && !playersIn(where)) {
        s.missingSince = s.missingSince ?? t;
        if (t - s.missingSince >= (here ? 100 : 60)) {
            if (here) {
                // (still there but nothing runs any more: take it out of the stopped world)
                runtimes.delete(s.id);
                runnerTargets.delete(s.id);
                removeEntity(e);
            }
            strand(s, t, here);
            return;
        }
    }
    else
        s.missingSince = undefined;
    if (!here) {
        // not loaded right now: it never teleports to anyone, it just waits for its chunk
        const old = runtimes.get(s.id);
        if (old?.runner)
            parkedRunner.set(s.id, { eid: old.e.id, runner: old.runner });
        runtimes.delete(s.id);
        runnerTargets.delete(s.id);
        return;
    }
    let rt = runtimes.get(s.id);
    if (!rt || rt.e.id !== e.id) {
        rt = createRT(s, e);
        const parked = parkedRunner.get(s.id);
        if (parked && parked.eid === e.id)
            rt.runner = parked.runner; // carry on where it left off
        parkedRunner.delete(s.id);
        runtimes.set(s.id, rt);
    }
    ensureArea(s, e.dimension, e.location);
    countdownTick(s, t);
    const frozen = (s.startAt !== undefined && t < s.startAt) || isPaused(s.kind);
    const foe = frozen ? undefined : runnerFoe(rt, t);
    if (foe)
        runnerTargets.set(s.id, foe.id);
    else
        runnerTargets.delete(s.id);
    if (!frozen && !(R.won ?? []).includes(R.goal))
        R.elapsed++;
    tickHunter(rt, foe, foe ? towerTicks.get(foe.id) : undefined, frozen);
    if (!frozen)
        naturalRegen(rt, t);
    if (t % 20 === 0)
        markDirty();
}
/** Like a player with a full hunger bar: slowly heals when it hasn't been hurt for a while. */
function naturalRegen(rt, t) {
    if (t % 80 !== 0 || t - rt.lastHurt < 200 || rt.hide)
        return;
    try {
        const h = rt.e.getComponent("minecraft:health");
        if (h && h.currentValue > 0 && h.currentValue < h.effectiveMax)
            h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + 1));
    }
    catch {
        /* ignore */
    }
}
/** Iron, diamond or netherite tools or armor among what it just dropped? */
export function worthRecovering(s) {
    const g = s.gear;
    return [g.sword, g.pickaxe, g.axe, g.shovel, g.helmet, g.chest, g.legs, g.feet].some((t) => t >= 3);
}
/** Gone for good (no more respawns). */
function retire(s, msg) {
    runtimes.delete(s.id);
    runnerTargets.delete(s.id);
    parkedRunner.delete(s.id);
    currentTarget.delete(s.id);
    sessions.delete(s.id);
    s.retired = true;
    broadcast(msg);
    markDirty();
    save(true);
}
function onRunnerDied(s, loc, dim) {
    const R = s.run;
    if (!R)
        return;
    // only worth running back for if it lost real gear (iron, diamond or netherite): wood, stone and
    // gold stuff it can just make again
    if (worthRecovering(s))
        R.deathLoc = { x: loc.x, y: loc.y, z: loc.z, dim: dim.id, at: now() };
    else
        R.deathLoc = undefined;
    if (s.kind === "player")
        onPlayerDied(s);
    resetForRespawn(s);
    runtimes.delete(s.id);
    runnerTargets.delete(s.id);
    parkedRunner.delete(s.id);
    s.respawnAt = now() + CFG.RESPAWN_DELAY;
    markDirty();
    save(true);
}
/** Nobody is left where it is: its body stays behind (the dimension stopped), the trip goes on in the background. */
function strand(s, t, removed = false) {
    // (the body it leaves there is cleaned up if that chunk ever loads again)
    const left = s.entityId ? world.getEntity(s.entityId) : undefined;
    if (s.entityId && (!removed || alive(left)))
        s.strays = [...(s.strays ?? []), s.entityId].slice(-8);
    s.entityId = undefined;
    s.missingSince = undefined;
    parkedRunner.delete(s.id);
    removeArea(s);
    dropPreload(s);
    startOff(s, s.dim, s.dim === "minecraft:the_end" ? "to_end" : "to_nether", s.loc, t);
    markDirty();
    save(true);
}
/** A trip nobody can see: keep the clock running, play out what happens, come back or show up. */
function offTick(s, t) {
    const R = s.run;
    const O = R.off;
    if (!(R.won ?? []).includes(R.goal))
        R.elapsed++;
    if (t % 80 === 0 && s.hp < 20)
        s.hp = Math.min(20, s.hp + 1);
    if (t % 20 === 0)
        markDirty();
    // somebody came after it: from now on it's really there
    if (playersIn(O.dim) && worthShowing(s)) {
        O.seenSince = O.seenSince ?? t;
        if (t - O.seenSince >= 40) {
            R.off = undefined;
            s.pending = { dist: 0, since: t, reason: O.reason, tries: 0, dim: O.dim, at: { ...O.at } };
            dlog(`${s.name}: somebody is in ${dimLabel(O.dim)} now`);
            save(true);
            return;
        }
    }
    else
        O.seenSince = undefined;
    if (offStep(s, t) !== "home")
        return;
    R.off = undefined;
    const exit = O.dim === "minecraft:the_end";
    const home = homeSpawn(R);
    const dim = exit ? home.dim : "minecraft:overworld";
    const at = exit ? home : (R.portalOW ?? home);
    s.pending = { dist: 0, since: t, reason: exit ? "exit" : "to_overworld", tries: 0, dim, at: { x: at.x, y: at.y, z: at.z } };
    save(true);
}
/** The run timer on screen for anyone watching in creative / spectator. */
function runnerHud() {
    const runners = [...runtimes.values()].filter((rt) => rt.s.kind === "runner" || rt.s.kind === "player");
    const offRunners = [...sessions.values()].filter((x) => !!x.run?.off);
    if (runners.length === 0 && offRunners.length === 0)
        return;
    for (const p of world.getAllPlayers()) {
        let mode;
        try {
            mode = p.getGameMode();
        }
        catch {
            mode = undefined;
        }
        if (mode !== GameMode.creative && mode !== GameMode.spectator)
            continue;
        let best;
        let bd = Number.POSITIVE_INFINITY;
        for (const rt of runners) {
            try {
                if (rt.e.dimension.id !== p.dimension.id)
                    continue;
                const d = dist(rt.e.location, p.location);
                if (d < bd) {
                    bd = d;
                    best = rt;
                }
            }
            catch {
                /* ignore */
            }
        }
        if (!best || bd > 96) {
            // nothing to watch here: how the one off in the Nether / the End is doing
            const o = offRunners[0];
            if (!o)
                continue;
            try {
                p.onScreenDisplay.setActionBar(`§b⏱ ${formatTime(o.run.elapsed)} §f${o.name} §7— §d${dimLabel(o.run.off.dim)}§7: ${o.run.off.task}`);
            }
            catch {
                /* ignore */
            }
            continue;
        }
        const R = best.s.run;
        const task = best.runner?.engage ? "§cfighting!" : best.runner?.task || best.planLabel || best.mode;
        try {
            p.onScreenDisplay.setActionBar(best.s.kind === "player"
                ? `§a${best.s.name} §7— ${task} §8| ${Math.round(best.s.hp)}♥`
                : `§b⏱ ${formatTime(R.elapsed)} §f${best.s.name} §7— ${task} §8| ${Math.round(best.s.hp)}♥`);
        }
        catch {
            /* ignore */
        }
    }
}
export { checkOwned };
