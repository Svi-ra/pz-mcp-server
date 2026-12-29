import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sourceVersion } from "../versions.js";

/**
 * Decompiled sources this server made itself, one folder per game build:
 *
 *   <decompiledDir>/<version>-<jar hash>/zombie/...
 *   <decompiledDir>/current.json            which folder matches the last jar seen
 *
 * A folder is keyed by the hash of projectzomboid.jar, not by its version: hotfixes change bodies
 * without changing the version number.
 */
export interface SourceBuild {
  dir: string;
  jarSha256: string;
  version: string | null;
  madeAt: string;
}

export const MARKER = ".pz-source.json";

export function gameJar(gameDir: string | null): string | null {
  if (!gameDir) return null;
  const jar = path.join(gameDir, "projectzomboid.jar");
  return fs.existsSync(jar) ? jar : null;
}

let hashCache: { key: string; sha: string } | null = null;

/** SHA-256 of the jar; re-read only when its size or time changes. */
export function jarHash(jar: string): string {
  const st = fs.statSync(jar);
  const key = `${jar}|${st.size}|${st.mtimeMs}`;
  if (hashCache?.key === key) return hashCache.sha;
  const sha = crypto.createHash("sha256").update(fs.readFileSync(jar)).digest("hex");
  hashCache = { key, sha };
  return sha;
}

export function readBuild(dir: string): SourceBuild | null {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, MARKER), "utf8"));
    if (typeof j.jarSha256 !== "string" || !fs.existsSync(path.join(dir, "zombie"))) return null;
    return { dir, jarSha256: j.jarSha256, version: j.version ?? null, madeAt: j.madeAt ?? "" };
  } catch {
    return null;
  }
}

/** Every finished build under `decompiledDir`, newest first. */
export function managedBuilds(decompiledDir: string): SourceBuild[] {
  let names: string[];
  try {
    names = fs.readdirSync(decompiledDir);
  } catch {
    return [];
  }
  return names
    .filter((n) => !n.startsWith("."))
    .map((n) => readBuild(path.join(decompiledDir, n)))
    .filter((b): b is SourceBuild => !!b)
    .sort((a, b) => b.madeAt.localeCompare(a.madeAt));
}

export interface ActiveSource {
  dir: string;
  /** true/false when it is known whether the source is the installed game's; null when it cannot be told */
  current: boolean | null;
  managed: boolean;
}

/**
 * The source to read: our build of the installed jar, else the folder the user configured, else our
 * newest build (older than the game, but better than nothing).
 */
export function pickSource(
  gameDir: string | null,
  decompiledDir: string,
  configured: string | null
): ActiveSource | null {
  const jar = gameJar(gameDir);
  const builds = managedBuilds(decompiledDir);
  if (jar && builds.length) {
    const sha = jarHash(jar);
    const hit = builds.find((b) => b.jarSha256 === sha);
    if (hit) return { dir: hit.dir, current: true, managed: true };
  }
  // A newer build of ours beats a configured folder of an older version.
  const newest = builds[0];
  if (newest && (!configured || compareVersions(newest.version, sourceVersion(configured)) > 0)) {
    return { dir: newest.dir, current: jar ? false : null, managed: true };
  }
  if (configured) return { dir: configured, current: null, managed: false };
  return null;
}

export function compareVersions(a: string | null, b: string | null): number {
  const pa = (a ?? "0").split(".").map(Number);
  const pb = (b ?? "0").split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}
