// Exercises the tools that need a game install (point PZ_GAME_DIR at one first).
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
const client = new Client({ name: "gamefiles", version: "1.0.0" });
await client.connect(transport);

const calls = [
  ["pz_status", {}],
  ["pz_search_lua", { pattern: "function \\w+:initialise", context_lines: 2 }],
  ["pz_search_lua", { pattern: "getPlayer", path_glob: "**/client/**" }],
  ["pz_read_lua", { file: "media/lua/client/ISUI/ISPanel.lua" }],
  ["pz_read_lua", { file: "../../../etc/passwd" }],
  ["pz_list_events", { show_sites: true }],
  ["pz_search_script", { query: "Axe" }],
  ["pz_search_script", { query: "Screwdriver", type: "item" }],
  ["pz_search_script", { query: "Log", search_body: true, type: "recipe" }],
];

for (const [name, args] of calls) {
  const res = await client.callTool({ name, arguments: args });
  const body = res.content.map((c) => c.text).join("\n");
  console.log(`=== ${name} ${JSON.stringify(args)} ${res.isError ? "[isError]" : ""}`);
  console.log(body.length > 1500 ? body.slice(0, 1500) + "\n...[truncated]" : body);
  console.log();
}

await client.close();
process.exit(0);
