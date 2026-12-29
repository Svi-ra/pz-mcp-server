import fs from "node:fs";
import path from "node:path";
import { htmlToText } from "./classpage.js";

export interface HierarchyMap {
  /** fqn -> direct subtypes (from overview-tree.html) */
  children: Record<string, string[]>;
  /** fqn -> direct supertype */
  parent: Record<string, string>;
}

/**
 * Parses `overview-tree.html`. The tree is nested `<ul><li class="circle">` markup:
 * every `<li>` names a type, and a nested `<ul>` holds its direct subtypes.
 */
function parseTree(html: string): HierarchyMap {
  const children: Record<string, string[]> = {};
  const parent: Record<string, string> = {};
  const stack: string[] = [];
  // Walk <ul>, </ul>, and <li class="circle">pkg.<a ...>Name</a> in document order.
  const re =
    /<ul[^>]*>|<\/ul>|<li class="circle">([a-zA-Z0-9_.$]*?)<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g;
  let m: RegExpExecArray | null;
  let pending: string | null = null;
  while ((m = re.exec(html))) {
    const tok = m[0];
    if (tok.startsWith("<ul")) {
      stack.push(pending ?? "");
      pending = null;
    } else if (tok.startsWith("</ul")) {
      stack.pop();
      pending = null;
    } else {
      const pkg = htmlToText(m[1]);
      const name = htmlToText(m[3]);
      const fqn = pkg.endsWith(".") ? pkg + name : name;
      pending = fqn;
      const par = stack[stack.length - 1];
      if (par) {
        (children[par] ??= []).push(fqn);
        parent[fqn] = par;
      }
    }
  }
  for (const k of Object.keys(children)) children[k] = [...new Set(children[k])].sort();
  return { children, parent };
}

export function loadHierarchy(javadocDir: string, cacheDir: string): HierarchyMap {
  const cacheFile = path.join(cacheDir, "hierarchy.json");
  const src = path.join(javadocDir, "overview-tree.html");
  try {
    const cs = fs.statSync(cacheFile);
    const ss = fs.statSync(src);
    if (cs.mtimeMs >= ss.mtimeMs) {
      return JSON.parse(fs.readFileSync(cacheFile, "utf8")) as HierarchyMap;
    }
  } catch {
    /* rebuild */
  }
  const map = parseTree(fs.readFileSync(src, "utf8"));
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(map));
  } catch {
    /* cache is best-effort */
  }
  return map;
}

export function allSubtypes(map: HierarchyMap, fqn: string, maxDepth = 99): string[] {
  const out: string[] = [];
  const walk = (n: string, d: number) => {
    for (const c of map.children[n] ?? []) {
      out.push(c);
      if (d < maxDepth) walk(c, d + 1);
    }
  };
  walk(fqn, 1);
  return out;
}

export function ancestry(map: HierarchyMap, fqn: string): string[] {
  const out: string[] = [];
  let cur = map.parent[fqn];
  while (cur && !out.includes(cur)) {
    out.push(cur);
    cur = map.parent[cur];
  }
  return out;
}

export function classUseFile(javadocDir: string, fqn: string): string {
  const simple = fqn.split(".").pop()!;
  const pkg = fqn.slice(0, fqn.length - simple.length - 1);
  return path.join(javadocDir, pkg.replace(/\./g, path.sep), "class-use", `${simple}.html`);
}

/**
 * Best-effort implementors of an interface, read from its `class-use` page
 * ("Classes in ... that implement ...").
 */
export function implementors(javadocDir: string, fqn: string): string[] {
  const file = classUseFile(javadocDir, fqn);
  if (!fs.existsSync(file)) return [];
  const html = fs.readFileSync(file, "utf8");
  const out = new Set<string>();
  const re =
    /(?:implement|Subclasses|subinterface)[\s\S]{0,4000}?<\/div>\s*<\/div>/gi;
  // Simpler and robust enough: any type-name-link in a caption block mentioning "implement".
  const captionRe = /<div class="caption"><span>([^<]*)<\/span><\/div>([\s\S]*?)(?=<div class="caption">|<\/section>|$)/g;
  let m: RegExpExecArray | null;
  while ((m = captionRe.exec(html))) {
    if (!/implement|subclass|subinterface|extend/i.test(m[1])) continue;
    for (const t of m[2].matchAll(/class="type-name-link" title="[^"]*in ([^"]+)">([^<]+)<\/a>/g)) {
      out.add(`${t[1]}.${t[2]}`);
    }
  }
  void re;
  return [...out].sort();
}
