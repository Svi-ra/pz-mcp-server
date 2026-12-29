# Scripts and translations

Both systems share a personality: they parse what they can, ignore what they cannot, and log
almost nothing. Assume silence means failure until you have seen the thing work in-game.

## Contents

- [The `//` comment trap](#the--comment-trap)
- [Writing a script file](#writing-a-script-file)
- [Finding the right parameters](#finding-the-right-parameters)
- [Translations are JSON in B42](#translations-are-json-in-b42)
- [The 30 translation categories](#the-30-translation-categories)

## The `//` comment trap

`ScriptParser.stripComments` (`zombie/scripting/ScriptParser.java:52`) removes `/* ... */` and
nothing else. A `//` comment therefore survives into the parsed text, where `readBlock` treats the
comment *plus* the following `module Base` as a single block header, splits it on whitespace and
records the block type as `//`. The module is never registered, **every item and recipe in that
file quietly does not exist, and not one line is logged.** The first symptom arrives minutes later
as `Couldn't find item Base.YourItem` from whatever asked for one.

Zero vanilla script files use `//`. Use block comments — and do not nest them: `stripComments`
scans backwards from the last `*/`, so an inner opener deletes only the tail and leaves the head
of the comment behind as live text.

```bash
grep -rn "//" <mod>/*/media/scripts/
```

## Writing a script file

- Everything lives inside a `module` block, and the module name plus the block id form the full
  type (`module MyMod { item Widget { ... } }` → `MyMod.Widget`). Vanilla's module is `Base`;
  adding to `Base` is legitimate and is what most mods do for items other mods will reference.
- Unknown keys are ignored in silence, so a mistyped parameter is indistinguishable from an
  omitted one. This is why parameters get looked up rather than recalled.
- Identifiers referenced from a script must already exist: `timedAction`, item ids, tags, fluids,
  recipes, sounds. `timedAction = Craft_Assembly` is the classic — it reads perfectly and is not a
  thing. The generic surface-assembly action is `Making_Surface`, declared in the generated file
  `media/scripts/generated/timedactions.txt`. Check with `pz_search_script` before shipping.
- B42 moved much of crafting into `craftRecipe` blocks with `inputs`/`outputs` children, and items
  gained `component` sub-blocks (`Durability`, `FluidContainer`, `ContextMenuConfig`, …). Copy the
  shape of a real vanilla file — `pz_search_script { query: "...", type: "recipe" }` — rather than
  a remembered B41 shape.

## Finding the right parameters

| Need | Call |
| --- | --- |
| Every parameter of a block, with types and defaults | `pz_get_api_doc { page: "item" }` (then `entry` for one) |
| One parameter's type, default, min/max, allowed values | `pz_get_api_doc { page: "item", entry: "Capacity" }` |
| Which block owns a parameter | `pz_find_script_param { name: "WeightReduction" }` |
| How vanilla actually writes it | `pz_search_script` |

`item` parameters are additionally gated by `ItemType`: the reference lists, per `base:*` type,
which parameters that item class even loads. Setting a `base:weapon` parameter on a `base:normal`
item is inert.

The reference is community-maintained and can lag the game. When it and the game disagree, the
game wins — confirm with `pz_search_script` (does vanilla use this key?) and `pz_search_java`
(does anything read it?).

## Translations are JSON in B42

`Translator.loadFiles` (`zombie/core/Translator.java:216`) iterates the category map and, for each
language in the fallback stack, calls `tryFillMapFromFile` for the base game and then for every
enabled mod's `common/` and version dir. `tryFillMapFromFile` (`:355`) builds exactly one path:

```java
new File("%s/media/lua/shared/Translate/%s/%s.json".formatted(rootDir, language, fileName))
```

There is no other loader. So in Build 42:

- The file is **`<Category>.json`**, a JSON object of key → string. The B41-era
  `<Category>_EN.txt` Lua-table files are read by nothing; a mod still shipping them is shipping
  dead weight, and `getText()` returns the key unchanged.
- The name is the **category**, not the key prefix. In-game UI strings live in `IG_UI.json` while
  their keys are `IGUI_*`. `IGUI.json` loads nothing.
- Malformed JSON throws `JSON Error in: <file>` — the one failure in this area that is loud.
- `Mod.json` with keys `name` and `description` translates the mod's own mod-manager entry
  (`Translator.readModTranslation`, `:414`).
- Language fallback walks each language's `base` up to the default, so an `EN` file is the floor
  under every other language.

## The 30 translation categories

From `Translator.BY_NAME` (`zombie/core/Translator.java:134`). Any other file name is loaded by
nothing:

```
Tooltip  IG_UI  Recipes  RecipeGroups  Farming  ContextMenu  SurvivalGuide  UI
Items  ItemName  Moodles  Sandbox  Challenge  Stash  Moveables  MakeUp
GameSound  DynamicRadio  EvolvedRecipeName  Recorded_Media  SurvivorNames
Attributes  Fluids  Print_Media  Print_Text  Entity  RadioData  BodyParts
MapLabel  Credits
```

Plus the two special files handled outside that map: `Mod.json` (mod name/description) and
`language.json` (declares a language folder itself, `Languages.java:71`).

Vanilla's own `media/lua/shared/Translate/EN` is the working example — 44 files, all `.json`.
