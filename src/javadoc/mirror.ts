import fs from "node:fs";
import path from "node:path";
import { javadocVersion } from "../versions.js";
import { compareVersions } from "../update/source.js";

/**
 * The published Javadoc site, mirrored lazily: the index files (under 1 MB) are fetched per game
 * version, a class page only when it is first asked for. The site's git branch no longer exists, and
 * nobody needs all of its ten thousand pages.
 */
const INDEX_FILES = ["type-search-index.js", "member-search-index.js", "package-search-index.js", "overview-tree.html"];

export function javadocUrl(): string {
  return (process.env.PZ_JAVADOC_URL ?? "https://albion.codeberg.page/PZ-JavaDocs").replace(/\/$/, "");
}

const mirrorRoot = (cacheDir: string) => path.join(cacheDir, "javadoc");

async function get(rel: string): Promise<string | null> {
  const r = await fetch(`${javadocUrl()}/${rel.split("/").map(encodeURIComponent).join("/")}`, {
    signal: AbortSignal.timeout(30_000),
    headers: { "User-Agent": "pz-mcp-server" },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${javadocUrl()}/${rel}: HTTP ${r.status}`);
  return r.text();
}

export function newestMirror(cacheDir: string): string | null {
  try {
    const dirs = fs
      .readdirSync(mirrorRoot(cacheDir))
      .filter((n) => /^\d/.test(n))
      .sort(compareVersions);
    return dirs.length ? path.join(mirrorRoot(cacheDir), dirs[dirs.length - 1]) : null;
  } catch {
    return null;
  }
}

/** The newer of the user's checkout and our mirror. */
export function pickJavadoc(configured: string | null, cacheDir: string): string | null {
  const mirror = newestMirror(cacheDir);
  if (!mirror || !configured) return mirror ?? configured;
  return compareVersions(path.basename(mirror), javadocVersion(configured)) > 0 ? mirror : configured;
}

/** Fetches the index of the published version, unless we have that version or a newer one. */
export async function updateMirror(cacheDir: string, have: string | null): Promise<string> {
  const index = await get("index.html");
  const version = index?.match(/PZ JavaDocs\s+(\d+\.\d+(?:\.\d+)?)/i)?.[1];
  if (!index || !version) throw new Error(`no version found on ${javadocUrl()}`);
  const local = have ? javadocVersion(have) : null;
  if (local && compareVersions(version, local) <= 0) return `already up to date (${local})`;
  const root = mirrorRoot(cacheDir);
  fs.mkdirSync(root, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(root, ".tmp-"));
  try {
    fs.writeFileSync(path.join(tmp, "index.html"), index);
    for (const f of INDEX_FILES) {
      const body = await get(f);
      if (!body) throw new Error(`${f} is missing on the site`);
      fs.writeFileSync(path.join(tmp, f), body);
    }
    fs.renameSync(tmp, path.join(root, version));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return `updated ${local ?? "none"} -> ${version}`;
}

/** Makes sure these pages of a mirror are on disk; pages of a checkout are left as they are. */
export async function ensurePages(root: string, cacheDir: string, files: string[]): Promise<void> {
  const rel = path.relative(mirrorRoot(cacheDir), root);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
  await Promise.all(
    files.map(async (file) => {
      if (fs.existsSync(file)) return;
      const body = await get(path.relative(root, file).replace(/\\/g, "/"));
      if (body === null) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}`;
      fs.writeFileSync(tmp, body);
      fs.renameSync(tmp, file);
    })
  );
}
