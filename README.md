# pz-mcp-server

An MCP server for **Project Zomboid mod development**. It gives an AI assistant what
modders constantly need:

1. **The Java API** the game exposes to Lua — searchable, from the
   [unofficial PZ Javadocs](https://codeberg.org/albion/PZ-JavaDocs) (Build 42).
2. **The vanilla game files** — the game's own Lua, its events, and its item/recipe scripts.
3. **The script/mapping reference** — every script block parameter, tile property, distribution,
   translation and XML format, from
   [PZ-API-Docs](https://github.com/PZ-Wiki-Modding/PZ-API-Docs).
4. **Mod project tooling** — scaffold, validate, and lint a mod against the real API; check that a Java mod's patches
   still fit the game.
5. **The game itself** — start it in a separate test profile, run Lua, click the UI, take screenshots, step frame by
   frame, change weather and season.
6. **Current sources** — when Steam updates the game, the server decompiles the new build by itself and can tell what
   changed.
7. **Working guides** — the skills behind all this, from two shipped mods, for any MCP client.

Everything runs locally. The network is used for documentation only: Javadoc pages when first asked for, and once a day
a check for a newer Javadoc and a `git pull` of PZ-API-Docs (`PZ_AUTO_UPDATE=off` turns the daily check off).

## Setup

Requires Node 18+.

```bash
git clone https://github.com/Svi-ra/pz-mcp-server.git
git clone https://github.com/PZ-Wiki-Modding/PZ-API-Docs.git
cd pz-mcp-server && npm install && npm run build
```

Clone PZ-API-Docs *next to* the server, so the layout is:

```
somewhere/
  pz-mcp-server/
  PZ-API-Docs/            <- the script/mapping reference (rst sources)
```

That is where the server looks by default; otherwise set `PZ_API_DOCS_DIR`. The checkout is optional: only its four
tools need it. The Javadoc needs no setup: its index (under 1 MB) is fetched at the first start, class pages when they
are first asked for.

### Register with Claude Code

```bash
claude mcp add pz --scope user -- node /absolute/path/to/pz-mcp-server/dist/index.js
```

Or copy [`.mcp.json.example`](.mcp.json.example) to `.mcp.json` in your modding folder and
fill in the paths.

### Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `PZ_JAVADOC_DIR` | `../pz-javadocs-pages`, then `./javadocs` | Optional: a full copy of the Javadoc site; used while it is not older than the published one |
| `PZ_JAVADOC_URL` | `https://albion.codeberg.page/PZ-JavaDocs` | The published Javadoc |
| `PZ_GAME_DIR` | common Steam locations | Game install (the folder holding `media/`) |
| `PZ_AUTO_UPDATE` | `on` | `off`: no automatic decompile and no daily check; `pz_update` still works |
| `PZ_DECOMPILED_DIR` | `./decompiled` | Where the server keeps the sources it decompiles, one folder per build |
| `PZ_VINEFLOWER_JAR` | `./tools/vineflower*.jar`, then a ZomboidDecompiler next to the server | The decompiler |
| `PZ_JAVA` | the game's own `jre64` | Java that runs the decompiler |
| `PZ_SOURCE_DIR` | a ZomboidDecompiler output in the usual places | Optional: a source tree you made yourself (the folder holding `zombie/`), used until the server has one of the installed build |
| `PZ_API_DOCS_DIR` | `../PZ-API-Docs`, then `./pz-api-docs` | PZ-API-Docs checkout (repo root or its `docs/source`) |
| `PZ_MODS_DIR` | `%USERPROFILE%/Zomboid/mods` | Where mods live and get scaffolded |
| `PZ_CACHE_DIR` | `./.cache` | Derived class-hierarchy index, update state and log |
| `PZ_BASH`, `PZ_PYTHON` | Git Bash found through `git`; `python` | For the game tools and the jar checks |

Run `pz_status` to see what got resolved and which game build each source is from. The Javadoc comes by itself; the game-file tools
need `PZ_GAME_DIR`, the source tools need a decompiled source (`pz_update` makes it) and the reference tools need
`PZ_API_DOCS_DIR`, and each says so plainly when its source is missing.

## Keeping data current

Each source is tied to a game build. `pz_status` prints the versions and the state of updates.

- **Game files** are read live from the install.
- **Decompiled source.** Put [Vineflower](https://github.com/Vineflower/vineflower/releases)'s jar into `tools/` once.
  At start and before tool calls (at most once a minute) the server compares the hash of `projectzomboid.jar` with the
  builds it has. A new jar is decompiled in the background, at low priority on half the cores: a few minutes and up to
  6 GB of memory. The tools switch over when it is complete; until then they answer from the older source and say so.
  It never starts while the game runs, only one runs at a time however many servers are open, a jar that failed is not
  retried until it changes, and the last three builds are kept for `pz_diff_java`.
- **Javadoc** and **PZ-API-Docs** are checked once a day; the first is mirrored page by page in `.cache/javadoc`, the
  second gets `git pull --ff-only`. The Javadoc is published by a third party and can lag the game; the decompiled
  source is the ground truth when they disagree.
- By hand: `pz_update`, or `npm run update` (`-- source`, `-- docs`, `--force`). Log: `.cache/update.log`.

## Tools

### Java API

| Tool | What it does |
| --- | --- |
| `pz_search_class` | Fuzzy class search; also matches CamelCase initials (`IGC` → `IsoGameCharacter`) |
| `pz_get_class` | Signature, inheritance, fields, constructors, methods with javadoc. `filter` regex for big classes, `include_inherited` to pull in supertype methods |
| `pz_search_member` | Find a method/field across all ~4,000 classes — "which class has `getModData()`?" |
| `pz_list_package` | Classes and sub-packages of a package |
| `pz_get_hierarchy` | Supertypes, subtypes, and interface implementors |

### Vanilla game files (needs `PZ_GAME_DIR`)

| Tool | What it does |
| --- | --- |
| `pz_search_lua` | Regex search of `media/lua`, with optional path glob and context lines |
| `pz_read_lua` | Read a vanilla Lua file by line range (sandboxed to the install) |
| `pz_list_events` | Event names the game fires, with the files that declare or handle them |
| `pz_search_script` | Item/recipe/vehicle definitions from `media/scripts`, returned as whole blocks |

### Decompiled game source

The Javadoc gives signatures; this gives bodies. The server makes it itself (see *Keeping data current*).

| Tool | What it does |
| --- | --- |
| `pz_search_java` | Regex search over the source — what a method actually does, who reads a tile property, how vanilla implements something |
| `pz_read_java` | Read a class by name (`HaloTextHelper` or `zombie.characters.HaloTextHelper`), optionally a line range |
| `pz_find_overloads` | Every declaration of a method name, with its full parameter list |
| `pz_diff_java` | What changed between two builds: classes, declarations, or the bodies of one class. Trees made by different decompilers differ in style too |
| `pz_check_patches` | A Java mod's ZombieBuddy `@Patch` targets against the source: which classes and methods are gone |
| `pz_update` | Decompile the installed game and refresh the documentation now |

### Script & mapping reference (needs `PZ_API_DOCS_DIR`)

| Tool | What it does |
| --- | --- |
| `pz_list_api_docs` | The 134 documented pages, by section (`scripts`, `mapping`, `java`, `translations`, `xml`) |
| `pz_get_api_doc` | Read a page — a script block (`item`, `craftRecipe`, `component Durability`), `tile_properties`, `rooms`, a translation or XML format. `entry` for one parameter, `doc_section` for one part |
| `pz_search_api_docs` | Regex search over the whole reference |
| `pz_find_script_param` | A parameter or property by name across every block: type, default, min/max, allowed values |

### The running game (Windows, needs Git Bash)

These drive the game through [PZ-Test-Bridge](https://github.com/Svi-ra/PZ-Test-Bridge), a development-only mod that
needs ZombieBuddy. Tests run in their own profile (`<home>/ZomboidTest`: mods, saves, options), so your saves and mod
list are not touched. The player gets god mode on entering, and Lua that takes it away is refused unless you allow it.
TestBridge runs any Lua it is given: never enable it in saves you play.

| Tool | What it does |
| --- | --- |
| `pz_game_start`, `pz_game_wait` | Mod list, launch, latest save or a new test world; long steps go on in the background |
| `pz_game_status`, `pz_game_log` | State, profile and saves; errors and one mod's lines from `console.txt` |
| `pz_game_lua` | Lua in the running game, like the debug console |
| `pz_game_ui` | The UI as a tree; click by id or text |
| `pz_game_shot` | Screenshot, returned as a picture |
| `pz_game_frames` | Pause, step frame by frame with a probe and a picture of each, unpause |
| `pz_game_weather` | Weather and season |
| `pz_game_quit` | Close the game properly |
| `pz_modcheck` | Static check of another mod: patches, replaced files, risky calls, conflicts with your jar (needs Python) |

### Guides

`pz_guide` serves the skills in [`skills/`](skills): `pz-mod-development`, `pz-java-mod`, `pz-game-control`,
`steam-workshop`, `workshop-feedback`. In Claude Code they can also be installed as skills:

```bash
npm run install-skills              # leaves skills that differ alone; -- --force replaces them, with a backup
```

### Mod projects

| Tool | What it does |
| --- | --- |
| `pz_scaffold_mod` | New mod skeleton: `mod.info`, client/server/shared Lua, a script file, a translation stub |
| `pz_validate_mod` | mod.info keys, poster, `media/lua` placement, script `module` wrappers, brace balance, Translate folders |
| `pz_lint_lua` | Flags `:method()` calls that exist on no Java class, engine globals that don't exist, and `Events.X` names the game never fires |
| `pz_status` | Which data sources resolved, their versions, and the state of updates |

## Notes

- The scaffold defaults to the **Build 42** layout (`mods/<Mod>/42/mod.info` + `media/`);
  pass `layout: "b41"` for the old flat layout, or `version_dir: "common"` for a build-agnostic mod.
- `pz_lint_lua` is heuristic. It only reports names that appear **nowhere** — not in the Java
  API, not in the mod, not in vanilla Lua — so dynamically built names can still produce
  false positives. It caught `getBodyDammage()`, `getCellz()` and a made-up event in testing
  while staying silent on correct code.
- `pz_find_overloads` is the one to reach for before calling a Java method from Lua: the
  Javadoc summary and `pz_lint_lua` both check names, not argument lists, so a wrong overload
  passes every static check and only fails at runtime.
- The PZ-API-Docs tools read the repository's `.rst` sources directly, so a plain `git clone`
  is enough — no Sphinx build. That reference is community-maintained: a parameter it does not
  list may still be valid, so cross-check with `pz_search_script` before concluding.
- The class hierarchy is parsed once from `overview-tree.html` and cached in `.cache/`.

## Tests

```bash
npm run build
npm test                               # updates, version diff, guides, safety; no running game needed
node test/smoke.mjs                    # every tool, over a real stdio session
node test/lint.mjs <mod-folder>        # validate + lint one mod
node test/gamefiles.mjs                # game-file tools (set PZ_GAME_DIR first)
```

## Credits

The API data comes from [albion's unofficial PZ Javadocs](https://codeberg.org/albion/PZ-JavaDocs),
and the script/mapping reference from
[PZ-API-Docs](https://github.com/PZ-Wiki-Modding/PZ-API-Docs) by the PZ Wiki Modding group.
This project only reads those checkouts — it does not redistribute them.

Project Zomboid is a trademark of The Indie Stone. This is an unofficial, fan-made tool.

## License

MIT — see [LICENSE](LICENSE).
