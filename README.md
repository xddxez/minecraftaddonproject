# Hunter AI

A Minecraft Bedrock add-on with two AI players:

- **The Hunter** gears up from nothing to diamond and hunts you down (or hunts a Speedrunner when no one is playing in survival).
- **The Speedrunner** beats the game on its own (dragon, Wither, Warden, Elder Guardian, a golem, or a diamond) and fights back if you or a Hunter come for it.

Both of them count as players to hostile mobs, so zombies, skeletons and creepers go after them too. They fight back and clear out every hostile mob within 15 blocks. They leave animals alone, go after iron golems for quick iron, grab dropped diamond or netherite gear, and bridge, pillar and dig straight toward their target.

Requires Minecraft Bedrock **1.21.80+**, `@minecraft/server` 1.19.0 and `@minecraft/server-ui` 1.3.0.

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
