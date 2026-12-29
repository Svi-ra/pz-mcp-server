#!/usr/bin/env node
/**
 * Background updater, started by the server (or `npm run update`): decompiles the installed game and
 * refreshes the documentation. It is its own process so that closing the MCP client
 * half-way does not lose the work, and it holds a lock so that several servers start only one.
 *
 *   node dist/update/worker.js [source] [docs] [--force]
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../config.js";
import { updateMirror } from "../javadoc/mirror.js";
import { sourceVersion } from "../versions.js";
import { MARKER, gameJar, jarHash, managedBuilds } from "./source.js";
import { acquireLock, findJava, findVineflower, patchState, releaseLock, statePaths } from "./state.js";

const KEEP_BUILDS = 3;
/** Fewer files than this means the decompile broke off (42.23 has over 3000). */
const MIN_FILES = 1000;

const args = process.argv.slice(2);
const force = args.includes("--force");
const wantAll = !args.some((a) => a === "source" || a === "docs");
const cfg = loadConfig();
const paths = statePaths(cfg.cacheDir);

function log(line: string) {
  const s = `${new Date().toISOString()} ${line}\n`;
  fs.appendFileSync(paths.log, s);
  process.stdout.write(s);
}

function countJava(dir: string): number {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += countJava(path.join(dir, e.name));
    else if (e.name.endsWith(".java")) n++;
  }
  return n;
}

async function decompile(): Promise<string> {
  const jar = gameJar(cfg.gameDir);
  if (!jar) throw new Error("projectzomboid.jar not found: set PZ_GAME_DIR");
  const sha = jarHash(jar);
  const have = managedBuilds(cfg.decompiledDir).find((b) => b.jarSha256 === sha);
  if (have && !force) return `already current: ${have.version} (${have.dir})`;

  const vineflower = findVineflower();
  if (!vineflower) {
    throw new Error(
      "Vineflower not found. Put vineflower-<version>.jar (https://github.com/Vineflower/vineflower/releases) " +
        "into the server's tools/ folder, or set PZ_VINEFLOWER_JAR."
    );
  }
  const java = findJava(cfg.gameDir);

  fs.mkdirSync(cfg.decompiledDir, { recursive: true });
  const tmp = path.join(cfg.decompiledDir, `.tmp-${process.pid}`);
  fs.mkdirSync(tmp);
  try {
    const threads = Math.max(1, Math.floor(os.cpus().length / 2));
    log(`decompiling ${jar} with ${path.basename(vineflower)}, ${threads} threads`);
    const started = Date.now();
    // Only the game's own packages: the bundled libraries are open source and double the work.
    const child = spawn(
      java,
      ["-Xmx6g", "-jar", vineflower, "--folder", "--only=zombie", `--thread-count=${threads}`, "--log-level=error", jar, tmp],
      { stdio: ["ignore", "ignore", "pipe"], windowsHide: true }
    );
    patchState(cfg.cacheDir, { javaPid: child.pid });
    try {
      if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      /* a courtesy, not a requirement */
    }
    let err = "";
    child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    const code = await new Promise<number>((res, rej) => {
      child.on("error", rej);
      child.on("close", (c) => res(c ?? -1));
    });
    if (code !== 0) throw new Error(`decompiler exited with ${code}: ${err.trim().slice(-600)}`);

    const files = fs.existsSync(path.join(tmp, "zombie")) ? countJava(tmp) : 0;
    const version = sourceVersion(tmp);
    if (files < MIN_FILES || !version) {
      throw new Error(`incomplete result (${files} files, version ${version ?? "unknown"}); the old source stays`);
    }
    // Non-class files of the jar are copied along; only the game's package is wanted.
    for (const n of fs.readdirSync(tmp)) if (n !== "zombie") fs.rmSync(path.join(tmp, n), { recursive: true, force: true });
    if (jarHash(jar) !== sha) throw new Error("the game was updated meanwhile; the next check starts again");
    fs.writeFileSync(
      path.join(tmp, MARKER),
      JSON.stringify({ jarSha256: sha, version, files, decompiler: path.basename(vineflower), madeAt: new Date().toISOString() }, null, 2)
    );
    let dir = path.join(cfg.decompiledDir, `${version}-${sha.slice(0, 8)}`);
    for (let i = 2; fs.existsSync(dir); i++) dir = path.join(cfg.decompiledDir, `${version}-${sha.slice(0, 8)}-${i}`);
    fs.renameSync(tmp, dir);
    // Older builds stay for pz_diff_java, up to a limit. Only folders with our marker are ever removed.
    for (const old of managedBuilds(cfg.decompiledDir).slice(KEEP_BUILDS)) {
      log(`removing old build ${old.dir}`);
      fs.rmSync(old.dir, { recursive: true, force: true });
    }
    return `game ${version} decompiled: ${files} files in ${Math.round((Date.now() - started) / 1000)} s -> ${dir}`;
  } finally {
    if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function pull(dir: string | null): string {
  if (!dir) return "no checkout";
  if (!fs.existsSync(path.join(dir, ".git"))) return `${dir} is not a git checkout, left alone`;
  const git = (...a: string[]) =>
    execFileSync("git", ["-C", dir, ...a], {
      encoding: "utf8",
      timeout: 10 * 60_000,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const before = git("rev-parse", "HEAD");
  git("pull", "--ff-only", "--quiet");
  const after = git("rev-parse", "HEAD");
  return before === after ? "already up to date" : `updated ${before.slice(0, 8)} -> ${after.slice(0, 8)}`;
}

fs.mkdirSync(cfg.cacheDir, { recursive: true });
if (!acquireLock(cfg.cacheDir)) {
  console.log("another update is running");
  process.exit(0);
}
process.on("SIGINT", () => {
  releaseLock(cfg.cacheDir);
  process.exit(1);
});

let failed = false;
try {
  if (wantAll || args.includes("docs")) {
    const results: string[] = [];
    const jobs: [string, () => string | Promise<string>][] = [
      ["javadoc", () => updateMirror(cfg.cacheDir, cfg.javadocDir || null)],
      ["api-docs", () => pull(cfg.apiDocsDir)],
    ];
    for (const [name, run] of jobs) {
      try {
        results.push(`${name}: ${await run()}`);
      } catch (e) {
        failed = true;
        results.push(`${name}: FAILED ${(e as Error).message.trim().split("\n").slice(-1)[0]}`);
      }
    }
    results.forEach(log);
    patchState(cfg.cacheDir, { docsCheckedAt: Date.now(), docsResult: results.join("; ") });
  }
  if (wantAll || args.includes("source")) {
    let result: string;
    let failedHash: string | undefined;
    try {
      result = await decompile();
    } catch (e) {
      failed = true;
      result = `FAILED ${(e as Error).message}`;
      const jar = gameJar(cfg.gameDir);
      if (jar) failedHash = jarHash(jar);
    }
    log(`source: ${result}`);
    patchState(cfg.cacheDir, { sourceResult: result, sourceFailedHash: failedHash, sourceTriedAt: Date.now() });
  }
} finally {
  patchState(cfg.cacheDir, { javaPid: undefined });
  releaseLock(cfg.cacheDir);
}
process.exit(failed ? 1 : 0);
