// Ad-hoc CLI for pz-mcp-server: node pz.mjs <tool> '<json-args>'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = "D:/pz-mcp-server";
const env = {
  ...process.env,
  PZ_JAVADOC_DIR: "D:/pz-javadocs-pages",
  PZ_SOURCE_DIR: "D:/ZomboidDecompiler/ZomboidDecompiler/bin/output/source",
  PZ_API_DOCS_DIR: "D:/PZ-API-Docs",
  PZ_GAME_DIR: "D:/Program Files/Steam/steamapps/common/ProjectZomboid",
  PZ_MODS_DIR: "C:/Users/user/Zomboid/mods",
};

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [`${ROOT}/dist/index.js`],
  env,
});
const client = new Client({ name: "cli", version: "1.0.0" });
await client.connect(transport);

const [, , tool, argsJson] = process.argv;
if (!tool || tool === "--list") {
  const tools = await client.listTools();
  for (const t of tools.tools) console.log(`${t.name}: ${t.description?.split("\n")[0] ?? ""}`);
} else {
  const raw = argsJson?.startsWith("b64:")
    ? Buffer.from(argsJson.slice(4), "base64").toString("utf8")
    : argsJson;
  const res = await client.callTool({
    name: tool,
    arguments: raw ? JSON.parse(raw) : {},
  });
  console.log(res.content.map((c) => c.text).join("\n"));
  if (res.isError) process.exitCode = 1;
}
await client.close();
process.exit(process.exitCode ?? 0);
