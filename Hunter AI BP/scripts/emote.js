import { holdStill } from "./actions.js";
import { dist, dlog, face, now } from "./util.js";
/**
 * Crouching and emotes, like a real player.
 * - Crouching lowers the body and hides the name tag (a player's name tag disappears when they sneak).
 *   It crouches while healing boxed up in its hideout, so nobody spots it by its name.
 * - Teabag: after it kills a player it stands over the spot and crouch-spams for a few seconds.
 */
/** Put the crouch pose on or off (and hide / show the name tag with it). */
export function setCrouch(rt, on) {
    if (rt.crouch === on)
        return;
    rt.crouch = on;
    try {
        rt.e.setProperty("hunter:crouch", on);
    }
    catch {
        /* ignore */
    }
    try {
        rt.e.nameTag = on ? "" : rt.s.name;
    }
    catch {
        /* ignore */
    }
}
/** It just killed a player: teabag where they died. */
export function startTeabag(rt, where) {
    rt.teabag = { start: now(), at: { x: where.x, y: where.y, z: where.z } };
    dlog(`${rt.s.name} teabags`);
}
/** Busy with an emote this tick (the brain skips everything else)? Something hitting it cancels it. */
export function emoteBusy(rt) {
    const T = rt.teabag;
    if (!T)
        return false;
    const t = now();
    if (t - T.start > 70 || t - rt.lastHurt < 20) {
        rt.teabag = undefined;
        return false;
    }
    holdStill(rt);
    try {
        if (dist(rt.e.location, T.at) < 6)
            face(rt.e, T.at);
    }
    catch {
        /* ignore */
    }
    return true;
}
/** Once per tick (after the brain): which pose it should be in right now. */
export function emoteTick(rt) {
    const T = rt.teabag;
    if (T) {
        // down-up-down-up (4 ticks each)
        setCrouch(rt, Math.floor((now() - T.start) / 4) % 2 === 0);
        return;
    }
    const healing = rt.mode === "hide" && rt.hide?.phase === "heal";
    setCrouch(rt, healing || !!rt.crouchHold);
}
