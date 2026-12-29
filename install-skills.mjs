// Copies the bundled skills into Claude Code's user skills folder: node install-skills.mjs [--force] [name...]
// A skill that exists there and differs is left alone unless --force is given; then the old one is kept as a backup.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const from = path.join(path.dirname(fileURLToPath(import.meta.url)), "skills");
const base = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
const to = path.join(base, "skills");
const args = process.argv.slice(2);
const force = args.includes("--force");
const names = args.filter((a) => !a.startsWith("--"));

const files = (d, b = d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(d, e.name), b) : [path.relative(b, path.join(d, e.name))]
  );
const same = (a, b) =>
  files(a).every((f) => fs.existsSync(path.join(b, f)) && fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f))));

fs.mkdirSync(to, { recursive: true });
for (const n of names.length ? names : fs.readdirSync(from)) {
  const src = path.join(from, n);
  const dst = path.join(to, n);
  if (!fs.existsSync(path.join(src, "SKILL.md"))) {
    console.log(`${n}: no such skill`);
  } else if (!fs.existsSync(dst)) {
    fs.cpSync(src, dst, { recursive: true });
    console.log(`${n}: installed`);
  } else if (same(src, dst)) {
    console.log(`${n}: already current`);
  } else if (!force) {
    console.log(`${n}: differs from the installed one, left alone (--force replaces it and keeps a backup)`);
  } else {
    // Outside skills/, or the backup would be loaded as a second skill.
    const bak = path.join(base, "skills-backup", `${n}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    fs.cpSync(dst, bak, { recursive: true });
    // Copied over, not replaced: files only the user has (local.json) stay.
    fs.cpSync(src, dst, { recursive: true });
    console.log(`${n}: replaced, old one in ${bak}`);
  }
}
