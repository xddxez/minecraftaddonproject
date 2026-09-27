/**
 * Tunable numbers for the Hunter.
 * Distances are in blocks. Times are in ticks (20 ticks = 1 second).
 * Speeds are in blocks per tick (0.2 = 4 blocks/second).
 */
export const ENTITY_ID = "hunter:hunter";
export const RUNNER_ID = "hunter:speedrunner";
export const BOOK_ID = "hunter:goal_book";
export const TARGET_TAG = "hunter_target";
/** Players a Speedrunner is fighting (its built-in melee AI only goes for these). */
export const RUNNER_TAG = "sr_target";
/** Items the mobs threw on purpose (bartering) — never picked back up. */
export const THROWN_TAG = "hunter_thrown";
/** What a dead Hunter dropped: the loot is the player's — the next Hunter starts fresh and leaves it alone. */
export const DEATH_TAG = "hunter_death_drop";
export const WORLD_GOAL_DP = "hunter:runner_goal";
export const DP_SESSION = "hunter:session";
/** Older versions kept every session in this one property (still read once, then cleared). */
export const WORLD_DP = "hunter:sessions_v1";
/** Now: a list of session ids, and each session in a property of its own (one string can only hold ~32k characters). */
export const WORLD_INDEX_DP = "hunter:index_v2";
export const SESSION_DP_PREFIX = "hunter:s_";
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
    // ---- Start ----
    COUNTDOWN: 10, // seconds before a freshly spawned hunter starts moving
    // ---- Staying with the player ----
    // (only while nobody is in creative/spectator: watchers keep it loaded, so it never teleports then)
    LEASH_MAX: 40, // farther than this (horizontal) → catch-up teleport
    LEASH_TP_DIST: 28, // catch-up teleport lands about this far from the player
    GATHER_RADIUS_FROM_PLAYER: 36, // only mines resources this close to the player
    DIM_FOLLOW_DIST: 50, // lands this far from the player after a dimension change
    RESPAWN_DIST: 30, // a fresh hunter appears this far from the player after death
    RESPAWN_DELAY: 100,
    MISSING_RECOVER: 80, // if the hunter got unloaded, bring it back after this long
    MISSING_RECOVER_DIST: 36,
    // ---- Health ----
    LOW_HP: 10, // 5 hearts
    RECOVER_HP: 16, // heals to 8 hearts before coming back down
    HEAL_EVERY: 20, // +1 health this often while hiding
    FLEE_DIST: 16, // runs this far from the player before building its hiding pillar
    HIDE_HEIGHT: 6, // how tall the hiding pillar is
    // ---- Iron golems ----
    GOLEM_SCAN: 16, // watches golems this far away and notices when one comes for it
    GOLEM_DETECT: 7, // goes and picks a fight with a calm golem this close
    GOLEM_BACKOFF: 8, // after angering a golem it runs until the golem is about this far, then pillars
    GOLEM_PILLAR: 4,
    GOLEM_REACH: 5.5,
    GOLEM_NOHIT_TIMEOUT: 600, // 30 seconds without landing a hit → give up
    GOLEM_REENGAGE: 100, // after a golem hits it: retreat, then deal with it again after this long
    GOLEM_IGNORE: 1200,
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
    ESCAPE_SPEED: 0.34, // running away (low health, golems): about sprint-jumping speed
    BOAT_SPEED: 0.4, // boat speed on water (~8 blocks/second)
    // ---- Resources ----
    SEARCH_RADIUS: 64,
    DIRT_RADIUS: 32, // looks for dirt this close
    STOCKPILE_MIN: 24, // once it has a shovel it digs dirt whenever it has fewer blocks than this
    STOCKPILE_TARGET: 64, // ...until it has this many
    STOCKPILE_MAX: 128, // per block type
    RESTOCK_AT: 12, // while hunting: runs low on blocks → quick dirt run (if the player isn't close)
    RESTOCK_SAFE_DIST: 14,
    RESTOCK_TIME: 900,
    MINE_SPEED: 2, // breaks blocks this much faster than a player with the same tool
    EXPLORE_TRIES: 3,
    CHEAT_BATCH: 8,
    CRAFT_TICKS: 16,
    SMELT_TICKS: 14,
    WATER_RETRY: 1200,
    // ---- Speedrunner ----
    ENGAGE_DIST: 5, // a survival player this close (or one that hits it) gets fought
    DISENGAGE_DIST: 10, // ...until they're this far away again
    AREA_RADIUS: 4, // ticking area it keeps around itself (chunks)
    AREA_RECENTER: 24,
    RODS: 6,
    PEARLS: 12,
    EYES: 12,
    OBSIDIAN: 12, // 10 for the portal + spares for crystal PvP
    EXPLORE_LEGS: 8, // legs of ~30 blocks before it settles for what it can find
    HUD_EVERY: 10,
    // ---- Items on the ground ----
    PICKUP_SCAN: 10, // looks for dropped items this far away
    PICKUP_SCAN_RUNNER: 16, // (the Speedrunner isn't chasing anyone: it looks around more)
    PICKUP_DETOUR: 30, // walks over for items worth at least this much
    // ---- End crystal PvP ----
    CRYSTAL_COOLDOWN: 36,
    CRYSTAL_MIN: 2.2,
    CRYSTAL_MAX: 5.5,
    // ---- Pathfinding ----
    ASTAR_MAX_NODES: 3000,
    ASTAR_PER_TICK: 800, // node expansions per tick (also capped by ASTAR_MS)
    ASTAR_MS: 4, // max script time per tick spent planning
    ASTAR_WEIGHT: 1.3, // >1 = decides much faster, paths only slightly longer
    ASTAR_GREEDY: 4, // used after failures: bulldozes straight through walls
    ASTAR_FINISH: 12, // a new goal waits this many ticks for the current search to finish
    BREACH_RANGE: 12, // pathing keeps failing this close to the player → tunnel straight at them
    MAX_DROP: 3,
    MAX_BREAK_TICKS: 240,
};
