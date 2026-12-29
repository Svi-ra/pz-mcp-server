import path from "node:path";
import { cachedList, readTextFile } from "./files.js";

export interface EventInfo {
  name: string;
  /** where it is registered/handled, "file:line" */
  sites: string[];
}

export function luaRoot(gameDir: string): string {
  return path.join(gameDir, "media", "lua");
}

export function luaFiles(gameDir: string): string[] {
  return cachedList(luaRoot(gameDir), [".lua"]);
}

let eventCache: { key: string; events: EventInfo[]; at: number } | null = null;

/**
 * Collects vanilla event names from the Lua tree:
 *  - `LuaEventManager.AddEvent("OnFoo")` — the canonical declaration
 *  - `Events.OnFoo.Add(...)` — usage, kept as evidence when no declaration exists
 *  - the engine's own `AddEvent("OnFoo")` in LuaEventManager.java, when the decompiled source is there
 */
export function collectEvents(gameDir: string, sourceDir?: string | null): EventInfo[] {
  const cacheKey = `${gameDir}|${sourceDir ?? ""}`;
  if (eventCache && eventCache.key === cacheKey && Date.now() - eventCache.at < 5 * 60_000) {
    return eventCache.events;
  }
  const byName = new Map<string, Set<string>>();
  const add = (name: string, site: string) => {
    const s = byName.get(name) ?? new Set<string>();
    if (s.size < 8) s.add(site);
    byName.set(name, s);
  };

  for (const file of luaFiles(gameDir)) {
    let text: string;
    try {
      text = readTextFile(file);
    } catch {
      continue;
    }
    if (!text.includes("Events") && !text.includes("AddEvent")) continue;
    const rel = path.relative(gameDir, file).replace(/\\/g, "/");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      for (const m of lines[i].matchAll(/LuaEventManager\.AddEvent\(\s*["']([\w]+)["']/g)) {
        add(m[1], `${rel}:${i + 1}`);
      }
      for (const m of lines[i].matchAll(/\bEvents\.(\w+)\s*\.\s*(?:Add|Remove|Trigger)\b/g)) {
        add(m[1], `${rel}:${i + 1}`);
      }
    }
  }
  if (sourceDir) {
    const rel = "zombie/Lua/LuaEventManager.java";
    try {
      const lines = readTextFile(path.join(sourceDir, rel)).split(/\r?\n/);
      lines.forEach((l, i) => {
        for (const m of l.matchAll(/\bAddEvent\("(\w+)"\)/g)) add(m[1], `${rel}:${i + 1}`);
      });
    } catch {
      /* the Lua tree alone still names most events */
    }
  }
  const events = [...byName.entries()]
    .map(([name, sites]) => ({ name, sites: [...sites] }))
    .sort((a, b) => a.name.localeCompare(b.name));
  eventCache = { key: cacheKey, events, at: Date.now() };
  return events;
}

/** Global Lua functions defined in the vanilla tree (`function foo(` at top level). */
export function collectGlobalFunctions(gameDir: string): { name: string; site: string }[] {
  const out: { name: string; site: string }[] = [];
  for (const file of luaFiles(gameDir)) {
    let text: string;
    try {
      text = readTextFile(file);
    } catch {
      continue;
    }
    const rel = path.relative(gameDir, file).replace(/\\/g, "/");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = /^function\s+([A-Za-z_][\w]*)\s*\(/.exec(lines[i]);
      if (m) out.push({ name: m[1], site: `${rel}:${i + 1}` });
    }
  }
  return out;
}

/**
 * Names of every method/field-function the vanilla Lua defines on a table or class:
 * \`function ISBaseObject:derive(\`, \`function Foo.bar(\` and \`Foo.bar = function(\`.
 * Lets the linter accept \`:derive()\` and friends as vanilla Lua rather than typos.
 */
export function collectLuaMemberFunctions(gameDir: string): Set<string> {
  const out = new Set<string>();
  const re = /^\s*(?:local\s+)?function\s+[A-Za-z_][\w.]*[:.]([A-Za-z_]\w*)\s*\(|^\s*[A-Za-z_][\w.]*\.([A-Za-z_]\w*)\s*=\s*function\b/;
  for (const file of luaFiles(gameDir)) {
    let text: string;
    try {
      text = readTextFile(file);
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = re.exec(line);
      if (m) out.add((m[1] ?? m[2]).toLowerCase());
    }
  }
  return out;
}
