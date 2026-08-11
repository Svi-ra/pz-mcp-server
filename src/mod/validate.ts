import fs from "node:fs";
import path from "node:path";
import { listFiles, readTextFile } from "../game/files.js";
import { parseScriptFile } from "../game/scripts.js";

export interface Issue {
  level: "error" | "warning" | "info";
  message: string;
  where?: string;
}

export interface ModInfo {
  file: string;
  /** folder that holds this mod.info — the root of its `media/` tree */
  base: string;
  fields: Record<string, string>;
}

export function parseModInfo(file: string): ModInfo {
  const fields: Record<string, string> = {};
  for (const line of readTextFile(file).split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 0) continue;
    const key = t.slice(0, eq).trim();
    const value = t.slice(eq + 1).trim();
    // repeated keys (require=, tiledef=) are joined
    fields[key] = fields[key] ? `${fields[key]},${value}` : value;
  }
  return { file, base: path.dirname(file), fields };
}

/** Finds every mod.info at or below `root` (root, or Build 42 version folders). */
export function findModInfos(root: string): ModInfo[] {
  const out: ModInfo[] = [];
  const direct = path.join(root, "mod.info");
  if (fs.existsSync(direct)) out.push(parseModInfo(direct));
  for (const entry of fs.existsSync(root)
    ? fs.readdirSync(root, { withFileTypes: true })
    : []) {
    if (!entry.isDirectory()) continue;
    const nested = path.join(root, entry.name, "mod.info");
    if (fs.existsSync(nested)) out.push(parseModInfo(nested));
  }
  return out;
}

const REQUIRED = ["name", "id"];
const RECOMMENDED = ["description", "poster", "author", "modversion"];
const KNOWN_LUA_DIRS = new Set(["client", "server", "shared"]);

export function validateMod(root: string): { issues: Issue[]; summary: string } {
  const issues: Issue[] = [];
  if (!fs.existsSync(root)) {
    return { issues: [{ level: "error", message: `No such folder: ${root}` }], summary: "" };
  }

  const infos = findModInfos(root);
  if (infos.length === 0) {
    issues.push({
      level: "error",
      message:
        "No mod.info found. Build 42 expects mods/<Mod>/<42|common>/mod.info; Build 41 expects mods/<Mod>/mod.info.",
      where: root,
    });
  }

  let luaCount = 0;
  let scriptCount = 0;

  for (const info of infos) {
    const rel = path.relative(root, info.file).replace(/\\/g, "/") || "mod.info";
    for (const key of REQUIRED) {
      if (!info.fields[key]) {
        issues.push({ level: "error", message: `mod.info is missing required key "${key}"`, where: rel });
      }
    }
    for (const key of RECOMMENDED) {
      if (!info.fields[key]) {
        issues.push({ level: "warning", message: `mod.info has no "${key}"`, where: rel });
      }
    }
    if (info.fields.id && /\s/.test(info.fields.id)) {
      issues.push({ level: "error", message: `id "${info.fields.id}" contains whitespace`, where: rel });
    }
    if (info.fields.poster) {
      for (const poster of info.fields.poster.split(",")) {
        if (!fs.existsSync(path.join(info.base, poster.trim()))) {
          issues.push({ level: "warning", message: `poster "${poster.trim()}" does not exist`, where: rel });
        }
      }
    }

    const media = path.join(info.base, "media");
    if (!fs.existsSync(media)) {
      issues.push({ level: "error", message: "no media/ folder next to this mod.info — nothing will load", where: rel });
      continue;
    }

    const luaDir = path.join(media, "lua");
    if (fs.existsSync(luaDir)) {
      for (const entry of fs.readdirSync(luaDir, { withFileTypes: true })) {
        const stray =
          (entry.isDirectory() && !KNOWN_LUA_DIRS.has(entry.name)) ||
          (entry.isFile() && entry.name.endsWith(".lua"));
        if (stray) {
          issues.push({
            level: "info",
            message:
              `media/lua/${entry.name} sits outside client/server/shared — current builds only ` +
              "auto-load those three, so move it unless something requires it explicitly",
            where: rel,
          });
        }
      }
      const luaFiles = listFiles(luaDir, [".lua"]);
      luaCount += luaFiles.length;
      for (const f of luaFiles) {
        const relf = path.relative(root, f).replace(/\\/g, "/");
        let text: string;
        try {
          text = fs.readFileSync(f, "utf8");
        } catch {
          continue;
        }
        if (text.charCodeAt(0) === 0xfeff) {
          issues.push({ level: "warning", message: "file starts with a UTF-8 BOM, which the Lua loader may reject", where: relf });
        }
        const opens = (text.match(/\bfunction\b/g) ?? []).length;
        const ends = (text.match(/\bend\b/g) ?? []).length;
        if (opens > ends) {
          issues.push({ level: "warning", message: `${opens} "function" vs ${ends} "end" — possible unterminated block`, where: relf });
        }
      }
    } else {
      issues.push({ level: "info", message: "no media/lua folder (fine for texture/script-only mods)", where: rel });
    }

    const scriptsDir = path.join(media, "scripts");
    if (fs.existsSync(scriptsDir)) {
      for (const f of listFiles(scriptsDir, [".txt"])) {
        const relf = path.relative(root, f).replace(/\\/g, "/");
        const blocks = parseScriptFile(f, root);
        scriptCount += blocks.length;
        const text = readTextFile(f);
        if (!/\bmodule\s+\S/.test(text)) {
          issues.push({ level: "error", message: "script file has no `module <Name> { ... }` wrapper", where: relf });
        }
        const open = (text.match(/{/g) ?? []).length;
        const close = (text.match(/}/g) ?? []).length;
        if (open !== close) {
          issues.push({ level: "error", message: `unbalanced braces: ${open} "{" vs ${close} "}"`, where: relf });
        }
        for (const b of blocks) {
          if (b.type === "item" && !/\bDisplayName\s*=/.test(b.body)) {
            issues.push({ level: "warning", message: `item ${b.name} has no DisplayName`, where: `${relf}:${b.line}` });
          }
        }
      }
    }

    const translate = path.join(media, "lua", "shared", "Translate");
    if (fs.existsSync(translate)) {
      for (const entry of fs.readdirSync(translate, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== entry.name.toUpperCase()) {
          issues.push({
            level: "warning",
            message: `Translate/${entry.name} should be an uppercase language code (EN, RU, ...)`,
            where: rel,
          });
        }
      }
    }
  }

  const layout = infos.some((i) => path.dirname(i.file) === path.resolve(root))
    ? "Build 41 style (mod.info at the mod root)"
    : "Build 42 style (mod.info inside a version folder)";
  const summary =
    `${infos.length} mod.info found — ${layout}; ` +
    `${luaCount} Lua file(s), ${scriptCount} script definition(s).`;
  return { issues, summary };
}
