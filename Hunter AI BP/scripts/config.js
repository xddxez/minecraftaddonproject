/**
 * Tunable numbers for the Hunter.
 * Distances are in blocks. Times are in ticks (20 ticks = 1 second).
 * Speeds are in blocks per tick (0.2 = 4 blocks/second).
 */
export const ENTITY_ID = "hunter:hunter";
export const RUNNER_ID = "hunter:speedrunner";
/** The survival AI ("Player"): plays Minecraft forever. */
export const PLAYER_ID = "hunter:player";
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
    // ---- Hunger (like a player's, but 10 bars) ----
    FOOD_MAX: 10,
    HUNGER_EVERY: 6000, // loses 1 bar every 5 minutes
    STARVE_DAMAGE: 2, // with an empty bar: this much damage every second until it eats
    REGEN_FOOD: 9, // heals 1 health every REGEN_EVERY while it has at least this many bars
    REGEN_EVERY: 80,
    EAT_AT: 6, // eats between fights once it's down to this many bars (or can't heal)
    FOOD_HUNT_AT: 4, // this hungry with nothing to eat: goes and kills an animal
    FOOD_HUNT_RANGE: 32,
    AIR_SURFACE: 180, // ticks under water before it swims up for air (it drowns after 300)
    FLEE_DIST: 16, // runs this far from the player before building its hiding pillar
    HIDE_HEIGHT: 6, // how tall the hiding pillar is
    // ---- Iron golems ----
    GOLEM_SCAN: 16, // watches golems this far away and notices when one comes for it
    GOLEM_DETECT: 7, // goes and picks a fight with a calm golem this close
    GOLEM_IRON_DETECT: 28, // ...or this far away while it still needs iron gear (golems = quick iron)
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
    WALK_SPEED: 0.27, // always sprinting, like a player in a speedrun
    RUN_SPEED: 0.29, // a bit faster than a sprinting player
    SPRINT_JUMP_SPEED: 0.35, // sprint-jumping on straight open ground (~7 blocks/second)
    SPRINT_JUMP_TIME: 600, // sprint-jumps in 30 second bursts...
    SPRINT_JUMP_REST: 100, // ...with 5 seconds of plain sprinting in between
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
    // ---- Clans (Player bots) ----
    CLAN_PHASE: 1, // the day a new world's clans start on (1 setup, 2 gathering, 3 war); /scriptevent hunter:phase N
    CLAN_AUTO_PHASE: true, // move on to the next day by itself...
    CLAN_DAY_TICKS: 24000, // ...after one in-game day
    CLAN_MAX: 5, // chiefs (= clans) at most (one chief per 3 Player bots)
    CLAN_SIZE: 10, // members per clan, the chief included
    CLAN_ACCEPT: 0.5, // chance a bot says yes when a chief asks
    CLAN_PITCH_COOLDOWN: 600, // a chief waits 30 s between recruiting attempts
    CLAN_ASK_AGAIN: 24000, // that chief leaves a bot that said no alone for a day
    CLAN_LEFT_ALONE: 6000, // ...and every chief for 5 minutes
    CLAN_RECRUIT_RANGE: 200, // day 1: how far a chief walks to ask someone
    CLAN_BASE_SPACING: 100, // a base has to be this far from every other clan's base spot
    CLAN_LEASH: 150, // members never go further than this from their base (and are home by night)
    BUILDER_RANGE: 50, // ...builders only work (and fetch materials) this close to it
    MINER_RANGE: 300, // ...miners go this far
    MINER_IRON: 64, // a working miner brings in at least this much iron a day...
    MINER_DIAMONDS: 15, // ...and this many diamonds (with an iron pickaxe)
    CLAN_TITHE: 0.15, // members put this share of their ores into the clan chest
    CLANLESS_AGGRO: 0.15, // chance a clanless bot picks a fight with a bot within 15 blocks...
    CLANLESS_TEMPER_EVERY: 600, // ...checked every 30 seconds
    CLANLESS_ASK_RANGE: 500, // once a day a clanless bot walks to the closest clan base this close and asks to join
    STASH_RANGE: 400, // clans this close to a diamond stash go for it
    CLAN_BASE_MIN_WOOD: 20, // logs within 16 blocks: good enough (it looks at most 2 hops further)
    CLAN_AGGRO: 15, // day 3: attack enemy clan members this close
    CLAN_COMPETE: 24, // ...or this close when both are harvesting (fighting over resources)
    KNIGHT_RANGE: 10, // knights never further than this from the chief
    JOB_WINDOW: 6000, // 5 minutes to get something done at your job...
    JOB_WARNINGS: 3, // ...or a warning; this many and you're exiled
    EXILE_GRACE: 1200, // an exile has a minute to leave before its old clan attacks
    SPY_TRUST: 24000, // a spy waits a full day inside before going for the chief
    TRAP_TNT: 5, // TNT a trapper puts under an enemy chest
    CLAN_RAID_ARMOR: 1, // a raid needs members in a full set of at least this (1 leather, 3 iron)...
    CLAN_RAID_ARMORED: 3, // ...this many of them (the rest come along, armor or not)
    CLAN_RAID_DROP: 50, // raiders are teleported this far from the enemy base, then walk in
    CLAN_RAID_TIME: 3600, // a raid lasts 3 minutes at most
    CLAN_RAID_GAP: 48000, // one raid in the whole world every 2 in-game days
    CLAN_DEFEND_RANGE: 50, // whoever attacks a member gets chased by the whole clan until this far from the base
    CLAN_SWAP_EVERY: 6000, // knights and miners trade jobs every 5 minutes
    CLAN_SABOTAGE_EVERY: 12000, // day 3: someone robs the closest enemy chest every 10 minutes
    CLAN_WOLF_CHANCE: 0.5, // chance a day that a wild wolf wanders in for a member who has none
    SUPPLY_EVERY: 18000, // every 15 minutes each clan's chest gets a supply drop:
    SUPPLY_DIAMONDS: 15, // diamonds,
    SUPPLY_IRON: 15, // iron ingots and a random enchanted iron armor piece
    TRAP_INVIS_RANGE: 50, // a trapper this close to an enemy base goes invisible...
    TRAP_INVIS_TIME: 600, // ...for 30 seconds...
    TRAP_INVIS_COOLDOWN: 18000, // ...once every 15 minutes
    PLAYER_JOIN_BASE: 0.2, // a real player asking a chief to join: this chance...
    PLAYER_JOIN_PER_KILL: 0.1, // ...plus this much per kill since their last death
    CLAN_GOLEMS: 2, // iron golem guards per clan (they only fight on day 3)
    CLAN_GOLEM_IRON: 36, // iron ingots from the clan chest per golem
    CASTLE_RADIUS: 14, // castle walls: a square 29 blocks across around the keep
    BUILD_REACH: 7, // builders place blocks this far away
    // ---- Player bots ----
    SURFACE_TICKS: 12000, // 10 minutes on the surface...
    UNDERGROUND_TICKS: 18000, // ...then up to 15 underground, and around again
    ANIMAL_RANGE: 15, // they go after animals this close (food)
    FRIEND_RANGE: 45, // a Friend stays this close to its player (it digs/builds its way back)
    // ---- Hostile mobs ----
    MOB_RANGE: 15, // kills every hostile mob within this distance (animals are left alone)
    // ---- Items on the ground ----
    PICKUP_SCAN: 10, // looks for dropped items this far away
    PICKUP_SCAN_RUNNER: 16, // (the Speedrunner isn't chasing anyone: it looks around more)
    PICKUP_DETOUR: 30, // walks over for items worth at least this much
    PREMIUM_SCAN: 24, // spots dropped diamond / netherite tools and armor this far away (and goes for them first)
    // ---- End crystal PvP ----
    CRYSTAL_COOLDOWN: 12, // ticks between crystals (was 36: much faster crystal PvP now)
    CRYSTAL_HIT_DELAY: 1, // place → hit on the very next tick
    CRYSTAL_MIN: 2.2,
    CRYSTAL_MAX: 5.5,
    // ---- Pathfinding ----
    ASTAR_MAX_NODES: 3000,
    ASTAR_PER_TICK: 800, // node expansions per tick (also capped by ASTAR_MS)
    ASTAR_MS: 4, // max script time per tick spent planning
    ASTAR_WEIGHT: 1.3, // >1 = decides much faster, paths only slightly longer
    ASTAR_GREEDY: 4, // used after failures: bulldozes straight through walls
    ASTAR_FINISH: 12, // a new goal waits this many ticks for the current search to finish
    BREACH_RANGE: 20, // pathing keeps failing this close to the player → tunnel straight at them
    MAX_DROP: 3,
    BRIDGE_COST: 2.5, // extra path cost per bridged block: it walks around or down/up a dip when that's
    // reasonable, and only bridges real gaps (a wide ravine, water, lava) — never out into thin air
    PILLAR_COST: 2.0, // path cost of one block of pillaring up
    MAX_BREAK_TICKS: 240,
};
