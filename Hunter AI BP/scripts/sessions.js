import { ItemStack, system, world } from "@minecraft/server";
import { AIR, HARD, HAZARD, LAVA_SET, PASS, WATER, classify, standable } from "./blocks.js";
import { createRT, tickHunter } from "./brain.js";
import { CFG, DP_SESSION, ENTITY_ID, TARGET_TAG, WORLD_DP } from "./config.js";
import { PLAN, applyGoal, armorItem, bucketItem, goalTier, toolItem } from "./items.js";
import { buildingCount, invAdd, newSession, resetForRespawn, takeBuildingBlock } from "./session.js";
import { alive, blockIdAt, distH, dlog, isDebug, now, sound } from "./util.js";
const sessions = new Map();
const runtimes = new Map();
const towerTicks = new Map();
const leashAt = new Map();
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
export function loadSessions() {
    try {
        const raw = world.getDynamicProperty(WORLD_DP);
        if (typeof raw === "string" && raw.length > 0) {
            const arr = JSON.parse(raw);
            for (const s of arr) {
                if (!s || typeof s.id !== "string")
                    continue;
                s.inv = s.inv ?? {};
                s.deaths = s.deaths ?? 0;
                sessions.set(s.id, s);
            }
        }
    }
    catch {
        /* corrupt data: start clean */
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
    try {
        world.setDynamicProperty(WORLD_DP, JSON.stringify([...sessions.values()]));
    }
    catch {
        /* ignore */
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
export function isHunterEntity(e) {
    try {
        return e.typeId === ENTITY_ID;
    }
    catch {
        return false;
    }
}
function targetOf(s) {
    const players = world.getAllPlayers();
    let p = players.find((pl) => pl.id === s.targetId) ?? players.find((pl) => pl.name === s.targetName);
    if (!p && players.length > 0) {
        // original target is offline: hunt whoever is closest
        let best = Number.POSITIVE_INFINITY;
        for (const pl of players) {
            const d = pl.dimension.id === s.dim ? distH(pl.location, s.loc) : 1e6;
            if (d < best) {
                best = d;
                p = pl;
            }
        }
        if (p) {
            s.targetId = p.id;
            s.targetName = p.name;
            markDirty();
        }
    }
    if (p) {
        try {
            if (!p.hasTag(TARGET_TAG))
                p.addTag(TARGET_TAG);
        }
        catch {
            /* ignore */
        }
    }
    return p;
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
    for (let y = cy + 10; y >= cy - 20; y--) {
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
    s.entityId = e.id;
    s.dim = dim.id;
    s.loc = { x: spot.x, y: spot.y, z: spot.z };
    s.missingSince = undefined;
    s.leashGraceUntil = reason === "dimension" ? now() + 400 : undefined;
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
function leash(rt, p) {
    const t = now();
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
// ---------------------------------------------------------------- main loop
function tickSession(s, t) {
    const p = targetOf(s);
    if (s.respawnAt !== undefined) {
        if (t >= s.respawnAt && p && playerAlive(p) && t % 10 === 0) {
            if (spawnFor(s, p, CFG.RESPAWN_DIST, "respawn"))
                s.respawnAt = undefined;
        }
        return;
    }
    if (s.pending) {
        if (!p || !playerAlive(p))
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
    if (p) {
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
        const graced = s.leashGraceUntil !== undefined && t < s.leashGraceUntil;
        if (distH(e.location, p.location) > (graced ? 60 : CFG.LEASH_MAX))
            leash(rt, p);
    }
    tickHunter(rt, p, p ? towerTicks.get(p.id) : undefined);
    if (t % 20 === 0)
        markDirty();
    if (isDebug() && p && t % 10 === 0) {
        try {
            p.onScreenDisplay.setActionBar(`§c${s.name} §7${rt.mode} | ${rt.planLabel} | hp ${Math.round(s.hp)} | blocks ${buildingCount(s)}`);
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
/** Spawned from a spawn egg or /summon: start a fresh hunt against the nearest player. */
function adoptNew(e) {
    let target;
    let best = Number.POSITIVE_INFINITY;
    for (const pl of world.getAllPlayers()) {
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
    sessions.set(s.id, s);
    try {
        e.setDynamicProperty(DP_SESSION, s.id);
        e.nameTag = s.name;
    }
    catch {
        /* ignore */
    }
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
    const b = bucketItem(g);
    if (b)
        items.push([b, 1]);
    const at = { x: loc.x, y: loc.y + 0.5, z: loc.z };
    for (const [id, n] of items) {
        let left = n;
        while (left > 0) {
            const k = Math.min(left, 64);
            left -= k;
            try {
                dim.spawnItem(new ItemStack(id, k), at);
            }
            catch {
                /* unknown item id or bad stack size: skip */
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
export function startHunt(p) {
    const s = newSession(newId(), p.id, p.name, p.dimension.id, p.location);
    s.pending = { dist: CFG.RESPAWN_DIST, since: now() - 20, reason: "start", tries: 0 };
    sessions.set(s.id, s);
    markDirty();
    save(true);
}
export function stopAll() {
    for (const s of sessions.values()) {
        const e = s.entityId ? world.getEntity(s.entityId) : undefined;
        if (alive(e))
            removeEntity(e);
    }
    for (const dimId of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
        try {
            for (const e of world.getDimension(dimId).getEntities({ type: ENTITY_ID }))
                removeEntity(e);
        }
        catch {
            /* ignore */
        }
    }
    sessions.clear();
    runtimes.clear();
    for (const p of world.getAllPlayers()) {
        try {
            p.removeTag(TARGET_TAG);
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
        const rt = runtimes.get(s.id);
        const state = s.respawnAt !== undefined ? "respawning" : s.pending ? `arriving (${s.pending.reason})` : rt ? rt.mode : "not loaded";
        out.push(`§c${s.name}§7 → ${s.targetName || "?"} | ${state} | ${rt?.planLabel ?? ""} | hp ${Math.round(s.hp)} | deaths ${s.deaths}`);
    }
    if (out.length === 0)
        out.push("§7No hunters. Use a Hunter spawn egg or /scriptevent hunter:start");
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
        try {
            for (const e of world.getDimension(dimId).getEntities({ type: ENTITY_ID }))
                reconcile(e);
        }
        catch {
            /* ignore */
        }
    }
}
