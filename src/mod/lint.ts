import path from "node:path";
import { listFiles, readTextFile } from "../game/files.js";
import { collectEvents, collectGlobalFunctions, collectLuaMemberFunctions } from "../game/lua.js";
import type { JavadocIndex } from "../javadoc/index.js";

export interface LintFinding {
  where: string;
  kind: "unknown-method" | "unknown-global" | "unknown-event";
  symbol: string;
  message: string;
  line: string;
}

/** Lua standard library members and pervasive helper names that are never Java calls. */
const LUA_BUILTINS = new Set(
  (
    "insert remove concat sort unpack format gsub gmatch match find sub len rep upper lower byte char reverse " +
    "floor ceil abs max min random randomseed sqrt pow huge pi sin cos tan atan exp log fmod modf " +
    "date time clock difftime tostring tonumber type pairs ipairs next select rawget rawset rawequal setmetatable getmetatable " +
    "close read write lines open assert error pcall xpcall print require load loadstring dofile " +
    // java.io readers and writers the game hands to Lua; the Javadoc covers only the game
    "readline ready writeln"
  ).split(" ")
);

function collectLocalDefinitions(text: string): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(/function\s+[\w.:]*[.:](\w+)\s*\(/g)) names.add(m[1].toLowerCase());
  for (const m of text.matchAll(/function\s+(\w+)\s*\(/g)) names.add(m[1].toLowerCase());
  for (const m of text.matchAll(/(\w+)\s*[:.]?\s*=\s*function\s*\(/g)) names.add(m[1].toLowerCase());
  for (const m of text.matchAll(/[\w.]+[.:](\w+)\s*=\s*function/g)) names.add(m[1].toLowerCase());
  return names;
}

export interface LintOptions {
  /** Also check `Events.X.Add` names (needs the game install). */
  gameDir?: string | null;
  maxFindings?: number;
  /** Decompiled source: the engine declares many events only there. */
  sourceDir?: string | null;
  /** Lua functions the mod's own jar adds. */
  jarFunctions?: string[];
}

export function lintLua(
  root: string,
  javadoc: JavadocIndex,
  opts: LintOptions = {}
): { findings: LintFinding[]; checked: number; notes: string[] } {
  const notes: string[] = [];
  const max = opts.maxFindings ?? 80;
  const files = listFiles(root, [".lua"]);
  const javaMethods = javadoc.methodNames();
  const javaFields = javadoc.fieldNames();

  // Globals exposed to Lua by the engine live on LuaManager.GlobalObject.
  const globalObject = new Set(
    javadoc.members
      .filter((m) => m.c.startsWith("LuaManager.GlobalObject") && m.l.includes("("))
      .map((m) => m.l.slice(0, m.l.indexOf("(")).toLowerCase())
  );
  const javaTypeNames = new Set(
    javadoc.types.map((t) => t.l.split(".").pop()!.toLowerCase())
  );

  let vanillaEvents: Set<string> | null = null;
  let vanillaGlobals: Set<string> | null = null;
  let vanillaMembers: Set<string> | null = null;
  if (opts.gameDir) {
    vanillaEvents = new Set(collectEvents(opts.gameDir, opts.sourceDir).map((e) => e.name.toLowerCase()));
    vanillaGlobals = new Set(collectGlobalFunctions(opts.gameDir).map((g) => g.name.toLowerCase()));
    vanillaMembers = collectLuaMemberFunctions(opts.gameDir);
  } else {
    notes.push(
      "Game install not configured (PZ_GAME_DIR): event names and vanilla Lua globals were not checked."
    );
  }

  // Names defined anywhere in this mod count as known.
  const modDefined = new Set<string>((opts.jarFunctions ?? []).map((n) => n.toLowerCase()));
  const texts = new Map<string, string>();
  for (const f of files) {
    try {
      // Block comments go, their line breaks stay: line numbers must hold.
      const t = readTextFile(f).replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, (c) => c.replace(/[^\n]/g, ""));
      texts.set(f, t);
      for (const n of collectLocalDefinitions(t)) modDefined.add(n);
    } catch {
      /* skip unreadable */
    }
  }

  const findings: LintFinding[] = [];
  const seen = new Set<string>();

  for (const [file, text] of texts) {
    const rel = path.relative(root, file).replace(/\\/g, "/");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && findings.length < max; i++) {
      if (/^\s*--/.test(lines[i])) continue;
      const line = lines[i].replace(/\s--(?!\[).*$/, "");
      const where = `${rel}:${i + 1}`;

      for (const m of line.matchAll(/:(\w+)\s*\(/g)) {
        const name = m[1];
        const key = `m:${name}`;
        if (seen.has(key)) continue;
        const lower = name.toLowerCase();
        if (
          javaMethods.has(lower) ||
          javaFields.has(lower) ||
          modDefined.has(lower) ||
          LUA_BUILTINS.has(lower) ||
          vanillaGlobals?.has(lower) ||
          vanillaMembers?.has(lower)
        )
          continue;
        seen.add(key);
        findings.push({
          where,
          kind: "unknown-method",
          symbol: `:${name}()`,
          message: `no method named "${name}" exists on any class in the Java API, and it is not defined in this mod — likely a typo or a removed API`,
          line: line.trim(),
        });
      }

      for (const m of line.matchAll(/\bEvents\.(\w+)\s*\.\s*(?:Add|Remove)\b/g)) {
        if (!vanillaEvents) break;
        const name = m[1];
        const key = `e:${name}`;
        if (seen.has(key) || vanillaEvents.has(name.toLowerCase())) continue;
        if (text.includes(`AddEvent("${name}")`) || text.includes(`AddEvent('${name}')`)) continue;
        seen.add(key);
        findings.push({
          where,
          kind: "unknown-event",
          symbol: `Events.${name}`,
          message:
            "not a vanilla event — register it with LuaEventManager.AddEvent(\"" +
            name +
            "\") first, or fix the name",
          line: line.trim(),
        });
      }

      for (const m of line.matchAll(/(^|[^\w.:"'])([A-Z]\w+|get[A-Z]\w+)\s*\(/g)) {
        const name = m[2];
        const key = `g:${name}`;
        if (seen.has(key)) continue;
        const lower = name.toLowerCase();
        if (
          globalObject.has(lower) ||
          javaTypeNames.has(lower) ||
          modDefined.has(lower) ||
          javaMethods.has(lower) ||
          vanillaGlobals?.has(lower) ||
          LUA_BUILTINS.has(lower)
        )
          continue;
        seen.add(key);
        findings.push({
          where,
          kind: "unknown-global",
          symbol: `${name}()`,
          message:
            "not an engine global, a Java class, or a function defined in this mod — check the spelling or the require order",
          line: line.trim(),
        });
      }
    }
  }

  return { findings, checked: files.length, notes };
}
