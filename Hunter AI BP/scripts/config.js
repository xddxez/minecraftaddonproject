/**
 * Tunable numbers for the Hunter.
 * Distances are in blocks. Times are in ticks (20 ticks = 1 second).
 * Speeds are in blocks per tick (0.2 = 4 blocks/second).
 */
export const ENTITY_ID = "hunter:hunter";
export const TARGET_TAG = "hunter_target";
export const DP_SESSION = "hunter:session";
export const WORLD_DP = "hunter:sessions_v1";
export const CFG = {
    // ---- Fighting ----
    SWORD_RANGE: 5, // pulls the sword out and fights inside this distance
    SWORD_RANGE_EXIT: 7,
    MELEE_RANGE: 5, // hands over to the built-in melee attack inside this distance
    MELEE_RANGE_EXIT: 8,
    HUNT_RANGE: 24, // chases the player inside this distance once it has a weapon
    HUNT_RANGE_EXIT: 30,
    UNARMED_HUNT_RANGE: 8, // with no weapon it only goes for the player this close
    SCRIPT_REACH: 3.6, // reach for scripted hits (pillar fights, fallback hits)
    ATTACK_COOLDOWN: 12,
    BASE_DAMAGE: 2, // added to the held weapon's damage for scripted hits
    SHIELD_DISABLE: 100, // an axe hit knocks the shield down for this long
    // ---- Staying with the player ----
    LEASH_MAX: 44, // farther than this (horizontal) → catch-up teleport
    LEASH_TP_DIST: 28, // catch-up teleport lands about this far from the player
    GATHER_RADIUS_FROM_PLAYER: 36, // only mines resources this close to the player
    DIM_FOLLOW_DIST: 50, // lands this far from the player after a dimension change
    RESPAWN_DIST: 30, // a fresh hunter appears this far from the player after death
    RESPAWN_DELAY: 100,
    MISSING_RECOVER: 80, // if the hunter got unloaded, bring it back after this long
    MISSING_RECOVER_DIST: 36,
    // ---- Health ----
    LOW_HP: 10, // 5 hearts
    RECOVER_HP: 16, // heals to 8 hearts before breaking out of its shelter
    HEAL_EVERY: 20, // +1 health this often while walled in
    FLEE_DIST: 20,
    // ---- Iron golems ----
    GOLEM_DETECT: 7,
    GOLEM_PROVOKE_DIST: 4.5,
    GOLEM_PILLAR: 4,
    GOLEM_REACH: 5.5,
    GOLEM_NOHIT_TIMEOUT: 600, // 30 seconds without landing a hit → give up
    GOLEM_IGNORE: 6000,
    // ---- Player towering while the hunter is low ----
    TOWER_RANGE: 5,
    TOWER_KEEP_RANGE: 8,
    TOWER_MAX_PILLAR: 12,
    // ---- Water bucket clutch ----
    MLG_MIN_FALL: 5, // only clutches falls longer than this
    MLG_MIN_GAP: 3, // water goes down at least this far below the hunter
    // ---- Movement ----
    WALK_SPEED: 0.22,
    RUN_SPEED: 0.29, // a bit faster than a sprinting player
    BOAT_SPEED: 0.4, // boat speed on water (~8 blocks/second)
    // ---- Resources ----
    SEARCH_RADIUS: 64,
    STOCKPILE_MIN: 12,
    STOCKPILE_TARGET: 32,
    STOCKPILE_MAX: 64, // per block type
    EXPLORE_TRIES: 3,
    CHEAT_BATCH: 8,
    CRAFT_TICKS: 16,
    SMELT_TICKS: 14,
    WATER_RETRY: 1200,
    // ---- Pathfinding ----
    ASTAR_MAX_NODES: 2600,
    ASTAR_PER_TICK: 400, // node expansions per tick (also capped at ~3 ms per tick)
    MAX_DROP: 3,
    MAX_BREAK_TICKS: 240,
};
