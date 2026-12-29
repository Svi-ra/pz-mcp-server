// Checks of the update, diff, patch, guide and game tools that need no running game.
//   node test/tools.mjs            (PZ_* variables as for the server; automatic updates stay off)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { declarations } from "../dist/game/diff.js";
import { unprotects } from "../dist/play/index.js";
import { MARKER, compareVersions, gameJar, jarHash, pickSource } from "../dist/update/source.js";
import { acquireLock, releaseLock, runningUpdate } from "../dist/update/state.js";
import { sourceVersion } from "../dist/versions.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${e.message.split("\n").slice(0, 6).join("\n      ")}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pz-mcp-"));
const tree = (dir, version, sha) => {
  fs.mkdirSync(path.join(dir, "zombie", "core"), { recursive: true });
  fs.writeFileSync(path.join(dir, "zombie", "core", "Core.java"), `gameVersion = new GameVersion(${version.replaceAll(".", ", ")}, "");`);
  if (sha) fs.writeFileSync(path.join(dir, MARKER), JSON.stringify({ jarSha256: sha, version, madeAt: version }));
  return dir;
};

await check("versions, with and without the patch number", () => {
  assert.equal(sourceVersion(tree(path.join(tmp, "a"), "42.23.0")), "42.23.0");
  assert.equal(sourceVersion(tree(path.join(tmp, "b"), "42.22")), "42.22");
  assert.ok(compareVersions("42.23.0", "42.22") > 0 && compareVersions("42.9", "42.10") < 0);
});

await check("the source follows the installed jar", () => {
  const game = path.join(tmp, "game");
  fs.mkdirSync(game);
  fs.writeFileSync(path.join(game, "projectzomboid.jar"), "one");
  const made = path.join(tmp, "decompiled");
  const old = tree(path.join(tmp, "old"), "42.22");
  assert.equal(pickSource(game, made, old).dir, old);
  const mine = tree(path.join(made, "x"), "42.23.0", jarHash(gameJar(game)));
  assert.deepEqual(pickSource(game, made, old), { dir: mine, current: true, managed: true });
  fs.writeFileSync(path.join(game, "projectzomboid.jar"), "a newer one");
  assert.equal(pickSource(game, made, old).current, false);
});

await check("only one update runs, and a dead one's lock is taken over", () => {
  const dir = path.join(tmp, "cache");
  fs.mkdirSync(dir);
  assert.ok(acquireLock(dir) && !acquireLock(dir));
  assert.equal(runningUpdate(dir), process.pid);
  releaseLock(dir);
  fs.writeFileSync(path.join(dir, "update.lock"), "999999");
  assert.ok(acquireLock(dir));
  releaseLock(dir);
});

await check("declarations ignore parameter names and bodies", () => {
  const a = declarations("public class A {\n   public final int f = 1;\n   public void go(int x, Map<String, Integer> m) {\n      return foo(x);\n      call(x);\n   }\n}");
  const b = declarations("public class A {\n   public int f = 2;\n   public void go(final int var1, Map<String, Integer> var2) {\n      call(1);\n   }\n}");
  assert.deepEqual([...a], [...b]);
  assert.ok([...a].includes("public void go(int, Map<String, Integer>)"), [...a].join(" | "));
  const wrapped = declarations("public class A {\n   private void b(\n      Outer.Inner x,\n      int y\n   ) {");
  assert.ok(wrapped.has("private void b(Inner, int)"), [...wrapped].join(" | "));
});

await check("Lua that drops god mode is recognised", () => {
  for (const bad of ["TB.safe(false)", "TB.safe( )", "getPlayer():setGodMod(false)", "p : setInvincible(false)"]) assert.ok(unprotects(bad), bad);
  for (const good of ["TB.safe(true)", "p:isGodMod()", "p:setGodMod(true)"]) assert.ok(!unprotects(good), good);
});

const client = new Client({ name: "tools", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [path.join(root, "dist", "index.js")], env: { ...process.env, PZ_AUTO_UPDATE: "off" } })
);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content.map((c) => c.text ?? `[${c.type}]`).join("\n"), isError: !!r.isError };
};

await check("pz_guide lists and serves every skill, and nothing else", async () => {
  const names = fs.readdirSync(path.join(root, "skills"));
  const list = await call("pz_guide");
  for (const n of names) {
    assert.ok(list.text.includes(`## ${n}\n`), n);
    assert.match((await call("pz_guide", { topic: n })).text, /^---\r?\nname:/);
  }
  assert.ok((await call("pz_guide", { topic: "pz-java-mod", file: "../../package.json" })).isError);
  assert.match((await call("pz_guide", { topic: "pz-java-mod", file: "references/signing.md" })).text, /Ed25519/);
});
await check("game tools refuse to unprotect the player", async () => {
  const r = await call("pz_game_lua", { code: "TB.safe(false)" });
  assert.ok(r.isError && /Refused/.test(r.text));
});
await check("pz_status tells source and updates", async () => assert.match((await call("pz_status")).text, /Updates:[\s\S]*Guides:/));

for (const [name, args] of JSON.parse(process.env.EXTRA_CALLS ?? "[]")) {
  const t = Date.now();
  const r = await call(name, args);
  console.log(`\n=== ${name} ${JSON.stringify(args)} ${r.isError ? "[isError] " : ""}${Date.now() - t} ms\n${r.text.slice(0, 2500)}`);
}

await client.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
