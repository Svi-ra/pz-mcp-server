import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { gameRunning } from "../update/auto.js";
import type { Config } from "../config.js";
import {
  busy,
  jobOutput,
  modcheck,
  preview,
  profileDir,
  pzctl,
  pzctlLong,
  unprotects,
  waitJob,
  type Profile,
  type Run,
} from "./index.js";

const profileArg = {
  profile: z
    .enum(["test", "main"])
    .default("test")
    .optional()
    .describe("'test' (default): a separate folder, ZomboidTest. 'main' is the user's own game: only when they ask"),
};

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const answer = (r: Run) => ({ ...text(r.out || "(no output)"), ...(r.ok ? {} : { isError: true }) });

/** Below the 60 s after which many MCP clients give up on a call. */
const WAIT_MS = 45_000;

const REFUSED =
  "Refused: this Lua takes the player's god mode away. The player must stay protected before, during and after a test. " +
  "If the test needs a vulnerable player, ask the user, then pass allow_unprotected: true.";

export function registerPlayTools(tool: McpServer["registerTool"], cfg: Config) {
  const long = async (profile: Profile, args: string[]) => {
    const r = await pzctlLong(cfg, profile, args, WAIT_MS);
    return r ? answer(r) : text(`Still running: ${args.join(" ")}\n${jobOutput()}\nCall pz_game_wait.`);
  };

  tool(
    "pz_game_start",
    {
      title: "Start the game for a test",
      description:
        "Start Project Zomboid in a separate test profile and get into a world with god mode on. `mods` (game closed) sets the mod list; `world` creates a new test world (game at the main menu, or it is launched first), otherwise the latest save is loaded. Takes 1-3 minutes: follow with pz_game_wait. Needs the TestBridge and ZombieBuddy mods and Git Bash; read pz_guide 'pz-game-control' first.",
      inputSchema: {
        step: z
          .enum(["launch", "enter", "newworld", "start"])
          .describe("launch: to the main menu | enter: main menu -> latest save | newworld: main menu -> new world | start: launch + enter"),
        mods: z.array(z.string()).optional().describe("Mod ids for the test; ZombieBuddy and TestBridge are added. Only with launch/start"),
        world: z.string().optional().describe("Name of the new world (newworld)"),
        options: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe("newworld: region, mode and sandbox options, e.g. { region: 'Muldraugh', StartMonth: 10, Zombies: 6 }; Zombies 6 = none"),
        ...profileArg,
      },
    },
    async ({ step, mods, world, options, profile }) => {
      const p = profile ?? "test";
      let note = "";
      if (mods?.length) {
        if (step !== "launch" && step !== "start") return answer({ ok: false, out: "The mod list is set before the launch: use step launch or start." });
        if (p === "main") return answer({ ok: false, out: "The user's own mod list is not changed from here." });
        const r = await pzctl(cfg, p, ["mods", "set", ...mods]);
        if (!r.ok) return answer(r);
        note = `Mods:\n${r.out}\n\n`;
      }
      if (step === "newworld") {
        if (!world) return answer({ ok: false, out: "newworld needs `world`, the save's name." });
        return long(p, ["newworld", world, ...Object.entries(options ?? {}).map(([k, v]) => `${k}=${v}`)]);
      }
      // After a launch the menu takes a minute or more; "launch" ends when it answers.
      const res = step === "launch" ? await launchToMenu(p) : await long(p, [step]);
      res.content[0].text = note + res.content[0].text;
      return res;
    }
  );

  const launchToMenu = async (p: Profile) => {
    const r = await pzctlLong(cfg, p, ["launch"], 60_000);
    if (!r) return text(`Still launching.\n${jobOutput()}\nCall pz_game_wait.`);
    if (!r.ok) return answer(r);
    const w = await pzctlLong(cfg, p, ["wait-state", "mainmenu", "900"], 5_000);
    return w ? answer(w) : text(`${r.out}\nWaiting for the main menu: call pz_game_wait. If ZombieBuddy asks to approve a jar, the user answers it.`);
  };

  tool(
    "pz_game_wait",
    {
      title: "Wait for the game",
      description: "Wait up to 45 s for the long command that pz_game_start began, and return its result. Call again while it is still running.",
      inputSchema: {},
    },
    async () => {
      const r = await waitJob(WAIT_MS);
      return r ? answer(r) : text(`Still running.\n${jobOutput()}\nCall pz_game_wait again.`);
    }
  );

  tool(
    "pz_game_status",
    {
      title: "Is the game running?",
      description: "Whether the game listens to TestBridge, its state (main menu, in game, paused), the profile, its mod list and saves.",
      inputSchema: { ...profileArg },
    },
    async ({ profile }) => {
      const p = profile ?? "test";
      const b = busy();
      if (b) return text(b);
      const prof = await pzctl(cfg, p, ["profile"]);
      if (process.platform === "win32" && !(await gameRunning())) return text(`The game is not running.\n\n${prof.out}`);
      const state = await pzctl(cfg, p, ["state"]);
      return text(`${state.ok ? `State: ${state.out}` : `Not answering: ${state.out}`}\n\n${prof.out}`);
    }
  );

  tool(
    "pz_game_lua",
    {
      title: "Run Lua in the game",
      description:
        "Run Lua in the running game like its debug console; multi-line is fine, `return` a value to see it. The TB library drives player, camera, menus and world: TB.pos(), TB.tp(x, y), TB.walk(x, y), TB.rmenu(x, y), TB.option('Disassemble'), TB.sandbox('MyMod.Option=true'), TB.count('sprite', 25)... Also reloads a mod's Lua file live.",
      inputSchema: {
        code: z.string().describe("Lua code, e.g. \"return TB.pos()\""),
        allow_unprotected: z.boolean().default(false).optional().describe("Only after the user agreed that the player may be hurt"),
        ...profileArg,
      },
    },
    async ({ code, allow_unprotected, profile }) => {
      if (unprotects(code) && !allow_unprotected) return answer({ ok: false, out: REFUSED });
      return answer(await runLua(cfg, profile ?? "test", code));
    }
  );

  tool(
    "pz_game_ui",
    {
      title: "Read or click the game UI",
      description:
        "Without `click`: the visible UI elements as `id Type 'text' x,y wxh`, context menu options included. With `click`: click the element with that id or text through its own handlers.",
      inputSchema: {
        filter: z.string().optional().describe("Only elements whose type or text contains this"),
        click: z.string().optional().describe("Element id or text"),
        ...profileArg,
      },
    },
    async ({ filter, click, profile }) =>
      answer(await pzctl(cfg, profile ?? "test", click ? ["click", click] : ["ui", ...(filter ? [filter] : [])]))
  );

  tool(
    "pz_game_shot",
    {
      title: "Screenshot of the game",
      description: "Take a screenshot with the UI and return it as a picture; the full-size PNG stays on disk.",
      inputSchema: {
        name: z.string().regex(/^[\w-]+$/).optional().describe("File name without extension"),
        scale: z.number().min(0.1).max(1).default(0.5).optional().describe("Size of the returned picture"),
        ...profileArg,
      },
    },
    async ({ name, scale, profile }) => {
      const p = profile ?? "test";
      const hidden = await minimised(p);
      if (hidden) return answer(hidden);
      const r = await pzctl(cfg, p, ["shot", ...(name ? [name] : [])]);
      if (!r.ok) return answer(r);
      return { content: [{ type: "text" as const, text: r.out }, picture(r.out, scale ?? 0.5)] };
    }
  );

  tool(
    "pz_game_frames",
    {
      title: "Frame-by-frame analysis",
      description:
        "For anything fast, jerky, flickering or shaking: pause the game, advance it one frame at a time, and take a probe value and/or a screenshot of each frame, then unpause. Compare neighbouring frames.",
      inputSchema: {
        frames: z.number().int().min(1).max(20).default(6).optional(),
        probe: z.string().optional().describe("Lua run after each frame, e.g. \"return TB.pos()\" or a mod's own numbers"),
        shots: z.boolean().default(true).optional().describe("Return a screenshot of each frame"),
        scale: z.number().min(0.1).max(1).default(0.35).optional(),
        ...profileArg,
      },
    },
    async ({ frames, probe, shots, scale, profile }) => {
      const p = profile ?? "test";
      if (probe && unprotects(probe)) return answer({ ok: false, out: REFUSED });
      if (shots !== false) {
        const hidden = await minimised(p);
        if (hidden) return answer(hidden);
      }
      const paused = await runLua(cfg, p, "setGameSpeed(0); return 'paused'");
      if (!paused.ok) return answer(paused);
      const content: ({ type: "text"; text: string } | ReturnType<typeof picture>)[] = [];
      let bad = false;
      try {
        for (let i = 1; i <= (frames ?? 6) && !bad; i++) {
          const step = await runLua(cfg, p, "UIManager.getSpeedControls():ButtonClicked('StepForward')");
          const val = step.ok && probe ? await runLua(cfg, p, probe) : null;
          const shot = step.ok && shots !== false ? await pzctl(cfg, p, ["shot", `frame-${i}`]) : null;
          bad = !step.ok || shot?.ok === false;
          content.push({ type: "text", text: `Frame ${i}: ${[!step.ok && step.out, val?.out, shot?.out].filter(Boolean).join(" | ")}` });
          if (shot?.ok) content.push(picture(shot.out, scale ?? 0.35));
        }
      } finally {
        const on = await runLua(cfg, p, "setGameSpeed(1); return 'running again'");
        content.push({ type: "text", text: on.ok ? "Game running again." : `COULD NOT UNPAUSE: ${on.out}` });
      }
      return { content, ...(bad ? { isError: true } : {}) };
    }
  );

  tool(
    "pz_game_weather",
    {
      title: "Weather and season",
      description:
        "Set or show the game's weather and season. The season moves the game date and stays in the save. `weather: 'off'` releases the weather.",
      inputSchema: {
        weather: z.string().optional().describe("'wind=0.6 rain=0.7 cloud=0.8 fog=0 temp=-5 snow=true snowcover=true' (any subset), or 'off'"),
        season: z.enum(["spring", "summer", "autumn", "winter"]).optional(),
        season_point: z.number().min(0).max(1).default(0.5).optional().describe("How far into the season"),
        ...profileArg,
      },
    },
    async ({ weather, season, season_point, profile }) => {
      const p = profile ?? "test";
      const out: Run[] = [];
      if (season) out.push(await pzctl(cfg, p, ["season", season, String(season_point ?? 0.5)]));
      if (weather || !season) out.push(await pzctl(cfg, p, ["weather", ...(weather ? [weather] : [])]));
      return answer({ ok: out.every((r) => r.ok), out: out.map((r) => r.out).join("\n") });
    }
  );

  tool(
    "pz_game_log",
    {
      title: "Read console.txt",
      description:
        "Errors and exceptions from the game's console.txt, plus every line with a mod's log tag: for crashes, and to check before a release that the mod keeps the console clean. Works with the game closed.",
      inputSchema: {
        tag: z.string().optional().describe("A mod's log tag, e.g. 'FloppyFabrics' (finds [FloppyFabrics])"),
        tail: z.number().int().min(0).max(400).default(0).optional().describe("Also the last n lines"),
        ...profileArg,
      },
    },
    async ({ tag, tail, profile }) => {
      const file = path.join(profileDir(profile ?? "test"), "console.txt");
      if (!fs.existsSync(file)) return answer({ ok: false, out: `No ${file}` });
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      const cut = (l: string) => (l.length > 400 ? `${l.slice(0, 400)}...` : l);
      const errors = lines.map((l, i) => [i + 1, l] as const).filter(([, l]) => /^\s*(?:ERROR|SEVERE)\b|\bException\b|STACK TRACE/.test(l));
      const out = [`${file}, written ${fs.statSync(file).mtime.toISOString()}, ${lines.length} lines`, "", `Errors: ${errors.length}`];
      out.push(...errors.slice(-40).map(([n, l]) => `${n}: ${cut(l)}`));
      if (tag) {
        const mine = lines.filter((l) => l.includes(`[${tag}]`));
        out.push("", `[${tag}] lines: ${mine.length}`, ...mine.slice(0, 80).map(cut));
      }
      if (tail) out.push("", `Last ${tail} lines:`, ...lines.slice(-tail).map(cut));
      return text(out.join("\n"));
    }
  );

  tool(
    "pz_game_quit",
    {
      title: "Close the game",
      description: "Close the game through its window, which saves the world. Close only a game that you started, or when the user asks.",
      inputSchema: { ...profileArg },
    },
    async ({ profile }) => {
      const r = await pzctlLong(cfg, profile ?? "test", ["quit"], 55_000);
      return r ? answer(r) : text("Still closing: call pz_game_wait.");
    }
  );

  tool(
    "pz_modcheck",
    {
      title: "Check another mod for conflicts",
      description:
        "Static check of a mod without running it: mod.info, replaced game files, every ZombieBuddy patch, methods patched by both it and our jar, risky calls (network, programs, files), whether its jar was approved. A quick scan, not a security review. Needs Python.",
      inputSchema: {
        mod: z.string().describe("Workshop id (installed), mod folder or jar"),
        our_jar: z.string().optional().describe("Our mod's jar, to find methods both patch"),
      },
    },
    async ({ mod, our_jar }) => {
      const local = path.join(cfg.modsDir, mod);
      const what = !/^\d+$/.test(mod) && !path.isAbsolute(mod) && fs.existsSync(local) ? local : mod;
      return answer(modcheck(cfg, [what, ...(our_jar ? [our_jar] : [])]));
    }
  );

  /** A minimised game keeps simulating but draws nothing: a screenshot would repeat an old frame. */
  async function minimised(p: Profile): Promise<Run | null> {
    const w = await pzctl(cfg, p, ["win"]);
    if (!w.ok) return w;
    return /origin -32000|size 0x0/.test(w.out)
      ? { ok: false, out: "The game window is minimised, so it draws nothing and a screenshot would show an old frame. Ask the user to restore it." }
      : null;
  }
}

function picture(png: string, scale: number) {
  return { type: "image" as const, ...preview(png.trim().split("\n").pop()!, scale) };
}

/** Lua of any length: through a file, so that newlines and quotes survive. */
async function runLua(cfg: Config, profile: Profile, code: string): Promise<Run> {
  const file = path.join(cfg.cacheDir, `run-${process.pid}.lua`);
  fs.mkdirSync(cfg.cacheDir, { recursive: true });
  fs.writeFileSync(file, code);
  try {
    const r = await pzctl(cfg, profile, ["luaf", file.replace(/\\/g, "/")]);
    return /^\s*error:/m.test(r.out) ? { ok: false, out: r.out } : r;
  } finally {
    fs.rmSync(file, { force: true });
  }
}
