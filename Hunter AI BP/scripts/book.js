import { system } from "@minecraft/server";
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui";
import { RUN_GOALS, RUN_GOAL_LABEL } from "./session.js";
import { getGlobalGoal, runnerCount, setRunnerGoal, startRunner, statusLines } from "./sessions.js";
import { peaceful } from "./util.js";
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
        .title("§l§3Speedrunner Goals")
        .body(`Current goal: §b${RUN_GOAL_LABEL[cur]}§r\n` +
        `Speedrunners in this world: §e${n}§r\n\n` +
        "Pick what every Speedrunner has to do to win. They keep what they already have." +
        (peaceful() ? "\n\n§cPeaceful: there's no Warden, Elder Guardian or Wither (and no blazes or endermen — it finds rods and pearls anyway).§r" : ""));
    for (const g of RUN_GOALS) {
        form.button(`${g === cur ? "§2» " : "§0"}${RUN_GOAL_LABEL[g]}${g === cur ? " «" : ""}\n§8${GOAL_HINT[g]}`, GOAL_ICON[g]);
    }
    form.button("§1Spawn a Speedrunner\n§8It appears in front of you", "textures/items/ender_pearl");
    form.button("§8Speedrunner status", "textures/items/paper");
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
        if (i === RUN_GOALS.length + 1)
            showStatus(p, 0);
    })
        .catch(() => undefined);
}
function showStatus(p, tries) {
    const lines = statusLines().filter((l) => l.includes("[speedrunner]"));
    const form = new ActionFormData()
        .title("§l§3Speedrunners")
        .body(lines.length > 0 ? lines.map((l) => l.replace(" [speedrunner]", "")).join("\n\n") : "No Speedrunners yet. Use its spawn egg or the button in the book.")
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
