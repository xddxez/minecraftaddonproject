import { world } from "@minecraft/server";
/**
 * The scoreboard in the book: kills (players and bots killed) and mob kills for everyone — real
 * players and all the bots — kept in the world so it survives restarts.
 */
const KILLS_DP = "hunter:kills_v1";
let board;
function load() {
    if (board)
        return board;
    try {
        const raw = world.getDynamicProperty(KILLS_DP);
        board = typeof raw === "string" ? JSON.parse(raw) : {};
    }
    catch {
        board = {};
    }
    return board;
}
let saveQueued = false;
function save() {
    if (saveQueued)
        return;
    saveQueued = true;
    try {
        world.setDynamicProperty(KILLS_DP, JSON.stringify(board));
    }
    catch {
        /* ignore */
    }
    saveQueued = false;
}
/** `who`: the killer's name. `pvp`: the victim was a player or one of the bots (else a mob). */
export function recordKill(who, pvp) {
    if (!who)
        return;
    const b = load();
    const e = (b[who] = b[who] ?? { k: 0, m: 0 });
    if (pvp)
        e.k++;
    else
        e.m++;
    save();
}
/** The top killers, best first. */
export function killBoard(n = 10) {
    const b = load();
    return Object.entries(b)
        .sort((a, c) => c[1].k - a[1].k || c[1].m - a[1].m)
        .slice(0, n)
        .map(([name, e]) => ({ name, kills: e.k, mobs: e.m }));
}
