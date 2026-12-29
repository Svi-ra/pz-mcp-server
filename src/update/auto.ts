import { execFile } from "node:child_process";
import type { Config } from "../config.js";
import { gameJar, jarHash, managedBuilds } from "./source.js";
import { findVineflower, readState, runningUpdate, startUpdate } from "./state.js";

const DOCS_EVERY = 24 * 60 * 60_000;
const CHECK_EVERY = 60_000;
let lastCheck = 0;

export function autoUpdateOn(): boolean {
  return !/^(0|off|false|no)$/i.test(process.env.PZ_AUTO_UPDATE ?? "on");
}

export function sourceOutdated(cfg: Config): boolean {
  const jar = gameJar(cfg.gameDir);
  if (!jar) return false;
  const sha = jarHash(jar);
  return !managedBuilds(cfg.decompiledDir).some((b) => b.jarSha256 === sha);
}

export function gameRunning(): Promise<boolean> {
  if (process.platform !== "win32") return Promise.resolve(false);
  return new Promise((res) =>
    execFile("tasklist", ["/FI", "IMAGENAME eq ProjectZomboid64.exe", "/NH"], { windowsHide: true }, (_e, out) =>
      res(/ProjectZomboid64/i.test(out ?? ""))
    )
  );
}

/**
 * Starts whatever is due, in the background, at most once a minute: a decompile when the installed
 * jar is one we have no source for, a docs refresh once a day. Never while the game runs (the decompile
 * would cost it frames), and never twice for a jar that already failed.
 */
export async function autoUpdate(cfg: Config): Promise<void> {
  if (!autoUpdateOn() || Date.now() - lastCheck < CHECK_EVERY) return;
  lastCheck = Date.now();
  if (runningUpdate(cfg.cacheDir)) return;
  const st = readState(cfg.cacheDir);
  const due: ("source" | "docs")[] = [];
  if (Date.now() - (st.docsCheckedAt ?? 0) > DOCS_EVERY) due.push("docs");
  const jar = gameJar(cfg.gameDir);
  if (jar && findVineflower() && sourceOutdated(cfg) && st.sourceFailedHash !== jarHash(jar)) due.push("source");
  if (due.length && !(await gameRunning())) startUpdate(due);
}
