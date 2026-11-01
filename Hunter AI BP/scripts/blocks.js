import { BlockTypes } from "@minecraft/server";
import { CFG } from "./config.js";
/** Block classes used by pathfinding. */
export const AIR = 0; // empty
export const PASS = 1; // walk-through (plants, torches, rails...)
export const WATER = 2; // swimmable
export const HAZARD = 3; // never enter, never dig next to (lava, fire, portals...)
export const HARD = 4; // unbreakable but solid (bedrock, barriers...)
export const SOLID = 5; // solid and breakable
const M = (n) => "minecraft:" + n;
const setOf = (names) => new Set(names.map(M));
const bare = (id) => (id.startsWith("minecraft:") ? id.slice(10) : id);
const AIR_SET = setOf(["air", "cave_air", "void_air", "structure_void"]);
const WATER_SET = setOf(["water", "flowing_water", "bubble_column"]);
export const LAVA_SET = setOf(["lava", "flowing_lava"]);
const FIRE_SET = setOf(["fire", "soul_fire"]);
const HAZARD_SET = setOf([
    "lava", "flowing_lava", "fire", "soul_fire", "magma", "campfire", "soul_campfire", "cactus",
    "sweet_berry_bush", "wither_rose", "powder_snow", "portal", "end_portal", "end_gateway",
]);
/** "Any block except bedrock" — plus admin-only blocks and end portal frames, which would break the game. */
const HARD_SET = setOf([
    "bedrock", "invisible_bedrock", "barrier", "command_block", "chain_command_block",
    "repeating_command_block", "structure_block", "jigsaw", "end_portal_frame", "border_block", "allow",
    "deny", "moving_block", "piston_arm_collision", "sticky_piston_arm_collision", "unknown",
]);
const PASS_SET = setOf([
    "short_grass", "tallgrass", "tall_grass", "fern", "large_fern", "double_plant", "deadbush", "dead_bush",
    "seagrass", "tall_seagrass", "kelp", "vine", "glow_lichen", "sculk_vein", "snow_layer", "torch", "lever",
    "rail", "redstone_wire", "trip_wire", "tripwire", "tripwire_hook", "ladder", "brown_mushroom",
    "red_mushroom", "crimson_roots", "warped_roots", "hanging_roots", "nether_sprouts", "crimson_fungus",
    "warped_fungus", "twisting_vines", "weeping_vines", "cave_vines", "cave_vines_body_with_berries",
    "cave_vines_head_with_berries", "spore_blossom", "small_dripleaf_block", "wheat", "carrots", "potatoes",
    "beetroot", "melon_stem", "pumpkin_stem", "nether_wart", "reeds", "sugar_cane", "bamboo_sapling",
    "torchflower", "torchflower_crop", "pitcher_plant", "pitcher_crop", "frog_spawn", "leaf_litter",
    "short_dry_grass", "tall_dry_grass", "bush", "firefly_bush", "wildflowers", "cactus_flower", "dandelion",
    "poppy", "blue_orchid", "allium", "azure_bluet", "oxeye_daisy", "cornflower", "lily_of_the_valley",
    "sunflower", "lilac", "rose_bush", "peony", "red_flower", "yellow_flower", "open_eyeblossom",
    "closed_eyeblossom", "sapling", "standing_sign", "wall_sign", "standing_banner", "wall_banner", "carpet",
]);
const PASS_SUFFIX = [
    "_sapling", "_button", "_pressure_plate", "_sign", "_banner", "_carpet", "_torch", "_rail", "_coral",
    "_coral_fan", "_coral_wall_fan", "_tulip", "_petals",
];
const clsCache = new Map();
export function classify(id) {
    if (id === "")
        return HARD;
    let c = clsCache.get(id);
    if (c !== undefined)
        return c;
    c = computeClass(id);
    clsCache.set(id, c);
    return c;
}
function computeClass(id) {
    if (AIR_SET.has(id) || id.startsWith("minecraft:light_block"))
        return AIR;
    if (WATER_SET.has(id))
        return WATER;
    if (HAZARD_SET.has(id))
        return HAZARD;
    if (HARD_SET.has(id))
        return HARD;
    if (PASS_SET.has(id))
        return PASS;
    const n = bare(id);
    if (n.endsWith("_door") && !n.startsWith("iron"))
        return PASS; // (bots open wooden doors to walk through)
    for (const s of PASS_SUFFIX)
        if (n.endsWith(s))
            return PASS;
    return SOLID;
}
export function standable(c) {
    return c === SOLID || c === HARD;
}
export function enterable(c) {
    return c === AIR || c === PASS || c === WATER;
}
/** Can a block be placed into this cell (bridging over lava/water is allowed). */
export function replaceable(id) {
    if (id.endsWith("_door"))
        return false;
    const c = classify(id);
    return c === AIR || c === PASS || c === WATER || LAVA_SET.has(id) || FIRE_SET.has(id);
}
// ---------------------------------------------------------------- logs & wood
const WOODS = [
    "oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak", "bamboo",
    "crimson", "warped",
];
export function isLog(id) {
    const n = bare(id);
    if (n === "log" || n === "log2" || n === "bamboo_block" || n === "stripped_bamboo_block")
        return true;
    return n.endsWith("_log") || n.endsWith("_stem") || n.endsWith("_wood") || n.endsWith("_hyphae");
}
/** oak_wood → oak_log etc. so the hunter always holds a normal log. */
export function normalizeLog(id) {
    const n = bare(id);
    if (n === "log" || n === "log2")
        return M("oak_log");
    if (n.endsWith("_wood"))
        return M(n.replace(/_wood$/, "_log"));
    if (n.endsWith("_hyphae"))
        return M(n.replace(/_hyphae$/, "_stem"));
    return id;
}
export function planksFor(logId) {
    let n = bare(logId).replace(/^stripped_/, "");
    if (n === "bamboo_block")
        return M("bamboo_planks");
    if (n === "log" || n === "log2")
        return M("oak_planks");
    n = n.replace(/_(log|wood|stem|hyphae)$/, "");
    return WOODS.includes(n) ? M(`${n}_planks`) : M("oak_planks");
}
// ---------------------------------------------------------------- hardness & tools
const HARDNESS = {
    dirt: 0.5, grass_block: 0.6, grass: 0.6, coarse_dirt: 0.5, podzol: 0.5, mycelium: 0.6, rooted_dirt: 0.5,
    dirt_path: 0.65, grass_path: 0.65, farmland: 0.6, mud: 0.5, muddy_mangrove_roots: 0.7, mangrove_roots: 0.7,
    clay: 0.6, sand: 0.5, red_sand: 0.5, suspicious_sand: 0.25, gravel: 0.6, suspicious_gravel: 0.25,
    soul_sand: 0.5, soul_soil: 0.5, snow: 0.2, ice: 0.5, packed_ice: 0.5, blue_ice: 2.8, frosted_ice: 0.5,
    stone: 1.5, cobblestone: 2, mossy_cobblestone: 2, granite: 1.5, diorite: 1.5, andesite: 1.5,
    polished_granite: 1.5, polished_diorite: 1.5, polished_andesite: 1.5, deepslate: 3, cobbled_deepslate: 3.5,
    tuff: 1.5, calcite: 0.75, dripstone_block: 1.5, pointed_dripstone: 1.5, basalt: 1.25, smooth_basalt: 1.25,
    blackstone: 1.5, netherrack: 0.4, end_stone: 3, obsidian: 50, crying_obsidian: 50, ancient_debris: 30,
    netherite_block: 50, respawn_anchor: 50, sandstone: 0.8, red_sandstone: 0.8, hardened_clay: 1.25,
    terracotta: 1.25, glowstone: 0.3, sea_lantern: 0.3, glass: 0.3, bricks: 2, brick_block: 2,
    stone_bricks: 1.5, stonebrick: 1.5, nether_brick: 2, nether_bricks: 2, iron_block: 5, gold_block: 3,
    diamond_block: 5, emerald_block: 5, lapis_block: 3, coal_block: 5, redstone_block: 5, raw_iron_block: 5,
    crafting_table: 2.5, furnace: 3.5, lit_furnace: 3.5, chest: 2.5, trapped_chest: 2.5, barrel: 2.5,
    bookshelf: 1.5, ender_chest: 22.5, enchanting_table: 5, anvil: 5, bed: 0.2, pumpkin: 1,
    carved_pumpkin: 1, lit_pumpkin: 1, melon_block: 1, hay_block: 0.5, bone_block: 2, mob_spawner: 5,
    trial_spawner: 50, vault: 50, reinforced_deepslate: 55, web: 4, cobweb: 4, sponge: 0.6, wet_sponge: 0.6,
    prismarine: 1.5, slime: 0, honey_block: 0, tnt: 0, scaffolding: 0, moss_block: 0.1,
    pale_moss_block: 0.1, sculk: 0.2, sculk_sensor: 1.5, sculk_shrieker: 3, sculk_catalyst: 3,
    amethyst_block: 1.5, budding_amethyst: 1.5,
};
export function hardness(id) {
    const n = bare(id);
    const h = HARDNESS[n];
    if (h !== undefined)
        return h;
    if (n.endsWith("_ore"))
        return n.startsWith("deepslate_") ? 4.5 : 3;
    if (isLog(id))
        return 2;
    if (n.endsWith("_planks") || n.endsWith("_fence") || n.endsWith("_fence_gate"))
        return 2;
    if (n.endsWith("_door") || n.endsWith("_trapdoor"))
        return n.startsWith("iron") ? 5 : 3;
    if (n.endsWith("_leaves") || n === "leaves" || n === "leaves2")
        return 0.2;
    if (n.endsWith("_wool") || n === "wool")
        return 0.8;
    if (n.endsWith("_concrete_powder"))
        return 0.5;
    if (n.endsWith("_concrete"))
        return 1.8;
    if (n.includes("terracotta"))
        return 1.3;
    if (n.includes("glass"))
        return 0.3;
    if (n.includes("sandstone"))
        return 0.8;
    if (n.includes("brick"))
        return 2;
    if (n.includes("copper"))
        return 3;
    if (n.includes("shulker_box"))
        return 2;
    if (n.endsWith("_bed"))
        return 0.2;
    if (n.endsWith("_slab") || n.endsWith("_stairs") || n.endsWith("_wall"))
        return 2;
    return 1.5;
}
const SHOVEL_SET = setOf([
    "dirt", "grass_block", "grass", "coarse_dirt", "podzol", "mycelium", "rooted_dirt", "dirt_path", "grass_path",
    "farmland", "mud", "muddy_mangrove_roots", "clay", "sand", "red_sand", "suspicious_sand", "gravel",
    "suspicious_gravel", "soul_sand", "soul_soil", "snow", "snow_layer", "powder_snow",
]);
const AXE_SET = setOf([
    "crafting_table", "chest", "trapped_chest", "barrel", "bookshelf", "chiseled_bookshelf", "lectern", "loom",
    "cartography_table", "fletching_table", "smithing_table", "composter", "note_block", "noteblock", "jukebox",
    "beehive", "bee_nest", "pumpkin", "carved_pumpkin", "lit_pumpkin", "melon_block", "ladder", "mangrove_roots",
    "bamboo", "daylight_detector", "wooden_door", "trapdoor", "fence_gate", "fence", "standing_sign", "wall_sign",
]);
const NO_TOOL_SET = setOf([
    "glass", "glowstone", "sea_lantern", "bed", "web", "cobweb", "sponge", "wet_sponge", "hay_block", "sculk",
    "moss_block", "pale_moss_block", "target", "slime", "honey_block", "tnt", "scaffolding", "cake",
    "flower_pot", "leaves", "leaves2", "wool",
]);
export function toolFor(id) {
    const n = bare(id);
    if (SHOVEL_SET.has(id) || n.endsWith("_concrete_powder"))
        return "shovel";
    if (isLog(id) || n.endsWith("_planks") || AXE_SET.has(id) || n.endsWith("_sign"))
        return "axe";
    for (const w of WOODS) {
        if (n.startsWith(w + "_") &&
            /_(slab|stairs|fence|fence_gate|door|trapdoor|button|pressure_plate)$/.test(n))
            return "axe";
    }
    if (NO_TOOL_SET.has(id) || n.endsWith("_leaves") || n.endsWith("_wool") || n.includes("glass") ||
        n.endsWith("_bed") || n.endsWith("_carpet"))
        return null;
    return "pickaxe";
}
/** Pickaxe tier needed for the block to drop anything (0 = none). */
export function harvestTier(id) {
    const n = bare(id);
    if (["obsidian", "crying_obsidian", "ancient_debris", "netherite_block", "respawn_anchor"].includes(n))
        return 4;
    if (/^(deepslate_)?(diamond|gold|emerald|redstone|lit_redstone)_ore$/.test(n) || n === "lit_deepslate_redstone_ore" ||
        ["diamond_block", "gold_block", "emerald_block", "raw_gold_block"].includes(n))
        return 3;
    if (/^(deepslate_)?(iron|copper|lapis)_ore$/.test(n) ||
        ["iron_block", "lapis_block", "raw_iron_block", "raw_copper_block", "copper_block"].includes(n))
        return 2;
    return toolFor(id) === "pickaxe" ? 1 : 0;
}
const TOOL_SPEED = [1, 2, 4, 6, 8, 9];
/** How long (ticks) it takes to break a block with the given tools — mirrors vanilla break times. */
export function breakTicks(id, tools) {
    const h = hardness(id);
    if (h <= 0)
        return 2;
    if (bare(id) === "web")
        return 8; // cut with a sword
    const tool = toolFor(id);
    const tier = tool ? tools[tool] : 0;
    const speed = tier > 0 ? TOOL_SPEED[tier] : 1;
    const need = harvestTier(id);
    const ok = need === 0 || (tool === "pickaxe" && tools.pickaxe >= need);
    const seconds = (h * (ok ? 1.5 : 5)) / speed / CFG.MINE_SPEED;
    return Math.max(2, Math.min(CFG.MAX_BREAK_TICKS, Math.round(seconds * 20)));
}
// ---------------------------------------------------------------- drops
const KEEP_SELF = setOf([
    "cobblestone", "cobbled_deepslate", "blackstone", "netherrack", "end_stone", "granite", "diorite", "andesite",
    "tuff", "calcite", "basalt", "mossy_cobblestone", "crafting_table", "furnace", "obsidian", "soul_sand",
]);
/** What the hunter collects when it breaks this block (undefined = nothing useful). */
export function dropFor(id, pickTier) {
    if (harvestTier(id) > pickTier)
        return undefined;
    if (isLog(id))
        return normalizeLog(id);
    switch (bare(id)) {
        case "stone": return M("cobblestone");
        case "deepslate": return M("cobbled_deepslate");
        case "dirt":
        case "grass_block":
        case "grass":
        case "podzol":
        case "mycelium":
        case "coarse_dirt":
        case "rooted_dirt":
        case "dirt_path":
        case "grass_path":
        case "farmland":
        case "mud":
            return M("dirt");
        case "iron_ore":
        case "deepslate_iron_ore": return M("raw_iron");
        case "diamond_ore":
        case "deepslate_diamond_ore": return M("diamond");
        case "coal_ore":
        case "deepslate_coal_ore": return M("coal");
        case "gold_ore":
        case "deepslate_gold_ore": return M("raw_gold");
        case "nether_gold_ore": return M("gold_nugget");
        case "web": return M("string");
        case "sand": return M("sand");
        case "red_sand": return M("sand");
        case "lit_furnace": return M("furnace");
    }
    if (KEEP_SELF.has(id))
        return id;
    // any other full block (bricks, sandstone, planks, wool, concrete...) drops itself: more to build with
    return isPlaceableBlock(id) ? id : undefined;
}
const COMMON_DROPS = setOf([
    "cobblestone", "cobbled_deepslate", "dirt", "raw_iron", "diamond", "coal", "flint", "stick", "apple",
    "wheat_seeds", "raw_copper", "raw_gold", "redstone", "lapis_lazuli", "emerald", "quartz", "gold_nugget",
    "clay_ball", "snowball", "glowstone_dust", "amethyst_shard", "netherrack", "blackstone", "end_stone", "gravel",
    "string", "obsidian", "soul_sand",
]);
const CONTAINERS = setOf([
    "chest", "trapped_chest", "barrel", "furnace", "lit_furnace", "blast_furnace", "lit_blast_furnace", "smoker",
    "lit_smoker", "hopper", "dropper", "dispenser", "brewing_stand", "crafter", "decorated_pot",
    "chiseled_bookshelf", "lectern", "jukebox", "campfire", "soul_campfire",
]);
/** Item entities that are safe to vacuum up after the hunter breaks a block (never a container's contents). */
export function isOwnDrop(blockId, itemId) {
    if (itemId === blockId || itemId === dropFor(blockId, 4))
        return true;
    if (CONTAINERS.has(blockId) || bare(blockId).includes("shulker_box"))
        return false;
    return COMMON_DROPS.has(itemId) || itemId.endsWith("_sapling") || itemId.endsWith("_propagule");
}
export function hitSound(id) {
    const t = toolFor(id);
    if (t === "axe")
        return "hit.wood";
    if (t === "shovel")
        return bare(id).includes("sand") ? "hit.sand" : bare(id).includes("gravel") ? "hit.gravel" : "hit.grass";
    if (t === null)
        return "hit.grass";
    return "hit.stone";
}
export function placeSound(id) {
    const t = toolFor(id);
    if (t === "axe")
        return "use.wood";
    if (t === "shovel")
        return "use.gravel";
    return "use.stone";
}
// ---------------------------------------------------------------- resource lists
/** Any log at all (trees, houses, stripped, bark blocks): the closest one gets chopped. */
const LOG_WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak"];
const STEM_WOODS = ["crimson", "warped"];
export const LOG_BLOCKS = [
    ...LOG_WOODS.flatMap((w) => [`${w}_log`, `stripped_${w}_log`, `${w}_wood`, `stripped_${w}_wood`]),
    ...STEM_WOODS.flatMap((w) => [`${w}_stem`, `stripped_${w}_stem`, `${w}_hyphae`, `stripped_${w}_hyphae`]),
].map(M);
export const STONE_BLOCKS = ["stone", "cobblestone", "deepslate", "cobbled_deepslate", "blackstone"].map(M);
export const BUILD_GATHER_BLOCKS = ["dirt", "grass_block", "stone", "deepslate", "netherrack", "end_stone", "blackstone"].map(M);
export const IRON_BLOCKS = ["iron_ore", "deepslate_iron_ore"].map(M);
/** Quick to dig with a shovel: the hunter's favourite building material. */
export const DIRT_BLOCKS = ["dirt", "grass_block", "coarse_dirt", "podzol", "rooted_dirt", "mycelium", "dirt_path"].map(M);
export const DIAMOND_BLOCKS = ["diamond_ore", "deepslate_diamond_ore"].map(M);
export const COAL_BLOCKS = ["coal_ore", "deepslate_coal_ore"].map(M);
export const GOLD_BLOCKS = ["gold_ore", "deepslate_gold_ore"].map(M);
export const GRAVEL_BLOCKS = ["gravel"].map(M);
export const WEB_BLOCKS = ["web"].map(M);
/** Leaves that can drop apples. */
export const APPLE_LEAVES = ["oak_leaves", "dark_oak_leaves"].map(M);
export const SOUL_SAND_BLOCKS = ["soul_sand"].map(M);
export const FORTRESS_BLOCKS = ["nether_brick", "nether_brick_fence", "nether_brick_stairs"].map(M);
export const CHEST_BLOCKS = ["chest", "barrel", "trapped_chest"].map(M);
/** Items that count as stone for stone tools and furnaces (same as vanilla). */
export const STONE_MATERIALS = ["cobblestone", "cobbled_deepslate", "blackstone"].map(M);
/** What it bridges and pillars with: dirt and cobblestone (netherrack / end stone / blackstone where there's no dirt). */
export const BUILDING_ITEMS = ["dirt", "cobblestone", "cobbled_deepslate", "netherrack", "end_stone", "blackstone"].map(M);
const BUILDING_SET = new Set(BUILDING_ITEMS);
export function isBridgeBlock(id) {
    return BUILDING_SET.has(id);
}
/** Blocks it never builds with: falling, melting, decaying, useful or valuable ones. */
const NO_BUILD_SET = setOf([
    "crafting_table", "furnace", "lit_furnace", "blast_furnace", "smoker", "chest", "trapped_chest", "barrel",
    "ender_chest", "tnt", "anvil", "enchanting_table", "bookshelf", "chiseled_bookshelf", "lectern", "beacon",
    "mob_spawner", "trial_spawner", "vault", "sand", "red_sand", "gravel", "suspicious_sand", "suspicious_gravel",
    "ice", "frosted_ice", "snow", "powder_snow", "farmland", "dirt_path", "grass_path", "scaffolding", "slime",
    "honey_block", "sponge", "wet_sponge", "obsidian", "crying_obsidian", "ancient_debris", "respawn_anchor",
    "iron_block", "gold_block", "diamond_block", "emerald_block", "netherite_block", "lapis_block",
    "redstone_block", "raw_iron_block", "raw_gold_block", "raw_copper_block", "coal_block", "budding_amethyst",
    "reinforced_deepslate", "cake", "target", "note_block", "noteblock", "jukebox", "dispenser", "dropper",
    "hopper", "observer", "piston", "sticky_piston", "crafter", "beehive", "bee_nest", "glowstone",
    "sea_lantern", "melon_block", "pumpkin", "carved_pumpkin", "lit_pumpkin", "hay_block", "clay", "web", "cobweb",
    "soul_sand", "end_portal_frame", "dragon_egg", "bedrock", "bed", "flower_pot", "brewing_stand", "cauldron",
    "bamboo", "chain", "lantern", "soul_lantern", "bell", "grindstone", "stonecutter_block", "smithing_table", "loom",
    "cartography_table", "fletching_table", "composter", "conduit", "lightning_rod", "decorated_pot", "end_rod",
    "skull", "daylight_detector", "sculk_sensor", "sculk_shrieker", "sculk_catalyst", "turtle_egg", "sniffer_egg",
    "lodestone", "barrier", "structure_block", "command_block",
]);
/** Shapes that aren't full blocks (can't be stood on reliably or pillared with). */
const PARTIAL_RE = /(_slab|_stairs|_wall|_fence|_fence_gate|_door|_trapdoor|_pane|_button|_pressure_plate|_sign|_bed|_carpet|_leaves|_ore|_concrete_powder|shulker_box|_head|_skull|_candle|_lantern|_chain|_bars|_rod|_torch|_rail|_banner|glass)$/;
const placeCache = new Map();
/** Any full solid block item it could put down as a building block (dirt, stone, planks, bricks, wool...). */
export function isPlaceableBlock(id) {
    let ok = placeCache.get(id);
    if (ok !== undefined)
        return ok;
    ok = BUILDING_SET.has(id);
    if (!ok && !NO_BUILD_SET.has(id) && classify(id) === SOLID) {
        const n = bare(id);
        ok = !PARTIAL_RE.test(n) && !n.includes("glass") && n !== "leaves" && n !== "leaves2";
        if (ok) {
            try {
                ok = BlockTypes.get(id) !== undefined;
            }
            catch {
                ok = false;
            }
        }
    }
    placeCache.set(id, ok);
    return ok;
}
export function isWoodItem(id) {
    return isLog(id) || bare(id).endsWith("_planks");
}
/** Counts toward the building-block stockpile (any full block it could build with). */
export function isBuildingItem(id) {
    return isPlaceableBlock(id);
}
/** Drop block ids the running game doesn't know (keeps scans from throwing on older versions). */
export function knownBlockTypes(ids) {
    return ids.filter((id) => {
        try {
            return BlockTypes.get(id) !== undefined;
        }
        catch {
            return false;
        }
    });
}
