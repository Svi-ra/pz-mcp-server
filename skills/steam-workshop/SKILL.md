---
name: steam-workshop
description: Upload and maintain a Steam Workshop item (built for Project Zomboid mods, app 108600) with SteamCMD - publish a new version with a changenote, update the page title/description, replace the main preview, add gallery images, change visibility, and check an item's status. Use this whenever the user asks to upload, publish, release, push or update their mod on the Workshop, write or post a changenote, sync the Workshop page or description, change the preview or screenshots, make the item public/hidden, or asks what is live on the Workshop. Also use it when the user says "ship it", "release 0.x", or "put this on Steam" in a repo that has .claude/workshop.json.
---

# Steam Workshop upload and maintenance

You run the whole job yourself: build, check, write the changenote, upload through SteamCMD, verify and record
it. The user does exactly two things you never do for them: **log in to Steam** (password and Steam Guard), and
**approve the decisions listed under Approvals**.

Everything goes through `scripts/workshop.ps1` (in this skill's folder). Run it from the mod repo root:

```
powershell -NoProfile -ExecutionPolicy Bypass -File "<skill>/scripts/workshop.ps1" -Mode <Mode> [options]
```

| Mode | What it does |
|---|---|
| `Check` | Pre-upload checks only. `-Build` runs the repo's test and build commands first. |
| `Changelog` | Prints the CHANGELOG section for the current `modversion`. |
| `Vdf` | Checks, then writes and prints the `workshop_build_item` VDF. Uploads nothing. Use it for a dry run. |
| `Upload` | Tests and build (skipped by `-SkipBuild` or `-MetadataOnly`), then checks, VDF and SteamCMD upload. Then mirrors the page into `workshop.txt` and tags `workshop/v<version>`. |
| `Status` | Public Steam Web API details: title, size, last update, subscribers, tags. Shows nothing while the item is private. |

Options: `-ChangenoteFile <txt>` (required for content uploads), `-WithPreview`, `-MetadataOnly` (page text only, no
files), `-NoDescription` (leave page text alone), `-Visibility public|friends|private|unlisted`, `-AllowSameVersion`.
Exit codes: 0 ok, 1 a check failed, 2 SteamCMD failed, 3 the user has to log in.

## Setup state: check it first

1. `<repo>/.claude/workshop.json` holds the per-mod config (schema: `references/config.md`). If it's missing, build it
   from what's in the repo (`mod.info`, `~/Zomboid/Workshop/<Mod>/workshop.txt`, any description or preview files).
   Then show it to the user.
2. `<skill>/local.json` holds `{"steamcmd": "...", "steamUser": "..."}` for this machine. It's never committed. If it's
   missing, or SteamCMD isn't installed, follow `references/setup.md`. That includes asking before you download
   SteamCMD and having the user log in once.

## Approvals

The user's request to upload or update counts as the go-ahead for the routine work: content uploads, changenotes,
title, description, the main preview and adding gallery images. Don't ask again, just report what you did.

Stop and get an explicit yes in chat first, stating exactly what will change, for:
- **Visibility changes**, above all making the item public. A first upload also needs one, and it's always `private`.
- **Tags.** Steam doesn't let you remove a tag once an item has it. SteamCMD can't set tags anyway; they go through the
  in-game uploader (`references/setup.md`).
- **Anything irreversible**: deleting the item, or removing gallery media.
- **Overriding a failed check.** Name the check. The user's yes covers that one check for that one upload.

Never type the Steam password or a Steam Guard code, and never ask the user to paste them into chat. On exit code 3,
ask the user to run `steamcmd +login <user>` themselves in a terminal, then retry.

## Release a new version

1. **Version.** Read `modversion` from the source `mod.info`. If tag `workshop/v<version>` already exists, that
   version has been uploaded before. Bump `modversion` by SemVer, based on the CHANGELOG. If the user named a
   version, use theirs. If the CHANGELOG heading says `unreleased`, change it to today's date. Commit these edits with
   the release.
2. **Build and check:** `-Mode Check -Build`. Fix what fails rather than overriding it. A stale-folder error means the
   build/deploy didn't refresh `<workshopDir>/Contents`, so find out why.
3. **Changenote.** Run `-Mode Changelog`, then write a note for players, not developers, and save it in the scratchpad:
   - First line: `v<version>`, then a short BBCode `[list]` of what players will notice: new content, fixes, changed
     behaviour, new requirements.
   - Leave out decision IDs (D86...), class names, refactors and tests.
   - Lead with breaking changes: a new dependency, a minimum game build, settings that reset.
   - Keep it under about 1500 characters. Steam's limit is 8000, but long notes go unread.
4. **Dry run:** `-Mode Vdf -ChangenoteFile <note>`. Read the VDF. The contentfolder, title and description should be
   what you expect, with no `visibility` line unless you meant to include one.
5. **Upload:** `-Mode Upload -SkipBuild -ChangenoteFile <note>`. Add `-WithPreview` only if the preview changed.
   `-SkipBuild` is fine here because step 2 already built.
6. **Verify.** The SteamCMD output must say `Success`. If the item is visible, `-Mode Status` should show a fresh
   `updated` time and a plausible size.
7. **Record.** Commit the version bump and CHANGELOG, then push the commit and the new tag, following the repo's
   push rules. Report the version, the changenote, the item URL and anything skipped.

## Other maintenance

- **Page text only** (title or description file edited): `-Mode Upload -MetadataOnly`. No changenote, no version bump.
  The description file is BBCode, at most 8000 characters. `[url="..."]` quotes are stripped automatically, and other
  `"` become typographic quotes.
- **Main preview:** rebuild it if the repo has a script for that, and keep it under 1 MB (GIF, PNG or JPG; square is
  fine). Then run `-Mode Upload -MetadataOnly -WithPreview`.
- **Gallery images and GIFs:** SteamCMD can't add them. Use the browser, per `references/gallery.md`.
- **Visibility:** after the user's yes, `-Mode Upload -MetadataOnly -Visibility <v>`. A new item stays hidden until the
  owner accepts the Workshop Legal Agreement on the item page. Point the user to that.
- **New item:** set `publishedFileId` to `"0"` and upload with `-Visibility private` (approval needed). Copy the
  printed PublishFileID into the config.
- **Status questions** ("is it live?", "how many subs?"): `-Mode Status`.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Exit 3, `Cached credentials not found` / `Login Failure` | The login expired. The user runs `steamcmd +login <user>` themselves, then you retry. |
| `ERROR! ... (Access Denied)` | The steamUser doesn't own the item, or the Legal Agreement isn't accepted. Check the item page. |
| `ERROR! ... (File Not Found)` / `(Invalid Param)` | The contentfolder/previewfile path is wrong, or the preview is too large. Read the VDF. |
| `ERROR! Timeout` or `(Busy)` | Steam-side. Retry once after a minute. If it fails again, report it. |
| A metadata-only upload errors | Some SteamCMD builds want a contentfolder. Run it without `-MetadataOnly`, but with `-AllowSameVersion`, and don't change the content. |
| Description shows `\` or `”` oddly | VDF escape handling isn't documented. Avoid backslashes and straight double quotes in the BBCode source. |

Steam limits used by the checks (from the ISteamUGC API docs): title 128 characters, description and changenote 8000
characters, preview under 1 MB.
