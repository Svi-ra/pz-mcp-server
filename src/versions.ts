import fs from "node:fs";
import path from "node:path";

/** "42.21.0" -> [42, 21, 0]; missing parts are 0. */
function parts(v: string): number[] {
  return v.split(".").map((n) => parseInt(n, 10) || 0);
}

/** Compare on major.minor only — patch releases do not change the Java API. */
export function sameMinor(a: string, b: string): boolean {
  const [pa, pb] = [parts(a), parts(b)];
  return pa[0] === pb[0] && pa[1] === pb[1];
}

function readHead(file: string, bytes: number): string | null {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(bytes);
      const n = fs.readSync(fd, buf, 0, bytes, 0);
      return buf.toString("utf8", 0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** The "Unofficial PZ JavaDocs 42.21.0" banner in the Javadoc's index.html. */
export function javadocVersion(javadocDir: string): string | null {
  const head = readHead(path.join(javadocDir, "index.html"), 16384);
  return head?.match(/PZ JavaDocs\s+(\d+\.\d+(?:\.\d+)?)/i)?.[1] ?? null;
}

/** `new GameVersion(42, 23, 0, "")` (42.22 and older: `(42, 22, "")`) in the decompiled zombie/core/Core.java. */
export function sourceVersion(sourceDir: string): string | null {
  try {
    const src = fs.readFileSync(path.join(sourceDir, "zombie", "core", "Core.java"), "utf8");
    const m = src.match(/gameVersion\s*=\s*new GameVersion\(\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*(\d+))?/);
    return m ? [m[1], m[2], m[3]].filter(Boolean).join(".") : null;
  } catch {
    return null;
  }
}

/** `game_version` in PZ-API-Docs' project.json. */
export function apiDocsVersion(apiDocsDir: string): string | null {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(apiDocsDir, "project.json"), "utf8"));
    return typeof j.game_version === "string" ? j.game_version : null;
  } catch {
    return null;
  }
}
