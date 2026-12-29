---
name: pz-mod-development
description: How to build and debug Project Zomboid Build 42 mods — Lua, mod.info, media/scripts item/recipe/craftRecipe blocks, translations, tiledefs and texture packs, moveables and modData. Use this skill whenever the work touches a Project Zomboid mod: anything under a Zomboid/mods folder, a mod.info, a media/lua or media/scripts file, a .tiles or .pack, PZ Lua globals like ISBaseTimedAction/Events/getPlayer, or questions about what a tile property, script key or Java method does. Use it even when the user only says "my mod", names their mod folder, or pastes a PZ console error — most PZ mistakes fail silently in-game, and this skill exists to catch them before launch.
---

# Project Zomboid mod development (Build 42)

Project Zomboid punishes guessing in a specific way: **most mistakes fail silently.** A script
file with the wrong comment style registers nothing and logs nothing. A translation file with
the wrong name loads nothing and `getText()` hands back the key. A Java call with a plausible
but non-existent overload passes every static check and dies at runtime, in front of a player.
The game rarely tells you that you were wrong — it just quietly does nothing.

So the working method is not "write it, then debug it". It is **trace it, then write it.**

## Evidence before assertion

Every claim about a tile property, script key, Lua global or Java method must be traced to the
Build 42 game files, the Javadoc, or the decompiled source before it is written down. Wiki pages,
forum posts, other mods, the model's own memory of PZ, and earlier revisions of the mod are
*leads, not evidence*. A property with no reachable consumer is dead and should be removed,
however plausible its name.

The [pz-mcp-server](https://github.com/Svi-ra/pz-mcp-server) MCP server exists to make that cheap.
If its tools are available, use them; if they are not, say so rather than guessing, and offer to
grep the install directly (`media/lua`, `media/scripts`) as a weaker substitute.

| Question | Tool |
| --- | --- |
| Does this class/method exist? What are its parameters? | `pz_get_class`, `pz_search_member` |
| **Is my argument list right?** | **`pz_find_overloads` — always, before calling Java from Lua** |
| What does it actually *do*? | `pz_read_java`, `pz_search_java` |
| Does this tile property do anything? | `pz_search_lua`, then `pz_search_java` — find the reader |
| How does vanilla define this item/recipe? | `pz_search_script` |
| What parameters may this script block take? | `pz_get_api_doc`, `pz_find_script_param` |
| Which events exist? | `pz_list_events` |
| Is the mod still coherent? | `pz_validate_mod`, `pz_lint_lua` |
| Is the source the installed game's? | `pz_status`; `pz_update` makes it current |
| What did the last game update change? | `pz_diff_java` |
| Do a Java mod's patches still fit? | `pz_check_patches` |

Three sources, in increasing order of authority: **the Javadoc gives signatures, the vanilla Lua
gives usage, the decompiled Java source gives bodies.** Reach for the source whenever the first
two leave a question open — a tile property that appears in no Lua file may still be read by the
engine, and only the source can settle it. `pz_get_api_doc` (the community PZ-API-Docs reference)
is the fourth source and the right one for *script block* parameters, which the Javadoc never
describes; treat it as well-informed documentation rather than as the engine itself, and confirm
anything surprising against `pz_search_script` or the source.

## Before you ship

Run the bundled checker; it catches the silent killers in seconds:

```bash
python <skill>/scripts/check_mod.py <path-to-mod-folder>
```

Then `pz_validate_mod` and `pz_lint_lua` on the same folder. All three should be clean, with
only the known lint false positives (see `references/lua-runtime.md`).

## What the game actually loads

Details and evidence in `references/loading-and-layout.md`. The parts worth knowing by heart:

- A B42 mod is `<Mod>/42/mod.info` + `<Mod>/42/media/...`. The game picks the **highest-numbered
  version folder that does not exceed the running game version**, and loads `common/` alongside it,
  so `common/` is for anything build-agnostic (`ZomboidFileSystem.getModVersionDirName`).
- Lua loads **all vanilla files first, then mods in load order**, each mod's files sorted
  case-insensitively. Your file therefore always runs after the vanilla file it patches — which is
  why patching at file scope works.
- **A file whose path collides with a vanilla one never runs.** The loader keeps a set of relative
  paths already loaded and skips repeats (`LuaManager.LoadDirBase`), and vanilla goes first. Naming
  your file `media/lua/client/ISUI/ISBBQMenu.lua` does not override vanilla — it silently disables
  *your* file. Always nest mod Lua under a folder named after the mod.
- `shared` loads on both sides; `client` is UI and input; `server` holds loot and authority code.
  A dedicated server loads client Lua **for checksum only, without executing it**, so anything a
  server needs at runtime must not live in `client/`.

## Scripts (`media/scripts/*.txt`)

Full detail in `references/scripts-and-translations.md`. The three that bite:

- **`//` comments destroy the file, silently.** `ScriptParser.stripComments` strips `/* */` and
  nothing else, so a `//` line survives into the parsed text and swallows the following `module`
  header — every item and recipe in that file quietly ceases to exist, with **nothing logged**.
  The first symptom is a `Couldn't find item Base.X` minutes later. Use block comments, unnested.
  Zero vanilla script files use `//`.
- **Every identifier must exist.** `timedAction = Craft_Assembly` reads perfectly and is not a
  thing (the generic surface action is `Making_Surface`, defined in
  `media/scripts/generated/timedactions.txt`). Check every `timedAction`, item id, tag and fluid
  against `pz_search_script` before shipping.
- **Parameters are per-block and per-ItemType.** `pz_get_api_doc { page: "item", entry: "Capacity" }`
  gives type, default, min/max and allowed values; `pz_find_script_param` finds which block owns a
  parameter. Guessing a parameter name is the same as omitting it — unknown keys are ignored.

## Translations are JSON in Build 42

This is the rule most likely to be stale in older mods and older notes. B42's `Translator` reads
exactly one shape of path:

```
media/lua/shared/Translate/<LANG>/<Category>.json
```

`Translator.tryFillMapFromFile` formats `"%s/media/lua/shared/Translate/%s/%s.json"` and there is
no other loader. **The B41-era `<Category>_EN.txt` Lua-table files are not read at all** — a mod
still shipping them is shipping dead files, and `getText()` silently returns the key. Vanilla
ships 44 `.json` files under `media/lua/shared/Translate/EN`.

The file name is the **category**, not the key prefix: the in-game UI category is `IG_UI.json`
even though its keys are `IGUI_*`. The 30 valid category names are listed in
`references/scripts-and-translations.md`; a file with any other name is loaded by nothing.

Both a mod's `common/` and version dir are scanned, and `Mod.json` (keys `name`, `description`)
translates the mod's own entry in the mod manager.

## Lua practice

Detail and the pitfall catalogue in `references/lua-runtime.md`.

- **Check overloads, not names.** `pz_lint_lua` and the Javadoc summary both check that a *name*
  exists. `HaloTextHelper.addText(player, text, colour)` looks right and does not exist — the
  3-argument form takes a `String separator`. Run `pz_find_overloads` for any Java call whose
  argument list you have not personally verified.
- **Persisted state must be saved *and* transmitted.** Write through your own accessor and follow
  every mutation with an explicit save/transmit step, so multiplayer is not a special case.
- **On moveables, state must live in `modData.movableData`.** That is the one key the vanilla
  pipeline copies onto the item on pickup and back onto the object on placement
  (`ISMoveableSpriteProps.lua:1298` and `:2269`). Anything stored beside it is dropped when the
  object is picked up.
- **Prefer deriving state over ticking it.** Store the world time an activity began and compute
  progress as a function of the clock. That makes save/load, unloaded chunks and multiplayer round
  trips ordinary rather than special cases; a periodic tick is then only needed for *visible*
  stopping, not for production.
- **Sprites are a view of state, never a store of it.** Read state from your own model and pick a
  sprite from it; never read state back out of which sprite is showing.

## Working with the user's mod

Read the mod's own README, CHANGELOG and docs first — a mature mod usually encodes hard-won rules
that outrank general advice, and contradicting them without evidence wastes everyone's time. When
this skill and the mod's notes disagree, trace both to the game and say plainly which one the
evidence supports, with the file and line.

When you discover something the hard way — a silent failure, a wrong overload, a dead property —
write it into the mod's notes with its evidence. That is how the next session avoids the same hour.

Mods with a Java jar (ZombieBuddy patches, custom rendering): see the `pz-java-mod` skill. Testing in the running
game: `pz-game-control`. Publishing: `steam-workshop`. Player reports: `workshop-feedback`.

## References

- `references/loading-and-layout.md` — mod folder resolution, Lua load order, mod.info keys
- `references/scripts-and-translations.md` — script block rules, the comment trap, translation categories
- `references/lua-runtime.md` — events, modData, overload traps, lint false positives
- `scripts/check_mod.py` — pre-ship checker for the silent failures
