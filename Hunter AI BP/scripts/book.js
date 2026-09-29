import { system } from "@minecraft/server";
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui";
import { RUN_GOALS, RUN_GOAL_LABEL } from "./session.js";
import { getGlobalGoal, runnerCount, setRunnerGoal, startPlayer, startRunner, statusLines } from "./sessions.js";
import { peaceful } from "./util.js";
import { replayList, startReplay, stopReplays } from "./replay.js";
import { clanBoard, clansEnabled, setClansEnabled } from "./clans.js";
import { killBoard } from "./scores.js";
import { adminMenu } from "./admin.js";
/**
 * The Speedrunner goal book: pick what every Speedrunner is trying to do, spawn one, or check on
 * how the runs are going.
 */
const GOAL_HINT = {
    dragon: "Nether, stronghold, the End",
    diamond: "Closest diamond: caves or chests",
    golem: "Find a village, kill a golem",
    warden: "Deep dark: wake it and kill it",
    elder: "Ocean monument boss",
    wither: "3 skulls from a fortress",
};
const GOAL_ICON = {
    dragon: "textures/items/ender_eye",
    diamond: "textures/items/diamond",
    golem: "textures/items/iron_ingot",
    warden: "textures/items/echo_shard",
    elder: "textures/items/prismarine_shard",
    wither: "textures/items/nether_star",
};
function showLater(p, open, tries) {
    // chat or another screen was open: try again in a moment
    if (tries < 6)
        system.runTimeout(() => open(p, tries + 1), 10);
}
export function openBook(p, tries = 0) {
    const cur = getGlobalGoal();
    const n = runnerCount();
    const form = new ActionFormData()
        .title("§l§3Hunter AI")
        .body(`Current goal: §b${RUN_GOAL_LABEL[cur]}§r\n` +
        `Speedrunners in this world: §e${n}§r\n\n` +
        "Pick what every Speedrunner has to do to win. They keep what they already have." +
        (peaceful() ? "\n\n§cPeaceful: there's no Warden, Elder Guardian or Wither (and no blazes or endermen — it finds rods and pearls anyway).§r" : ""));
    for (const g of RUN_GOALS) {
        form.button(`${g === cur ? "§2» " : "§0"}${RUN_GOAL_LABEL[g]}${g === cur ? " «" : ""}\n§8${GOAL_HINT[g]}`, GOAL_ICON[g]);
    }
    form.button("§1Spawn a Speedrunner\n§8It appears in front of you", "textures/items/ender_pearl");
    form.button("§2Spawn a Player\n§8Plays survival forever", "textures/items/bone");
    form.button("§8Status", "textures/items/paper");
    form.button("§5Replays\n§8Watch any of them again", "textures/items/ender_eye");
    form.button("§6Scoreboard\n§8Most kills · biggest clans", "textures/items/diamond_sword");
    form.button(`§0Settings\n§8Clans: ${clansEnabled() ? "§2on" : "§4off"}`, "textures/items/redstone_dust");
    form.button("§2Spawn my Friend AI\n§8Follows and protects you", "textures/items/emerald");
    form.button("§4Admin\n§8Pause · teleport · (stick: teams & jobs)", "textures/items/stick");
    form
        .show(p)
        .then((r) => {
        if (r.canceled) {
            if (r.cancelationReason === FormCancelationReason.UserBusy)
                showLater(p, openBook, tries);
            return;
        }
        const i = r.selection ?? -1;
        if (i >= 0 && i < RUN_GOALS.length) {
            setRunnerGoal(RUN_GOALS[i]);
            return;
        }
        if (i === RUN_GOALS.length) {
            startRunner(p);
            try {
                p.sendMessage("§7A Speedrunner is on its way. §8(hit it or get within 5 blocks and it will fight you)");
            }
            catch {
                /* ignore */
            }
            return;
        }
        if (i === RUN_GOALS.length + 1) {
            startPlayer(p);
            try {
                p.sendMessage("§7A Player is on its way. §8(it gears up, builds a house, tames a wolf and explores — forever)");
            }
            catch {
                /* ignore */
            }
            return;
        }
        if (i === RUN_GOALS.length + 2)
            showStatus(p, 0);
        if (i === RUN_GOALS.length + 3)
            showReplays(p, 0);
        if (i === RUN_GOALS.length + 4)
            showScores(p, 0);
        if (i === RUN_GOALS.length + 5)
            showSettings(p, 0);
        if (i === RUN_GOALS.length + 7)
            adminMenu(p);
        if (i === RUN_GOALS.length + 6) {
            startPlayer(p, true);
            tell(p, "§aYour Friend is on its way. §7It stays within 45 blocks of you, protects you, hands you its diamonds and iron (throw some back and it keeps those), builds you a house with a bed, and always comes back if it dies. Throw it anything as a gift.");
        }
    })
        .catch(() => undefined);
}
/** Most kills (players and bots killed), and the clans by size. */
function showScores(p, tries) {
    const kills = killBoard(10);
    const clansNow = clanBoard();
    const body = "§l§6Most kills§r\n" +
        (kills.length ? kills.map((k, n) => `§e${n + 1}. §f${k.name}§7 — ${k.kills} kill${k.kills === 1 ? "" : "s"} §8(${k.mobs} mobs)`).join("\n") : "§7Nobody has killed anyone yet.") +
        "\n\n§l§6Biggest clans§r\n" +
        (clansNow.length ? clansNow.map((c, n) => `§e${n + 1}. ${c.name}§7 — ${c.members} member${c.members === 1 ? "" : "s"}${c.fallen ? " §4(fallen)" : ""}`).join("\n") : "§7No clans yet.");
    new ActionFormData().title("§l§6Scoreboard").body(body).button("§0Back").show(p).then((r) => {
        if (r.canceled) {
            if (r.cancelationReason === FormCancelationReason.UserBusy)
                showLater(p, showScores, tries);
            return;
        }
        openBook(p);
    }).catch(() => undefined);
}
/** Clans on/off: off = every Player bot just survives on its own (no clans, no pairs, no teams). */
function showSettings(p, tries) {
    const on = clansEnabled();
    new ActionFormData()
        .title("§l§0Settings")
        .body(`Clans are ${on ? "§2ON" : "§4OFF"}§r.\n\n§7Off: Player bots don't form clans, pair up or team up — they just survive as long as they can.`)
        .button(on ? "§4Turn clans off" : "§2Turn clans on")
        .button("§0Back")
        .show(p).then((r) => {
        if (r.canceled) {
            if (r.cancelationReason === FormCancelationReason.UserBusy)
                showLater(p, showSettings, tries);
            return;
        }
        if (r.selection === 0)
            setClansEnabled(!on);
        openBook(p);
    }).catch(() => undefined);
}
function showStatus(p, tries) {
    const lines = statusLines().filter((l) => l.includes("[speedrunner]") || l.includes("[player]"));
    const form = new ActionFormData()
        .title("§l§3Speedrunners")
        .body(lines.length > 0 ? lines.map((l) => l.replace(" [speedrunner]", "").replace(" [player]", " §8(player)§7")).join("\n\n") : "No Speedrunners yet. Use its spawn egg or the button in the book.")
        .button("§0Back");
    form
        .show(p)
        .then((r) => {
        if (r.canceled) {
            if (r.cancelationReason === FormCancelationReason.UserBusy)
                showLater(p, showStatus, tries);
            return;
        }
        openBook(p);
    })
        .catch(() => undefined);
}

const KIND_LABEL = { hunter: "Hunter", runner: "Speedrunner", player: "Player" };
function fmt(sec) {
    const m = Math.floor(sec / 60);
    return `${m}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}
/** Pick whose replay to watch. */
export function showReplays(p, tries = 0) {
    const list = replayList();
    const form = new ActionFormData().title("§l§5Replays");
    form.body(list.length > 0 ? "Pick one: a ghost of it plays back exactly what it did, where it did it." : "Nothing recorded yet — the bots are recorded while they play.");
    for (const r of list) {
        if (r.win)
            form.button(`§6${r.name} — winning run\n§8${r.win.label ?? ""} · ${fmt(r.run)} (sped up)`, "textures/items/nether_star");
        else
            form.button(`§0${r.name} §8(${KIND_LABEL[r.kind] ?? r.kind})\n§8last ${fmt(r.seconds)} recorded`, "textures/items/clock_item");
    }
    form.button("§cStop replays");
    form.button("§0Back");
    form.show(p).then((res) => {
        if (res.canceled) {
            if (res.cancelationReason === FormCancelationReason.UserBusy)
                showLater(p, showReplays, tries);
            return;
        }
        const i = res.selection ?? -1;
        if (i >= 0 && i < list.length) {
            const r = list[i];
            if (r.win)
                tell(p, startReplay(p, r.id, 0, 10));
            else
                pickLength(p, r, 0);
            return;
        }
        if (i === list.length) {
            stopReplays();
            return;
        }
        openBook(p);
    }).catch(() => undefined);
}
function pickLength(p, r, tries) {
    const opts = [{ sec: 30, speed: 1, label: "Last 30 seconds" }, { sec: 120, speed: 1, label: "Last 2 minutes" }, { sec: 300, speed: 1, label: "Last 5 minutes" }];
    if (r.run > 300)
        opts.push({ sec: Math.floor(r.run), speed: 10, label: `Whole run (${fmt(r.run)}, 10x speed)` });
    const form = new ActionFormData().title(`§l§5${r.name}`).body("How much do you want to watch?");
    for (const o of opts)
        form.button(o.label);
    form.show(p).then((res) => {
        if (res.canceled) {
            if (res.cancelationReason === FormCancelationReason.UserBusy)
                showLater(p, (pp, tt) => pickLength(pp, r, tt), tries);
            return;
        }
        const o = opts[res.selection ?? -1];
        if (o)
            tell(p, startReplay(p, r.id, o.sec, o.speed));
    }).catch(() => undefined);
}
function tell(p, msg) {
    try {
        p.sendMessage(msg);
    }
    catch {
        /* ignore */
    }
}
