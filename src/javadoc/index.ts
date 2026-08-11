import fs from "node:fs";
import path from "node:path";

export interface TypeEntry {
  /** package, e.g. "zombie.characters" */
  p: string;
  /** simple (possibly nested, dot-joined) name, e.g. "IsoPlayer" or "Core.GameMode" */
  l: string;
  /** javadoc "kind" code, if present */
  k?: string;
}

export interface MemberEntry {
  p: string;
  /** declaring class simple name */
  c: string;
  /** member label, e.g. "getX()" or "MAX_HEALTH" */
  l: string;
  k?: string;
  /** url override, when javadoc emits one */
  u?: string;
}

export interface Scored<T> {
  item: T;
  score: number;
}

/** Reads a javadoc `*-search-index.js` file (`varName = [...];updateSearchResults();`). */
function readSearchIndex<T>(file: string): T[] {
  const raw = fs.readFileSync(file, "utf8");
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end < 0) throw new Error(`Malformed javadoc index: ${file}`);
  return JSON.parse(raw.slice(start, end + 1)) as T[];
}

function acronym(name: string): string {
  return (name.match(/[A-Z]/g) ?? []).join("");
}

/**
 * Scores `name` against a query. Higher is better; 0 means no match.
 * exact > prefix > camelCase acronym > substring > subsequence.
 */
export function scoreName(name: string, query: string): number {
  if (!query) return 1;
  const n = name.toLowerCase();
  const q = query.toLowerCase();
  if (n === q) return 1000;
  if (n.startsWith(q)) return 800 - name.length;
  if (acronym(name).toLowerCase() === q) return 700;
  if (acronym(name).toLowerCase().startsWith(q)) return 600 - name.length;
  const idx = n.indexOf(q);
  if (idx >= 0) return 500 - idx - name.length / 10;
  // subsequence match (fuzzy)
  let ni = 0;
  for (const ch of q) {
    ni = n.indexOf(ch, ni);
    if (ni < 0) return 0;
    ni++;
  }
  return 200 - name.length / 10;
}

export class JavadocIndex {
  readonly types: TypeEntry[];
  readonly members: MemberEntry[];
  readonly packages: string[];
  private byFqn = new Map<string, TypeEntry>();
  private bySimple = new Map<string, TypeEntry[]>();

  constructor(readonly root: string) {
    this.types = readSearchIndex<TypeEntry>(
      path.join(root, "type-search-index.js")
    ).filter((t) => t.p !== undefined);
    this.members = readSearchIndex<MemberEntry>(
      path.join(root, "member-search-index.js")
    );
    this.packages = readSearchIndex<{ l: string }>(
      path.join(root, "package-search-index.js")
    )
      .map((x) => x.l)
      .filter((l) => l !== "All Packages");

    for (const t of this.types) {
      const fqn = `${t.p}.${t.l}`;
      this.byFqn.set(fqn, t);
      const simple = t.l.split(".").pop()!;
      const list = this.bySimple.get(simple);
      if (list) list.push(t);
      else this.bySimple.set(simple, [t]);
    }
  }

  static fqn(t: TypeEntry): string {
    return `${t.p}.${t.l}`;
  }

  /** Resolves "IsoPlayer", "zombie.characters.IsoPlayer" or "Core.GameMode". */
  resolveType(name: string): TypeEntry | null {
    const direct = this.byFqn.get(name);
    if (direct) return direct;
    const simple = this.bySimple.get(name);
    if (simple && simple.length > 0) return simple[0];
    // "zombie.core.Core.GameMode" style: try progressively splitting.
    const parts = name.split(".");
    for (let i = parts.length - 1; i > 0; i--) {
      const t = this.byFqn.get(`${parts.slice(0, i).join(".")}.${parts.slice(i).join(".")}`);
      if (t) return t;
    }
    return null;
  }

  /** All types sharing a simple name (ambiguity reporting). */
  candidates(name: string): TypeEntry[] {
    const simple = name.split(".").pop()!;
    return this.bySimple.get(simple) ?? [];
  }

  /** Relative html path of a type page. */
  static typeHref(t: TypeEntry): string {
    return `${t.p.replace(/\./g, "/")}/${t.l}.html`;
  }

  typeFile(t: TypeEntry): string {
    return path.join(this.root, JavadocIndex.typeHref(t));
  }

  searchTypes(
    query: string,
    opts: { packagePrefix?: string; limit?: number } = {}
  ): Scored<TypeEntry>[] {
    const limit = opts.limit ?? 25;
    const out: Scored<TypeEntry>[] = [];
    for (const t of this.types) {
      if (opts.packagePrefix && !t.p.startsWith(opts.packagePrefix)) continue;
      const simple = t.l.split(".").pop()!;
      let score = scoreName(simple, query);
      if (score === 0) score = scoreName(t.l, query) * 0.9;
      if (score === 0) continue;
      // Prefer the game's own classes over bundled third-party libraries.
      if (t.p.startsWith("zombie")) score += 40;
      out.push({ item: t, score });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit);
  }

  searchMembers(
    query: string,
    opts: {
      packagePrefix?: string;
      className?: string;
      kind?: "any" | "method" | "field";
      limit?: number;
    } = {}
  ): Scored<MemberEntry>[] {
    const limit = opts.limit ?? 40;
    const cls = opts.className?.split(".").pop()?.toLowerCase();
    const out: Scored<MemberEntry>[] = [];
    for (const m of this.members) {
      if (opts.packagePrefix && !m.p.startsWith(opts.packagePrefix)) continue;
      if (cls && m.c.split(".").pop()!.toLowerCase() !== cls) continue;
      const isMethod = m.l.includes("(");
      if (opts.kind === "method" && !isMethod) continue;
      if (opts.kind === "field" && isMethod) continue;
      const bare = m.l.replace(/\(.*$/, "");
      let score = scoreName(bare, query);
      if (score === 0) continue;
      if (m.p.startsWith("zombie")) score += 40;
      out.push({ item: m, score });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit);
  }

  /** Every member name known to the API, lowercased — used by the Lua linter. */
  private _methodNames: Set<string> | null = null;
  methodNames(): Set<string> {
    if (!this._methodNames) {
      const s = new Set<string>();
      for (const m of this.members) {
        if (m.l.includes("(")) s.add(m.l.slice(0, m.l.indexOf("(")).toLowerCase());
      }
      this._methodNames = s;
    }
    return this._methodNames;
  }

  private _fieldNames: Set<string> | null = null;
  fieldNames(): Set<string> {
    if (!this._fieldNames) {
      const s = new Set<string>();
      for (const m of this.members) {
        if (!m.l.includes("(")) s.add(m.l.toLowerCase());
      }
      this._fieldNames = s;
    }
    return this._fieldNames;
  }

  /** Classes declared directly in a package (not sub-packages). */
  typesInPackage(pkg: string): TypeEntry[] {
    return this.types.filter((t) => t.p === pkg);
  }

  subPackages(pkg: string): string[] {
    const prefix = pkg ? `${pkg}.` : "";
    const out = new Set<string>();
    for (const p of this.packages) {
      if (!p.startsWith(prefix) || p === pkg) continue;
      const rest = p.slice(prefix.length);
      out.add(prefix + rest.split(".")[0]);
    }
    return [...out].sort();
  }
}
