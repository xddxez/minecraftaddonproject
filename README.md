# Hunter AI

A Minecraft Bedrock add-on: **the Hunter**, a zombie that gears up from nothing to diamond and hunts you down. It gathers resources, crafts and smelts, pathfinds (A*), bridges/pillars, fights with sword and shield, clutches falls with a water bucket, deals with iron golems, and follows you across dimensions.

Requires Minecraft Bedrock **1.21.80+** and `@minecraft/server` 1.19.0.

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

- `/scriptevent hunter:start` – release a hunter targeting you
- `/scriptevent hunter:stop` – remove all hunters
- `/scriptevent hunter:skip <1-4>` – give hunters wood/stone/iron/diamond gear
- `/scriptevent hunter:status` – print hunter state
- `/scriptevent hunter:debug` – toggle debug output

## Building

```sh
./tools/package.sh
```

Open the resulting `dist/Hunter_AI.mcaddon` to import it into Minecraft. When releasing a new version, bump `version` in both `manifest.json` files (and the BP's dependency on the RP).
