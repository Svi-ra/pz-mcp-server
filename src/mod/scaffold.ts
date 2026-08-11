import fs from "node:fs";
import path from "node:path";

export interface ScaffoldOptions {
  modsDir: string;
  /** Folder name under mods/, e.g. "MyAwesomeMod" */
  folder: string;
  /** Mod id used by the loader; defaults to folder */
  id?: string;
  name: string;
  description?: string;
  author?: string;
  /** "b42" -> mods/<folder>/<versionDir>/..., "b41" -> mods/<folder>/... */
  layout?: "b42" | "b41";
  /** Build-42 version folder: "42" (build-specific) or "common" (all builds) */
  versionDir?: string;
  withScripts?: boolean;
  overwrite?: boolean;
}

export interface ScaffoldResult {
  root: string;
  created: string[];
  skipped: string[];
}

function write(
  file: string,
  content: string,
  res: ScaffoldResult,
  overwrite: boolean
): void {
  if (fs.existsSync(file) && !overwrite) {
    res.skipped.push(file);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
  res.created.push(file);
}

export function scaffoldMod(opts: ScaffoldOptions): ScaffoldResult {
  const layout = opts.layout ?? "b42";
  const id = (opts.id ?? opts.folder).replace(/\s+/g, "");
  const root = path.join(opts.modsDir, opts.folder);
  const base = layout === "b42" ? path.join(root, opts.versionDir ?? "42") : root;
  const res: ScaffoldResult = { root, created: [], skipped: [] };
  const overwrite = opts.overwrite ?? false;

  const modInfo = [
    `name=${opts.name}`,
    `id=${id}`,
    `description=${opts.description ?? opts.name}`,
    `poster=poster.png`,
    `author=${opts.author ?? ""}`,
    `modversion=1.0.0`,
    `pzversion=42.0.0`,
    `# require=OtherModId`,
    "",
  ].join("\n");
  write(path.join(base, "mod.info"), modInfo, res, overwrite);

  const lua = path.join(base, "media", "lua");
  write(
    path.join(lua, "shared", id, `${id}_Shared.lua`),
    `-- ${opts.name}: values and helpers loaded on both client and server.
${id} = ${id} or {}
${id}.VERSION = "1.0.0"

function ${id}.log(message)
    print("[${id}] " .. tostring(message))
end
`,
    res,
    overwrite
  );

  write(
    path.join(lua, "client", id, `${id}_Client.lua`),
    `require "${id}/${id}_Shared"

local function onGameStart()
    ${id}.log("client loaded")
    local player = getPlayer()
    if player then
        ${id}.log("playing as " .. tostring(player:getUsername()))
    end
end

Events.OnGameStart.Add(onGameStart)
`,
    res,
    overwrite
  );

  write(
    path.join(lua, "server", id, `${id}_Server.lua`),
    `require "${id}/${id}_Shared"

local function onInitGlobalModData(isNewGame)
    local data = ModData.getOrCreate("${id}")
    if isNewGame then
        data.created = getTimestamp()
    end
end

Events.OnInitGlobalModData.Add(onInitGlobalModData)
`,
    res,
    overwrite
  );

  if (opts.withScripts !== false) {
    write(
      path.join(base, "media", "scripts", id, "items.txt"),
      `module ${id}
{
    imports
    {
        Base
    }

    item ExampleItem
    {
        DisplayName = Example Item,
        DisplayCategory = Material,
        Type = Normal,
        Weight = 0.1,
        Icon = Wood,
    }
}
`,
      res,
      overwrite
    );
  }

  write(
    path.join(base, "media", "lua", "shared", "Translate", "EN", "ItemName_EN.txt"),
    `ItemName_EN = {
    ItemName_${id}.ExampleItem = "Example Item",
}
`,
    res,
    overwrite
  );

  write(
    path.join(root, "README.md"),
    `# ${opts.name}

Layout (${layout === "b42" ? `Build 42, version folder \`${opts.versionDir ?? "42"}\`` : "Build 41"}):

\`\`\`
${opts.folder}/
${layout === "b42" ? `  ${opts.versionDir ?? "42"}/\n    mod.info\n    media/...` : "  mod.info\n  media/..."}
\`\`\`

- \`media/lua/shared\` loads first, on both client and server.
- \`media/lua/client\` is client-only (UI, input, rendering).
- \`media/lua/server\` is server/host-only (world state, mod data).
- \`media/scripts\` holds item/recipe/vehicle definitions.
- Add a \`poster.png\` (preferably 256x256) next to \`mod.info\`.

Enable it from the in-game Mods menu, or add \`${id}\` to your save's mod list.
`,
    res,
    overwrite
  );

  return res;
}
