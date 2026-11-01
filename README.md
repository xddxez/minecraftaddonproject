# Hunter AI

A Minecraft Bedrock add-on with two AI players:

- **The Hunter** gears up from nothing to diamond and hunts you down (or hunts a Speedrunner when no one is playing in survival).
- **The Speedrunner** beats the game on its own (dragon, Wither, Warden, Elder Guardian, a golem, or a diamond) and fights back if you or a Hunter come for it.

Both of them count as players to hostile mobs, so zombies, skeletons and creepers go after them too. They fight back and clear out every hostile mob within 15 blocks. They leave animals alone, go after iron golems for quick iron, grab dropped diamond or netherite gear, and bridge, pillar and dig straight toward their target.

Requires Minecraft Bedrock **1.21.80+**, `@minecraft/server` 1.19.0 and `@minecraft/server-ui` 1.3.0.

## Clans (Player bots)

Spawn a bunch of Player bots (`/scriptevent hunter:player`) and they play out a 3-day clan cycle:

- **Day 1 — Setup:** up to 5 random clanless bots become chiefs (one per 3 bots). A chief always wears at least a full set of iron armor. Chiefs walk up to clanless bots one at a time and ask them to join (50/50). A bot that says no is left alone for a while, and chiefs never recruit other chiefs. Everyone is neutral.
- **Day 2 — Gathering:** members gather at their chief, then the chief settles quickly on a surface spot at least 100 blocks from every other clan's base spot (it prefers spots with trees) and teleports every member to it, once ever. The base is the clan's respawn point; members stay within 150 blocks of it and are home by night. If a chief can't find a spot, sneak + right-click it to get a "Place Base Here" snowball and use it where the base should go (or `/scriptevent hunter:setbase`). Miners dig the underground bunker and tunnels where the clan lives, builders start the castle, and everyone else harvests wood. Still neutral.
- **Day 3 — War:** clans attack enemy clan members within 15 blocks (24 when they're harvesting the same spot). Golem guards, spies and trappers switch on. Building goes on: keep, community hall (everyone pitches in), walls, towers, houses, then a skyscraper. Once at least 3 members wear a full set of armor, the chief can call a raid (the unarmored come along too): the raiders are teleported 50 blocks from an enemy base, walk in and attack. Only one clan in the world can raid every 2 in-game days; a clan that lost a member to another clan raids that clan (payback), otherwise a random one. Defenders come up to the surface and fight with everything they have. If a chief dies during a raid, it's 50/50: its people fight to the death, or they scatter into the wild, clanless.

Jobs: **chief** (leads, and mines like a miner when there's nothing else to do; its knights come along), **knights** (stay within 10 blocks of the chief and defend it), **miners** (iron, diamonds, coal and stone into the clan's double chest; they dig the bunkers; they make iron armor — diamond once everyone has iron — and walk it over to whoever has none, the chief first). Every 5 minutes knights and miners swap jobs so everybody takes a turn mining. Also **builders** (walls, towers, keep, houses, skyscraper), **spy** (max 1: poses as a clanless bot, gets recruited by an enemy clan, waits a day, then goes for their chief; if caught, that clan hunts him), **trapper** (5 TNT under an enemy clan's chest, then runs and sets it off; within 50 blocks of the enemy base it can go invisible for 30 seconds, once every 15 minutes). The chief moves people between jobs when something falls behind.

A member that gets nothing done at its job for 5 minutes gets a warning. At 3 warnings it's exiled and has to leave, or its old clan attacks it. Other clans can recruit exiles. Clanless bots trade ores and spare weapons with a clan's chest for iron and gold. Once a chief dies, nobody in that clan respawns any more.

- **Miners** bring in at least a stack of iron and 15 diamonds a day, and can go up to 300 blocks from the base. **Builders** stay within 50 blocks. Everyone else stays within 150.
- Every member puts 15% of its ores into the clan chest.
- **Clanless bots** have only one life. They have a 15% chance to pick a fight with a bot within 15 blocks, and once a day walk to the closest clan base and ask to join (50/50).
- **Defending:** whoever attacks a member (another clan, a clanless bot or a real player) gets chased by the whole clan until they're 50 blocks from the base. Anyone who breaks a clan's chests or buildings is hunted to the death. Bots never dig through, pillar in or drop blocks inside a clan's base, and the bunker and tunnels are dug from the inside out, straight.
- **Supply drops:** every 15 minutes each clan's chest gets 15 diamonds, 15 iron and a random enchanted iron armor piece.
- **Sabotage:** on day 3 a builder or miner sneaks into the closest enemy base every 10 minutes and robs their chest.
- **Wolves:** every member (not the spy) tames a wolf that fights alongside it.
- **Real players can join:** right-click a chief to ask. The chance starts at 20% and goes up 10% with every kill since your last death. Clanmates defend you, and enemy clans attack you on day 3.
- **Diamond stash:** on day 3 nights an obsidian box with a chest holding a stack of diamonds appears between the bases. The first clan to break in keeps it.

## Everyone

- Every bot turns diamonds into diamond gear as soon as it has them (mined, looted or taken off a kill).
- **Health, armor and hunger like a player:** 20 health; armor points from what it wears (leather 7, chainmail 12, iron 15, diamond/netherite 20 for a full set, less for single pieces), shown with `/scriptevent hunter:status` and in the admin stick menu. 10 hunger bars, one lost every 5 minutes; at 0 it takes 2 damage a second until it eats. Cooked food fills 2 bars, raw food 1. It only heals by itself with 9+ bars. Hungry with no food, it goes and kills an animal; Player bots cook raw meat in a furnace when they have coal.
- Fall damage and drowning are real: they have 15 seconds of air and swim up before it runs out.
- They hit as hard as a player holding the same thing (diamond sword 8, netherite sword 9, iron axe 6, a fist 1).
- For wood they chop the closest log, any kind, tree or not. They bridge and pillar only with dirt and cobblestone (netherrack / end stone / blackstone in the Nether and End), never logs or planks.
- Player bots and Speedrunners go: 30 wood → wooden tools → stone tools → 30 coal → iron pickaxe → more iron → strip-mine for full diamond gear.
- Player bots spend 10 minutes on the surface, then up to 15 underground, and around again. They hunt animals within 15 blocks for food.
- Movement is closer to a player's: exactly a player's jump height (sprint-jumps keep their speed, no stall), knockback that carries them, little air control, and no bridging out into thin air. Whatever they're holding (blocks, food, tools) shows in their hand.

## The book

Every player gets the **Hunter AI book** the first time they join. It has:

- **Scoreboard:** most kills and the biggest clans.
- **Settings:** clans on or off. Off means Player bots don't form clans, pair up or team up; they just survive.
- **Admin:** pause / unpause (Hunters, Speedrunners, AI Players or everything) and teleport any bot to you or you to it.
- **Spawn my Friend AI:** a Player bot that's yours. It stays within 45 blocks (digging or building its way back), protects you, hands you its diamonds and iron (throw some back and it keeps those), builds you a house with a bed and sets your spawn there, kills golems for iron, takes anything you throw at it as a gift, and always respawns.

**Admin stick:** hit any bot with a plain stick (no damage) to open its menu: make it a chief (new clan or its own), put it in a clan with a job, change its job, take it out of its clan, teleport it to you or you to it, or pause.

- `/scriptevent hunter:pause [hunters|speedrunners|players|all]` / `hunter:unpause [...]` pause and unpause.
- `/scriptevent hunter:phase 1|2|3` jumps to a day (otherwise it moves on by itself every in-game day; see `CLAN_PHASE` / `CLAN_AUTO_PHASE` in `config.js`).
- `/scriptevent hunter:clans` shows the phase, every clan's base and build progress, whether it's raid-ready, each member's job, warnings and what it's doing right now, and the exiles.
- `/scriptevent hunter:setbase` sets the base of the closest chief that doesn't have one yet, right where you stand.

## Layout

| Path | Contents |
| --- | --- |
| `Hunter AI BP/` | Behavior pack: entity, loot tables, scripts |
| `Hunter AI BP/scripts/main.js` | Script entry: event wiring and `/scriptevent` commands |
| `Hunter AI BP/scripts/config.js` | Tunable numbers (ranges, speeds, timings) |
| `Hunter AI RP/` | Resource pack: client entity, animations, lang |
| `tools/package.sh` | Zips both packs into `dist/Hunter_AI.mcaddon` |

## Commands

Run in-game (cheats on):

- `/scriptevent hunter:start [normal|hard|impossible]` – release a hunter targeting you
- `/scriptevent hunter:runner [goal]` – add a Speedrunner (goals: dragon, diamond, golem, warden, elder, wither)
- `/scriptevent hunter:goal <goal>` – change the Speedrunner goal
- `/scriptevent hunter:book` – get the goal book
- `/scriptevent hunter:stop` – remove all hunters and speedrunners
- `/scriptevent hunter:skip <1-4>` – give them wood/stone/iron/diamond gear
- `/scriptevent hunter:status` – print their state
- `/scriptevent hunter:debug` – toggle debug output

## Building

```sh
./tools/package.sh
```

Open the resulting `dist/Hunter_AI.mcaddon` to import it into Minecraft. When releasing a new version, bump `version` in both `manifest.json` files (and the BP's dependency on the RP).
