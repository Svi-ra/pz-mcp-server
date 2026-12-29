import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { sourceVersion } from "../versions.js";
import { managedBuilds } from "../update/source.js";
import { javaFiles, joinDeclaration } from "./java.js";
import { readTextFile } from "./files.js";
import type { Config } from "../config.js";

export interface SourceTree {
  dir: string;
  version: string;
}

/** Every decompiled tree on this machine: our builds, the configured folder and its `source*` neighbours. */
export function sourceTrees(cfg: Config): SourceTree[] {
  const dirs = managedBuilds(cfg.decompiledDir).map((b) => b.dir);
  if (cfg.configuredSourceDir) {
    const parent = path.dirname(cfg.configuredSourceDir);
    dirs.push(cfg.configuredSourceDir);
    for (const n of fs.readdirSync(parent)) if (/^source/i.test(n)) dirs.push(path.join(parent, n));
  }
  return [...new Set(dirs)]
    .filter((d) => fs.existsSync(path.join(d, "zombie")))
    .map((dir) => ({ dir, version: sourceVersion(dir) ?? "?" }));
}

const NOT_DECL = /^(?:return|throw|new|else|if|for|while|switch|case|do|try|catch|package|import|assert|yield)\b/;

/**
 * Declarations of a class file: types, methods and fields, normalised so that two decompilers (or two
 * runs) give the same text. Members are recognised by a modifier or by "Type name(" + "{", which skips
 * statements; package-private fields without a modifier are missed.
 */
export function declarations(text: string): Set<string> {
  const out = new Set<string>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const wrapped = /^\s*(?:public|protected|private|static|abstract)\b[^=;]*\([^)]*$/.test(lines[i]);
    const line = (wrapped ? joinDeclaration(lines, i) : lines[i].trim())
      .replace(/@\w+(?:\([^)]*\))?\s*/g, "")
      // "Outer.Inner" or "Inner": the decompiler's choice
      .replace(/\b[A-Z]\w*\.(?=[A-Z])/g, "");
    if (!line || NOT_DECL.test(line)) continue;
    const modified = /^(?:public|protected|private|static|final|abstract|synchronized|native|volatile|transient|default)\b/.test(line);
    const method = /^[\w$<>,.?\[\]\s&]+\([^;=]*\)\s*(?:throws [\w.,\s]+)?\s*[{;]$/.test(line) && (modified || /^\S+.*\s\w+\(.*\{$/.test(line));
    const type = /\b(?:class|interface|enum|record)\s+\w+/.test(line) && line.endsWith("{");
    if (!method && !type && !(modified && /[;=]/.test(line))) continue;
    // Final locals and parameters only differ by decompiler.
    if (!method && !type && /^final\b/.test(line)) continue;
    let s = line.replace(/\s*(?:=.*)?[;{]?\s*$/, "").replace(/\bfinal\s+/g, "");
    if (method) {
      // Parameter names are the decompiler's invention; types are the signature.
      s = s.replace(/\(([^)]*)\)/, (_m, p: string) =>
        `(${splitParams(p).map((x) => x.trim().replace(/\s+[\w$]+$/, "")).join(", ")})`);
    }
    if (/\$values\(|\$assertionsDisabled|\$VALUES/.test(s)) continue; // made by the compiler
    out.add(s.replace(/\s+/g, " "));
  }
  return out;
}

function splitParams(p: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of p) {
    if (ch === "<") depth++;
    if (ch === ">") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

export interface ClassDiff {
  className: string;
  status: "added" | "removed" | "changed";
  gone: string[];
  fresh: string[];
}

export function diffDeclarations(oldDir: string, newDir: string, only?: (cls: string) => boolean): ClassDiff[] {
  const index = (dir: string) =>
    new Map(
      javaFiles(dir)
        .map((f) => [path.relative(dir, f).replace(/\.java$/, "").replace(/[\\/]/g, "."), f] as const)
        // One of the trees may hold the bundled libraries too; only the game's packages are compared.
        .filter(([c]) => c.startsWith("zombie.") && (!only || only(c)))
    );
  const a = index(oldDir);
  const b = index(newDir);
  const out: ClassDiff[] = [];
  for (const c of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const fa = a.get(c);
    const fb = b.get(c);
    if (!fa || !fb) {
      out.push({ className: c, status: fa ? "removed" : "added", gone: [], fresh: [] });
      continue;
    }
    const da = declarations(readTextFile(fa));
    const db = declarations(readTextFile(fb));
    const gone = [...da].filter((x) => !db.has(x));
    const fresh = [...db].filter((x) => !da.has(x));
    if (gone.length || fresh.length) out.push({ className: c, status: "changed", gone, fresh });
  }
  return out;
}

/** Unified text diff of one class (needs git). */
export function diffBodies(oldFile: string, newFile: string): string {
  const r = spawnSync("git", ["diff", "--no-index", "--no-color", "-w", "-U3", oldFile, newFile], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error || (r.status ?? 2) > 1) throw new Error(`git diff failed: ${r.error?.message ?? r.stderr}`);
  return r.stdout.split("\n").slice(4).join("\n");
}
