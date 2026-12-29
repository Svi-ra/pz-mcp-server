// Live check of the game tools: starts the game in the test profile, makes a new world, uses each tool, closes it.
//   node test/game.mjs <new world name> [mod id...]     (3-5 minutes; Steam must be running, the game must not)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [world, ...mods] = process.argv.slice(2);
if (!world) {
  console.error("usage: node test/game.mjs <new world name> [mod id...]");
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const client = new Client({ name: "game", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, "dist", "index.js")], env: { ...process.env, PZ_AUTO_UPDATE: "off" } }));

let failed = 0;
async function call(name, args = {}, expect = /./) {
  const t = Date.now();
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.map((c) => c.text ?? `[${c.mimeType}, ${Math.round((c.data.length * 3) / 4096)} KB]`).join("\n");
  const ok = !r.isError && expect.test(text);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} ${JSON.stringify(args)} ${Date.now() - t} ms\n     ${text.slice(0, 700).replace(/\n/g, "\n     ")}`);
  return { ok, text };
}
async function long(name, args, expect) {
  let r = await call(name, args);
  while (r.ok && /Call pz_game_wait|call pz_game_wait/.test(r.text)) r = await call("pz_game_wait");
  if (!expect.test(r.text)) {
    failed++;
    console.log(`FAIL expected ${expect}`);
  }
  return expect.test(r.text);
}

const status = await call("pz_game_status");
if (!/not running/.test(status.text)) {
  console.log("The game is already running: not touching it.");
  process.exit(1);
}
try {
  if (
    (await long("pz_game_start", { step: "launch", ...(mods.length ? { mods } : {}) }, /mainmenu/)) &&
    (await long("pz_game_start", { step: "newworld", world, options: { Zombies: 6 } }, /god=true dead=false/))
  ) {
    await call("pz_game_status", {}, /ingame/);
    await call("pz_game_lua", { code: "local p = getPlayer()\nreturn TB.pos(), 'it''s \"quoted\"' == nil, p:isGodMod()".replace("'it''s \"quoted\"'", "\"it's\"") }, /true/);
    await call("pz_game_ui", { filter: "ISEquippedItem" });
    await call("pz_game_weather", { weather: "wind=0.6 rain=0.5" });
    await call("pz_game_shot", { name: "mcp-check" }, /image\/jpeg/);
    await call("pz_game_frames", { frames: 3, probe: "return getGameTime():getWorldAgeHours()" }, /running again/);
    await call("pz_game_weather", { weather: "off" });
    await call("pz_game_lua", { code: "TB.safe(true); return getPlayer():isGodMod()" }, /true/);
    await call("pz_game_log", { tag: "TestBridge" });
  }
} finally {
  await long("pz_game_quit", {}, /closed|not running/);
}
await client.close();
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
