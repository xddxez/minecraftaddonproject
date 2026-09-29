import { EquipmentSlot, system, world } from "@minecraft/server";
import { setBlocking, setKnocked } from "./actions.js";
import { startTeabag } from "./emote.js";
import { defendMate } from "./team.js";
import { strayGhost } from "./replay.js";
import { grant } from "./adv.js";
import { CHEST_BLOCKS } from "./blocks.js";
import { openBook } from "./book.js";
import { markPlayerChest } from "./chests.js";
import { BOOK_ID, CFG, ENTITY_ID, PLAYER_ID, RUNNER_ID } from "./config.js";
import { onGolemDied, onGolemHitHunter, onGolemHurtBy } from "./golem.js";
import { onBotHurtBy } from "./hostiles.js";
import { onOwnerHurt } from "./friend.js";
import { recordKill } from "./scores.js";
import { addKillStreak, clanForget, clanPhase, clanStatusLines, onBaseBlockBroken, onBaseSnowball, onChiefInteract, onClanHurt, onClanKill, onClanPlayerHurt, resetKillStreak, setBaseForNearestChief, setClanPhase } from "./clans.js";
import { holdsAdminStick, onAdminHit, setPaused } from "./admin.js";
import { parseKit } from "./items.js";
import { onRunnerKill } from "./runner.js";
import { RUN_GOALS, RUN_GOAL_LABEL } from "./session.js";
import { allRuntimes, engageRunner, getGlobalGoal, giveBook, isHunterEntity, isRunnerEntity, loadSessions, onHunterDied, onPlayerTowered, reconcile, reconcileAll, rtForEntityId, setRunnerGoal, skipToTier, startHunt, startPlayer, startRunner, statusLines, stopAll, tickAll, welcomePlayer, requestFromPlayers, } from "./sessions.js";
import { isDebug, now, peaceful, setDebug, sound } from "./util.js";
// ---------------------------------------------------------------- the book on first join
world.afterEvents.playerSpawn.subscribe((ev) => {
    if (!ev.initialSpawn)
        return;
    const p = ev.player;
    try {
        if (p.getDynamicProperty("hunter:got_book") === true)
            return;
        system.runTimeout(() => {
            try {
                giveBook(p);
                p.setDynamicProperty("hunter:got_book", true);
                p.sendMessage("§7You got the §bHunter AI book§7: settings (clans on/off), a Friend AI of your own, the scoreboard and more. §8(use it to open)");
            }
            catch {
                /* ignore */
            }
        }, 40);
    }
    catch {
        /* ignore */
    }
});
// ---------------------------------------------------------------- lifecycle
world.afterEvents.entitySpawn.subscribe((ev) => {
    if (isHunterEntity(ev.entity))
        reconcile(ev.entity);
});
world.afterEvents.entityLoad.subscribe((ev) => {
    if (isHunterEntity(ev.entity))
        reconcile(ev.entity);
    else if (strayGhost(ev.entity)) {
        try {
            ev.entity.remove();
        }
        catch {
            /* ignore */
        }
    }
});
function isPlayer(e) {
    try {
        return !!e && e.typeId === "minecraft:player";
    }
    catch {
        return false;
    }
}
/** Which Speedrunner (if any) gets the credit for a kill. */
function creditedRunner(deadId, type, killer) {
    if (killer) {
        try {
            if (isRunnerEntity(killer) || killer.typeId === PLAYER_ID)
                return rtForEntityId(killer.id);
            if (isPlayer(killer) || isHunterEntity(killer))
                return undefined;
        }
        catch {
            /* the killer is gone: fall through */
        }
    }
    // no killer (it fell, burned, got caught in a crystal blast...): whoever was fighting it
    for (const rt of allRuntimes()) {
        if (rt.s.kind === "hunter")
            continue;
        if (rt.golem?.id === deadId || rt.runner?.fight?.id === deadId)
            return rt;
        if (type === "minecraft:ender_dragon" && rt.runner?.end?.phase === "dragon")
            return rt;
    }
    return undefined;
}
world.afterEvents.entityDie.subscribe((ev) => {
    const dead = ev.deadEntity;
    let type = "";
    let id = "";
    try {
        type = dead.typeId;
        id = dead.id;
    }
    catch {
        return;
    }
    // the scoreboard: who killed it (a real player or one of the bots)
    try {
        const k = ev.damageSource.damagingEntity;
        const who = !k ? undefined : isPlayer(k) ? k.name : isHunterEntity(k) ? rtForEntityId(k.id)?.s.name : undefined;
        recordKill(who, type === "minecraft:player" || type === ENTITY_ID || type === RUNNER_ID || type === PLAYER_ID);
    }
    catch {
        /* ignore */
    }
    // kill streaks (a chief is likelier to take in a player with kills), and who a clan was after
    try {
        const k = ev.damageSource.damagingEntity;
        if (isPlayer(k) && k.id !== id)
            addKillStreak(k);
        if (type === "minecraft:player")
            resetKillStreak(dead);
        if (type === PLAYER_ID)
            onClanKill(id, k);
    }
    catch {
        /* ignore */
    }
    clanForget(id);
    if (type === ENTITY_ID || type === RUNNER_ID || type === PLAYER_ID) {
        onHunterDied(dead);
        return;
    }
    let loc;
    try {
        loc = { ...dead.location };
    }
    catch {
        loc = undefined;
    }
    if (type === "minecraft:iron_golem")
        for (const rt of allRuntimes())
            onGolemDied(rt, id, loc);
    let killer;
    try {
        killer = ev.damageSource.damagingEntity;
    }
    catch {
        killer = undefined;
    }
    // one of ours killed a player: teabag
    if (type === "minecraft:player" && killer && loc) {
        try {
            if (isHunterEntity(killer)) {
                const krt = rtForEntityId(killer.id);
                if (krt)
                    startTeabag(krt, loc);
            }
        }
        catch {
            /* ignore */
        }
    }
    const rt = creditedRunner(id, type, killer);
    if (rt)
        onRunnerKill(rt, dead, loc ?? rt.e.location);
});
// ---------------------------------------------------------------- combat bookkeeping
world.afterEvents.entityHurt.subscribe((ev) => {
    const t = now();
    const hurt = ev.hurtEntity;
    const src = ev.damageSource.damagingEntity;
    if (isHunterEntity(hurt)) {
        const rt = rtForEntityId(hurt.id);
        if (!rt)
            return;
        // the admin stick: no harm done, no hard feelings
        if (holdsAdminStick(src)) {
            try {
                const h = hurt.getComponent("minecraft:health");
                if (h)
                    h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + ev.damage));
            }
            catch {
                /* ignore */
            }
            return;
        }
        rt.lastHurt = t;
        // let the knockback play out like it does for a player (nothing steers it until it lands)
        rt.knockUntil = t + 10;
        if (src)
            setKnocked(hurt.id, t + 10);
        if (src && src.typeId === "minecraft:iron_golem")
            onGolemHitHunter(rt, src);
        // a player or a Hunter hit the Speedrunner (sword, arrow, anything): it fights back
        // (a Friend never fights its own player)
        if (rt.s.friendOf && src?.id === rt.s.friendOf) {
            /* its player: no hard feelings */
        }
        else if (rt.s.kind !== "hunter" && (isPlayer(src) || src?.typeId === ENTITY_ID))
            engageRunner(rt, src);
        // a hostile mob hit it: that one gets dealt with
        else if (src && !isPlayer(src) && !isHunterEntity(src))
            onBotHurtBy(rt, src);
        // (and its teammate comes to help)
        if (src && rt.s.kind !== "hunter" && !isHunterEntity(src))
            defendMate(rt, src);
        // clan members: hit back, the guards defend their chief, assassins get caught
        if (src && rt.s.kind === "player")
            onClanHurt(rt, src);
        return;
    }
    // a real player got hurt: their Friend goes for whoever did it
    if (src && isPlayer(hurt)) {
        onOwnerHurt(hurt, src);
        // (a player in a clan: the clan goes for whoever did it)
        onClanPlayerHurt(hurt, src);
    }
    if (src && isHunterEntity(src)) {
        const rt = rtForEntityId(src.id);
        if (rt) {
            rt.lastMeleeHit = t;
            rt.lastSwing = t;
            // it hit a golem: that golem is coming for it now
            if (hurt.typeId === "minecraft:iron_golem")
                onGolemHurtBy(rt, hurt.id);
        }
    }
});
world.afterEvents.entityHitEntity.subscribe((ev) => {
    const t = now();
    const a = ev.damagingEntity;
    const b = ev.hitEntity;
    if (isHunterEntity(a)) {
        const rt = rtForEntityId(a.id);
        if (rt)
            rt.lastSwing = t;
    }
    if (!isHunterEntity(b))
        return;
    const rt = rtForEntityId(b.id);
    if (!rt)
        return;
    // a plain stick: the admin menu for this bot
    if (holdsAdminStick(a)) {
        onAdminHit(a, b);
        return;
    }
    // (a hit on its shield does no damage, but it still noticed who swung at it)
    if (rt.s.kind !== "hunter" && isPlayer(a))
        engageRunner(rt, a);
    if (!rt.blocking)
        return;
    sound(b.dimension, "item.shield.block", b.location, 1, 1);
    if (!isPlayer(a))
        return;
    try {
        const held = a.getComponent("minecraft:equippable")?.getEquipment(EquipmentSlot.Mainhand);
        if (held && held.typeId.endsWith("_axe")) {
            // like vanilla: an axe knocks the shield down for a few seconds
            rt.shieldOffUntil = t + CFG.SHIELD_DISABLE;
            setBlocking(rt, false);
            sound(b.dimension, "random.break", b.location, 0.6, 1.4);
        }
    }
    catch {
        /* ignore */
    }
});
world.afterEvents.projectileHitEntity.subscribe((ev) => {
    const hit = ev.getEntityHit()?.entity;
    if (!hit || !isHunterEntity(hit))
        return;
    const rt = rtForEntityId(hit.id);
    if (!rt)
        return;
    if (rt.blocking) {
        sound(hit.dimension, "item.shield.block", hit.location, 1, 1);
        grant(rt.s, "not_today"); // blocked a projectile with its shield
    }
    let src;
    try {
        src = ev.source;
    }
    catch {
        src = undefined;
    }
    if (rt.s.kind !== "hunter" && isPlayer(src))
        engageRunner(rt, src);
});
// A player placing a block right under their own feet is towering up.
world.afterEvents.playerPlaceBlock.subscribe((ev) => {
    const p = ev.player;
    const b = ev.block.location;
    const l = p.location;
    if (Math.floor(l.x) === b.x && Math.floor(l.z) === b.z && b.y < l.y - 0.4)
        onPlayerTowered(p);
    playerChest(ev.block);
});
// breaking part of a clan's base (its chests, castle, hall): that clan hunts you down
world.afterEvents.playerBreakBlock.subscribe((ev) => {
    try {
        onBaseBlockBroken(ev.player, ev.block.dimension.id, ev.block.location, ev.brokenBlockPermutation.type.id);
    }
    catch {
        /* ignore */
    }
});
/** Chests players place or open are theirs: Speedrunners leave them alone. */
function playerChest(b) {
    try {
        if (CHEST_BLOCKS.includes(b.typeId))
            markPlayerChest(b.dimension.id, b.location);
    }
    catch {
        /* ignore */
    }
}
// ---------------------------------------------------------------- the goal book
const bookOpenedAt = new Map();
function useBook(p) {
    const t = now();
    if (t - (bookOpenedAt.get(p.id) ?? -99) < 10)
        return; // (both events can fire for one click)
    bookOpenedAt.set(p.id, t);
    openBook(p);
}
// the chief's "Place Base Here" snowball, and right-clicking a chief that has no base yet
world.afterEvents.itemUse.subscribe((ev) => {
    try {
        onBaseSnowball(ev.source, ev.itemStack);
    }
    catch {
        /* ignore */
    }
});
const chiefTalk = new Map();
function talkToChief(p, ent) {
    const t = now();
    if (t - (chiefTalk.get(ent.id) ?? -99) < 10)
        return; // (both events can fire for one click)
    chiefTalk.set(ent.id, t);
    onChiefInteract(p, ent);
}
world.afterEvents.playerInteractWithEntity?.subscribe((ev) => {
    try {
        if (ev.target?.typeId === PLAYER_ID)
            talkToChief(ev.player, ev.target);
    }
    catch {
        /* ignore */
    }
});
// (older game versions: the bot's own "talked to" event — the closest player did it)
world.afterEvents.dataDrivenEntityTrigger?.subscribe((ev) => {
    try {
        if (ev.eventId !== "hunter:talked_to")
            return;
        const e = ev.entity;
        let best;
        let bd = 7;
        for (const pl of world.getAllPlayers()) {
            if (pl.dimension.id !== e.dimension.id)
                continue;
            const d = Math.hypot(pl.location.x - e.location.x, pl.location.y - e.location.y, pl.location.z - e.location.z);
            if (d < bd) {
                bd = d;
                best = pl;
            }
        }
        if (best)
            talkToChief(best, e);
    }
    catch {
        /* ignore */
    }
});
world.afterEvents.itemUse.subscribe((ev) => {
    if (ev.itemStack?.typeId !== BOOK_ID)
        return;
    useBook(ev.source);
});
// (right-clicking a block with it opens it too)
world.afterEvents.playerInteractWithBlock.subscribe((ev) => {
    if (ev.isFirstEvent)
        playerChest(ev.block);
    if (ev.itemStack?.typeId !== BOOK_ID || !ev.isFirstEvent)
        return;
    useBook(ev.player);
});
// ---------------------------------------------------------------- commands (/scriptevent)
function parseGoal(msg) {
    const m = msg.trim().toLowerCase();
    if (!m)
        return undefined;
    const alias = {
        dragon: "dragon", ender_dragon: "dragon", enderdragon: "dragon", end: "dragon",
        diamond: "diamond", diamonds: "diamond",
        golem: "golem", iron_golem: "golem", irongolem: "golem",
        warden: "warden",
        elder: "elder", elder_guardian: "elder", guardian: "elder",
        wither: "wither",
    };
    return alias[m] ?? RUN_GOALS.find((g) => g.startsWith(m));
}
system.afterEvents.scriptEventReceive.subscribe((ev) => {
    const src = ev.sourceEntity;
    const p = src && src.typeId === "minecraft:player" ? src : world.getAllPlayers()[0];
    const say = (m) => {
        try {
            if (p)
                p.sendMessage(m);
            else
                world.sendMessage(m);
        }
        catch {
            /* ignore */
        }
    };
    switch (ev.id) {
        case "hunter:start": {
            // optional kit: /scriptevent hunter:start hard   (normal | hard | impossible)
            const kit = parseKit(ev.message);
            if (peaceful()) {
                say("§cThe Hunter is a monster: Peaceful removes it. Set the difficulty to Easy or harder first.");
                break;
            }
            if (p) {
                startHunt(p, kit);
                say(kit ? `§cA hunter has been released. §7(kit: ${kit})` : "§cA hunter is coming — pick its kit.");
            }
            break;
        }
        case "hunter:runner":
            // /scriptevent hunter:runner [goal]
            if (p) {
                const g = parseGoal(ev.message);
                if (g && g !== getGlobalGoal())
                    setRunnerGoal(g);
                startRunner(p);
                say(`§bA Speedrunner is joining. §7Goal: ${RUN_GOAL_LABEL[getGlobalGoal()]}`);
            }
            break;
        case "hunter:kit":
            if (p)
                welcomePlayer(p, undefined, true);
            break;
        case "hunter:diamonds":
            if (p)
                requestFromPlayers(p, "diamond");
            break;
        case "hunter:player":
            // /scriptevent hunter:player — a survival Player that plays the game forever
            if (p) {
                startPlayer(p);
                say("§aA Player is joining the world.");
            }
            break;
        case "hunter:goal": {
            const g = parseGoal(ev.message);
            if (g)
                setRunnerGoal(g);
            else
                say(`§7Goals: ${RUN_GOALS.join(", ")} §8(now: ${getGlobalGoal()})`);
            break;
        }
        case "hunter:book":
            if (p) {
                giveBook(p);
                openBook(p);
            }
            break;
        case "hunter:stop":
            stopAll();
            say("§7All hunters and speedrunners removed.");
            break;
        case "hunter:debug":
            setDebug(!isDebug());
            say(`§7Hunter debug ${isDebug() ? "on" : "off"}`);
            break;
        case "hunter:skip": {
            const tier = Math.max(1, Math.min(4, parseInt(ev.message, 10) || 3));
            const n = skipToTier(tier);
            say(`§7Gave ${n} mob(s) ${["", "wood", "stone", "iron", "diamond"][tier]} gear.`);
            break;
        }
        case "hunter:phase": {
            // /scriptevent hunter:phase 1|2|3
            const n = parseInt(ev.message, 10);
            if (n >= 1 && n <= 3)
                setClanPhase(n);
            else
                say(`§7Clan phase: Day ${clanPhase()} §8(/scriptevent hunter:phase 1|2|3)`);
            break;
        }
        case "hunter:setbase":
            // the closest chief without a base settles right where you stand
            if (p)
                setBaseForNearestChief(p);
            break;
        case "hunter:pause":
        case "hunter:unpause": {
            // /scriptevent hunter:pause [hunters|speedrunners|players|all]
            const m = ev.message.trim().toLowerCase();
            const kind = m === "" || m === "all" ? "all" : m.startsWith("h") ? "hunter" : m.startsWith("s") || m.startsWith("r") ? "runner" : "player";
            setPaused(kind, ev.id === "hunter:pause");
            break;
        }
        case "hunter:clans":
            for (const line of clanStatusLines())
                say(line);
            break;
        case "hunter:status":
            for (const line of statusLines())
                say(line);
            break;
    }
});
// ---------------------------------------------------------------- start up
system.runTimeout(() => {
    loadSessions();
    reconcileAll();
    system.runInterval(tickAll, 1);
}, 20);

// asking the Player bots for things in chat: "kit" (a starter kit) or "diamonds" (a few of them go
// mining and bring you some). Chat events need Beta APIs; /scriptevent hunter:kit and
// /scriptevent hunter:diamonds work either way.
function chatRequest(pl, text) {
    const m = String(text).toLowerCase();
    if (/\bkit\b/.test(m))
        system.run(() => welcomePlayer(pl, undefined, true));
    else if (/diamond/.test(m))
        system.run(() => requestFromPlayers(pl, "diamond"));
}
try {
    /** @type {any} */ (world.afterEvents).chatSend.subscribe((ev) => chatRequest(ev.sender, ev.message));
}
catch {
    /* (no Beta APIs: scriptevents only) */
}
