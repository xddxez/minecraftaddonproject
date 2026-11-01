import { EquipmentSlot, system, world } from "@minecraft/server";
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui";
import { ADMIN_ROLES, adminNewClan, adminRemoveFromClan, adminSetClan, adminSetRole, clanLabel, clanList, clanOf } from "./clans.js";
import { allRuntimes, rtForEntityId } from "./sessions.js";
import { alive, now } from "./util.js";
import { vitalsLabel } from "./vitals.js";
/**
 * The admin stick: hit any of the bots with a plain stick and a menu opens — make it a chief, put it
 * in a clan, give it a job, take it out of its clan, teleport it to you (or you to it), pause.
 * Pausing comes in three kinds: Hunters, Speedrunners and AI Players (the book has it too).
 */
const PAUSE_DP = "hunter:paused_v1";
let paused;
const KIND_LABEL = { hunter: "Hunters", runner: "Speedrunners", player: "AI Players" };
function loadPause() {
    if (paused)
        return paused;
    paused = { hunter: false, runner: false, player: false };
    try {
        const raw = world.getDynamicProperty(PAUSE_DP);
        if (typeof raw === "string")
            paused = { ...paused, ...JSON.parse(raw) };
    }
    catch {
        /* not paused */
    }
    return paused;
}
/** Is this kind of bot paused ("hunter", "runner" or "player")? */
export function isPaused(kind) {
    return !!loadPause()[kind];
}
export function setPaused(kind, on) {
    loadPause();
    const kinds = kind === "all" ? ["hunter", "runner", "player"] : [kind];
    for (const k of kinds)
        paused[k] = on;
    try {
        world.setDynamicProperty(PAUSE_DP, JSON.stringify(paused));
    }
    catch {
        /* ignore */
    }
    const what = kind === "all" ? "Everything" : KIND_LABEL[kind];
    try {
        world.sendMessage(`§e${what} ${on ? "§cpaused" : "§aunpaused"}§e.`);
    }
    catch {
        /* ignore */
    }
}
/** A player hitting with a plain stick: that's the admin stick. */
export function holdsAdminStick(p) {
    try {
        if (!p || p.typeId !== "minecraft:player")
            return false;
        const held = p.getComponent("minecraft:equippable")?.getEquipment(EquipmentSlot.Mainhand);
        return held?.typeId === "minecraft:stick";
    }
    catch {
        return false;
    }
}
function tell(p, m) {
    try {
        p.sendMessage(m);
    }
    catch {
        /* ignore */
    }
}
function show(p, form, then, retry, tries = 0) {
    form.show(p).then((r) => {
        if (r.canceled) {
            if (r.cancelationReason === FormCancelationReason.UserBusy && tries < 6)
                system.runTimeout(() => retry(tries + 1), 10);
            return;
        }
        then(r.selection ?? -1);
    }).catch(() => undefined);
}
const lastOpen = new Map();
/** The stick hit one of our bots. */
export function onAdminHit(p, ent) {
    const t = now();
    if (t - (lastOpen.get(p.id) ?? -99) < 10)
        return; // (both hit events fire for one swing)
    lastOpen.set(p.id, t);
    const rt = rtForEntityId(ent.id);
    if (rt)
        system.run(() => botMenu(p, rt.s.id));
}
function kindName(s) {
    return s.kind === "hunter" ? "Hunter" : s.kind === "runner" ? "Speedrunner" : "AI Player";
}
function liveRt(sid) {
    for (const rt of allRuntimes())
        if (rt.s.id === sid && alive(rt.e))
            return rt;
    return undefined;
}
function botMenu(p, sid, tries = 0) {
    const rt = liveRt(sid);
    if (!rt) {
        tell(p, "§7That bot isn't around any more.");
        return;
    }
    const s = rt.s;
    const acts = [];
    const add = (label, icon, fn) => acts.push({ label, icon, fn });
    add("§1Teleport it to me", "textures/items/ender_pearl", () => tpToMe(p, sid));
    add("§1Teleport me to it", "textures/items/ender_eye", () => tpMeTo(p, sid));
    if (s.kind === "player") {
        add("§6Make it a Chief\n§8of a brand new clan", "textures/items/gold_ingot", () => result(p, adminNewClan(s), (n) => `§a${s.name} is the chief of ${n}§a.`));
        if (clanOf(s) && s.clanRole !== "chief")
            add("§6Make it the Chief\n§8of its own clan", "textures/items/gold_nugget", () => result(p, adminSetRole(s, "chief"), (n) => `§a${s.name} leads ${n}§a now.`));
        add("§2Put it in a clan…\n§8and pick its job", "textures/items/banner_pattern", () => clanMenu(p, sid));
        if (clanOf(s))
            add("§2Change its job…", "textures/items/iron_pickaxe", () => roleMenu(p, sid));
        if (clanOf(s))
            add("§4Take it out of its clan", "textures/items/barrier", () => result(p, adminRemoveFromClan(s), (n) => `§7${s.name} left ${n}§7.`));
    }
    add("§0Pause / unpause…", "textures/items/clock_item", () => pauseMenu(p));
    const form = new ActionFormData()
        .title(`§l${s.name}`)
        .body(`§7${kindName(s)}${clanLabel(s) ? ` · ${clanLabel(s)}` : ""}\n§7${vitalsLabel(s)}\n§8${rt.runner?.task ?? rt.mode ?? ""}${isPaused(s.kind) ? "\n§c(paused)" : ""}`);
    for (const a of acts)
        form.button(a.label, a.icon);
    show(p, form, (i) => acts[i]?.fn(), (n) => botMenu(p, sid, n), tries);
}
function result(p, r, ok) {
    tell(p, r.err ? `§c${r.err}` : ok(r.name));
}
function clanMenu(p, sid, tries = 0) {
    const rt = liveRt(sid);
    if (!rt)
        return;
    const list = clanList();
    const form = new ActionFormData().title("§lPut it in a clan").body(list.length ? "§7Which clan?" : "§7No clans yet — make it a chief first.");
    for (const c of list)
        form.button(`${c.name}\n§8${c.members} member${c.members === 1 ? "" : "s"}${c.fallen ? " (fallen)" : ""}`);
    form.button("§6A new clan (as its chief)");
    show(p, form, (i) => {
        if (i === list.length) {
            result(p, adminNewClan(rt.s), (n) => `§a${rt.s.name} is the chief of ${n}§a.`);
            return;
        }
        const c = list[i];
        if (!c)
            return;
        roleMenu(p, sid, 0, c.id);
    }, (n) => clanMenu(p, sid, n), tries);
}
const ROLE_ICON = { chief: "textures/items/gold_ingot", knight: "textures/items/iron_sword", miner: "textures/items/iron_pickaxe",
    builder: "textures/blocks/cobblestone", spy: "textures/items/spyglass", trapper: "textures/blocks/tnt_side" };
const ROLE_HINT = { chief: "leads the clan", knight: "guards the chief", miner: "ores, armor for everyone, the bunker",
    builder: "castle, hall, houses", spy: "goes undercover in an enemy clan", trapper: "TNT under enemy chests" };
function roleMenu(p, sid, tries = 0, clanId) {
    const rt = liveRt(sid);
    if (!rt)
        return;
    const roles = ["chief", ...ADMIN_ROLES];
    const form = new ActionFormData().title("§lPick its job").body(`§7${rt.s.name}`);
    for (const r of roles)
        form.button(`§0${r[0].toUpperCase()}${r.slice(1)}\n§8${ROLE_HINT[r]}`, ROLE_ICON[r]);
    show(p, form, (i) => {
        const role = roles[i];
        if (!role)
            return;
        const r = clanId !== undefined ? adminSetClan(rt.s, clanId, role) : adminSetRole(rt.s, role);
        result(p, r, (n) => `§a${rt.s.name} is a ${role} in ${n}§a.`);
    }, (n) => roleMenu(p, sid, n, clanId), tries);
}
export function pauseMenu(p, tries = 0) {
    const kinds = ["hunter", "runner", "player"];
    const form = new ActionFormData().title("§lPause").body("§7Paused bots stand still and do nothing until you unpause them.");
    for (const k of kinds)
        form.button(`${isPaused(k) ? "§2Unpause" : "§4Pause"} ${KIND_LABEL[k]}\n§8${isPaused(k) ? "paused now" : "running"}`, isPaused(k) ? "textures/items/clock_item" : "textures/blocks/barrier");
    form.button("§4Pause everything");
    form.button("§2Unpause everything");
    show(p, form, (i) => {
        if (i >= 0 && i < 3)
            setPaused(kinds[i], !isPaused(kinds[i]));
        else if (i === 3)
            setPaused("all", true);
        else if (i === 4)
            setPaused("all", false);
    }, (n) => pauseMenu(p, n), tries);
}
/** The book's admin page: pause, and teleporting any bot (to you or you to it). */
export function adminMenu(p, tries = 0) {
    const form = new ActionFormData().title("§lAdmin").body("§7Tip: hit any bot with a plain §fstick§7 to set its clan, chief and job, or teleport it.")
        .button("§0Pause / unpause…", "textures/items/clock_item")
        .button("§1Teleport a bot…", "textures/items/ender_pearl");
    show(p, form, (i) => {
        if (i === 0)
            pauseMenu(p);
        if (i === 1)
            botList(p);
    }, (n) => adminMenu(p, n), tries);
}
function botList(p, tries = 0) {
    const bots = [...allRuntimes()].filter((rt) => alive(rt.e));
    const form = new ActionFormData().title("§lTeleport a bot").body(bots.length ? "§7Pick one:" : "§7No bots are loaded right now.");
    for (const rt of bots)
        form.button(`${rt.s.name}\n§8${kindName(rt.s)}${clanLabel(rt.s) ? ` · ${clanLabel(rt.s)}` : ""}`);
    show(p, form, (i) => {
        const rt = bots[i];
        if (rt)
            botMenu(p, rt.s.id);
    }, (n) => botList(p, n), tries);
}
function tpToMe(p, sid) {
    const rt = liveRt(sid);
    if (!rt)
        return;
    try {
        const v = p.getViewDirection();
        rt.e.teleport({ x: p.location.x + v.x * 2, y: p.location.y, z: p.location.z + v.z * 2 }, { dimension: p.dimension });
        rt.mover?.reset();
        tell(p, `§7${rt.s.name} was teleported to you.`);
    }
    catch {
        tell(p, "§cCouldn't teleport it.");
    }
}
function tpMeTo(p, sid) {
    const rt = liveRt(sid);
    if (!rt)
        return;
    try {
        p.teleport(rt.e.location, { dimension: rt.e.dimension });
        tell(p, `§7You were teleported to ${rt.s.name}.`);
    }
    catch {
        tell(p, "§cCouldn't teleport you.");
    }
}
