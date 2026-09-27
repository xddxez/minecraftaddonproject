import { world } from "@minecraft/server";
import { grant } from "./adv.js";
import { GLOW, WART } from "./brew.js";
import { CFG } from "./config.js";
import { PEARL, ROD, SKULL, SOUL_SAND, netherNeeds } from "./nether.js";
import { dragonKilled } from "./runner.js";
import { inv, invAdd, invTake } from "./session.js";
import { dlog } from "./util.js";
/**
 * Bedrock only runs a dimension while a player is in it: ticking areas in the Nether or the End do
 * nothing when everybody is in the Overworld. A Speedrunner that goes through a portal nobody
 * follows plays that part of its run "off screen": the same steps on a timer (chat, advancements,
 * what it brings back), then it walks out of its portal again. If somebody does go there, it shows
 * up for real.
 */
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
export function playersIn(dimId) {
    try {
        return world.getAllPlayers().some((p) => p.dimension.id === dimId);
    }
    catch {
        return false;
    }
}
export function dimLabel(dimId) {
    return dimId === "minecraft:nether" ? "the Nether" : dimId === "minecraft:the_end" ? "the End" : "the Overworld";
}
export function startOff(s, dim, reason, at, t) {
    const R = s.run;
    if (!R)
        return;
    R.off = { dim, reason, at: { x: at.x, y: at.y, z: at.z }, since: t, nextAt: t + 20, stage: "arrive", task: `in ${dimLabel(dim)}` };
    dlog(`${s.name} is in ${dimLabel(dim)} with nobody there: playing it out in the background`);
}
function wait(O, stage, task, ticks, t) {
    O.stage = stage;
    O.task = task;
    O.nextAt = t + ticks;
}
/** Whether a player showing up there now should make it appear for real. */
export function worthShowing(s) {
    const R = s.run;
    const O = R?.off;
    if (!R || !O)
        return false;
    // (after its dragon went down off screen, there's nothing left to see in the End)
    if (O.dim === "minecraft:the_end")
        return !(R.won ?? []).includes("dragon") && R.goal === "dragon";
    return true;
}
/** Advance the trip. Returns "home" when it's time to step back out of the portal. */
export function offStep(s, t) {
    const O = s.run?.off;
    if (!O || t < O.nextAt)
        return undefined;
    return O.dim === "minecraft:the_end" ? endStep(s, O, t) : netherStep(s, O, t);
}
function netherStep(s, O, t) {
    if (O.stage === "arrive") {
        grant(s, "deeper");
        O.stage = "work";
    }
    const need = netherNeeds(s);
    if ((need.rods > 0 || need.skulls > 0 || need.wart > 0) && !O.fortress) {
        if (O.stage !== "fortress") {
            wait(O, "fortress", "looking for a fortress", rnd(700, 1500), t);
            return undefined;
        }
        O.fortress = true;
        grant(s, "fortress");
        O.stage = "work";
    }
    if (need.rods > 0) {
        grant(s, "monster_hunter");
        if (Math.random() < 0.6) {
            invAdd(s, ROD, 1);
            grant(s, "into_fire");
        }
        wait(O, "rods", `blaze rods ${inv(s, ROD)}`, rnd(140, 280), t);
        return undefined;
    }
    if (need.skulls > 0) {
        grant(s, "monster_hunter");
        if (Math.random() < 0.34) {
            invAdd(s, SKULL, 1);
            grant(s, "spooky");
        }
        wait(O, "skulls", `wither skulls ${inv(s, SKULL)}/3`, rnd(160, 320), t);
        return undefined;
    }
    if (need.pearls > 0) {
        if (invTake(s, "minecraft:gold_ingot", 1)) {
            // bartering with piglins
            grant(s, "oh_shiny");
            const r = Math.random();
            if (r < 0.25)
                invAdd(s, PEARL, rnd(2, 4));
            else if (r < 0.35)
                invAdd(s, "minecraft:obsidian", 1);
            else if (r < 0.6)
                invAdd(s, SOUL_SAND, rnd(2, 8));
            wait(O, "pearls", `ender pearls ${inv(s, PEARL)}/${CFG.PEARLS} (bartering)`, 60, t);
        }
        else {
            grant(s, "monster_hunter");
            if (Math.random() < 0.6)
                invAdd(s, PEARL, 1);
            wait(O, "pearls", `ender pearls ${inv(s, PEARL)}/${CFG.PEARLS}`, rnd(160, 320), t);
        }
        return undefined;
    }
    if (need.soul > 0) {
        if (O.stage !== "soul") {
            wait(O, "soul", `soul sand ${inv(s, SOUL_SAND)}/4`, rnd(100, 240), t);
            return undefined;
        }
        invAdd(s, SOUL_SAND, need.soul);
        O.stage = "work";
    }
    if (need.wart > 0) {
        if (O.stage !== "wart") {
            wait(O, "wart", "picking nether wart", rnd(60, 140), t);
            return undefined;
        }
        invAdd(s, WART, need.wart);
        O.stage = "work";
    }
    if (need.glow > 0) {
        if (O.stage !== "glow") {
            wait(O, "glow", "breaking glowstone", rnd(60, 140), t);
            return undefined;
        }
        invAdd(s, GLOW, need.glow);
        O.stage = "work";
    }
    if (O.stage !== "home") {
        wait(O, "home", "heading back to the portal", rnd(300, 600), t);
        return undefined;
    }
    return "home";
}
function endStep(s, O, t) {
    const R = s.run;
    if (!R)
        return "home";
    if (O.stage === "arrive") {
        grant(s, "the_end");
        O.stage = "start";
    }
    const done = (R.won ?? []).includes("dragon") || R.goal !== "dragon";
    if (done) {
        if (O.stage !== "exit") {
            wait(O, "exit", "jumping into the exit portal", rnd(200, 400), t);
            return undefined;
        }
        return "home";
    }
    switch (O.stage) {
        case "start":
            wait(O, "crystals", "shooting end crystals", rnd(600, 1000), t);
            return undefined;
        case "crystals":
            // (beds make short work of it)
            if (inv(s, "minecraft:bed") >= 3) {
                invTake(s, "minecraft:bed", Math.min(4, inv(s, "minecraft:bed")));
                wait(O, "dragon", "bed-blasting the dragon", rnd(500, 900), t);
            }
            else
                wait(O, "dragon", "fighting the dragon", rnd(1600, 2600), t);
            return undefined;
        default:
            grant(s, "monster_hunter");
            dragonKilled(s);
            wait(O, "exit", "jumping into the exit portal", rnd(200, 400), t);
            return undefined;
    }
}
