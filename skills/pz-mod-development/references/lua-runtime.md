# Lua runtime notes

What the static checks cannot see, and the traps that only show up in a log — or in a player's
save. Everything here is traceable; re-check with `pz_read_java` / `pz_find_overloads` when a
build changes.

## Contents

- [Calling Java from Lua](#calling-java-from-lua)
- [What pz_lint_lua can and cannot catch](#what-pz_lint_lua-can-and-cannot-catch)
- [Events](#events)
- [modData and persistence](#moddata-and-persistence)
- [Deriving state instead of ticking it](#deriving-state-instead-of-ticking-it)

## Calling Java from Lua

The Lua bridge resolves by name and argument count at call time. A wrong argument list is not a
syntax error, not a lint error, and not a load error — it is a runtime exception in the middle of
whatever the player was doing.

**Always run `pz_find_overloads` on a call you have not personally verified.** The canonical
example, and the reason the tool exists:

```
pz_find_overloads { name: "addText", class_name: "HaloTextHelper" }

addText(IsoPlayer, String)
addText(IsoPlayer, String, String separator)
addText(IsoPlayer, String, String separator, HaloTextHelper.ColorRGB)
addText(IsoPlayer, String, String separator, int r, int g, int b)
```

`addText(player, text, colour)` — the shape everyone writes from memory — does not exist; the
three-argument form takes a separator string. For coloured text the helpers are
`addGoodText(player, text)` and `addBadText(player, text)`.

Related traps of the same family, all found by reading the body rather than the name:

- `getCurrentUsesFloat()` returns `uses * useDelta`, i.e. the **0–1 fraction**, not a count
  (`DrainableComboItem.java:91`). The integer is `getCurrentUses()`; a `Base.Sandbag` at
  `UseDelta 0.25` has four.
- Method names repeat across unrelated classes (`getModData` exists on `GameTime`, `VehiclePart`
  and two texture managers, with different meanings). Confirm the *class* as well as the name —
  `pz_get_class`, or `pz_find_overloads { class_name: ... }`.
- Java enums and constant tables (`ItemTag`, `TilePropertyKey`, body locations, colours) are
  listed in the PZ-API-Docs `java` section — `pz_get_api_doc { page: "item_tags" }` — which is
  faster than hunting the field list in the source.

## What pz_lint_lua can and cannot catch

It flags method calls, globals and `Events.X` names that appear **nowhere** — not in the Java API,
not in the mod, not in vanilla Lua. That makes it good at typos and invented names, and it stays
quiet on correct code. It is not a type checker.

Known false positives: it knows the Java API and the mod, **not the vanilla Lua UI classes**. Calls
like `:derive()`, `:instantiate()`, `:addToUIManager()`, `:removeFromUIManager()`,
`:drawRectBorder()`, `:titleBarHeight()` and `:setResizable()` come from vanilla Lua base classes
and will be reported from any UI file or timed action. Expect them; do not "fix" them.

What it structurally cannot catch, each of which has burned someone:

- **Argument lists** — see above. Names exist; signatures are not checked.
- **Script identifiers** — `timedAction`, item ids, tags. A script file is text to the linter.
- **Dynamically built names** — `self["get" .. field](self)` is invisible to it, and conversely a
  name assembled at runtime can produce a false positive.
- **Anything about load order or file placement** — that is `pz_validate_mod`'s job, and the
  path-collision rule in `references/loading-and-layout.md` is not checked by either.

## Events

`pz_list_events` enumerates the events the game actually fires (184 in current B42), with the
files that declare or handle each. Use it instead of recalling an event name: a handler registered
against a misspelled event is never called and never complains.

`Events.X.Add(fn)` at file scope runs at load time, which is before the world exists. Anything
that needs a player, a cell or another mod's globals belongs inside a handler for
`OnGameStart`, `OnCreatePlayer` or similar — not at file scope.

## modData and persistence

- `getModData()` on an object or item is a `KahluaTable` that persists with the save. It is the
  normal place for mod state.
- **On moveables, state must live under `modData.movableData`.** `ISMoveableSpriteProps.lua:1298`
  copies exactly that key onto the item when the object is picked up, and `:2269` copies it back
  onto the object when it is placed. Anything stored beside it is silently dropped, which reads in
  play as "my machine forgot everything when I moved it".
- Mutating a table is not the same as persisting or transmitting it. Route writes through one
  accessor and follow every mutation with an explicit save/transmit step, so single-player and
  multiplayer take the same path rather than multiplayer being a special case discovered later.
- Keep the shape versioned. A `version` field plus a migration step costs little and is the
  difference between a save that upgrades and a save that has to be abandoned.

## Deriving state instead of ticking it

Where an activity progresses over time (a machine grinding, a process curing), store the world
time it began and compute progress as a pure function of the clock, the recipe and the conditions.
Advancing then becomes idempotent and order-independent, which is what makes save/load, unloaded
chunks and multiplayer round trips ordinary code paths rather than three separate bug reports. A
periodic tick is still useful — but only so an unattended machine visibly *stops* on time, not to
accumulate the work.

The same instinct applies to sprites: pick the sprite from the state model, and never read state
back out of which sprite is currently showing. One direction only.
