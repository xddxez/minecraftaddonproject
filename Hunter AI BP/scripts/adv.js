import { world } from "@minecraft/server";
const ADV = {
    minecraft: ["Minecraft", "task"],
    stone_age: ["Stone Age", "task"],
    upgrade: ["Getting an Upgrade", "task"],
    hardware: ["Acquire Hardware", "task"],
    suit_up: ["Suit Up", "task"],
    iron_pick: ["Isn't It Iron Pick", "task"],
    diamonds: ["Diamonds!", "task"],
    cover_diamonds: ["Cover Me with Diamonds", "task"],
    debris: ["Cover Me in Debris", "goal"],
    obsidian: ["Ice Bucket Challenge", "task"],
    not_today: ["Not Today, Thank You", "task"],
    monster_hunter: ["Monster Hunter", "task"],
    deeper: ["We Need to Go Deeper", "task"],
    fortress: ["A Terrible Fortress", "task"],
    into_fire: ["Into Fire", "task"],
    oh_shiny: ["Oh Shiny", "task"],
    spooky: ["Spooky Scary Skeleton", "task"],
    eye_spy: ["Eye Spy", "task"],
    the_end: ["The End?", "task"],
    free_end: ["Free the End", "goal"],
    next_gen: ["The Next Generation", "goal"],
    withering: ["Withering Heights", "task"],
    // the goal-book bosses have no vanilla advancement of their own
    golem_down: ["Golem Crusher", "challenge"],
    elder_down: ["Monument Raider", "challenge"],
    warden_down: ["It Spreads... Not Anymore", "challenge"],
    wither_down: ["Wither Slayer", "challenge"],
    // the survival Player
    home: ["Home Sweet Home", "task"],
    wolf: ["Best Friends Forever", "task"],
    outpost: ["Voluntary Exile", "goal"],
};
function say(msg) {
    try {
        world.sendMessage(msg);
    }
    catch {
        /* ignore */
    }
}
/** Announce an advancement (once). `silent` just marks it as earned (e.g. gear that came with a kit). */
export function grant(s, key, silent = false) {
    const a = ADV[key];
    if (!a)
        return;
    s.adv = s.adv ?? [];
    if (s.adv.includes(key))
        return;
    s.adv.push(key);
    if (silent)
        return;
    const [title, frame] = a;
    if (frame === "goal")
        say(`${s.name} has reached the goal §a[${title}]`);
    else if (frame === "challenge")
        say(`${s.name} has completed the challenge §5[${title}]`);
    else
        say(`${s.name} has made the advancement §a[${title}]`);
}
export function hasAdv(s, key) {
    return !!s.adv && s.adv.includes(key);
}
/** Advancements that follow from what it owns right now (checked every second). */
export function checkOwned(s, silent = false) {
    const inv = s.inv;
    const g = s.gear;
    const has = (id) => (inv["minecraft:" + id] ?? 0) > 0;
    const armor = [g.helmet, g.chest, g.legs, g.feet];
    if (has("crafting_table") || s.table)
        grant(s, "minecraft", silent);
    if (has("cobblestone") || has("cobbled_deepslate") || g.pickaxe >= 2)
        grant(s, "stone_age", silent);
    if (g.pickaxe >= 2)
        grant(s, "upgrade", silent);
    if (has("iron_ingot") || g.pickaxe >= 3 || g.sword >= 3)
        grant(s, "hardware", silent);
    if (armor.some((t) => t === 3))
        grant(s, "suit_up", silent);
    if (g.pickaxe === 3)
        grant(s, "iron_pick", silent);
    if (has("diamond") || g.pickaxe >= 4 || g.sword >= 4)
        grant(s, "diamonds", silent);
    if (armor.some((t) => t === 4))
        grant(s, "cover_diamonds", silent);
    if (armor.every((t) => t === 5))
        grant(s, "debris", silent);
    if (has("obsidian"))
        grant(s, "obsidian", silent);
    if (has("blaze_rod"))
        grant(s, "into_fire", silent);
    if (has("wither_skeleton_skull"))
        grant(s, "spooky", silent);
    if (has("dragon_egg"))
        grant(s, "next_gen", silent);
}
