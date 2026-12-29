# How the game finds and loads a mod

Every claim here was traced to the Build 42 decompiled source; the citation is the file and line
to re-check when a build changes. Re-verify with `pz_read_java` rather than trusting this file
after a game update.

## Contents

- [Folder layout and version resolution](#folder-layout-and-version-resolution)
- [mod.info keys](#modinfo-keys)
- [Lua load order](#lua-load-order)
- [Client, server and shared](#client-server-and-shared)
- [Tiles and texture packs](#tiles-and-texture-packs)

## Folder layout and version resolution

```
Zomboid/mods/
  MyMod/
    common/          optional, build-agnostic
      mod.info
      media/
    42/              a version folder
      mod.info
      poster.png
      media/
```

`ZomboidFileSystem.getModVersionDirName` (`zombie/ZomboidFileSystem.java:459`) walks the mod
folder's children, reads each name as a game version, and keeps the **highest version that is
both ≥ the minimum required version and ≤ the running game version**. If nothing matches it falls
back to the minimum required version's name. `ChooseGameInfo.Mod` (`:492`) then resolves
`commonDir` and `versionDir`, and the two are used *together* — `media`, `actiongroups`,
`AnimSets` and `anims_X` are each resolved in both.

Consequences worth designing around:

- A folder named `43/` will be ignored by a 42.x game but will take over the moment the player
  updates. That is the mechanism for shipping one archive that spans builds.
- `common/` is not a fallback for a missing file inside `42/` — both trees are scanned, so a file
  present in both means the version dir simply wins for that one path.
- A mod folder is only listed if `common/mod.info` or `<version>/mod.info` exists
  (`ZomboidFileSystem.java:489`). A `mod.info` anywhere else makes the mod invisible, not broken.
- A folder literally named `examplemod` is refused (`:485`).

## mod.info keys

Parsed line by line in `ChooseGameInfo.readModInfoAux` (`zombie/gameStates/ChooseGameInfo.java:181-330`).
The 17 keys the parser recognises, in the order it tests them:

| Key | Notes |
| --- | --- |
| `name=` | Display name. `Mod.json` can translate it |
| `poster=` | Image path, resolved against the version dir then `common/`. May repeat; the first is the main poster |
| `description=` | **Accumulates across every matching line** (`mod.desc = mod.desc + ...`), so repeated lines concatenate |
| `require=` | Comma-separated mod ids |
| `incompatible=` | Comma-separated; makes both sides unselectable together |
| `loadModAfter=`, `loadModBefore=` | Comma-separated ordering hints |
| `id=` | The unique id used in mod lists. Not the Workshop id |
| `author=`, `modversion=`, `category=`, `url=` | Metadata for the mod manager |
| `icon=` | Small image, resolved like `poster=` |
| `pack=` | Texture pack file name. `type=ui` switches flags; a `.floor` pack drops the compression flag. An empty value **aborts the whole mod.info** |
| `tiledef=` | `tiledef=<name> <number>`; the number must be 100–8189. Wrong arity or a bad number **aborts the whole mod.info** |
| `versionMin=`, `versionMax=` | Parsed with `GameVersion.parse`; an unparseable value aborts the mod.info |

Two traps follow from how the parser is written:

- Most keys are matched with `String.contains`, not `startsWith`, and the tests are ordered. A line
  containing `name=` anywhere is read as the mod name. There is **no comment syntax** in mod.info —
  a "commented-out" line still matches.
- The `pack=`, `tiledef=` and `version*=` error paths `return null`, which discards the entire
  mod.info. One malformed tiledef line therefore makes the whole mod disappear from the list rather
  than losing only its tiles. `DebugType.Mod.error` logs it, so check the console when a mod vanishes.

The community reference for the same file is `pz_get_api_doc { page: "modinfo" }`, which agrees
with the parser on all 17 keys and adds prose on each.

## Lua load order

`LuaManager.LoadDirBase(sub)` (`zombie/Lua/LuaManager.java:1134`) builds the load list as:

1. every vanilla file under `media/lua/<sub>/`, sorted case-insensitively;
2. then, per mod in mod load order, that mod's `common/media/lua/<sub>` and
   `<version>/media/lua/<sub>` files, sorted case-insensitively within the mod.

It then runs them in that order, **skipping any relative path already loaded** (`HashSet done`).

- Mods always run after vanilla, so overriding a vanilla global at file scope works.
- Because of the dedup, a mod file whose *relative path* matches a vanilla file is skipped
  entirely — vanilla loaded it first. Shadowing `media/lua/client/ISUI/ISBBQMenu.lua` disables
  your file, not vanilla's. Nest mod Lua under a mod-named folder.
- Load order between mods follows the mod list and the `loadModAfter` / `loadModBefore` hints,
  so never depend on another mod's global at file scope; resolve it inside an event handler.
- `SandboxVars.lua` is deliberately excluded from the multiplayer checksum (`:1210`).

## Client, server and shared

| Caller | Loads |
| --- | --- |
| Main menu / client boot (`LuaManager.LoadDirBase()`, `:1244`) | `shared`, then `client` |
| Entering a game (`GameLoadingState.java:149`) | additionally `server` |
| Dedicated server (`GameServer.java:1453`) | `shared`, then `client` **checksum-only**, then `server` |

The dedicated server passes `onlyChecksum = true` for `client`, so client files are hashed but
never executed there. Anything the server must run at runtime belongs in `shared` or `server`;
anything that touches UI belongs in `client` or it will explode on a dedicated server.

## Tiles and texture packs

The game loads the **binary** `.tiles`, not the `.txt` — editing the text tiledef alone changes
nothing in-game; re-import and re-export it from TileZed. The two outputs go to different folders
and both mistakes fail silently:

```
<version>/media/<name>.tiles                 tiledef -- media ROOT
<version>/media/texturepacks/<name>.pack     texture pack -- texturepacks/
```

Putting the `.tiles` beside the `.pack` produces `tiledef file "<name>" ... not found`. Both must
also be declared in `mod.info` via `pack=` and `tiledef=<name> <100-8189>`.
