# One-time setup

## 1. SteamCMD (once per machine)

SteamCMD is Valve's official command-line Steam client. Its download URL is
`https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip`, linked from
https://developer.valvesoftware.com/wiki/SteamCMD.

- **Ask the user before downloading.** Tell them the file (`steamcmd.zip`, roughly 1-4 MB), where it comes from (that
  Valve CDN URL) and where it will go (default `C:/steamcmd/`). Download it only after they say yes.
- Unzip the archive into its own empty folder. On first run `steamcmd.exe` updates itself, which takes a minute.
  Starting it with `+quit` alone does that update without logging in.
- If the user already has SteamCMD somewhere, use that copy.

## 2. Login (the user does this, never you)

The user opens a terminal and runs this command themselves:

```
C:/steamcmd/steamcmd.exe +login <steam account name>
```

They type the password and the Steam Guard code there, then `quit`. SteamCMD caches the login. After that, the upload
script logs in with the account name alone. It passes `+@NoPromptForPassword 1`, so it never waits on a prompt.

The account must own the Workshop item. A dedicated uploader account only works if it was added as a contributor. When
the cache expires, the script exits with code 3, and the user runs the same command again.

You may open a terminal tab for them with the command pre-filled. You can't type into it.

## 3. local.json (once per machine, in this skill's folder, never committed)

```json
{ "steamcmd": "C:/steamcmd/steamcmd.exe", "steamUser": "<steam account name>" }
```

Ask the user for the account name. It's their login name, not their profile name. Never put it in a repo file.

## 4. Per-repo config

Write `<repo>/.claude/workshop.json` as described in `config.md`, and commit it with the repo.

## Tags (in-game uploader, rarely needed)

SteamCMD's `workshop_build_item` has no tags field. Tags can't be removed once set, so get the user's yes on the exact
list first. Then:

1. Write the tags into `<workshopDir>/workshop.txt` as `tags=Build 42;Misc`. Use Project Zomboid's own tag names,
   which the in-game uploader offers.
2. The user uploads once from the game: main menu > Workshop > Update existing item.

The upload script keeps that `tags=` line whenever it rewrites `workshop.txt`.
