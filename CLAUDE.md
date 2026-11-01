# Hunter AI add-on

## Versioning
Every change that ships a new build bumps the pack version (currently 1.10.0):
- small fixes/tweaks → patch (1.1.0 → 1.1.1)
- new behavior or bigger AI changes → minor (1.1.x → 1.2.0)

Bump it in all of these, keeping them identical:
- `Hunter AI BP/manifest.json`: `header.version`, both `modules[].version`, and the RP dependency version
- `Hunter AI RP/manifest.json`: `header.version` and `modules[].version`

Then run `./tools/package.sh` and hand the user `dist/Hunter_AI.mcaddon` (named with the version, e.g. `Hunter_AI_v1.1.1.mcaddon`).
