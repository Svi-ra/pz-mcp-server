# `<repo>/.claude/workshop.json`

Paths are relative to the repo root (the folder that contains `.claude/`). `~/` means the user's home folder.

```json
{
  "appId": 108600,
  "publishedFileId": "1234567890",
  "workshopDir": "~/Zomboid/Workshop/MyMod",
  "title": "My Mod [B42.21+]",
  "descriptionFile": "Mod page/publication-template/DESCRIPTION.bbcode.txt",
  "previewFile": "Mod page/publication-template/variants/preview_logo55.gif",
  "modInfo": "mod/42/mod.info",
  "changelog": "CHANGELOG.md",
  "testCommand": "gradlew.bat test",
  "buildCommand": "gradlew.bat :pz-adapter:deployMod",
  "gallery": ["Mod page/publication-template/media/*.gif"],
  "tagPrefix": "workshop/v"
}
```

| Key | Meaning |
|---|---|
| `appId` | Steam app. 108600 is Project Zomboid, and turns on the PZ folder checks (`mods/<id>/common`, `mods/<id>/42/mod.info`). |
| `publishedFileId` | Workshop item ID, as a string. `"0"` creates a new item on the next upload. |
| `workshopDir` | Upload folder. Its `Contents/` subfolder is what gets uploaded (for PZ: `Contents/mods/<ModId>/...`). `workshop.txt` sits next to it. |
| `title` | Page title. Put the game build in brackets, e.g. `[B42.21+]`. |
| `descriptionFile` | BBCode page text, at most 8000 characters. |
| `previewFile` | Main preview (GIF, PNG or JPG, under 1 MB). Uploaded only with `-WithPreview`, or on a new item. |
| `modInfo` | Source `mod.info`. Its `modversion` drives version tags, and it must match the deployed copy. |
| `changelog` | Keep-a-Changelog file with `## [x.y.z]` headings. |
| `testCommand`, `buildCommand` | Run from the repo root through `cmd /c`. The build must refresh `<workshopDir>/Contents`. |
| `gallery` | Globs for extra images to add to the media strip through the browser (`gallery.md`). |
| `tagPrefix` | Git tag prefix for uploaded versions. |
