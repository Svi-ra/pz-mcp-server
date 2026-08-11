import path from "node:path";
import { cachedList, readTextFile } from "./files.js";

export interface ScriptBlock {
  /** "item", "recipe", "vehicle", "fixing", "sound", ... */
  type: string;
  name: string;
  module: string;
  file: string;
  line: number;
  body: string;
}

/** Blanks out `//` and block comments while preserving offsets and line breaks. */
function stripComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") {
        out += " ";
        i++;
      }
    } else if (text[i] === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      for (; i < stop; i++) out += text[i] === "\n" ? "\n" : " ";
    } else {
      out += text[i];
      i++;
    }
  }
  return out;
}

/**
 * Parses a Project Zomboid script file (media/scripts/**.txt): a brace-delimited
 * tree of `module Base { item Axe { DisplayName = Axe, } }`. Definitions are the
 * blocks one level inside a module.
 */
export function parseScriptFile(file: string, relativeTo?: string): ScriptBlock[] {
  let text: string;
  try {
    text = readTextFile(file);
  } catch {
    return [];
  }
  const rel = relativeTo ? path.relative(relativeTo, file).replace(/\\/g, "/") : file;
  const src = stripComments(text);
  const blocks: ScriptBlock[] = [];
  const stack: { header: string; offset: number; line: number }[] = [];
  let buffer = "";
  let line = 1;
  let currentModule = "";

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\n") line++;
    if (ch === "{") {
      const header = buffer.split("\n").map((s) => s.trim()).filter(Boolean).pop() ?? "";
      stack.push({ header, offset: i, line });
      if (stack.length === 1 && /^module\s+/i.test(header)) {
        currentModule = header.replace(/^module\s+/i, "").trim();
      }
      buffer = "";
    } else if (ch === "}") {
      const open = stack.pop();
      if (open && stack.length === 1) {
        const m = /^(\w+)\s+(\S.*)$/.exec(open.header);
        if (m) {
          blocks.push({
            type: m[1].toLowerCase(),
            name: m[2].trim(),
            module: currentModule,
            file: rel,
            line: open.line,
            body: `${open.header} ${text.slice(open.offset, i + 1)}`,
          });
        }
      }
      buffer = "";
    } else {
      buffer += ch;
      if (buffer.length > 4000) buffer = buffer.slice(-500);
    }
  }
  return blocks;
}

let cache: { key: string; blocks: ScriptBlock[]; at: number } | null = null;

/** Every definition in the vanilla `media/scripts` tree (cached for 5 minutes). */
export function allScriptBlocks(gameDir: string): ScriptBlock[] {
  if (cache && cache.key === gameDir && Date.now() - cache.at < 5 * 60_000) return cache.blocks;
  const blocks: ScriptBlock[] = [];
  for (const f of cachedList(path.join(gameDir, "media", "scripts"), [".txt"])) {
    blocks.push(...parseScriptFile(f, gameDir));
  }
  cache = { key: gameDir, blocks, at: Date.now() };
  return blocks;
}
