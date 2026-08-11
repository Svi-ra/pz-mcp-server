// Lints one mod folder through the server, for checking linter behaviour by hand.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = process.argv[2];
if (!target) {
  console.error("usage: node test/lint.mjs <mod folder or absolute path>");
  process.exit(2);
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist", "index.js")],
  env: { ...process.env },
});
const client = new Client({ name: "lint", version: "1.0.0" });
await client.connect(transport);

for (const name of ["pz_validate_mod", "pz_lint_lua"]) {
  const res = await client.callTool({ name, arguments: { mod_path: target } });
  console.log(res.content.map((c) => c.text).join("\n"), "\n");
}

await client.close();
process.exit(0);
