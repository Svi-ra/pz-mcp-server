# Gallery images and GIFs (browser)

SteamCMD only sets the main preview. Extra images and animated GIFs in the media strip are managed on the item's web
page. That needs a browser where the user is signed in to steamcommunity.com as the item's owner.

**Use Claude in Chrome** (`mcp__claude-in-chrome__*`). It has a `file_upload` tool, and the built-in browser pane
can't attach local files. Load the skill `anthropic-skills:chrome-browser` first. If Chrome isn't connected, tell the
user, and give them the file list so they can add the files by hand.

## Steps

1. Open `https://steamcommunity.com/sharedfiles/filedetails/?id=<publishedFileId>`. If a Steam sign-in page appears,
   the user signs in. You don't.
2. Owner controls are on the right. Choose "Add/edit images & videos", which opens
   `https://steamcommunity.com/sharedfiles/managepreviews/?id=<id>`.
3. **Look at what is already there first.** Compare it with the config's `gallery` globs, and upload only what's
   missing. Steam doesn't show file names, so match images by how they look and in what order.
4. Attach the files with `file_upload` on the page's image input, then let the upload finish.
5. Reorder images only if the user asked. The media strip shows them in this order.
6. **Never remove an image without the user's yes.** Removing one is irreversible.

## Limits and notes

- Steam doesn't document a size limit for gallery images. If an upload is rejected, shrink it with ffmpeg: smaller
  width, lower fps, fewer palette colours. Try again once, then report.
- Videos are YouTube links only, and need the user's linked YouTube account, so leave them to the user.
- Gallery changes take no changenote and no version bump.
