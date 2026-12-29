import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const skillsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");

export interface Skill {
  name: string;
  description: string;
  dir: string;
  /** files next to SKILL.md, relative, forward slashes */
  files: string[];
}

function walk(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [path.relative(base, p).replace(/\\/g, "/")];
  });
}

export function listSkills(): Skill[] {
  if (!fs.existsSync(skillsDir)) return [];
  return fs
    .readdirSync(skillsDir)
    .filter((n) => fs.existsSync(path.join(skillsDir, n, "SKILL.md")))
    .map((n) => {
      const dir = path.join(skillsDir, n);
      const head = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
      return {
        name: n,
        description: head.match(/^description:\s*(.*)$/m)?.[1] ?? "",
        dir,
        files: walk(dir).filter((f) => f !== "SKILL.md" && !f.includes("__pycache__")),
      };
    });
}

/** One file of a skill; null when it is not one of the skill's own files. */
export function readSkillFile(skill: Skill, file = "SKILL.md"): string | null {
  const rel = file.replace(/\\/g, "/").replace(/^\.\//, "");
  if (rel !== "SKILL.md" && !skill.files.includes(rel)) return null;
  return fs.readFileSync(path.join(skill.dir, rel), "utf8");
}
