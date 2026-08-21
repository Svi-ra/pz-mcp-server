// Smoke test: spins the server up over stdio and exercises every tool.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist", "index.js")],
  env: { ...process.env },
});
const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(transport);

const tools = await client.listTools();
console.log("TOOLS:", tools.tools.map((t) => t.name).join(", "), "\n");

const calls = [
  ["pz_status", {}],
  ["pz_search_class", { query: "IsoPlayer" }],
  ["pz_search_class", { query: "IGC", limit: 5 }],
  ["pz_get_class", { class_name: "IsoPlayer", filter: "getBodyDamage|setHealth", include: "methods" }],
  ["pz_get_class", { class_name: "IsoPlayer", filter: "^getBodyDamage$", include: "methods", include_inherited: true }],
  ["pz_get_class", { class_name: "zombie.inventory.InventoryItem", include: "summary" }],
  ["pz_search_member", { query: "getModData", limit: 6 }],
  ["pz_list_package", { package_name: "zombie.inventory", limit: 10 }],
  ["pz_get_hierarchy", { class_name: "IsoGameCharacter", depth: 2, limit: 20 }],
  ["pz_get_class", { class_name: "NoSuchClassHere" }],
  ["pz_search_lua", { pattern: "getPlayer" }],
  ["pz_list_events", { query: "Player" }],
  ["pz_search_script", { query: "Axe", type: "item", limit: 1 }],
  ["pz_search_java", { pattern: "IsMoveAble", package_prefix: "zombie.iso", limit: 3 }],
  ["pz_read_java", { class_name: "HaloTextHelper", end_line: 20 }],
  ["pz_find_overloads", { name: "addText", limit: 5 }],
  ["pz_list_api_docs", { section: "scripts", query: "component" }],
  ["pz_get_api_doc", { page: "item", entry: "Capacity" }],
  ["pz_get_api_doc", { page: "tile_properties", max_lines: 20 }],
  ["pz_search_api_docs", { pattern: "WeightReduction", limit: 3 }],
  ["pz_find_script_param", { name: "ItemType" }],
  ["pz_scaffold_mod", { folder: "SmokeTestMod", name: "Smoke Test Mod", author: "tester", mods_dir: process.env.SMOKE_MODS_DIR }],
  ["pz_validate_mod", { mod_path: path.join(process.env.SMOKE_MODS_DIR ?? ".", "SmokeTestMod") }],
  ["pz_lint_lua", { mod_path: path.join(process.env.SMOKE_MODS_DIR ?? ".", "SmokeTestMod") }],
];

for (const [name, args] of calls) {
  const res = await client.callTool({ name, arguments: args });
  const body = res.content.map((c) => c.text).join("\n");
  console.log(`=== ${name} ${JSON.stringify(args).slice(0, 90)} ${res.isError ? "[isError]" : ""}`);
  console.log(body.length > 1200 ? body.slice(0, 1200) + "\n...[truncated]" : body);
  console.log();
}

await client.close();
process.exit(0);
