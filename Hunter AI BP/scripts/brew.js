import { holdStill, placeBlock, startSeq } from "./actions.js";
import { AIR, PASS, STONE_MATERIALS, classify, standable } from "./blocks.js";
import { STRENGTH_POTION } from "./consume.js";
import { inv, invAdd, invTake, invTakeAny } from "./session.js";
import { blockIdAt, center, dlog, feetCell, now, sound } from "./util.js";
import { CFG } from "./config.js";
import { goalNear } from "./pathfind.js";
import { breakBlock } from "./actions.js";
/**
 * Potions of Strength II for the Warden (it has 500 health and a sonic boom that goes through
 * armor — nobody fights it without potions). Nether wart and glowstone come from the Nether with
 * the blaze rods; back home it makes a brewing stand, brews three potions and drinks one before
 * the fight.
 */
export const WART = "minecraft:nether_wart";
export const GLOW = "minecraft:glowstone_dust";
const STAND = "minecraft:brewing_stand";
const ROD = "minecraft:blaze_rod";
const POWDER = "minecraft:blaze_powder";
export function wantsPotions(s) {
    return s.run?.goal === "warden";
}
/** What it still has to bring back from the Nether to brew. */
export function brewNeeds(s) {
    const n = { wart: 0, glow: 0, rods: 0 };
    if (!wantsPotions(s) || inv(s, STRENGTH_POTION) > 0)
        return n;
    n.wart = inv(s, WART) > 0 ? 0 : 1;
    n.glow = inv(s, GLOW) > 0 ? 0 : 1;
    // one rod for the stand, one (as powder) for the potion and the fuel
    const powderShort = Math.max(0, 2 - inv(s, POWDER));
    const rodsWanted = (inv(s, STAND) > 0 ? 0 : 1) + Math.ceil(powderShort / 2);
    n.rods = Math.max(0, rodsWanted - inv(s, ROD));
    return n;
}
function freeSpot(rt) {
    const f = feetCell(rt.e.location);
    const dim = rt.e.dimension;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const c = { x: f.x + dx, y: f.y, z: f.z + dz };
        const k = classify(blockIdAt(dim, c));
        if ((k === AIR || k === PASS) && standable(classify(blockIdAt(dim, { x: c.x, y: c.y - 1, z: c.z }))))
            return c;
    }
    return undefined;
}
/**
 * Overworld part: blaze powder → brewing stand → brew. Returns true while it's busy with it
 * (false once it has its potions, or if it's still missing Nether ingredients).
 */
export function brewTask(rt) {
    const s = rt.s;
    const RR = rt.runner;
    if (!RR || !wantsPotions(s) || inv(s, STRENGTH_POTION) > 0)
        return false;
    if (inv(s, WART) < 1 || inv(s, GLOW) < 1)
        return false;
    const t = now();
    // blaze powder (in hand)
    const needStandRod = inv(s, STAND) > 0 || RR.stand ? 0 : 1;
    if (inv(s, POWDER) < 2 && inv(s, ROD) > needStandRod) {
        RR.task = "making blaze powder";
        startSeq(rt, "blaze powder", [
            { ticks: 6, hand: ROD },
            { ticks: 12, anim: "craft" },
            { ticks: 6, hand: POWDER, sound: "random.pop", act: () => { if (!invTake(s, ROD, 1))
                    return false; invAdd(s, POWDER, 2); } },
        ]);
        return true;
    }
    if (inv(s, POWDER) < 2)
        return false; // (back to the Nether for more rods)
    // the brewing stand: blaze rod + 3 cobblestone
    if (!RR.stand && inv(s, STAND) < 1) {
        if (inv(s, ROD) < 1)
            return false;
        RR.task = "making a brewing stand";
        startSeq(rt, "brewing stand", [
            { ticks: 6, hand: ROD },
            { ticks: 16, anim: "craft" },
            {
                ticks: 8, hand: STAND, sound: "random.pop",
                act: () => {
                    if (!invTakeAny(s, STONE_MATERIALS, 3) || !invTake(s, ROD, 1))
                        return false;
                    invAdd(s, STAND, 1);
                },
            },
        ]);
        return true;
    }
    if (!RR.stand) {
        const spot = freeSpot(rt);
        if (!spot) {
            // no room here: take a few steps and try again
            const l = rt.e.location;
            const a = (t / 40) % (Math.PI * 2);
            rt.mover.go(rt, goalNear({ x: l.x + Math.cos(a) * 3, y: l.y, z: l.z + Math.sin(a) * 3 }, 1.2, -1, 1), `brew-room:${Math.floor(t / 40)}`, { speed: CFG.WALK_SPEED });
            rt.mover.tick(rt);
            return true;
        }
        holdStill(rt);
        if (!invTake(s, STAND, 1))
            return true;
        if (!placeBlock(rt, spot, STAND)) {
            invAdd(s, STAND, 1);
            return true;
        }
        RR.stand = spot;
        RR.task = "brewing potions of strength";
        return true;
    }
    const st = RR.stand;
    const c = center(st);
    if (blockIdAt(rt.e.dimension, st) !== STAND) {
        RR.stand = undefined; // (someone broke it)
        return true;
    }
    RR.task = "brewing potions of strength";
    const dim = rt.e.dimension;
    const bubble = () => sound(dim, "block.brewing_stand.brew", c, 0.8, 1);
    // (the ingredients only get used up at the end: if it's interrupted, it just starts the brew again)
    startSeq(rt, "brewing", [
        { ticks: 10, hand: POWDER, anim: "swing", face: c }, // fuel
        { ticks: 10, hand: "minecraft:potion", anim: "swing", face: c }, // three water bottles
        { ticks: 10, hand: WART, anim: "swing", face: c, act: bubble },
        { ticks: 280, hand: "", face: c },
        { ticks: 10, hand: POWDER, anim: "swing", face: c, act: bubble },
        { ticks: 280, hand: "", face: c },
        { ticks: 10, hand: GLOW, anim: "swing", face: c, act: bubble },
        { ticks: 280, hand: "", face: c },
        {
            ticks: 14, hand: "minecraft:potion", anim: "swing", face: c, sound: "random.pop",
            act: () => {
                if (inv(s, WART) < 1 || inv(s, POWDER) < 2 || inv(s, GLOW) < 1)
                    return false;
                invTake(s, WART, 1);
                invTake(s, POWDER, 2);
                invTake(s, GLOW, 1);
                invAdd(s, STRENGTH_POTION, 3);
                dlog(`${s.name} brewed potions of strength`);
                // take the stand back
                breakBlock(rt, st, STAND);
                RR.stand = undefined;
            },
        },
    ]);
    return true;
}
