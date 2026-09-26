import { EquipmentSlot, system, world } from "@minecraft/server";
import { setBlocking } from "./actions.js";
import { CFG, ENTITY_ID } from "./config.js";
import { onGolemDied, onGolemHitHunter } from "./golem.js";
import { allRuntimes, isHunterEntity, loadSessions, onHunterDied, onPlayerTowered, reconcile, reconcileAll, rtForEntityId, skipToTier, startHunt, statusLines, stopAll, tickAll, } from "./sessions.js";
import { isDebug, now, setDebug, sound } from "./util.js";
// ---------------------------------------------------------------- hunter lifecycle
world.afterEvents.entitySpawn.subscribe((ev) => {
    if (isHunterEntity(ev.entity))
        reconcile(ev.entity);
});
world.afterEvents.entityLoad.subscribe((ev) => {
    if (isHunterEntity(ev.entity))
        reconcile(ev.entity);
});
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
    if (type === ENTITY_ID) {
        onHunterDied(dead);
        return;
    }
    if (type === "minecraft:iron_golem") {
        let loc;
        try {
            loc = { ...dead.location };
        }
        catch {
            loc = undefined;
        }
        for (const rt of allRuntimes())
            onGolemDied(rt, id, loc);
    }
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
        rt.lastHurt = t;
        rt.knockUntil = t + 8; // let knockback play out
        if (src && src.typeId === "minecraft:iron_golem")
            onGolemHitHunter(rt, src);
        return;
    }
    if (src && isHunterEntity(src)) {
        const rt = rtForEntityId(src.id);
        if (rt) {
            rt.lastMeleeHit = t;
            rt.lastSwing = t;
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
    if (!rt || !rt.blocking)
        return;
    sound(b.dimension, "item.shield.block", b.location, 1, 1);
    if (a.typeId !== "minecraft:player")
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
    if (rt && rt.blocking)
        sound(hit.dimension, "item.shield.block", hit.location, 1, 1);
});
// A player placing a block right under their own feet is towering up.
world.afterEvents.playerPlaceBlock.subscribe((ev) => {
    const p = ev.player;
    const b = ev.block.location;
    const l = p.location;
    if (Math.floor(l.x) === b.x && Math.floor(l.z) === b.z && b.y < l.y - 0.4)
        onPlayerTowered(p);
});
// ---------------------------------------------------------------- commands (/scriptevent)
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
        case "hunter:start":
            if (p) {
                startHunt(p);
                say("§cA hunter has been released.");
            }
            break;
        case "hunter:stop":
            stopAll();
            say("§7All hunters removed.");
            break;
        case "hunter:debug":
            setDebug(!isDebug());
            say(`§7Hunter debug ${isDebug() ? "on" : "off"}`);
            break;
        case "hunter:skip": {
            const tier = Math.max(1, Math.min(4, parseInt(ev.message, 10) || 3));
            const n = skipToTier(tier);
            say(`§7Gave ${n} hunter(s) ${["", "wood", "stone", "iron", "diamond"][tier]} gear.`);
            break;
        }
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
