import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { pickJavadoc } from "./javadoc/mirror.js";
import { pickSource, type ActiveSource } from "./update/source.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, "..");

export interface Config {
  /** Root of the Javadoc in use; changes when a newer one arrives. "" when there is none yet. */
  javadocDir: string;
  /** A Javadoc checkout the user made, or null. */
  configuredJavadocDir: string | null;
  /** Project Zomboid install directory (the one containing `media/`), or null. */
  gameDir: string | null;
  /** Decompiled source the user pointed at or an old default location, or null. See `activeSource`. */
  configuredSourceDir: string | null;
  /** Where this server keeps the sources it decompiled itself, one folder per game build. */
  decompiledDir: string;
  /** PZ-API-Docs checkout — the folder holding `docs/source`, or null. */
  apiDocsDir: string | null;
  /** Folder holding local mods, normally %USERPROFILE%\Zomboid\mods. */
  modsDir: string;
  /** Where derived indexes are cached. */
  cacheDir: string;
}

function firstExisting(candidates: string[], marker?: string): string | null {
  for (const c of candidates) {
    if (!c) continue;
    const probe = marker ? path.join(c, marker) : c;
    try {
      if (fs.existsSync(probe)) return path.resolve(c);
    } catch {
      /* ignore */
    }
  }
  return null;
}

function detectGameDir(): string | null {
  const env = process.env.PZ_GAME_DIR;
  if (env) return fs.existsSync(path.join(env, "media")) ? path.resolve(env) : null;

  const suffix = path.join("steamapps", "common", "ProjectZomboid");
  const roots = [
    "C:\\Program Files (x86)\\Steam",
    "C:\\Program Files\\Steam",
    "C:\\SteamLibrary",
    ...["D", "E", "F"].flatMap((d) => [`${d}:\\Program Files (x86)\\Steam`, `${d}:\\Program Files\\Steam`]),
    "D:\\Steam",
    "D:\\SteamLibrary",
    "E:\\Steam",
    "E:\\SteamLibrary",
    path.join(os.homedir(), ".steam", "steam"),
    path.join(os.homedir(), "Library", "Application Support", "Steam"),
  ];
  const candidates = roots.map((r) => path.join(r, suffix));
  candidates.push("C:\\Program Files (x86)\\Steam\\steamapps\\common\\ProjectZomboid\\projectzomboid");
  return firstExisting(candidates, "media");
}

/**
 * Decompiled source root — the folder holding the `zombie/` package tree.
 * Optional: every source-backed tool degrades to a clear error without it.
 */
function detectSourceDir(): string | null {
  const env = process.env.PZ_SOURCE_DIR;
  const candidates = [
    env ?? "",
    "D:\\ZomboidDecompiler\\ZomboidDecompiler\\bin\\output\\source",
    path.resolve(packageRoot, "..", "ZomboidDecompiler", "bin", "output", "source"),
  ];
  return firstExisting(candidates, "zombie");
}

/**
 * PZ-API-Docs checkout (https://github.com/PZ-Wiki-Modding/PZ-API-Docs).
 *
 * Optional, like the decompiled source: the doc tools report a clear error
 * without it. The env var may point at the repo root or at `docs/source`.
 */
function detectApiDocsDir(): string | null {
  const env = process.env.PZ_API_DOCS_DIR;
  if (env) {
    const root = path.resolve(env);
    if (fs.existsSync(path.join(root, "docs", "source", "index.rst"))) return root;
    if (fs.existsSync(path.join(root, "index.rst"))) return root;
    return null;
  }
  const candidates = [
    path.join(packageRoot, "pz-api-docs"),
    path.resolve(packageRoot, "..", "PZ-API-Docs"),
    path.resolve(packageRoot, "..", "pz-api-docs"),
  ];
  return firstExisting(candidates, path.join("docs", "source", "index.rst"));
}

function detectJavadocDir(): string | null {
  const env = process.env.PZ_JAVADOC_DIR;
  const candidates = [
    env ?? "",
    path.join(packageRoot, "javadocs"),
    path.resolve(packageRoot, "..", "pz-javadocs-pages"),
    path.resolve(packageRoot, "..", "PZ-JavaDocs"),
  ];
  return firstExisting(candidates, "type-search-index.js");
}

export function loadConfig(): Config {
  const modsDir =
    process.env.PZ_MODS_DIR ?? path.join(os.homedir(), "Zomboid", "mods");
  const cacheDir = process.env.PZ_CACHE_DIR ?? path.join(packageRoot, ".cache");
  const configuredJavadocDir = detectJavadocDir();
  return {
    javadocDir: pickJavadoc(configuredJavadocDir, cacheDir) ?? "",
    configuredJavadocDir,
    gameDir: detectGameDir(),
    configuredSourceDir: detectSourceDir(),
    decompiledDir: process.env.PZ_DECOMPILED_DIR ?? path.join(packageRoot, "decompiled"),
    apiDocsDir: detectApiDocsDir(),
    modsDir,
    cacheDir,
  };
}

/** The source to read right now. Looked up per call: a background update can swap it at any time. */
export function activeSource(cfg: Config): ActiveSource | null {
  return pickSource(cfg.gameDir, cfg.decompiledDir, cfg.configuredSourceDir);
}

export function requireSourceDir(cfg: Config): string {
  const src = activeSource(cfg);
  if (!src) {
    throw new Error(
      "This tool needs the decompiled game source, which does not exist yet. Run pz_update " +
        "{ what: \"source\" } to make it from the installed game, or set PZ_SOURCE_DIR to a folder " +
        "containing the `zombie/` package tree."
    );
  }
  return src.dir;
}

export function requireApiDocsDir(cfg: Config): string {
  if (!cfg.apiDocsDir) {
    throw new Error(
      "This tool needs the PZ-API-Docs checkout, which was not found. Clone it with:\n" +
        "  git clone https://github.com/PZ-Wiki-Modding/PZ-API-Docs.git\n" +
        "then set PZ_API_DOCS_DIR to that checkout (the folder containing docs/source)."
    );
  }
  return cfg.apiDocsDir;
}

export function requireGameDir(cfg: Config): string {
  if (!cfg.gameDir) {
    throw new Error(
      "This tool needs the Project Zomboid install directory, which was not found. " +
        "Set the PZ_GAME_DIR environment variable to the folder containing `media/` " +
        "(e.g. C:\\Program Files (x86)\\Steam\\steamapps\\common\\ProjectZomboid)."
    );
  }
  return cfg.gameDir;
}
