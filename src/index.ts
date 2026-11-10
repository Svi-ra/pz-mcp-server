#!/usr/bin/env node
import path from "node:path";
import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { loadConfig, requireApiDocsDir, requireGameDir, requireSourceDir } from "./config.js";
import { JavadocIndex } from "./javadoc/index.js";
import { loadClassPage, type MemberDoc } from "./javadoc/classpage.js";
import { loadHierarchy, allSubtypes, ancestry, implementors } from "./javadoc/hierarchy.js";
import { cachedList, globToRegExp, readTextFile, searchFiles } from "./game/files.js";
import { allScriptBlocks } from "./game/scripts.js";
import { collectEvents, luaRoot } from "./game/lua.js";
import {
  javaFiles,
  resolveClassFile,
  findClasses,
  findMembers,
  readClassSource,
} from "./game/java.js";
import {
  docsRoot,
  listPages,
  resolvePage,
  parseEntries,
  renderEntry,
  renderRst,
  extractSection,
  outline,
  pageId,
} from "./apidocs/index.js";
import { apiDocsVersion, javadocVersion, sameMinor, sourceVersion } from "./versions.js";
import { scaffoldMod } from "./mod/scaffold.js";
import { validateMod } from "./mod/validate.js";
import { lintLua } from "./mod/lint.js";

const cfg = loadConfig();
const javadoc = new JavadocIndex(cfg.javadocDir);

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const fail = (s: string) => ({ content: [{ type: "text" as const, text: s }], isError: true });

function resolveTypeOrThrow(name: string) {
  const t = javadoc.resolveType(name);
  if (!t) {
    const guesses = javadoc
      .searchTypes(name.split(".").pop()!, { limit: 8 })
      .map((s) => JavadocIndex.fqn(s.item));
    throw new Error(
      `Unknown class "${name}".` +
        (guesses.length ? ` Did you mean: ${guesses.join(", ")}?` : "")
    );
  }
  return t;
}

interface RenderedMember extends MemberDoc {
  /** class the member was declared on, when it came from a supertype */
  origin?: string;
}

function filterMembers(
  members: RenderedMember[],
  filter: string | undefined
): { matched: RenderedMember[]; total: number } {
  const re = filter ? new RegExp(filter, "i") : null;
  return {
    matched: re ? members.filter((m) => re.test(m.name) || re.test(m.signature)) : members,
    total: members.length,
  };
}

function renderMembers(members: RenderedMember[], limit: number): string {
  const shown = members.slice(0, limit);
  const lines = shown.map((m) => {
    let s = `- ${m.signature}${m.origin ? `   [from ${m.origin}]` : ""}`;
    if (m.description) s += `\n    ${m.description.split("\n").join("\n    ")}`;
    if (m.notes) s += `\n    (${m.notes})`;
    return s;
  });
  if (members.length > shown.length) {
    lines.push(`- ... ${members.length - shown.length} more (raise \`limit\` or narrow \`filter\`)`);
  }
  return lines.join("\n");
}

/** Members of `fqn` plus, optionally, everything it inherits from its supertypes. */
function collectMembers(fqn: string, withInherited: boolean) {
  const own = loadClassPage(javadoc.typeFile(resolveTypeOrThrow(fqn)), fqn);
  const fields: RenderedMember[] = [...own.fields];
  const methods: RenderedMember[] = [...own.methods];
  if (withInherited) {
    const map = loadHierarchy(cfg.javadocDir, cfg.cacheDir);
    const seen = new Set(methods.map((m) => m.id));
    for (const parent of ancestry(map, fqn)) {
      const pt = javadoc.resolveType(parent);
      if (!pt) continue;
      const file = javadoc.typeFile(pt);
      if (!fs.existsSync(file)) continue;
      const pdoc = loadClassPage(file, parent);
      for (const m of pdoc.methods) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        methods.push({ ...m, origin: parent.split(".").pop() });
      }
      for (const f of pdoc.fields) fields.push({ ...f, origin: parent.split(".").pop() });
    }
  }
  return { doc: own, fields, methods };
}

function modRootFor(modPath: string): string {
  if (path.isAbsolute(modPath)) return modPath;
  return path.join(cfg.modsDir, modPath);
}

const server = new McpServer(
  { name: "pz-mcp-server", version: "1.0.0" },
  {
    instructions:
      "Project Zomboid modding helper. `pz_search_class` / `pz_get_class` / `pz_search_member` " +
      "cover the decompiled Java API (Build 42 Javadoc) that Lua mods call into. " +
      "`pz_search_lua`, `pz_read_lua`, `pz_list_events` and `pz_search_script` read the vanilla " +
      "game files. `pz_scaffold_mod`, `pz_validate_mod` and `pz_lint_lua` work on a mod project. " +
      "`pz_get_api_doc`, `pz_search_api_docs`, `pz_list_api_docs` and `pz_find_script_param` read " +
      "the PZ-API-Docs reference — script block parameters, tile properties, distributions, " +
      "translation and XML formats — which the Javadoc does not cover. " +
      "When writing mod Lua, verify method names with pz_get_class before using them; " +
      "when writing a script block, check its parameters with pz_get_api_doc.",
  }
);

/* ------------------------------------------------------------------ Javadoc */

server.registerTool(
  "pz_search_class",
  {
    title: "Search Java classes",
    description:
      "Find Project Zomboid Java classes by name (fuzzy; also matches CamelCase initials such as 'IGC' for IsoGameCharacter). Use this first when you need the exact class name or package.",
    inputSchema: {
      query: z.string().describe("Class name or fragment, e.g. 'IsoPlayer', 'inventory', 'IGC'"),
      package_prefix: z.string().optional().describe("Restrict to a package, e.g. 'zombie.inventory'"),
      limit: z.number().int().min(1).max(100).default(25).optional(),
    },
  },
  async ({ query, package_prefix, limit }) => {
    const hits = javadoc.searchTypes(query, { packagePrefix: package_prefix, limit: limit ?? 25 });
    if (hits.length === 0) return text(`No class matches "${query}".`);
    return text(
      `${hits.length} match(es) for "${query}":\n` +
        hits.map((h) => `- ${JavadocIndex.fqn(h.item)}`).join("\n")
    );
  }
);

server.registerTool(
  "pz_get_class",
  {
    title: "Get Java class API",
    description:
      "Full API of one class: signature, inheritance chain, fields, constructors and methods with their javadoc. Use `filter` on large classes such as IsoGameCharacter, and `include_inherited` when a Lua call like player:getBodyDamage() may come from a supertype.",
    inputSchema: {
      class_name: z.string().describe("Simple or fully-qualified name, e.g. 'IsoPlayer' or 'zombie.characters.IsoPlayer'"),
      filter: z.string().optional().describe("Regex; only members whose name or signature matches are returned"),
      include: z.enum(["all", "methods", "fields", "summary"]).default("all").optional(),
      include_inherited: z
        .boolean()
        .default(false)
        .optional()
        .describe("Also list members inherited from supertypes, tagged with their declaring class"),
      limit: z.number().int().min(1).max(2000).default(150).optional().describe("Max members per section"),
    },
  },
  async ({ class_name, filter, include, include_inherited, limit }) => {
    let t;
    try {
      t = resolveTypeOrThrow(class_name);
    } catch (e) {
      return fail((e as Error).message);
    }
    const fqn = JavadocIndex.fqn(t);
    const file = javadoc.typeFile(t);
    if (!fs.existsSync(file)) return fail(`Javadoc page missing for ${fqn} (${file}).`);
    const { doc, fields, methods } = collectMembers(fqn, include_inherited ?? false);
    const max = limit ?? 150;
    const mode = include ?? "all";

    const out: string[] = [`# ${fqn}`, "", doc.signature];
    if (doc.inheritance.length > 1) out.push("", `Inheritance: ${doc.inheritance.join(" -> ")}`);
    if (doc.description) out.push("", doc.description);
    if (doc.nested.length) out.push("", `Nested types: ${doc.nested.join(", ")}`);

    const ambiguous = javadoc.candidates(class_name).filter((c) => JavadocIndex.fqn(c) !== fqn);
    if (ambiguous.length) {
      out.push("", `Note: other classes share this simple name: ${ambiguous.map(JavadocIndex.fqn).join(", ")}`);
    }

    let emptyFilter = false;
    const section = (title: string, members: RenderedMember[]) => {
      const { matched, total } = filterMembers(members, filter);
      if (total === 0) return;
      if (matched.length === 0) {
        emptyFilter = true;
        out.push("", `## ${title} (${total}, none matching \`${filter}\`)`);
        return;
      }
      const count = filter ? `${matched.length} of ${total} matching \`${filter}\`` : `${total}`;
      out.push("", `## ${title} (${count})`, renderMembers(matched, max));
    };

    if (mode === "all" || mode === "fields") section("Fields", fields);
    if (mode === "all") section("Constructors", doc.constructors);
    if (mode === "all" || mode === "methods") section("Methods", methods);

    if (mode === "summary") {
      out.push("", `Fields: ${fields.length}, constructors: ${doc.constructors.length}, methods: ${methods.length}`);
      out.push(`Method names: ${methods.map((m) => m.name).join(", ")}`);
    }
    if (emptyFilter && !include_inherited) {
      out.push(
        "",
        "Nothing matched on this class itself. Retry with `include_inherited: true` (the member may come from a supertype), or use pz_search_member to find which class declares it."
      );
    }
    if (doc.inherited.length && mode !== "summary" && !include_inherited) {
      out.push("", "## Inherited members (names only)", ...doc.inherited.map((i) => `- ${i}`));
    }
    return text(out.join("\n"));
  }
);

server.registerTool(
  "pz_search_member",
  {
    title: "Search methods and fields",
    description:
      "Search every method/field in the Java API by name, across all classes. Use it to answer 'which class has getSquare()?' or to check whether a method a mod calls actually exists.",
    inputSchema: {
      query: z.string().describe("Method or field name fragment, e.g. 'getBodyDamage'"),
      class_name: z.string().optional().describe("Restrict to one class"),
      package_prefix: z.string().optional(),
      kind: z.enum(["any", "method", "field"]).default("any").optional(),
      limit: z.number().int().min(1).max(200).default(40).optional(),
    },
  },
  async ({ query, class_name, package_prefix, kind, limit }) => {
    const hits = javadoc.searchMembers(query, {
      className: class_name,
      packagePrefix: package_prefix,
      kind: kind ?? "any",
      limit: limit ?? 40,
    });
    if (hits.length === 0) return text(`No member matches "${query}".`);
    return text(
      `${hits.length} match(es):\n` +
        hits.map((h) => `- ${h.item.p}.${h.item.c}#${h.item.l}`).join("\n")
    );
  }
);

server.registerTool(
  "pz_list_package",
  {
    title: "List a package",
    description: "Classes declared in a package, plus its sub-packages. Pass an empty query to see top-level packages.",
    inputSchema: {
      package_name: z.string().default("zombie").describe("e.g. 'zombie.inventory'"),
      limit: z.number().int().min(1).max(1000).default(200).optional(),
    },
  },
  async ({ package_name, limit }) => {
    const pkg = package_name ?? "zombie";
    const subs = javadoc.subPackages(pkg);
    const types = javadoc.typesInPackage(pkg);
    if (!subs.length && !types.length) {
      const near = javadoc.packages.filter((p) => p.includes(pkg)).slice(0, 15);
      return text(`No package "${pkg}".` + (near.length ? ` Close matches: ${near.join(", ")}` : ""));
    }
    const max = limit ?? 200;
    const out = [`# package ${pkg}`];
    if (subs.length) out.push("", `Sub-packages (${subs.length}):`, ...subs.map((s) => `- ${s}`));
    if (types.length) {
      out.push("", `Classes (${types.length}):`, ...types.slice(0, max).map((t) => `- ${t.l}`));
      if (types.length > max) out.push(`- ... ${types.length - max} more`);
    }
    return text(out.join("\n"));
  }
);

server.registerTool(
  "pz_get_hierarchy",
  {
    title: "Class hierarchy",
    description:
      "Supertypes and subtypes of a class (and implementors, for interfaces). Useful for finding the right level to hook into, e.g. what extends IsoGameCharacter.",
    inputSchema: {
      class_name: z.string(),
      depth: z.number().int().min(1).max(10).default(2).optional().describe("How many levels of subtypes"),
      limit: z.number().int().min(1).max(500).default(100).optional(),
    },
  },
  async ({ class_name, depth, limit }) => {
    let t;
    try {
      t = resolveTypeOrThrow(class_name);
    } catch (e) {
      return fail((e as Error).message);
    }
    const fqn = JavadocIndex.fqn(t);
    const map = loadHierarchy(cfg.javadocDir, cfg.cacheDir);
    const parents = ancestry(map, fqn);
    const subs = allSubtypes(map, fqn, depth ?? 2);
    const impl = implementors(cfg.javadocDir, fqn);
    const max = limit ?? 100;

    const out = [`# ${fqn}`];
    out.push("", parents.length ? `Extends: ${[fqn, ...parents].join(" -> ")}` : "No recorded supertype.");
    if (subs.length) {
      out.push("", `Subtypes (${subs.length}):`, ...subs.slice(0, max).map((s) => `- ${s}`));
      if (subs.length > max) out.push(`- ... ${subs.length - max} more`);
    } else {
      out.push("", "No subtypes.");
    }
    if (impl.length) {
      out.push("", `Implementors / related (${impl.length}):`, ...impl.slice(0, max).map((s) => `- ${s}`));
    }
    return text(out.join("\n"));
  }
);

/* -------------------------------------------------------------- Game files */

server.registerTool(
  "pz_search_lua",
  {
    title: "Search vanilla Lua",
    description:
      "Regex search of the game's own Lua (media/lua). The best way to learn how vanilla implements something before overriding it. Requires the game install.",
    inputSchema: {
      pattern: z.string().describe("JavaScript regex, e.g. 'function ISInventoryPane' or 'getModData'"),
      path_glob: z.string().optional().describe("Limit by path, e.g. '**/client/ISUI/**' or '*Recipe*'"),
      context_lines: z.number().int().min(0).max(20).default(0).optional(),
      limit: z.number().int().min(1).max(200).default(40).optional(),
    },
  },
  async ({ pattern, path_glob, context_lines, limit }) => {
    let gameDir: string;
    try {
      gameDir = requireGameDir(cfg);
    } catch (e) {
      return fail((e as Error).message);
    }
    let re: RegExp;
    try {
      re = new RegExp(pattern, "g");
    } catch (e) {
      return fail(`Invalid regex: ${(e as Error).message}`);
    }
    let files = cachedList(luaRoot(gameDir), [".lua"]);
    if (path_glob) {
      const g = globToRegExp(path_glob);
      files = files.filter((f) => g.test(f.replace(/\\/g, "/")));
    }
    const hits = searchFiles(files, re, {
      maxResults: limit ?? 40,
      contextLines: context_lines ?? 0,
      relativeTo: gameDir,
    });
    if (!hits.length) return text(`No match for /${pattern}/ in ${files.length} Lua file(s).`);
    return text(
      `${hits.length} hit(s) in ${files.length} file(s):\n\n` +
        hits
          .map((h) => (h.context ? `${h.file}:${h.line}\n\`\`\`lua\n${h.context}\n\`\`\`` : `${h.file}:${h.line}  ${h.text}`))
          .join("\n")
    );
  }
);

server.registerTool(
  "pz_read_lua",
  {
    title: "Read a vanilla Lua file",
    description: "Read a game Lua file (path relative to the install, e.g. 'media/lua/client/ISUI/ISPanel.lua'). Requires the game install.",
    inputSchema: {
      file: z.string().describe("Path relative to the game folder, or an absolute path inside it"),
      start_line: z.number().int().min(1).default(1).optional(),
      end_line: z.number().int().min(1).optional(),
    },
  },
  async ({ file, start_line, end_line }) => {
    let gameDir: string;
    try {
      gameDir = requireGameDir(cfg);
    } catch (e) {
      return fail((e as Error).message);
    }
    const abs = path.resolve(path.isAbsolute(file) ? file : path.join(gameDir, file));
    if (!abs.startsWith(path.resolve(gameDir))) return fail("Path is outside the game folder.");
    if (!fs.existsSync(abs)) return fail(`No such file: ${abs}`);
    const lines = readTextFile(abs).split(/\r?\n/);
    const from = (start_line ?? 1) - 1;
    const to = end_line ?? Math.min(lines.length, from + 400);
    const body = lines
      .slice(from, to)
      .map((l, i) => `${from + i + 1}: ${l}`)
      .join("\n");
    return text(`${path.relative(gameDir, abs).replace(/\\/g, "/")} (lines ${from + 1}-${Math.min(to, lines.length)} of ${lines.length})\n\`\`\`lua\n${body}\n\`\`\``);
  }
);

server.registerTool(
  "pz_list_events",
  {
    title: "List Lua events",
    description:
      "Event names the game fires, gathered from the vanilla Lua tree, with the files that register or trigger them. Requires the game install.",
    inputSchema: {
      query: z.string().optional().describe("Filter, e.g. 'Player' or 'OnHit'"),
      limit: z.number().int().min(1).max(500).default(120).optional(),
      show_sites: z.boolean().default(false).optional(),
    },
  },
  async ({ query, limit, show_sites }) => {
    let gameDir: string;
    try {
      gameDir = requireGameDir(cfg);
    } catch (e) {
      return fail((e as Error).message);
    }
    let events = collectEvents(gameDir);
    if (query) {
      const q = query.toLowerCase();
      events = events.filter((e) => e.name.toLowerCase().includes(q));
    }
    if (!events.length) return text("No events matched.");
    const max = limit ?? 120;
    const out = events
      .slice(0, max)
      .map((e) => (show_sites ? `- ${e.name}\n    ${e.sites.slice(0, 4).join("\n    ")}` : `- ${e.name}`));
    if (events.length > max) out.push(`- ... ${events.length - max} more`);
    return text(`${events.length} event(s):\n${out.join("\n")}`);
  }
);

server.registerTool(
  "pz_search_script",
  {
    title: "Search item/recipe scripts",
    description:
      "Search vanilla script definitions in media/scripts (items, recipes, vehicles, fixing, sounds) and return the full definition block. Requires the game install.",
    inputSchema: {
      query: z.string().describe("Name fragment, e.g. 'Axe', or any text inside the block"),
      type: z.string().optional().describe("Block type: item, recipe, vehicle, fixing, sound, model, ..."),
      module: z.string().optional().describe("Script module, usually 'Base'"),
      search_body: z.boolean().default(false).optional().describe("Also match the block contents, not just the name"),
      limit: z.number().int().min(1).max(50).default(8).optional(),
    },
  },
  async ({ query, type, module, search_body, limit }) => {
    let gameDir: string;
    try {
      gameDir = requireGameDir(cfg);
    } catch (e) {
      return fail((e as Error).message);
    }
    const q = query.toLowerCase();
    let blocks = allScriptBlocks(gameDir);
    if (type) blocks = blocks.filter((b) => b.type === type.toLowerCase());
    if (module) blocks = blocks.filter((b) => b.module.toLowerCase() === module.toLowerCase());
    const named = blocks.filter((b) => b.name.toLowerCase().includes(q));
    const matched = named.length || !search_body ? named : blocks.filter((b) => b.body.toLowerCase().includes(q));
    if (!matched.length) return text(`No script definition matches "${query}".`);
    matched.sort((a, b) => a.name.length - b.name.length);
    const max = limit ?? 8;
    const out = matched
      .slice(0, max)
      .map((b) => `## ${b.type} ${b.module}.${b.name}\n${b.file}:${b.line}\n\`\`\`\n${b.body}\n\`\`\``);
    if (matched.length > max) out.push(`... ${matched.length - max} more definition(s) matched.`);
    return text(out.join("\n\n"));
  }
);

/* --------------------------------------------------------------- Mod tools */

server.registerTool(
  "pz_scaffold_mod",
  {
    title: "Create a mod skeleton",
    description:
      "Create a new mod folder with mod.info, client/server/shared Lua entry points, a script file and a translation stub. Writes into the mods folder unless an absolute path is given.",
    inputSchema: {
      folder: z.string().describe("Folder name under the mods directory, e.g. 'MyAwesomeMod'"),
      name: z.string().describe("Display name shown in the mods menu"),
      id: z.string().optional().describe("Mod id (defaults to the folder name, whitespace removed)"),
      description: z.string().optional(),
      author: z.string().optional(),
      layout: z.enum(["b42", "b41"]).default("b42").optional(),
      version_dir: z.string().default("42").optional().describe("Build 42 version folder: '42' or 'common'"),
      with_scripts: z.boolean().default(true).optional(),
      mods_dir: z.string().optional().describe("Override the mods directory"),
      overwrite: z.boolean().default(false).optional(),
    },
  },
  async (args) => {
    const modsDir = args.mods_dir ?? cfg.modsDir;
    try {
      const res = scaffoldMod({
        modsDir,
        folder: args.folder,
        id: args.id,
        name: args.name,
        description: args.description,
        author: args.author,
        layout: args.layout ?? "b42",
        versionDir: args.version_dir ?? "42",
        withScripts: args.with_scripts ?? true,
        overwrite: args.overwrite ?? false,
      });
      const out = [`Mod created at ${res.root}`, "", "Created:", ...res.created.map((f) => `- ${path.relative(res.root, f)}`)];
      if (res.skipped.length) out.push("", "Left alone (already existed):", ...res.skipped.map((f) => `- ${path.relative(res.root, f)}`));
      out.push("", "Add a poster.png next to mod.info, then enable the mod in-game.");
      return text(out.join("\n"));
    } catch (e) {
      return fail(`Scaffold failed: ${(e as Error).message}`);
    }
  }
);

server.registerTool(
  "pz_validate_mod",
  {
    title: "Validate a mod project",
    description:
      "Check a mod's layout: mod.info keys, poster, media/lua placement, script module wrappers and brace balance, translation folders.",
    inputSchema: {
      mod_path: z.string().describe("Mod folder name inside the mods directory, or an absolute path"),
    },
  },
  async ({ mod_path }) => {
    const root = modRootFor(mod_path);
    const { issues, summary } = validateMod(root);
    const order = { error: 0, warning: 1, info: 2 } as const;
    issues.sort((a, b) => order[a.level] - order[b.level]);
    const body = issues.length
      ? issues.map((i) => `- [${i.level}] ${i.message}${i.where ? ` (${i.where})` : ""}`).join("\n")
      : "- no issues found";
    return text(`# ${root}\n${summary}\n\n${body}`);
  }
);

server.registerTool(
  "pz_lint_lua",
  {
    title: "Lint mod Lua against the Java API",
    description:
      "Scan a mod's Lua for method calls that exist on no Java class, engine globals that do not exist, and Events.X names that the game never fires. Catches typos before you launch the game.",
    inputSchema: {
      mod_path: z.string().describe("Mod folder name inside the mods directory, or an absolute path"),
      limit: z.number().int().min(1).max(300).default(80).optional(),
    },
  },
  async ({ mod_path, limit }) => {
    const root = modRootFor(mod_path);
    if (!fs.existsSync(root)) return fail(`No such folder: ${root}`);
    const { findings, checked, notes } = lintLua(root, javadoc, {
      gameDir: cfg.gameDir,
      maxFindings: limit ?? 80,
    });
    const out = [`# Lint ${root}`, `${checked} Lua file(s) checked, ${findings.length} finding(s).`];
    if (notes.length) out.push("", ...notes.map((n) => `Note: ${n}`));
    if (findings.length) {
      out.push("");
      for (const f of findings) {
        out.push(`- [${f.kind}] ${f.symbol} — ${f.message}\n    ${f.where}: ${f.line}`);
      }
      out.push("", "These are heuristics: dynamically built names and pure-Lua tables can show up as false positives.");
    }
    return text(out.join("\n"));
  }
);

server.registerTool(
  "pz_search_java",
  {
    title: "Search decompiled game source",
    description:
      "Regex search the decompiled Java source (bodies, not just signatures). Use it to see what a method actually does, who reads a tile property, or how vanilla implements something. Requires the decompiled source.",
    inputSchema: {
      pattern: z.string().describe("JavaScript regex, e.g. 'getModData\\\\(' or '\"IsMoveAble\"'"),
      package_prefix: z
        .string()
        .optional()
        .describe("Limit to a package, e.g. 'zombie.iso' or 'zombie.characters'"),
      context_lines: z.number().int().min(0).max(20).default(0),
      limit: z.number().int().min(1).max(200).default(40),
    },
  },
  async ({ pattern, package_prefix, context_lines, limit }) => {
    let sourceDir: string;
    try {
      sourceDir = requireSourceDir(cfg);
    } catch (e) {
      return fail(String((e as Error).message));
    }
    let re: RegExp;
    try {
      re = new RegExp(pattern, "g");
    } catch (e) {
      return fail(`Bad regex: ${String((e as Error).message)}`);
    }

    let files = javaFiles(sourceDir);
    if (package_prefix) {
      const prefix = path.join(sourceDir, ...package_prefix.split("."));
      files = files.filter((f) => f.startsWith(prefix));
    }

    const hits = searchFiles(files, re, {
      maxResults: limit,
      contextLines: context_lines,
      relativeTo: sourceDir,
    });
    if (!hits.length) return text(`No match for /${pattern}/ in ${files.length} Java file(s).`);

    const out = [`${hits.length} hit(s) in ${files.length} Java file(s):`, ""];
    for (const h of hits) {
      out.push(`${h.file}:${h.line}`);
      out.push("```java");
      out.push(h.context ?? h.text);
      out.push("```");
    }
    return text(out.join("\n"));
  }
);

server.registerTool(
  "pz_read_java",
  {
    title: "Read decompiled class source",
    description:
      "Read the decompiled source of a class by name ('HaloTextHelper' or 'zombie.characters.HaloTextHelper'), optionally a line range. The Javadoc gives signatures; this gives the bodies.",
    inputSchema: {
      class_name: z.string().describe("Simple or fully-qualified class name"),
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
    },
  },
  async ({ class_name, start_line, end_line }) => {
    let sourceDir: string;
    try {
      sourceDir = requireSourceDir(cfg);
    } catch (e) {
      return fail(String((e as Error).message));
    }
    const file = resolveClassFile(sourceDir, class_name);
    if (!file) {
      const guesses = findClasses(sourceDir, class_name.split(".").pop()!, 8);
      return fail(
        `No source for "${class_name}".` +
          (guesses.length ? ` Did you mean: ${guesses.join(", ")}?` : "")
      );
    }
    const rel = path.relative(sourceDir, file).replace(/\\/g, "/");
    const { text: body, total, from, to } = readClassSource(file, start_line, end_line);
    return text(`${rel} (lines ${from}-${to} of ${total})\n\`\`\`java\n${body}\n\`\`\``);
  }
);

server.registerTool(
  "pz_find_overloads",
  {
    title: "Find every overload of a method",
    description:
      "List every declaration of a method name in the decompiled source, with its full parameter list. Use this before calling a Java method from Lua: the Javadoc summary and the lint both check names, not argument lists, so a wrong overload passes every static check and only fails at runtime.",
    inputSchema: {
      name: z.string().describe("Method name, e.g. 'addText'"),
      class_name: z.string().optional().describe("Restrict to one class"),
      limit: z.number().int().min(1).max(200).default(40),
    },
  },
  async ({ name, class_name, limit }) => {
    let sourceDir: string;
    try {
      sourceDir = requireSourceDir(cfg);
    } catch (e) {
      return fail(String((e as Error).message));
    }
    const hits = findMembers(sourceDir, name, { className: class_name, limit });
    if (!hits.length) {
      return text(
        `No declaration of "${name}"${class_name ? ` in ${class_name}` : ""} found in the decompiled source.`
      );
    }
    const out = [`${hits.length} declaration(s) of "${name}":`, ""];
    for (const h of hits) {
      out.push(`- ${h.className}:${h.line}`);
      out.push(`    ${h.signature}`);
    }
    return text(out.join("\n"));
  }
);

/* ------------------------------------------------------------- PZ-API-Docs */

/** Resolves the docs root, or returns the tool error to send back. */
function apiDocsRootOrFail(): { root: string } | { error: ReturnType<typeof fail> } {
  try {
    return { root: docsRoot(requireApiDocsDir(cfg)) };
  } catch (e) {
    return { error: fail(String((e as Error).message)) };
  }
}

const SECTIONS = "scripts, mapping, java, translations, xml";

server.registerTool(
  "pz_list_api_docs",
  {
    title: "List PZ-API-Docs pages",
    description:
      `List the documentation pages in the PZ-API-Docs checkout (sections: ${SECTIONS}). ` +
      "These cover what the Javadoc does not: script block parameters, tile properties, " +
      "distributions, translation files and XML formats.",
    inputSchema: {
      section: z.string().optional().describe(`One of: ${SECTIONS}`),
      query: z.string().optional().describe("Substring filter on the page name or title"),
    },
  },
  async ({ section, query }) => {
    const r = apiDocsRootOrFail();
    if ("error" in r) return r.error;

    let pages = listPages(r.root);
    if (section) pages = pages.filter((p) => p.section.toLowerCase() === section.toLowerCase());
    if (query) {
      const q = query.toLowerCase();
      pages = pages.filter(
        (p) => p.slug.toLowerCase().includes(q) || p.title.toLowerCase().includes(q)
      );
    }
    if (!pages.length) return text("No matching documentation page.");

    const out: string[] = [];
    let current = " ";
    for (const p of pages) {
      if (p.section !== current) {
        current = p.section;
        out.push("", `## ${current || "(top level)"}`);
      }
      out.push(`- ${pageId(p)}${p.title && p.title !== p.slug ? ` — ${p.title}` : ""}`);
    }
    return text(out.join("\n").trim());
  }
);

server.registerTool(
  "pz_get_api_doc",
  {
    title: "Read a PZ-API-Docs page",
    description:
      "Read a documentation page: a script block (`item`, `craftRecipe`, `component Durability`), " +
      "a mapping reference (`tile_properties`, `rooms`), a translation or XML format. " +
      "Pass `entry` for one parameter/property, or `doc_section` for one part of the page — " +
      "the big pages are far too long to return whole.",
    inputSchema: {
      page: z.string().describe("Page name, e.g. 'item', 'scripts/vehicle', 'tile_properties'"),
      entry: z
        .string()
        .optional()
        .describe("A single parameter or property on that page, e.g. 'Capacity'"),
      doc_section: z
        .string()
        .optional()
        .describe("A section heading on the page, e.g. 'Hierarchy' or 'Parameters'"),
      max_lines: z.number().int().min(20).max(3000).default(400),
    },
  },
  async ({ page, entry, doc_section, max_lines }) => {
    const r = apiDocsRootOrFail();
    if ("error" in r) return r.error;

    const found = resolvePage(r.root, page);
    if (!found) {
      const guesses = listPages(r.root)
        .filter((p) => p.slug.toLowerCase().includes(page.toLowerCase().split(/[\s_-]/)[0]))
        .slice(0, 8)
        .map(pageId);
      return fail(
        `No documentation page called "${page}".` +
          (guesses.length
            ? ` Did you mean: ${guesses.join(", ")}?`
            : " Use pz_list_api_docs to see what exists.")
      );
    }

    if (entry) {
      const entries = parseEntries(found.file);
      const want = entry.toLowerCase();
      const exact = entries.filter((e) => e.name.toLowerCase() === want);
      const hits = exact.length ? exact : entries.filter((e) => e.name.toLowerCase().includes(want));
      if (!hits.length) {
        return fail(
          `"${entry}" is not documented on ${pageId(found)} (${entries.length} entries). ` +
            "Use pz_find_script_param to search every page for it."
        );
      }
      return text(hits.slice(0, 20).map((e) => renderEntry(found, e)).join("\n\n"));
    }

    const raw = readTextFile(found.file);
    let body = raw;
    if (doc_section) {
      const part = extractSection(raw, doc_section);
      if (!part) {
        const heads = outline(raw, 1).map((h) => h.title);
        return fail(
          `${pageId(found)} has no section "${doc_section}".` +
            (heads.length ? ` Sections: ${heads.slice(0, 20).join(", ")}` : "")
        );
      }
      body = part;
    }

    const rendered = renderRst(body);
    const lines = rendered.split("\n");
    if (lines.length <= max_lines) {
      return text(`${pageId(found)} (${found.file})\n\n${rendered}`);
    }

    // Too long: give the shape of the page instead of a truncated dump.
    const entries = parseEntries(found.file);
    const entryNames = new Set(entries.map((e) => e.name));
    // On reference pages every heading *is* an entry; listing both twice helps nobody.
    const heads = outline(raw, 1)
      .map((h) => h.title)
      .filter((h) => !entryNames.has(h))
      .slice(0, 40);
    const head = [
      `${pageId(found)} (${found.file})`,
      `Too long to return whole (${lines.length} lines). Showing the first ${max_lines}, then an index.`,
      "",
      lines.slice(0, max_lines).join("\n"),
      "",
      "---",
      heads.length ? `Sections: ${heads.join(", ")}` : "",
      entries.length
        ? `Entries (${entries.length}): ${entries.slice(0, 200).map((e) => e.name).join(", ")}` +
          (entries.length > 200 ? ", ..." : "")
        : "",
      "",
      "Pass `entry` for one of those, or `doc_section` for one section.",
    ];
    return text(head.filter(Boolean).join("\n"));
  }
);

server.registerTool(
  "pz_search_api_docs",
  {
    title: "Search PZ-API-Docs",
    description:
      "Regex search the PZ-API-Docs text. Use it for questions the Javadoc cannot answer: " +
      "which script parameter controls X, what a tile property is called, which distribution " +
      "a room uses.",
    inputSchema: {
      pattern: z.string().describe("JavaScript regex, e.g. 'WeightReduction' or 'fluid.*container'"),
      section: z.string().optional().describe(`Limit to a section: ${SECTIONS}`),
      context_lines: z.number().int().min(0).max(20).default(2),
      limit: z.number().int().min(1).max(200).default(40),
    },
  },
  async ({ pattern, section, context_lines, limit }) => {
    const r = apiDocsRootOrFail();
    if ("error" in r) return r.error;

    let re: RegExp;
    try {
      re = new RegExp(pattern, "gi");
    } catch (e) {
      return fail(`Bad regex: ${String((e as Error).message)}`);
    }

    let pages = listPages(r.root);
    if (section) pages = pages.filter((p) => p.section.toLowerCase() === section.toLowerCase());
    const hits = searchFiles(
      pages.map((p) => p.file),
      re,
      { maxResults: limit, contextLines: context_lines, relativeTo: r.root }
    );
    if (!hits.length) return text(`No match for /${pattern}/ in ${pages.length} doc page(s).`);

    const out = [`${hits.length} hit(s) in the PZ-API-Docs:`, ""];
    for (const h of hits) {
      out.push(`${h.file}:${h.line}`);
      out.push(renderRst(h.context ?? h.text));
      out.push("");
    }
    return text(out.join("\n").trim());
  }
);

server.registerTool(
  "pz_find_script_param",
  {
    title: "Find a script parameter",
    description:
      "Find a script parameter (or tile/room property) by name across every documented block, " +
      "with its type, default, limits and allowed values. Answers 'which block takes " +
      "WeightReduction, and what may it be set to?'.",
    inputSchema: {
      name: z.string().describe("Parameter name, e.g. 'Capacity' or 'ItemType'"),
      section: z.string().optional().describe(`Limit to a section: ${SECTIONS}`),
      limit: z.number().int().min(1).max(100).default(25),
    },
  },
  async ({ name, section, limit }) => {
    const r = apiDocsRootOrFail();
    if ("error" in r) return r.error;

    let pages = listPages(r.root);
    if (section) pages = pages.filter((p) => p.section.toLowerCase() === section.toLowerCase());

    const want = name.toLowerCase();
    const exact: string[] = [];
    const partial: string[] = [];
    for (const p of pages) {
      for (const e of parseEntries(p.file)) {
        const n = e.name.toLowerCase();
        if (n === want) exact.push(renderEntry(p, e));
        else if (partial.length < limit && n.includes(want)) partial.push(renderEntry(p, e));
      }
    }
    const hits = exact.length ? exact : partial;
    if (!hits.length) {
      return text(
        `No documented parameter matching "${name}". ` +
          "It may still be valid — the docs are community-maintained; try pz_search_script " +
          "for real uses in the vanilla scripts."
      );
    }
    const shown = hits.slice(0, limit);
    const out = [`${hits.length} match(es) for "${name}":`, "", shown.join("\n\n")];
    if (hits.length > shown.length) out.push("", `... ${hits.length - shown.length} more`);
    return text(out.join("\n"));
  }
);

server.registerTool(
  "pz_status",
  {
    title: "Server status",
    description:
      "Show which data sources this server resolved: Javadoc, game install, decompiled source, PZ-API-Docs, mods folder.",
    inputSchema: {},
  },
  async () => {
    const lines = [
      `Javadoc:   ${cfg.javadocDir} (${javadoc.types.length} classes, ${javadoc.members.length} members, ${javadoc.packages.length} packages)`,
      `Game:      ${cfg.gameDir ?? "not found — set PZ_GAME_DIR to enable the Lua/script tools"}`,
      `Source:    ${
        cfg.sourceDir
          ? `${cfg.sourceDir} (${javaFiles(cfg.sourceDir).length} .java files)`
          : "not found — set PZ_SOURCE_DIR to enable pz_search_java / pz_read_java / pz_find_overloads"
      }`,
      `API docs:  ${
        cfg.apiDocsDir
          ? `${cfg.apiDocsDir} (${listPages(docsRoot(cfg.apiDocsDir)).length} pages)`
          : "not found — set PZ_API_DOCS_DIR to enable the PZ-API-Docs tools"
      }`,
      `Mods:      ${cfg.modsDir}${fs.existsSync(cfg.modsDir) ? "" : " (missing)"}`,
      `Cache:     ${cfg.cacheDir}`,
    ];
    const jv = javadocVersion(cfg.javadocDir);
    const sv = cfg.sourceDir ? sourceVersion(cfg.sourceDir) : null;
    const av = cfg.apiDocsDir ? apiDocsVersion(cfg.apiDocsDir) : null;
    lines.push(
      `Versions:  javadoc ${jv ?? "?"} | decompiled source ${sv ?? "?"} | api-docs ${av ?? "?"}`
    );
    const known = [jv, sv, av].filter((v): v is string => !!v);
    if (known.some((v) => !sameMinor(v, known[0]))) {
      lines.push(
        "WARNING:   data sources come from different game builds — refresh the older one(s); " +
          "the decompiled source is the ground truth when they disagree."
      );
    }
    if (fs.existsSync(cfg.modsDir)) {
      const mods = fs
        .readdirSync(cfg.modsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
      lines.push(`Local mods: ${mods.length ? mods.join(", ") : "none"}`);
    }
    return text(lines.join("\n"));
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
