import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "../config.js";
import { skillsDir } from "../skills/index.js";

/**
 * In-game control: runs the pz-game-control skill's pzctl.sh, which talks to the TestBridge mod
 * through a command file. One command at a time: the mod has a single command and result file.
 */
export type Profile = "test" | "main";

export interface Run {
  ok: boolean;
  out: string;
}

const script = path.join(skillsDir, "pz-game-control", "scripts", "pzctl.sh");

let bashPath: string | null = null;

function findBash(): string {
  if (bashPath) return bashPath;
  const tries = [process.env.PZ_BASH ?? ""];
  if (process.platform === "win32") {
    // Never plain "bash": on Windows that is usually WSL, which cannot see the game.
    try {
      const exec = execFileSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true }).trim();
      tries.push(path.resolve(exec, "..", "..", "..", "bin", "bash.exe"));
    } catch {
      /* git not on PATH */
    }
    tries.push("C:\\Program Files\\Git\\bin\\bash.exe");
  }
  const hit = tries.find((p) => p && fs.existsSync(p));
  if (!hit) throw new Error("Game control needs Git Bash on Windows (git-scm.com), or PZ_BASH set to its bash.exe.");
  return (bashPath = hit);
}

function env(cfg: Config, profile: Profile): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, PZPROFILE: profile };
  if (cfg.gameDir) {
    const game = cfg.gameDir.replace(/\\/g, "/");
    e.PZ_GAME = game;
    e.PZ_WORKSHOP ??= path.resolve(cfg.gameDir, "..", "..", "workshop", "content", "108600").replace(/\\/g, "/");
  }
  return e;
}

export function profileDir(profile: Profile): string {
  return process.env.ZOMBOID ?? path.join(os.homedir(), profile === "main" ? "Zomboid" : "ZomboidTest");
}

interface Job {
  what: string;
  started: number;
  done: Promise<Run>;
  result: Run | null;
  output: () => string;
}

let job: Job | null = null;
let queue: Promise<unknown> = Promise.resolve();

function start(cfg: Config, profile: Profile, args: string[], timeoutMs: number): Job {
  const bash = findBash();
  const child = spawn(bash, [script.replace(/\\/g, "/"), ...args], {
    env: env(cfg, profile),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  const add = (d: Buffer) => (out = (out + d.toString("utf8")).slice(-200_000));
  child.stdout.on("data", add);
  child.stderr.on("data", add);
  const j: Job = { what: args.join(" "), started: Date.now(), result: null, output: () => out.trim(), done: null! };
  j.done = new Promise<Run>((res) => {
    const finish = (ok: boolean, extra = "") => {
      clearTimeout(timer);
      j.result ??= { ok, out: (out + extra).trim() };
      res(j.result);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(false, `\ntimed out after ${timeoutMs / 1000} s`);
    }, timeoutMs);
    child.on("error", (e) => finish(false, `\n${e.message}`));
    // "exit", not "close": the launched game inherits the pipes and would hold them open.
    child.on("exit", (c) => setTimeout(() => finish(c === 0), 150));
  });
  return j;
}

export function busy(): string | null {
  return job && !job.result
    ? `"${job.what}" is still running (${Math.round((Date.now() - job.started) / 1000)} s); wait with pz_game_wait`
    : null;
}

/** A short command, queued behind other short ones; refused while a long one runs. */
export function pzctl(cfg: Config, profile: Profile, args: string[], timeoutMs = 45_000): Promise<Run> {
  const run = queue.then(() => {
    const b = busy();
    return b ? { ok: false, out: b } : start(cfg, profile, args, timeoutMs).done;
  });
  queue = run.catch(() => {});
  return run;
}

/** A command that takes minutes (launch, loading a world): returns after `waitMs` at the latest. */
export async function pzctlLong(cfg: Config, profile: Profile, args: string[], waitMs: number): Promise<Run | null> {
  await queue;
  const b = busy();
  if (b) return { ok: false, out: b };
  job = start(cfg, profile, args, 20 * 60_000);
  return waitJob(waitMs);
}

/** The running or last long command's result, or null when it is still running after `waitMs`. */
export async function waitJob(waitMs: number): Promise<Run | null> {
  if (!job) return { ok: true, out: "nothing was started" };
  return Promise.race([job.done, new Promise<null>((r) => setTimeout(() => r(null), waitMs))]);
}

export function jobOutput(): string {
  return job ? job.output() : "";
}

/** Lua that takes the player's protection away. The player must never die in a test. */
export function unprotects(lua: string): boolean {
  return /\bTB\.safe\s*\(\s*(?:false|nil)?\s*\)|:\s*set(?:GodMod|Invincible)\s*\(\s*false/.test(lua);
}

/** Half-size JPEG of a screenshot, base64: a full PNG frame is megabytes of context. */
export function preview(png: string, scale: number): { data: string; mimeType: string } {
  if (process.platform !== "win32") return { data: fs.readFileSync(png).toString("base64"), mimeType: "image/png" };
  const ps =
    "Add-Type -AssemblyName System.Drawing; $i=[Drawing.Image]::FromFile($env:PZ_IMG);" +
    "$w=[int]($i.Width*[double]$env:PZ_SCALE); $h=[int]($i.Height*[double]$env:PZ_SCALE);" +
    "$b=New-Object Drawing.Bitmap $w,$h; $g=[Drawing.Graphics]::FromImage($b); $g.InterpolationMode='HighQualityBicubic';" +
    "$g.DrawImage($i,0,0,$w,$h); $m=New-Object IO.MemoryStream; $b.Save($m,[Drawing.Imaging.ImageFormat]::Jpeg);" +
    "[Convert]::ToBase64String($m.ToArray())";
  const data = execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PZ_IMG: png, PZ_SCALE: String(scale) },
  }).trim();
  return { data, mimeType: "image/jpeg" };
}

/** Static check of another mod (modcheck.py): arguments as the script takes them. */
export function modcheck(cfg: Config, args: string[]): Run {
  const py = path.join(skillsDir, "pz-game-control", "scripts", "modcheck.py");
  try {
    const out = execFileSync(process.env.PZ_PYTHON ?? "python", ["-I", py, ...args], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...env(cfg, "test"), PYTHONUTF8: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, out: out.trim() };
  } catch (e) {
    const x = e as { stderr?: string; stdout?: string; message: string };
    return { ok: false, out: (x.stderr || x.stdout || x.message).trim() };
  }
}
