import fs from "node:fs";
import path from "node:path";
import { readTextFile } from "../game/files.js";

/**
 * PZ-API-Docs (https://github.com/PZ-Wiki-Modding/PZ-API-Docs) — the community
 * reference for everything the Javadoc does not cover: script block parameters,
 * tile properties, room/procedural distributions, translation files, XML formats
 * and a few Java constant tables.
 *
 * The repository is a Sphinx project; the useful part is the `.rst` tree under
 * `docs/source`, which is plain text and cheap to parse. We read that rather than
 * the generated HTML so the server works from a bare `git clone`.
 */

export interface ApiDocPage {
  /** Top-level folder: scripts, mapping, java, translations, xml — "" for the index pages. */
  section: string;
  /** File name without extension, e.g. `item` or `component-durability`. */
  slug: string;
  file: string;
  title: string;
}

/** An `.. attribute::` parameter or a `^^^`-underlined entry, with its `:Key: value` fields. */
export interface ApiDocEntry {
  name: string;
  fields: Record<string, string>;
  description: string;
  line: number;
}

/**
 * Accepts either the repository root or the `docs/source` folder itself, so a
 * user-supplied PZ_API_DOCS_DIR works whichever one they point at.
 */
export function docsRoot(dir: string): string {
  const nested = path.join(dir, "docs", "source");
  if (fs.existsSync(path.join(nested, "index.rst"))) return nested;
  return dir;
}

let pageCache: { root: string; pages: ApiDocPage[]; at: number } | null = null;

export function listPages(root: string): ApiDocPage[] {
  if (pageCache && pageCache.root === root && Date.now() - pageCache.at < 5 * 60_000) {
    return pageCache.pages;
  }
  const pages: ApiDocPage[] = [];
  const walk = (dir: string, section: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith("_")) continue;
        walk(full, section || e.name);
      } else if (e.name.endsWith(".rst")) {
        pages.push({
          section,
          slug: e.name.replace(/\.rst$/, ""),
          file: full,
          title: readTitle(full),
        });
      }
    }
  };
  walk(root, "");
  pages.sort((a, b) => `${a.section}/${a.slug}`.localeCompare(`${b.section}/${b.slug}`));
  pageCache = { root, pages, at: Date.now() };
  return pages;
}

function readTitle(file: string): string {
  let head: string;
  try {
    head = readTextFile(file).slice(0, 4000);
  } catch {
    return "";
  }
  const lines = head.split(/\r?\n/);
  for (let i = 0; i < lines.length - 1; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith("..") || t.startsWith(":")) continue;
    if (UNDERLINE.test(lines[i + 1].trim())) return t;
  }
  return "";
}

/** `item`, `scripts/item`, `component Durability`, `tile properties` -> a page. */
export function resolvePage(root: string, query: string): ApiDocPage | null {
  const pages = listPages(root);
  const norm = (s: string) => s.toLowerCase().replace(/[\s_\-/]+/g, "");
  const q = norm(query.replace(/\.rst$/i, ""));

  if (query.includes("/")) {
    const hit = pages.find((p) => norm(`${p.section}/${p.slug}`) === q);
    if (hit) return hit;
  }
  return (
    pages.find((p) => norm(p.slug) === q) ??
    pages.find((p) => norm(p.title) === q) ??
    pages.find((p) => norm(p.slug).includes(q)) ??
    pages.find((p) => norm(p.title).includes(q)) ??
    null
  );
}

/* --------------------------------------------------------------- rst -> text */

// RST underlines may be as short as the title, so two characters is a valid heading.
const UNDERLINE = /^([=\-~^"'`*+#])\1+$/;

/** Section headings of a page, outermost level first. */
export function outline(
  rst: string,
  maxLevel = 2
): { title: string; level: number; line: number }[] {
  const lines = rst.split(/\r?\n/);
  const order: string[] = [];
  const out: { title: string; level: number; line: number }[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const title = lines[i].trim();
    const under = lines[i + 1].trim();
    if (!title || title.startsWith("..") || title.startsWith(":")) continue;
    if (!UNDERLINE.test(under) || under.length < title.length) continue;
    const ch = under[0];
    let level = order.indexOf(ch);
    if (level === -1) {
      order.push(ch);
      level = order.length - 1;
    }
    if (level <= maxLevel) out.push({ title, level, line: i + 1 });
  }
  return out;
}

/** The body of one section (`Hierarchy`, `Parameters`, ...), still as rst. */
export function extractSection(rst: string, name: string): string | null {
  const lines = rst.split(/\r?\n/);
  const heads = outline(rst, 9);
  const idx = heads.findIndex((h) => h.title.toLowerCase() === name.toLowerCase());
  if (idx === -1) return null;
  const start = heads[idx].line - 1;
  const next = heads.slice(idx + 1).find((h) => h.level <= heads[idx].level);
  return lines.slice(start, next ? next.line - 1 : lines.length).join("\n");
}

/** Inline rst markup -> plain text: refs and links collapse to their label. */
function inlineToText(s: string): string {
  return s
    .replace(/:ref:`([^<`]+?)\s*<[^>]*>`/g, "$1")
    .replace(/:ref:`([^`]+)`/g, "$1")
    .replace(/:[a-z:]+:`([^<`]+?)\s*<[^>]*>`/g, "$1")
    .replace(/`([^`<]+?)\s*<([^>]+)>`_+/g, "$1")
    .replace(/``([^`]+)``/g, "`$1`")
    .replace(/\\([_*`])/g, "$1");
}

/**
 * Renders rst as compact markdown. Deliberately lossy — the goal is a readable
 * answer, not a faithful reStructuredText implementation.
 */
export function renderRst(rst: string): string {
  const lines = rst.split(/\r?\n/);
  const out: string[] = [];
  const order: string[] = [];
  const indentOf = (s: string) => s.length - s.trimStart().length;
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trim();

    // Anchors and index hints carry nothing for a reader.
    if (/^\.\.\s+_.*:$/.test(line) || /^:(noindex|orphan):?\s*$/.test(line)) {
      i++;
      continue;
    }
    if (/^\.\.\s+attribute::/.test(line)) {
      out.push("", `### ${inlineToText(line.replace(/^\.\.\s+attribute::\s*/, ""))}`);
      i++;
      while (i < lines.length && /^\s*:\w+:\s*$/.test(lines[i])) i++;
      continue;
    }
    if (/^\.\.\s+code-block::/.test(line)) {
      const lang = line.replace(/^\.\.\s+code-block::\s*/, "").trim();
      const base = indentOf(raw);
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      const bodyIndent = j < lines.length ? indentOf(lines[j]) : base + 3;
      const body: string[] = [];
      for (; j < lines.length; j++) {
        if (!lines[j].trim()) {
          body.push("");
          continue;
        }
        if (indentOf(lines[j]) <= base) break;
        body.push(lines[j].slice(bodyIndent));
      }
      while (body.length && !body[body.length - 1].trim()) body.pop();
      out.push("", "```" + lang, ...body, "```");
      i = j;
      continue;
    }
    if (/^\.\.\s+list-table::/.test(line)) {
      const { rows, next } = readListTable(lines, i, indentOf(raw));
      out.push("", ...rows.map((r) => `| ${r.map(inlineToText).join(" | ")} |`));
      i = next;
      continue;
    }
    // Any other directive (toctree, image, contents, ...) and its indented body.
    if (/^\.\./.test(line)) {
      i = skipBlock(lines, i, indentOf(raw));
      continue;
    }

    // Field list: `:Type: integer`
    const field = line.match(/^:([^:]+):\s*(.*)$/);
    if (field) {
      out.push(`${field[1]}: ${inlineToText(field[2])}`.trimEnd());
      i++;
      continue;
    }

    // Section heading: title line followed by an underline.
    const under = i + 1 < lines.length ? lines[i + 1].trim() : "";
    if (line && UNDERLINE.test(under) && under.length >= line.length) {
      const ch = under[0];
      let level = order.indexOf(ch);
      if (level === -1) {
        order.push(ch);
        level = order.length - 1;
      }
      out.push("", `${"#".repeat(Math.min(6, level + 1))} ${inlineToText(line)}`);
      i += 2;
      continue;
    }

    out.push(inlineToText(raw).trimEnd());
    i++;
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Skips a directive and everything indented under it. */
function skipBlock(lines: string[], i: number, baseIndent: number): number {
  let j = i + 1;
  for (; j < lines.length; j++) {
    if (!lines[j].trim()) continue;
    if (lines[j].length - lines[j].trimStart().length <= baseIndent) break;
  }
  return j;
}

function readListTable(
  lines: string[],
  start: number,
  baseIndent: number
): { rows: string[][]; next: number } {
  const rows: string[][] = [];
  let current: string[] | null = null;
  let j = start + 1;
  for (; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim()) continue;
    if (l.length - l.trimStart().length <= baseIndent) break;
    const t = l.trim();
    if (/^:[\w-]+:/.test(t)) continue; // :widths:, :header-rows:
    if (t.startsWith("* -")) {
      if (current) rows.push(current);
      current = [t.slice(3).trim()];
    } else if (t.startsWith("- ") || t === "-") {
      current?.push(t.slice(1).trim());
    } else if (current?.length) {
      current[current.length - 1] += ` ${t}`;
    }
  }
  if (current) rows.push(current);
  return { rows, next: j };
}

/* ------------------------------------------------------------------ entries */

const entryCache = new Map<string, { mtime: number; entries: ApiDocEntry[] }>();

/**
 * Parameters (`.. attribute:: Name`) and definition-style entries (a name
 * underlined with `^^^`, followed by `:Key: value` fields) — how script blocks
 * and the mapping/tile pages are written respectively.
 */
export function parseEntries(file: string): ApiDocEntry[] {
  let mtime = 0;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return [];
  }
  const cached = entryCache.get(file);
  if (cached && cached.mtime === mtime) return cached.entries;

  const lines = readTextFile(file).split(/\r?\n/);
  const starts: { name: string; line: number; bodyFrom: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const attr = t.match(/^\.\.\s+attribute::\s*(.+)$/);
    if (attr) {
      starts.push({ name: attr[1].trim(), line: i + 1, bodyFrom: i + 1 });
      continue;
    }
    const under = i + 1 < lines.length ? lines[i + 1].trim() : "";
    if (
      t &&
      !t.startsWith("..") &&
      !t.startsWith(":") &&
      /^[\^~"']{2,}$/.test(under) &&
      under.length >= t.length
    ) {
      starts.push({ name: t, line: i + 1, bodyFrom: i + 2 });
    }
  }

  const entries = starts.map((s, idx) => {
    const end = idx + 1 < starts.length ? starts[idx + 1].line - 1 : lines.length;
    const fields: Record<string, string> = {};
    const desc: string[] = [];
    for (const l of lines.slice(s.bodyFrom, end)) {
      const t = l.trim();
      if (!t || /^\.\./.test(t) || /^:noindex:/.test(t)) continue;
      const f = t.match(/^:([^:]+):\s*(.*)$/);
      if (f) {
        // Values are usually a single ``literal``; unwrap that, but leave lists
        // like `a` | `b` alone or the delimiters lose their quoting.
        fields[f[1]] = inlineToText(f[2]).replace(/^`([^`]*)`$/, "$1");
        continue;
      }
      desc.push(inlineToText(t));
    }
    return { name: s.name, fields, description: desc.join(" ").trim(), line: s.line };
  });

  entryCache.set(file, { mtime, entries });
  return entries;
}

export function renderEntry(page: ApiDocPage, e: ApiDocEntry, withLocation = true): string {
  const head = withLocation ? `${pageId(page)}:${e.line}  ${e.name}` : e.name;
  const out = [head];
  for (const [k, v] of Object.entries(e.fields)) out.push(`  ${k}: ${v}`);
  if (e.description) out.push(`  ${e.description}`);
  return out.join("\n");
}

export function pageId(page: ApiDocPage): string {
  return page.section ? `${page.section}/${page.slug}` : page.slug;
}
