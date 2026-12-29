import path from "node:path";
import fs from "node:fs";
import { cachedList, readTextFile } from "./files.js";

/**
 * Decompiled game source (ZomboidDecompiler output).
 *
 * The Javadoc gives signatures; this gives bodies. Use it to answer "what does
 * this actually do", "which overload is real", and "who reads this property" —
 * questions signatures alone cannot settle.
 *
 * Layout is a plain package tree rooted at `zombie/`, so a fully-qualified class
 * name maps straight onto a path.
 */

export function javaFiles(sourceDir: string): string[] {
  return cachedList(sourceDir, [".java"]);
}

/** Class name (simple or fully-qualified) -> absolute .java path, or null. */
export function resolveClassFile(sourceDir: string, className: string): string | null {
  const normalised = className.replace(/\.java$/i, "");

  // Fully-qualified: zombie.characters.HaloTextHelper -> zombie/characters/HaloTextHelper.java
  if (normalised.includes(".")) {
    const direct = path.join(sourceDir, ...normalised.split("."));
    if (fs.existsSync(`${direct}.java`)) return `${direct}.java`;
  }

  // Nested type: Foo.Bar lives inside Foo.java
  const outer = normalised.split(".").slice(0, -1).join(".");
  if (outer) {
    const outerPath = path.join(sourceDir, ...outer.split("."));
    if (fs.existsSync(`${outerPath}.java`)) return `${outerPath}.java`;
  }

  // Simple name: scan for a matching basename.
  const simple = normalised.split(".").pop()!;
  const target = `${simple.toLowerCase()}.java`;
  const matches = javaFiles(sourceDir).filter(
    (f) => path.basename(f).toLowerCase() === target
  );
  return matches[0] ?? null;
}

/** Every class whose simple name matches, as package-qualified names. */
export function findClasses(sourceDir: string, query: string, limit = 25): string[] {
  const q = query.toLowerCase();
  const out: string[] = [];
  for (const file of javaFiles(sourceDir)) {
    const base = path.basename(file, ".java");
    if (base.toLowerCase().includes(q)) {
      out.push(
        path.relative(sourceDir, file).replace(/\.java$/, "").replace(/[\\/]/g, ".")
      );
      if (out.length >= limit) break;
    }
  }
  return out;
}

export interface MemberHit {
  /** Package-qualified declaring class. */
  className: string;
  line: number;
  signature: string;
}

/**
 * Finds method/constructor declarations by name across the source tree.
 *
 * Deliberately reports EVERY overload: the whole point of having bodies is to see
 * that e.g. addText(player, text, String) exists while addText(player, text,
 * ColorRGB) does not.
 */
export function findMembers(
  sourceDir: string,
  name: string,
  opts: { className?: string; limit?: number } = {}
): MemberHit[] {
  const limit = opts.limit ?? 40;
  const hits: MemberHit[] = [];
  const decl = new RegExp(
    `^\\s*(?:public|protected|private|static|final|abstract|synchronized|native|\\s)*` +
      `[\\w$<>,.\\[\\]?]+\\s+${escapeRegExp(name)}\\s*\\(`
  );

  let files = javaFiles(sourceDir);
  if (opts.className) {
    const one = resolveClassFile(sourceDir, opts.className);
    files = one ? [one] : [];
  }

  for (const file of files) {
    if (hits.length >= limit) break;
    let text: string;
    try {
      text = readTextFile(file);
    } catch {
      continue;
    }
    if (!text.includes(`${name}(`)) continue;

    const className = path
      .relative(sourceDir, file)
      .replace(/\.java$/, "")
      .replace(/[\\/]/g, ".");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && hits.length < limit; i++) {
      if (!decl.test(lines[i])) continue;
      hits.push({ className, line: i + 1, signature: joinDeclaration(lines, i).replace(/\s*\{\s*$/, "") });
    }
  }
  return hits;
}

/** The declaration starting at line `i`, put on one line: decompilers wrap long parameter lists. */
export function joinDeclaration(lines: string[], i: number): string {
  let s = lines[i].trim();
  const open = (t: string) => (t.match(/\(/g)?.length ?? 0) - (t.match(/\)/g)?.length ?? 0);
  for (let n = 1; n < 40 && open(s) > 0 && i + n < lines.length; n++) s += ` ${lines[i + n].trim()}`;
  return s.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Reads a class file, optionally a line window. */
export function readClassSource(
  file: string,
  startLine?: number,
  endLine?: number
): { text: string; total: number; from: number; to: number } {
  const lines = readTextFile(file).split(/\r?\n/);
  const from = Math.max(1, startLine ?? 1);
  const to = Math.min(lines.length, endLine ?? lines.length);
  return {
    text: lines.slice(from - 1, to).join("\n"),
    total: lines.length,
    from,
    to,
  };
}
