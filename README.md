# Hunter AI

A Minecraft Bedrock add-on with two AI players:

- **The Hunter** gears up from nothing to diamond and hunts you down (or hunts a Speedrunner when no one is playing in survival).
- **The Speedrunner** beats the game on its own (dragon, Wither, Warden, Elder Guardian, a golem, or a diamond) and fights back if you or a Hunter come for it.

Both of them count as players to hostile mobs, so zombies, skeletons and creepers go after them too. They fight back and clear out every hostile mob within 15 blocks. They leave animals alone, go after iron golems for quick iron, grab dropped diamond or netherite gear, and bridge, pillar and dig straight toward their target.

Requires Minecraft Bedrock **1.21.80+**, `@minecraft/server` 1.19.0 and `@minecraft/server-ui` 1.3.0.

## Clans (Player bots)

Spawn a bunch of Player bots (`/scriptevent hunter:player`) and they form clans:

- **Chief**: one per clan, up to 5 clans with 10 members each. The chief walks up to bots that aren't in a clan and asks them to join (50/50 yes or no). Chiefs never recruit other chiefs. Once there are enough members in full armor, the chief leads raids on enemy bases, and everyone stays within 20 blocks of the chief.
- **Guards** (max 2): never more than 30 blocks from the chief. They go for anyone who comes at it, assassins included.
- **Builders**: an underground bunker, a mine down toward diamond level, castle walls with a gate, four corner towers and a keep.
- **Miners**: mine coal, iron and diamonds, smelt the iron and store everything in the clan chest. Members make their iron armor (and diamond swords) from it.
- **Assassin** (1, or 2 in big clans): sneaks into enemy bases invisibly to kill their chief. If it hits anyone else, that clan hunts it down.
- **Golem guards**: every 36 iron in the clan chest becomes an iron golem guard (max 2) that goes after enemy clan members.
- Respawns work as usual (3 lives each), but once a chief dies, nobody in that clan respawns any more.

`/scriptevent hunter:clans` lists every clan, its jobs, what it's building and whether it's raiding.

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
