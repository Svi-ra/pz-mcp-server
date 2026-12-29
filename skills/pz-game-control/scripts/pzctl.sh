#!/usr/bin/env bash
# Project Zomboid game control (global skill pz-game-control, see ../SKILL.md). Runs from any folder in Git Bash.
# Talks to the TestBridge mod (github.com/Svi-ra/PZ-Test-Bridge) through <Zomboid>/testbridge/command.txt; the mod must be enabled.
#
#   pzctl.sh ping                  is the game listening (TestBridge loaded, main menu or in game)?
#   pzctl.sh cmd "<line>" ...      raw bridge commands (ping, lua, luafile, cam, zoom, time), print their log lines
#   pzctl.sh lua '<code>'          run Lua in the game (as the debug console), print the full result
#   pzctl.sh luaf <file.lua>       run a Lua file (multi-line scripts; also reloads a mod's Lua file live)
#   pzctl.sh ui [filter]           list visible UI elements: id, type, text, absolute rect (TB.ui)
#   pzctl.sh click <id|text>       click a UI element through its own handlers (TB.click)
#   pzctl.sh state                 mainmenu / ingame [paused] [escmenu], screen size, mouse
#   pzctl.sh wait-state <s> [t]    wait (default 300 s) until state starts with <s> (mainmenu, ingame); run in background
#   pzctl.sh shot [name]           full frame WITH UI -> prints the PNG path (Zomboid/Screenshots)
#   pzctl.sh win                   game window client rect and screen size (map game pixels -> screen for real input)
#   pzctl.sh launch                start the game through Steam (the user still answers ZombieBuddy's jar prompts)
#   pzctl.sh enter                 main menu -> CONTINUE -> "click to start" -> in game with god mode on, checked
#   pzctl.sh start                 launch (if not running) + enter: from nothing to a protected player, no hands
#   pzctl.sh mods [set <id>...]    main menu mod list: show, or replace it (game closed; the old list is kept once)
#   pzctl.sh mods restore          put the kept list back
#   pzctl.sh newworld <name> [..]  main menu -> NEW save -> in game, protected; "region=Muldraugh StartMonth=10 Zombies=6"
#   pzctl.sh weather [spec|off]    "wind=0.6 rain=0.7 snow=true snowcover=true temp=-5 fog=0 cloud=1" (TB.weather)
#   pzctl.sh season [name] [0..1]  spring / summer / autumn / winter at that point of the season (moves the date)
#   pzctl.sh modcheck <what> [our.jar]  static check of another mod: Workshop id, mod folder or jar (modcheck.py)
#   pzctl.sh protect               god mode on, and check that it is and that the player lives
#   pzctl.sh reload                reload the deployed TestBridge.lua into the running game
#   pzctl.sh log                   TestBridge lines and errors from console.txt
#   pzctl.sh tail [n]              last n lines of console.txt (default 40): errors, crashes
#
#   pzctl.sh arrive                a world is already loading: wait for it, click "click to start", god mode on, checked
#   pzctl.sh quit                  close the game properly (never kill it: PZ Optimizer then asks at the next start)
#   pzctl.sh profile               which profile is in use, its folder, mod list and saves
#
# Tests run in their own profile, a separate cache folder (<you>/ZomboidTest: mods, saves, options, console.txt), started
# with "-debug -cachedir=<folder>", so the user's saves, mod list and Steam launch options are never touched.
# PZPROFILE=main uses the user's own folder (<you>/Zomboid, no -debug); ZOMBOID=<folder> any other one.
set -u
HOMEDIR="$(cygpath -u "${USERPROFILE:?}")"
MAINZ="$HOMEDIR/Zomboid"
case "${PZPROFILE:-test}" in
    test) Z="${ZOMBOID:-$HOMEDIR/ZomboidTest}" ;;
    main) Z="${ZOMBOID:-$MAINZ}" ;;
    *) echo "pzctl.sh: PZPROFILE must be test or main" >&2; exit 1 ;;
esac
LOG="$Z/console.txt"
OUT="$Z/testbridge"
RES="$OUT/result.txt"
GAME="${PZ_GAME:-/c/Program Files (x86)/Steam/steamapps/common/ProjectZomboid}" # the MCP server passes PZ_GAME
GAME="$(cygpath -u "$GAME")"
WORKSHOP="$(cygpath -u "${PZ_WORKSHOP:-$GAME/../../workshop/content/108600}")"

die() { echo "pzctl.sh: $*" >&2; exit 1; }

# quote for a Lua single-quoted string: \ -> \\, ' -> \'
luaq() { local s="$1"; s="${s//\\/\\\\}"; s="${s//\'/\\\'}"; printf "%s" "$s"; }

# send lines, wait until the mod has consumed the file (it polls every 250 ms), print their log lines
cmd() {
    mkdir -p "$OUT"
    local before; before=$(grep -c "" "$LOG" 2>/dev/null || echo 0)
    rm -f "$RES"
    printf "%s\n" "$@" > "$OUT/command.txt"
    for _ in $(seq 1 40); do [ -f "$OUT/command.txt" ] || break; sleep 0.25; done
    if [ -f "$OUT/command.txt" ]; then
        rm -f "$OUT/command.txt" # never leave a stale command to fire later
        die "command file not consumed in 10 s: is the game running with the TestBridge mod enabled? ($0 tail)"
    fi
    for _ in $(seq 1 20); do [ -f "$RES" ] && break; sleep 0.1; done
    tail -n +"$((before + 1))" "$LOG" | grep -E "\[TestBridge\] command:" | cut -c1-600
}

# one line of Lua; prints the full result (result.txt)
lua() {
    cmd "lua $*" > /dev/null || return 1
    for _ in $(seq 1 20); do [ -f "$RES" ] && break; sleep 0.25; done
    [ -f "$RES" ] || die "no result (a command that resets Lua, like CONTINUE, returns none: check with wait-state)"
    cat "$RES"
}

luafile() {
    cmd "luafile $1" > /dev/null || return 1
    for _ in $(seq 1 20); do [ -f "$RES" ] && break; sleep 0.25; done
    cat "$RES"
}

PROTECT="local p=getPlayer(); if not p then return 'no player' end; TB.safe(true); return 'god='..tostring(p:isGodMod())..' dead='..tostring(p:isDead())..' '..TB.pos()"

running() { tasklist.exe 2>/dev/null | grep -qi ProjectZomboid64; }

testprofile() { [ "$Z" != "$MAINZ" ]; }

# the test profile's folder: made once, with the user's display options (resolution, language, UI scale)
profileinit() {
    testprofile || return 0
    mkdir -p "$Z/mods" "$Z/Lua" "$OUT" || die "cannot create $Z"
    [ -f "$Z/options.ini" ] || cp "$MAINZ/options.ini" "$Z/options.ini"
    # without these markers the game empties the mod list once, at its first start in a new folder
    cp -n "$MAINZ"/mods/reset-mods-*.txt "$Z/mods/" 2>/dev/null
    return 0
}

# fresh copies of the local mods on the profile's list (the game only looks in its own cache folder), so a deploy to the
# user's mods folder is what the next launch tests. Only folders under $Z/mods that carry our mark are replaced.
syncmods() {
    testprofile || return 0
    local id d name
    for d in "$Z"/mods/*/; do [ -f "$d.pzctl-copy" ] && rm -rf "$d"; done
    while IFS= read -r id; do
        for d in "$MAINZ"/mods/*/; do
            find "$d" -maxdepth 3 -iname mod.info -print0 | xargs -0 -r grep -hiE '^[[:space:]]*id[[:space:]]*=' | tr -d '\r' \
                | sed -E 's/^[^=]*=[[:space:]]*//; s/[[:space:]]+$//' | grep -qxF -- "$id" || continue
            name="$(basename "$d")"
            [ -e "$Z/mods/$name" ] && continue
            cp -r "$d" "$Z/mods/$name" && touch "$Z/mods/$name/.pzctl-copy" && echo "copied $name"
        done
    done < <(grep -oE 'mod = [^,]+' "$MODLIST" 2>/dev/null | cut -c7-)
}

# The test profile starts the game's exe itself, with its own arguments (Steam must be running; the game folder has
# steam_appid.txt). It cannot go through Steam: arguments added with -applaunch land BEFORE the user's launch options, and
# the game's launcher takes everything before "--" as JVM arguments and refuses a second "--" (seen 2026-12-29: the game
# opened the user's own profile, without -debug).
launchtest() {
    local game="$GAME" mark="$OUT/launched" i
    [ -f "$game/ProjectZomboid64.exe" ] || die "no game in $game (set PZ_GAME)"
    tasklist.exe | grep -qi '^steam.exe' || die "start Steam first"
    profileinit
    [ -f "$MODLIST" ] || die "the test profile has no mod list yet: $0 mods set <id>..."
    syncmods
    touch "$mark"
    powershell.exe -NoProfile -Command "Start-Process -WorkingDirectory '$(cygpath -w "$game")' -FilePath '$(cygpath -w "$game/ProjectZomboid64.exe")' -ArgumentList '-agentlib:zbNative','--','-debug','-cachedir=$(cygpath -w "$Z")','-modfolders','mods,workshop,steam'"
    for i in $(seq 1 45); do
        # PZ Optimizer's "last session did not close cleanly" window holds the start; closing it = its Launch game button
        [ $((i % 8)) -eq 0 ] && powershell.exe -NoProfile -Command 'Get-Process powershell -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like "*Last session did not close cleanly*" } | ForEach-Object { [void]$_.CloseMainWindow() }'
        [ "$LOG" -nt "$mark" ] && { echo "game started in the test profile $Z"; return 0; }
        sleep 1
    done
    die "the game did not open the test profile in 45 s (is it running at all? tasklist)"
}

# closing the game's window is the normal way out (saves the world); returns once the process is gone
quit() {
    running || { echo "not running"; return 0; }
    powershell.exe -NoProfile -Command '$p = Get-Process ProjectZomboid64 | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow() }'
    for _ in $(seq 1 50); do running || { echo "closed"; return 0; }; sleep 1; done
    die "still running after 50 s"
}

# steam://rungameid asks which launch option to use (ShowLaunchOption); -applaunch takes the default one
launch() {
    local exe log n
    running && die "the game is already running"
    if testprofile; then launchtest; return; fi
    exe="$(powershell.exe -NoProfile -Command '(Get-ItemProperty HKCU:\Software\Valve\Steam).SteamExe' | tr -d '\r')"
    [ -n "$exe" ] || die "Steam not found in the registry"
    log="$(dirname "$(cygpath -u "$exe")")/logs/console_log.txt"
    n=$(grep -c "" "$log" 2>/dev/null || echo 0)
    powershell.exe -NoProfile -Command "Start-Process '$exe' -ArgumentList '-applaunch','108600'"
    for _ in $(seq 1 60); do running && { echo "game process started"; return 0; }; sleep 1; done
    echo "pzctl.sh: no game process after 60 s; Steam says:" >&2
    tail -n +"$((n + 1))" "$log" | grep 108600 | cut -c1-200 | tail -5 >&2
    return 1
}

# press and release the left button in the middle of the game window by window messages: needs no focus, moves no cursor
clickwindow() {
    powershell.exe -NoProfile -Command '
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class C { [StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; }
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out R r);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); }
"@
$p = Get-Process ProjectZomboid64 -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { "no game window"; exit 1 }
$h = $p.MainWindowHandle; $r = New-Object C+R; [void][C]::GetClientRect($h, [ref]$r)
$l = [IntPtr](([int]($r.b / 2) -shl 16) -bor [int]($r.r / 2))
[void][C]::PostMessage($h, 0x201, [IntPtr]1, $l); Start-Sleep -Milliseconds 400; [void][C]::PostMessage($h, 0x202, [IntPtr]0, $l)'
}

# after a command that starts loading: wait for the world, click "click to start", god mode on. $1 = console lines before
# it. The protect command waits in the command file for the first frame in game
arrive() {
    local n="$1" i
    for i in $(seq 1 300); do
        tail -n +"$((n + 1))" "$LOG" | grep -q "game loading took" && break
        running || die "the game closed while loading ($0 tail 60)"
        [ "$i" -lt 300 ] || die "world not loaded in 300 s ($0 tail 60)"
        sleep 1
    done
    rm -f "$RES"
    printf "%s\n" "lua $PROTECT" > "$OUT/command.txt"
    for i in $(seq 1 60); do
        [ -f "$RES" ] && break
        [ $((i % 6)) -eq 1 ] && clickwindow
        sleep 0.5
    done
    if [ ! -f "$RES" ]; then rm -f "$OUT/command.txt"; die "still not in game after the clicks (click to start?)"; fi
    sleep 0.3; cat "$RES"
    grep -q "god=true dead=false" "$RES" || die "PLAYER NOT PROTECTED: tell the user, do not go on"
}

# from the main menu into the latest save
enter() {
    local n
    lua "return 'save '..tostring(MainScreen.latestSaveGameMode)..'/'..tostring(MainScreen.latestSaveWorld)" || return 1
    n=$(grep -c "" "$LOG")
    (lua "return TB.click('CONTINUE')") > /dev/null 2>&1
    arrive "$n"
}

newworld() {
    local name="$1" n; shift
    n=$(grep -c "" "$LOG")
    lua "return TB.newworld('$(luaq "$name")', '$(luaq "$*")')" || return 1
    grep -q "ok: creating" "$RES" || die "no world created"
    arrive "$n"
}

MODLIST="$Z/mods/default.txt"
MODKEEP="$OUT/default.txt.kept"

# is there an installed mod with this id (Workshop or local)?
installed() {
    [ -n "${MODINFOS:-}" ] || MODINFOS="$(find "$Z/mods" "$MAINZ/mods" "$WORKSHOP" -maxdepth 5 -iname mod.info -print0 2>/dev/null \
        | xargs -0 grep -hiE '^[[:space:]]*id[[:space:]]*=' | tr -d '\r' | sed -E 's/^[^=]*=[[:space:]]*//; s/[[:space:]]+$//' | sort -u)"
    grep -qxF -- "$1" <<< "$MODINFOS"
}

mods() {
    local id list=()
    case "${1:-show}" in
        show)
            grep -oE 'mod = [^,]+' "$MODLIST" | cut -c7-
            [ -f "$MODKEEP" ] && echo "(a test list; the kept one comes back with: $0 mods restore)"
            return 0
            ;;
        restore)
            running && die "close the game first (it writes the list itself)"
            [ -f "$MODKEEP" ] || die "nothing kept"
            mv -f "$MODKEEP" "$MODLIST"; mods show
            ;;
        set)
            shift; [ $# -gt 0 ] || die "mods set needs mod ids"
            running && die "close the game first (it writes the list itself)"
            for id in ZombieBuddy "$@" TestBridge; do
                [[ " ${list[*]-} " == *" $id "* ]] && continue
                installed "$id" || die "no installed mod with the id '$id'"
                list+=("$id")
            done
            mkdir -p "$OUT"; profileinit
            testprofile || [ -f "$MODKEEP" ] || cp "$MODLIST" "$MODKEEP" || die "cannot keep the old list"
            { printf 'VERSION = 1,\n\nmods\n{\n'; printf '    mod = %s,\n' "${list[@]}"; printf '}\n\nmaps\n{\n}\n'; } > "$MODLIST"
            syncmods
            mods show
            ;;
        *) die "mods [show | set <id>... | restore]" ;;
    esac
}

case "${1:-}" in
    ping)
        cmd ping > /dev/null && cat "$RES"
        ;;
    cmd)
        shift; [ $# -gt 0 ] || die "cmd needs at least one line"
        cmd "$@"
        ;;
    lua)
        shift; lua "$*"
        ;;
    luaf)
        [ -f "${2:-}" ] || die "luaf needs a file"
        mkdir -p "$OUT"; cp "$2" "$OUT/run.lua"
        luafile run.lua
        ;;
    ui)
        if [ -n "${2:-}" ]; then lua "return TB.ui('$(luaq "$2")')"; else lua "return TB.ui()"; fi
        ;;
    click)
        lua "return TB.click('$(luaq "${2:?click needs an id or text}")')"
        ;;
    state)
        lua "return TB.state()"
        ;;
    wait-state)
        want="${2:?wait-state needs mainmenu or ingame}"; limit="${3:-300}"; start=$(date +%s)
        mkdir -p "$OUT"
        while :; do
            rm -f "$RES"
            printf "%s\n" "lua return TB.state()" > "$OUT/command.txt"
            for _ in $(seq 1 8); do [ -f "$RES" ] && break; sleep 0.25; done
            if [ -f "$RES" ] && grep -q "ok: $want" "$RES"; then cat "$RES"; break; fi
            [ $(( $(date +%s) - start )) -lt "$limit" ] || { rm -f "$OUT/command.txt"; die "state '$want' not reached in $limit s"; }
            sleep 2
        done
        rm -f "$OUT/command.txt"
        ;;
    shot)
        name="${2:-tb-$(date +%H%M%S)}"; f="$Z/Screenshots/$name.png"; rm -f "$f"
        lua "return TB.shot('$(luaq "$name")')" > /dev/null
        for _ in $(seq 1 40); do [ -s "$f" ] && break; sleep 0.25; done
        [ -s "$f" ] || die "screenshot not written: $f"
        sleep 0.3; cygpath -w "$f"
        ;;
    win)
        powershell.exe -NoProfile -Command '
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class W { [StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; }
 [StructLayout(LayoutKind.Sequential)] public struct P { public int x, y; }
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out R r);
 [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref P p);
 [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }
"@
[void][W]::SetProcessDPIAware()
$p = Get-Process | Where-Object { $_.MainWindowTitle -like "Project Zomboid*" } | Select-Object -First 1
if (-not $p) { "no Project Zomboid window"; exit 1 }
$r = New-Object W+R; [void][W]::GetClientRect($p.MainWindowHandle, [ref]$r)
$o = New-Object W+P; [void][W]::ClientToScreen($p.MainWindowHandle, [ref]$o)
"window ""$($p.MainWindowTitle)"" pid $($p.Id): client origin $($o.x),$($o.y) size $($r.r)x$($r.b); screen $([W]::GetSystemMetrics(0))x$([W]::GetSystemMetrics(1)) (physical pixels; game pixel (x,y) = screen ($($o.x)+x, $($o.y)+y))"'
        ;;
    launch)
        launch
        ;;
    enter)
        enter
        ;;
    start)
        running || launch || exit 1
        "$0" wait-state mainmenu "${2:-600}" || exit 1
        enter
        ;;
    profile)
        testprofile && echo "test profile: $Z (launched with -debug)" || echo "the user's own profile: $Z"
        mods show 2>/dev/null; ls -d "$Z"/Saves/*/*/ 2>/dev/null
        ;;
    arrive)
        arrive 0
        ;;
    quit)
        quit
        ;;
    mods)
        shift; mods "$@"
        ;;
    newworld)
        shift; [ $# -gt 0 ] || die "newworld needs a save name"
        newworld "$@"
        ;;
    weather)
        shift; lua "return TB.weather('$(luaq "$*")')"
        ;;
    season)
        if [ -n "${2:-}" ]; then lua "return TB.season('$(luaq "$2")', ${3:-0.5})"; else lua "return TB.season()"; fi
        ;;
    modcheck)
        shift; [ $# -gt 0 ] || die "modcheck needs a Workshop id, a mod folder or a jar"
        PZ_WORKSHOP="$(cygpath -m "$WORKSHOP")" python -I "$(cygpath -m "$(dirname "$0")")/modcheck.py" "$@"
        ;;
    protect)
        lua "$PROTECT"
        grep -q "god=true dead=false" "$RES" || die "PLAYER NOT PROTECTED: tell the user, do not go on"
        ;;
    reload)
        f="$Z/mods/TestBridge/42/media/lua/client/TestBridge/TestBridge.lua"
        [ -f "$f" ] || die "not deployed: $f"
        luafile "$(cygpath -w "$f")"
        ;;
    log)
        grep -E "\[TestBridge\]|ERROR|Exception" "$LOG" | cut -c1-300 | tail -30
        ;;
    tail)
        tail -n "${2:-40}" "$LOG" | cut -c1-300
        ;;
    *)
        sed -n '2,/^set -u/{/^#/p}' "$0"; exit 2
        ;;
esac
