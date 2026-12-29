import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, "..", "..");

export interface UpdateState {
  javaPid?: number;
  docsCheckedAt?: number;
  docsResult?: string;
  sourceTriedAt?: number;
  sourceResult?: string;
  /** jar that failed to decompile: not retried automatically until the jar changes */
  sourceFailedHash?: string;
}

export function statePaths(cacheDir: string) {
  return {
    state: path.join(cacheDir, "update.json"),
    lock: path.join(cacheDir, "update.lock"),
    log: path.join(cacheDir, "update.log"),
  };
}

export function readState(cacheDir: string): UpdateState {
  try {
    return JSON.parse(fs.readFileSync(statePaths(cacheDir).state, "utf8")) as UpdateState;
  } catch {
    return {};
  }
}

export function patchState(cacheDir: string, patch: UpdateState): void {
  const file = statePaths(cacheDir).state;
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ ...readState(cacheDir), ...patch }, null, 2));
  fs.renameSync(tmp, file);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Pid of the running updater, or null. */
export function runningUpdate(cacheDir: string): number | null {
  try {
    const pid = parseInt(fs.readFileSync(statePaths(cacheDir).lock, "utf8"), 10);
    return pid && alive(pid) ? pid : null;
  } catch {
    return null;
  }
}

export function acquireLock(cacheDir: string): boolean {
  const { lock } = statePaths(cacheDir);
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
      return true;
    } catch {
      if (runningUpdate(cacheDir)) return false;
      fs.rmSync(lock, { force: true }); // left by an updater that died
    }
  }
  return false;
}

export function releaseLock(cacheDir: string): void {
  fs.rmSync(statePaths(cacheDir).lock, { force: true });
}

export function startUpdate(what: ("source" | "docs")[], force = false): void {
  const child = spawn(
    process.execPath,
    [path.join(here, "worker.js"), ...what, ...(force ? ["--force"] : [])],
    { detached: true, stdio: "ignore", windowsHide: true, cwd: packageRoot }
  );
  child.on("error", () => {});
  child.unref();
}

export function findVineflower(): string | null {
  const env = process.env.PZ_VINEFLOWER_JAR;
  if (env) return fs.existsSync(env) ? env : null;
  const dirs = [
    path.join(packageRoot, "tools"),
    path.resolve(packageRoot, "..", "ZomboidDecompiler", "lib"),
    path.resolve(packageRoot, "..", "ZomboidDecompiler", "ZomboidDecompiler", "lib"),
  ];
  for (const dir of dirs) {
    try {
      const jar = fs
        .readdirSync(dir)
        .filter((n) => /^vineflower.*\.jar$/i.test(n))
        .sort()
        .pop();
      if (jar) return path.join(dir, jar);
    } catch {
      /* no such folder */
    }
  }
  return null;
}

/** The game's own JRE always reads the game's class files; a system `java` may be too old for them. */
export function findJava(gameDir: string | null): string {
  if (process.env.PZ_JAVA) return process.env.PZ_JAVA;
  const exe = process.platform === "win32" ? "java.exe" : "java";
  for (const sub of ["jre64", "jre"]) {
    const p = gameDir && path.join(gameDir, sub, "bin", exe);
    if (p && fs.existsSync(p)) return p;
  }
  return "java";
}
