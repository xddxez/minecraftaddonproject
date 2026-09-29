import { ItemStack, world } from "@minecraft/server";
import { swing } from "./actions.js";
import { CFG } from "./config.js";
import { diamondUpgrade } from "./items.js";
import { takeItem } from "./pickup.js";
import { allRuntimes, engageRunner, runtimeOf, rtForEntityId, say } from "./sessions.js";
import { inv, invAdd, invTake } from "./session.js";
import { travelTo } from "./travel.js";
import { alive, dist, distH, dlog, now, sound } from "./util.js";
/**
 * Friend + AI: a Player bot that belongs to one real player (spawned from the book).
 *  - sticks within 45 blocks of its player; further than that it digs / builds its way back
 *  - protects its player first: goes for anything that hurts them and for hostile mobs close to them
 *  - hands its player the diamonds and iron it gets (golem iron too); what the player throws back to
 *    it, it keeps and uses itself. Anything the player throws at it is a gift.
 *  - builds a house (bed inside) and sets its player's spawn at that bed
 *  - always respawns (next to its player), never joins a clan
 */
const DIAMOND = "minecraft:diamond";
const IRON = ["minecraft:iron_ingot", "minecraft:raw_iron"];
export function friendOwner(s) {
    if (!s.friendOf)
        return undefined;
    try {
        return world.getAllPlayers().find((p) => p.id === s.friendOf);
    }
    catch {
        return undefined;
    }
}
function kept(s, id) {
    s.friendKept = s.friendKept ?? {};
    // (never more than it actually has: it may have used some)
    const k = Math.min(s.friendKept[id] ?? 0, inv(s, id));
    s.friendKept[id] = k;
    return k;
}
/** The diamonds a Friend may use for its own gear: only what its player gave back to it. */
export function friendSpareDiamonds(s) {
    return kept(s, DIAMOND);
}
/** Diamonds → gear for any bot (a Friend only with its own diamonds). */
export function upgradeDiamonds(s) {
    if (s.clan !== undefined && (s.clanRole === "miner" || s.clanRole === "chief")) {
        // a clan's miners (and its chief) turn diamonds into armor for the whole clan — only a diamond
        // sword and pickaxe are theirs to make on the spot
        const made = [];
        for (const [slot, cost] of [["sword", 2], ["pickaxe", 3]]) {
            if (s.gear[slot] < 4 && inv(s, DIAMOND) >= cost + 4) {
                invTake(s, DIAMOND, cost);
                s.gear[slot] = 4;
                made.push(slot);
            }
        }
        return made;
    }
    const before = inv(s, DIAMOND);
    const made = diamondUpgrade(s, s.friendOf ? friendSpareDiamonds(s) : undefined);
    if (s.friendOf && s.friendKept)
        s.friendKept[DIAMOND] = Math.max(0, (s.friendKept[DIAMOND] ?? 0) - (before - inv(s, DIAMOND)));
    return made;
}
function task(rt, label) {
    if (rt.runner)
        rt.runner.task = label;
}
/** One tick of being a Friend. True when that took care of this tick. */
export function friendTask(rt) {
    const s = rt.s;
    if (!s.friendOf)
        return false;
    const p = friendOwner(s);
    if (!p)
        return false; // (its player is offline: it just lives)
    const e = rt.e;
    const t = now();
    if (t % 100 === 0) {
        // it respawns next to its player
        s.run.spawn = { x: p.location.x, y: p.location.y, z: p.location.z, dim: p.dimension.id };
        const tag = `§a${s.name} §7(${p.name}'s friend)`;
        try {
            if (e.nameTag !== tag)
                e.nameTag = tag;
        }
        catch {
            /* ignore */
        }
    }
    // another dimension, or really far (teleported / flew): catch up
    if (p.dimension.id !== e.dimension.id || distH(p.location, e.location) > 200) {
        try {
            e.teleport({ x: p.location.x + 2, y: p.location.y, z: p.location.z + 2 }, { dimension: p.dimension });
            rt.mover.reset();
        }
        catch {
            /* ignore */
        }
        return true;
    }
    gifts(rt, p);
    if (t % 10 === 0)
        guard(rt, p);
    houseCare(rt, p);
    const d = distH(e.location, p.location);
    if (giveTask(rt, p, d))
        return true;
    // never more than 45 blocks away (it starts back and walks right up)
    if (d > CFG.FRIEND_RANGE || (rt.friendBack && d > 10)) {
        rt.friendBack = true;
        task(rt, `coming to ${p.name}`);
        travelTo(rt, p.location, `friend:${Math.floor(p.location.x / 4)},${Math.floor(p.location.z / 4)}`, { r: 5, dy: 6 });
        return true;
    }
    rt.friendBack = false;
    return false;
}
/** Nothing else to do: hang around its player. */
export function friendIdle(rt) {
    const p = friendOwner(rt.s);
    if (!p || p.dimension.id !== rt.e.dimension.id)
        return false;
    const d = distH(rt.e.location, p.location);
    task(rt, `with ${p.name}`);
    if (d > 6)
        travelTo(rt, p.location, "friend-idle", { r: 4, dy: 4 });
    return true;
}
/** Things its player throws at it: gifts. Iron and diamonds it keeps for itself from then on. */
function gifts(rt, p) {
    const t = now();
    if (t % 5 !== 0 || rt.golem || dist(p.location, rt.e.location) > 16)
        return;
    let items;
    try {
        items = rt.e.dimension.getEntities({ type: "minecraft:item", location: rt.e.location, maxDistance: 3 });
    }
    catch {
        return;
    }
    for (const it of items) {
        let id = "";
        let n = 0;
        try {
            if (dist(it.location, p.location) > 12)
                continue;
            const st = it.getComponent("minecraft:item")?.itemStack;
            id = st?.typeId ?? "";
            n = st?.amount ?? 0;
        }
        catch {
            continue;
        }
        if (!id)
            continue;
        const before = inv(rt.s, id);
        if (!takeItem(rt, it))
            continue;
        if (id === DIAMOND || IRON.includes(id)) {
            rt.s.friendKept = rt.s.friendKept ?? {};
            rt.s.friendKept[id] = (rt.s.friendKept[id] ?? 0) + Math.max(n, inv(rt.s, id) - before);
        }
        say(`<${rt.s.name}> thanks ${p.name}!`);
        rt.giveAt = t + 400; // (not handing it straight back)
    }
}
/** Hostile mobs close to its player: it goes for them first. */
function guard(rt, p) {
    let best;
    let bd = 10;
    try {
        for (const m of p.dimension.getEntities({ families: ["monster"], location: p.location, maxDistance: 10 })) {
            if (m.typeId.startsWith("hunter:") || m.typeId === "minecraft:enderman" || m.typeId === "minecraft:zombie_pigman")
                continue;
            const d = dist(m.location, p.location);
            if (d < bd) {
                bd = d;
                best = m;
            }
        }
    }
    catch {
        return;
    }
    if (best)
        rt.mobRevenge = { id: best.id, until: now() + 100 };
}
/** Its player got hurt: whoever did it is next. */
export function onOwnerHurt(p, src) {
    if (!src)
        return;
    for (const rt of friendsOf(p)) {
        if (src.id === rt.e.id)
            continue;
        let bot;
        try {
            bot = rtForEntityId(src.id);
        }
        catch {
            bot = undefined;
        }
        if (bot || src.typeId === "minecraft:player")
            engageRunner(rt, src);
        else
            rt.mobRevenge = { id: src.id, until: now() + 200 };
    }
}
function friendsOf(p) {
    const out = [];
    for (const rt of allFriendRuntimes())
        if (rt.s.friendOf === p.id && alive(rt.e))
            out.push(rt);
    return out;
}
function allFriendRuntimes() {
    return [...allRuntimes()].filter((rt) => rt.s.friendOf);
}
/** Walk over and hand its player the diamonds and iron it has (keeping what it needs / was given). */
function giveTask(rt, p, d) {
    const s = rt.s;
    const t = now();
    if (t < (rt.giveAt ?? 0))
        return false;
    const g = s.gear;
    const dia = inv(s, DIAMOND) - kept(s, DIAMOND);
    // (it keeps enough iron for its own iron pickaxe and sword: it needs those to get more)
    const reserve = (g.pickaxe < 3 ? 3 : 0) + (g.sword < 3 ? 2 : 0);
    const ironHave = IRON.reduce((a, id) => a + inv(s, id) - kept(s, id), 0);
    const iron = ironHave - reserve;
    if (dia <= 0 && iron <= 0)
        return false;
    if (d > 3.5) {
        if (d > CFG.FRIEND_RANGE + 10)
            return false;
        task(rt, `bringing ${p.name} ${dia > 0 ? "diamonds" : "iron"}`);
        travelTo(rt, p.location, "friend-give", { r: 2.5, dy: 3 });
        return true;
    }
    let con;
    try {
        con = p.getComponent("minecraft:inventory")?.container;
    }
    catch {
        con = undefined;
    }
    if (!con)
        return false;
    const handed = [];
    const hand = (id, n) => {
        if (n <= 0)
            return 0;
        let rest;
        try {
            rest = con.addItem(new ItemStack(id, n));
        }
        catch {
            return 0;
        }
        const moved = n - (rest?.amount ?? 0);
        if (moved > 0)
            invTake(s, id, moved);
        return moved;
    };
    const dn = hand(DIAMOND, Math.min(64, dia));
    if (dn > 0)
        handed.push(`${dn} diamond${dn === 1 ? "" : "s"}`);
    let ironLeft = iron;
    for (const id of ["minecraft:iron_ingot", "minecraft:raw_iron"]) {
        const n = Math.min(ironLeft, inv(s, id) - kept(s, id), 64);
        const moved = hand(id, n);
        ironLeft -= moved;
        if (moved > 0)
            handed.push(`${moved} ${id === "minecraft:iron_ingot" ? "iron" : "raw iron"}`);
    }
    rt.giveAt = t + 200;
    if (handed.length > 0) {
        try {
            swing(rt);
            sound(rt.e.dimension, "random.pop", p.location, 0.8, 1.2);
        }
        catch {
            /* ignore */
        }
        say(`<${s.name}> here ${p.name}, ${handed.join(" and ")} for you`);
    }
    return true;
}
/** The house: always with a bed in it, and its player's spawn goes there once it's up. */
function houseCare(rt, p) {
    const s = rt.s;
    const H = s.home;
    if (!H)
        return;
    if (!H.built) {
        if (inv(s, "minecraft:bed") < 1)
            invAdd(s, "minecraft:bed", 1); // (it makes sure there'll be a bed)
        return;
    }
    if (s.friendHouseDone)
        return;
    s.friendHouseDone = true;
    try {
        const bed = H.bed ?? { x: H.x + 1, y: H.y + 1, z: H.z + 4 };
        p.setSpawnPoint({ dimension: world.getDimension(H.dim), x: bed.x, y: bed.y, z: bed.z });
    }
    catch {
        /* ignore */
    }
    say(`<${s.name}> ${p.name}, I built you a house — your bed's inside, you'll wake up there`);
    dlog(`${s.name} built a house for ${p.name}`);
}
export { runtimeOf };
