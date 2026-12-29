#!/usr/bin/env python3
"""Pre-ship checks for a Project Zomboid Build 42 mod.

Every check here is for a failure the game does NOT report: a script file killed by a `//`
comment, a translation file the loader never opens, a Lua file whose path collides with a
vanilla one and is skipped, a tiledef in the wrong folder. Each finding cites the rule so it
can be re-verified against the game rather than believed on faith.

    python check_mod.py <mod-folder> [--game-dir <ProjectZomboid install>]

Exit status is 1 if anything at ERROR level was found, 0 otherwise.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

# Translator.BY_NAME, zombie/core/Translator.java:134 — any other file name is loaded by nothing.
TRANSLATION_CATEGORIES = {
    "Tooltip", "IG_UI", "Recipes", "RecipeGroups", "Farming", "ContextMenu", "SurvivalGuide",
    "UI", "Items", "ItemName", "Moodles", "Sandbox", "Challenge", "Stash", "Moveables",
    "MakeUp", "GameSound", "DynamicRadio", "EvolvedRecipeName", "Recorded_Media",
    "SurvivorNames", "Attributes", "Fluids", "Print_Media", "Print_Text", "Entity",
    "RadioData", "BodyParts", "MapLabel", "Credits", "Mod",
}

# ChooseGameInfo.readModInfoAux, zombie/gameStates/ChooseGameInfo.java:181-330
MODINFO_KEYS = {
    "name", "poster", "description", "require", "incompatible", "loadModAfter", "loadModBefore",
    "id", "author", "modversion", "icon", "category", "url", "pack", "tiledef",
    "versionMax", "versionMin",
}

# Windows consoles often default to cp1252; the citations contain em dashes.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

findings: list[tuple[str, str, str]] = []  # (level, where, message)


def report(level: str, where: str, message: str) -> None:
    findings.append((level, where, message))


def rel(path: Path, root: Path) -> str:
    try:
        return str(path.relative_to(root)).replace("\\", "/")
    except ValueError:
        return str(path)


def find_content_roots(mod: Path) -> list[Path]:
    """The dirs the game treats as mod content: `common/` plus every version folder.

    ZomboidFileSystem.getModVersionDirName picks the highest version <= the running game, but
    for checking purposes every candidate matters — a broken file in `41/` is still shipped.
    """
    roots = [d for d in mod.iterdir() if d.is_dir() and (d / "mod.info").exists()]
    if not roots and (mod / "mod.info").exists():
        roots = [mod]  # B41-style flat mod
    return roots


def check_modinfo(info: Path, root: Path, mod: Path) -> None:
    text = info.read_text(encoding="utf-8", errors="replace")
    seen = set()
    for lineno, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        key = line.split("=", 1)[0].strip() if "=" in line else None
        if key in MODINFO_KEYS:
            seen.add(key)
        elif key:
            report("WARN", f"{rel(info, mod)}:{lineno}",
                   f"unknown key '{key}=' — the parser ignores it (17 keys are recognised)")
        elif not line.startswith("/*"):
            # mod.info has no comment syntax; keys are matched with String.contains.
            report("WARN", f"{rel(info, mod)}:{lineno}",
                   "line has no key= — mod.info has no comment syntax, and any line "
                   "*containing* a key is parsed as that key")

        if key == "tiledef":
            parts = line.split("=", 1)[1].split()
            ok = len(parts) == 2 and parts[1].isdigit() and 100 <= int(parts[1]) <= 8189
            if not ok:
                report("ERROR", f"{rel(info, mod)}:{lineno}",
                       "tiledef= needs '<name> <number 100-8189>'; a bad line makes the game "
                       "discard the ENTIRE mod.info and the mod vanishes from the list")
        if key == "pack" and not line.split("=", 1)[1].strip():
            report("ERROR", f"{rel(info, mod)}:{lineno}",
                   "empty pack= aborts the whole mod.info")

    for required in ("name", "id"):
        if required not in seen:
            report("ERROR", rel(info, mod), f"missing {required}=")
    if "poster" not in seen:
        report("WARN", rel(info, mod), "no poster= — the mod manager shows a blank tile")

    # Declared packs and tiledefs must exist, in the right folders.
    media = root / "media"
    for lineno, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if line.startswith("pack="):
            name = line[len("pack="):].split("type=")[0].strip()
            if name and not list((media / "texturepacks").glob(f"{Path(name).stem}.*")):
                report("ERROR", f"{rel(info, mod)}:{lineno}",
                       f"pack '{name}' not found in media/texturepacks/")
        if line.startswith("tiledef="):
            parts = line[len("tiledef="):].split()
            if parts:
                stem = Path(parts[0]).stem
                at_root = (media / f"{stem}.tiles").exists()
                misplaced = (media / "texturepacks" / f"{stem}.tiles").exists()
                if misplaced and not at_root:
                    report("ERROR", f"{rel(info, mod)}:{lineno}",
                           f"'{stem}.tiles' is in media/texturepacks/ but the game reads it from "
                           "media/ — this fails as 'tiledef file not found'")
                elif not at_root:
                    report("ERROR", f"{rel(info, mod)}:{lineno}",
                           f"declared tiledef '{stem}.tiles' not found in media/")


def check_scripts(root: Path, mod: Path) -> None:
    for f in (root / "media" / "scripts").rglob("*.txt"):
        text = f.read_text(encoding="utf-8", errors="replace")
        for lineno, line in enumerate(text.splitlines(), 1):
            # `//` survives stripComments and swallows the following module header.
            if re.search(r"(?<!:)//", line):
                report("ERROR", f"{rel(f, mod)}:{lineno}",
                       "'//' comment — ScriptParser.stripComments only strips /* */, so this "
                       "swallows the module header and every block in the file silently "
                       "ceases to exist, with nothing logged")
        if text.count("/*") > text.count("*/"):
            report("ERROR", rel(f, mod), "unterminated /* block comment")
        if re.search(r"/\*(?:(?!\*/).)*/\*", text, re.S):
            report("WARN", rel(f, mod),
                   "nested /* */ — stripComments scans backwards from the last terminator and "
                   "leaves the head of the comment behind as live text")
        if text.strip() and not re.search(r"^\s*module\s+\S+", text, re.M):
            report("WARN", rel(f, mod), "no 'module <name>' block — nothing here will register")


def check_translations(root: Path, mod: Path) -> None:
    tdir = root / "media" / "lua" / "shared" / "Translate"
    if not tdir.is_dir():
        return
    for lang_dir in sorted(d for d in tdir.iterdir() if d.is_dir()):
        for f in sorted(lang_dir.iterdir()):
            if not f.is_file():
                continue
            if f.suffix.lower() == ".txt":
                # `<Category>_<LANG>.txt` is the B41 shape. Whether that is fatal or merely
                # dead weight depends on whether the strings also exist as JSON.
                category = re.sub(r"_[A-Za-z]{2,3}$", "", f.stem)
                superseded = (lang_dir / f"{category}.json").exists()
                report("WARN" if superseded else "ERROR", rel(f, mod),
                       "Build 42 reads only <Category>.json here (Translator.tryFillMapFromFile "
                       "formats '.../Translate/%s/%s.json'), so this B41-style file is never "
                       + ("opened — dead weight, the .json beside it is what loads"
                          if superseded else
                          "opened: these strings are missing in-game and getText() silently "
                          "returns the key"))
                continue
            if f.suffix.lower() != ".json":
                report("WARN", rel(f, mod), "not a .json file — the loader ignores it")
                continue
            if f.stem not in TRANSLATION_CATEGORIES and f.name != "language.json":
                hint = ""
                if f.stem.upper().replace("_", "") == "IGUI":
                    hint = " — the in-game UI category is 'IG_UI', even though its keys are IGUI_*"
                report("ERROR", rel(f, mod),
                       f"'{f.stem}' is not one of the 30 translation categories{hint}; "
                       "no loader opens this file")
            try:
                json.loads(f.read_text(encoding="utf-8", errors="replace"))
            except json.JSONDecodeError as e:
                report("ERROR", f"{rel(f, mod)}:{e.lineno}",
                       f"malformed JSON ({e.msg}) — this one is loud: 'JSON Error in: ...'")


def check_lua(root: Path, mod: Path, game_dir: Path | None) -> None:
    lua = root / "media" / "lua"
    if not lua.is_dir():
        return
    for sub in lua.iterdir():
        if sub.is_dir() and sub.name not in {"client", "server", "shared"}:
            report("WARN", rel(sub, mod),
                   "only media/lua/{client,server,shared} are loaded by LoadDirBase")

    vanilla: set[str] = set()
    if game_dir:
        vlua = game_dir / "media" / "lua"
        if vlua.is_dir():
            vanilla = {
                str(p.relative_to(vlua)).replace("\\", "/").lower()
                for p in vlua.rglob("*.lua")
            }
    for f in lua.rglob("*.lua"):
        key = str(f.relative_to(lua)).replace("\\", "/").lower()
        if key in vanilla:
            report("ERROR", rel(f, mod),
                   "path collides with a vanilla Lua file — LoadDirBase skips a relative path "
                   "it has already loaded, and vanilla loads first, so THIS file never runs. "
                   "Nest mod Lua under a mod-named folder")
        depth = key.count("/")
        if depth == 1 and f.suffix == ".lua":
            report("WARN", rel(f, mod),
                   "sits directly in client/server/shared — a mod-named subfolder avoids "
                   "colliding with vanilla or another mod")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mod", type=Path, help="the mod folder (the one holding 42/ or common/)")
    ap.add_argument("--game-dir", type=Path, default=os.environ.get("PZ_GAME_DIR"),
                    help="Project Zomboid install, for the vanilla path-collision check")
    args = ap.parse_args()

    mod: Path = args.mod.resolve()
    if not mod.is_dir():
        print(f"not a directory: {mod}", file=sys.stderr)
        return 2

    game_dir = Path(args.game_dir).resolve() if args.game_dir else None
    if game_dir and not (game_dir / "media").is_dir():
        report("WARN", "--game-dir", f"no media/ under {game_dir}; skipping collision check")
        game_dir = None

    roots = find_content_roots(mod)
    if not roots:
        print(f"no mod.info found in {mod} or its version folders", file=sys.stderr)
        return 2

    for root in roots:
        check_modinfo(root / "mod.info", root, mod)
        check_scripts(root, mod)
        check_translations(root, mod)
        check_lua(root, mod, game_dir)

    errors = [f for f in findings if f[0] == "ERROR"]
    warns = [f for f in findings if f[0] == "WARN"]
    for level, where, message in errors + warns:
        print(f"{level:5}  {where}\n       {message}")
    print(f"\n{len(errors)} error(s), {len(warns)} warning(s) in "
          f"{', '.join(rel(r, mod) or '.' for r in roots)}")
    if not game_dir:
        print("note: pass --game-dir (or set PZ_GAME_DIR) to also check for Lua paths that "
              "collide with vanilla and are silently skipped")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
