import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, "..");

export interface Config {
  /** Root of the generated Javadoc (the `pages` branch of PZ-JavaDocs). */
  javadocDir: string;
  /** Project Zomboid install directory (the one containing `media/`), or null. */
  gameDir: string | null;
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

function detectJavadocDir(): string {
  const env = process.env.PZ_JAVADOC_DIR;
  const candidates = [
    env ?? "",
    path.join(packageRoot, "javadocs"),
    path.resolve(packageRoot, "..", "pz-javadocs-pages"),
    path.resolve(packageRoot, "..", "PZ-JavaDocs"),
  ];
  const found = firstExisting(candidates, "type-search-index.js");
  if (!found) {
    throw new Error(
      "Could not locate the Project Zomboid Javadoc. Clone it with:\n" +
        "  git clone --branch pages https://codeberg.org/albion/PZ-JavaDocs.git\n" +
        "then set PZ_JAVADOC_DIR to that checkout (the folder containing type-search-index.js)."
    );
  }
  return found;
}

export function loadConfig(): Config {
  const modsDir =
    process.env.PZ_MODS_DIR ?? path.join(os.homedir(), "Zomboid", "mods");
  const cacheDir = process.env.PZ_CACHE_DIR ?? path.join(packageRoot, ".cache");
  return {
    javadocDir: detectJavadocDir(),
    gameDir: detectGameDir(),
    modsDir,
    cacheDir,
  };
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
