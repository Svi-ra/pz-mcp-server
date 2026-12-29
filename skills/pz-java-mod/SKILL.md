---
name: pz-java-mod
description: Build, patch, sign, measure and maintain Project Zomboid Build 42 mods that carry a Java jar loaded by ZombieBuddy - @Patch advice, hook choice, custom rendering in the FBO pipeline, frame-time work, jar signing, clean console, and what to re-check after a game update. Use whenever a PZ mod has a javaJarFile, a build.gradle, @Patch classes or custom drawing, when a hook silently does nothing, when a mod breaks after a game update, or when players report an "invalid ZBS" signature.
---

# Project Zomboid Java mods (Build 42, ZombieBuddy)

Lessons from two shipped mods. Line numbers move with every build: find the place again with `pz_search_java`, and check
`pz_status` first, because a source of another build misleads.

## Working method

- **Every engine fact needs evidence** from the source of the *installed* build (class and line), kept in the repo's
  `RECON.md`; decisions with their reasons in `DECISIONS.md` (D1, D2...), changes in `CHANGELOG.md`, lines for players in
  `docs/WORKSHOP_UPDATE_NOTES.md`. The next session starts from these files.
- **Split the mod**: a core module with the simulation and no game imports (unit tests and offline benchmarks run without
  the game), and an adapter with patches, rendering, options and packaging.
- **After each change**: tests, then deploy, with the game closed. A jar replaced under a running game fails later with
  `NoClassDefFoundError`.
- Then look at it in the game yourself (`pz-game-control`). Unit tests do not see depth, camera or load order.

## Patches

- `mod.info`: `require=\ZombieBuddy`, `javaJarFile`, `javaPkgName`. A jar under `media/java/client/` is skipped on
  dedicated servers.
- **Patch classes must be in exactly `javaPkgName`.** Subpackages are ignored without an error. The same holds for
  `@LuaMethod` globals.
- **Annotate every advice parameter** (`@Patch.Argument(i)`, `@Patch.This`...). An unannotated one binds to the target's
  argument at the same index. `@Argument(i)` matches any overload with at least i+1 fitting arguments: list the overloads
  with `pz_find_overloads` and patch each one the game really calls.
- **Every hook**: try/catch; the first error is logged once, the feature switches off, vanilla goes on.
- **Prefer no hook.** `OnTickEvenPaused`, polling the loaded squares, or a sprite's own flags can replace a patch.
  `FBORenderCell` and `IsoChunk` are patched by many mods: avoid them.
- **Two mods patching one class can lose one of the patches**, because the later transformer starts from the original
  bytes. Count the hook's calls; if the world is drawn and it never ran, call `retransformClasses` for that class once,
  then warn once.
- **`@LuaMethod` globals exist only if the mod was on the main menu's list when the game started.** Enabled only in a
  save, the jar patches but the globals are nil. Read saved options from Java as well, and check for nil in Lua.
- **Verify offline** before launching: a throwaway JVM with the ZombieBuddy agent
  (`patches_jar=<relative path>:<package>`; it splits at the first `:`, so no drive letter) that loads the target classes
  without initialising them and fails on agent errors.

## After a game update

1. `pz_status`: the server decompiles a new jar by itself. Wait for it, or `pz_update`.
2. `pz_check_patches { mod_path }`: are all patched classes and methods still there?
3. `pz_diff_java`: which declarations changed; with `class_name` and `bodies`, what changed inside a hooked method. A hook
   can still apply and do nothing because its caller moved.
4. Fields count too: a jar compiled against the old build throws `NoSuchFieldError` when a field is gone. For one jar
   that serves several builds, look the member up once by name (`VarHandle`, reflection) with a fallback.
5. Build against the new jar, run the tests and the offline patch check, then every feature in the game.

## Drawing in the FBO pipeline

- Since 42.23 the FBO chunk renderer is the only one. Static objects are baked into chunk textures and redrawn only when
  the chunk level is dirty, so what must move needs the per-frame layer.
- The main thread fills the frame, `TextureDraw.GenericDrawer.render()` runs on the render thread. Copy what it needs;
  never read live state there.
- Depth is linear in `x + y` and `z` (`IsoDepthHelper`); smaller is nearer. One draw call can hold many things when each
  vertex carries its own depth.
- **Things that shake against the ground** miss the camera correction: the camera offset is cut to whole pixels and chunk
  textures are drawn with `fixJigglyModelsX/Y`. Apply the same correction, rounded where the texture is drawn with NEAREST.
- `Texture.render` has several overloads; with wind effects on, `performRenderFrame` takes the `ObjectRenderEffects` one.

## Performance

- Measure in the game: average and longest frame per part, main thread and drawing apart. Close other heavy programs, and
  say what the numbers were taken with.
- A budget per frame (about 1.5 ms on the main thread), distance and zoom levels of detail, sleeping objects.
- Spread whole-grid work over frames, chunk by chunk; move arrays by rows with `System.arraycopy`.
- **First-call hitches are uncompiled code**, 200-300 ms for a big loop. Warm the loops up on a low-priority thread while
  the menu is open. Compile with `-XDstringConcat=inline`: the first `invokedynamic` string costs about 15 ms.
- No allocation in the simulation step.

## Motion that looks wrong

Judge it frame by frame, not by a clip: `pz_game_frames`, or offline statistics per wind speed (range in pixels, share of
frames that reverse direction, main frequency). Buzzing means a self-excited oscillator; follow the load with a damped
response instead. Advance gusts by the distance the air travelled, never by wind x time, or a change of wind jumps the
phase. Turn the limits into a test.

## Clean console

A normal session prints one version line, one status line per world, and WARN/ERROR when something is really wrong; all
else goes through a `debug()` that is off by default. A unit test that scans the sources for other prints keeps it so.
Check with `pz_game_log { tag: "MyMod" }` before a release.

## Signing

See `references/signing.md`: how a signed jar works, the author registry, and what "invalid ZBS" means.
