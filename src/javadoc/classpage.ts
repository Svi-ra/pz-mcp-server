import fs from "node:fs";

export interface MemberDoc {
  /** anchor id, e.g. "setHealth(float)" */
  id: string;
  name: string;
  signature: string;
  description?: string;
  /** "Overrides:", "Parameters:", "Returns:" ... flattened */
  notes?: string;
}

export interface ClassDoc {
  fqn: string;
  simpleName: string;
  packageName: string;
  signature: string;
  inheritance: string[];
  description?: string;
  nested: string[];
  fields: MemberDoc[];
  constructors: MemberDoc[];
  methods: MemberDoc[];
  /** "java.lang.Object: equals, hashCode, ..." */
  inherited: string[];
}

const ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&hellip;": "...",
  "&mdash;": "-",
  "&ndash;": "-",
};

export function htmlToText(html: string): string {
  return html
    .replace(/<wbr\s*\/?>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|dd|dt|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/&[a-z#0-9]+;/gi, (e) => ENTITIES[e.toLowerCase()] ?? " ")
    .replace(/[ \t ]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

function sliceSection(html: string, id: string): string | null {
  const marker = `id="${id}"`;
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const start = html.lastIndexOf("<section", at);
  if (start < 0) return null;
  // Sections here are not nested at this level except the member <section class="detail">
  // ones; find the end by scanning balanced <section>/</section>.
  let depth = 0;
  const re = /<\/?section\b/gi;
  re.lastIndex = start;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[0].startsWith("</")) {
      depth--;
      if (depth === 0) return html.slice(start, m.index);
    } else {
      depth++;
    }
  }
  return html.slice(start);
}

function parseDetailSection(section: string | null): MemberDoc[] {
  if (!section) return [];
  const out: MemberDoc[] = [];
  const re = /<section class="detail" id="([^"]*)">([\s\S]*?)<\/section>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(section))) {
    const id = htmlToText(m[1]);
    const body = m[2];
    const nameM = /<h3[^>]*>([\s\S]*?)<\/h3>/.exec(body);
    const sigM = /<div class="member-signature">([\s\S]*?)<\/div>/.exec(body);
    const descM = /<div class="block">([\s\S]*?)<\/div>/.exec(body);
    const notesM = /<dl class="notes">([\s\S]*?)<\/dl>/.exec(body);
    const doc: MemberDoc = {
      id,
      name: nameM ? htmlToText(nameM[1]) : id.replace(/\(.*$/, ""),
      signature: sigM ? htmlToText(sigM[1]).replace(/\s+/g, " ") : id,
    };
    if (descM) doc.description = htmlToText(descM[1]);
    if (notesM) {
      const notes = htmlToText(notesM[1]).replace(/\n+/g, " ").trim();
      if (notes) doc.notes = notes;
    }
    out.push(doc);
  }
  return out;
}

export function parseClassPage(file: string, fqn: string): ClassDoc {
  const html = fs.readFileSync(file, "utf8");

  const sigM = /<div class="type-signature">([\s\S]*?)<\/div>/.exec(html);
  const inheritance = [...html.matchAll(/<div class="inheritance"[^>]*>([\s\S]*?)(?=<div class="inheritance"|<\/div>)/g)]
    .map((m) => htmlToText(m[1]).split("\n")[0].trim())
    .filter(Boolean);

  const descSection = sliceSection(html, "class-description");
  const descM = descSection ? /<div class="block">([\s\S]*?)<\/div>/.exec(descSection) : null;

  const nested = [
    ...(sliceSection(html, "nested-class-summary") ?? "").matchAll(
      /<a href="[^"]*" class="type-name-link"[^>]*>([^<]+)<\/a>/g
    ),
  ].map((m) => m[1]);

  const inherited = [
    ...html.matchAll(/<div class="inherited-list">([\s\S]*?)<\/div>/g),
  ].map((m) => htmlToText(m[1]).replace(/\n+/g, " ").replace(/\s+/g, " ").trim());

  const simpleName = fqn.split(".").pop()!;
  const packageName = fqn.slice(0, fqn.length - simpleName.length - 1);

  return {
    fqn,
    simpleName,
    packageName,
    signature: sigM ? htmlToText(sigM[1]).replace(/\s+/g, " ") : fqn,
    inheritance: [...new Set(inheritance)],
    description: descM ? htmlToText(descM[1]) : undefined,
    nested: [...new Set(nested)],
    fields: parseDetailSection(sliceSection(html, "field-detail")),
    constructors: parseDetailSection(sliceSection(html, "constructor-detail")),
    methods: parseDetailSection(sliceSection(html, "method-detail")),
    inherited: [...new Set(inherited)],
  };
}

const cache = new Map<string, ClassDoc>();

export function loadClassPage(file: string, fqn: string): ClassDoc {
  const hit = cache.get(file);
  if (hit) return hit;
  const doc = parseClassPage(file, fqn);
  if (cache.size > 60) cache.clear();
  cache.set(file, doc);
  return doc;
}
