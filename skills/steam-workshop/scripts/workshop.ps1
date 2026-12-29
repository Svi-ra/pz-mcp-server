<#
.SYNOPSIS
  Steam Workshop helper for the steam-workshop skill: pre-upload checks, VDF generation, SteamCMD upload, status.

.DESCRIPTION
  Modes:
    Check      Run the pre-upload checks (add -Build to run the repo's test and build commands first).
    Changelog  Print the CHANGELOG.md section for the current modversion (raw material for a changenote).
    Vdf        Run the checks, then write the workshop_build_item VDF and print it. Uploads nothing.
    Upload     Build + test (unless -SkipBuild or -MetadataOnly), run the checks, write the VDF and run SteamCMD.
    Status     Ask the public Steam Web API for the item's details (only works once the item is not private).

  Exit codes: 0 ok, 1 check failed, 2 SteamCMD failed, 3 SteamCMD needs the user to log in again.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File workshop.ps1 -Mode Upload -ChangenoteFile note.txt
#>
param(
    [ValidateSet('Check', 'Changelog', 'Vdf', 'Upload', 'Status')][string]$Mode = 'Check',
    [string]$Config = '.claude/workshop.json',
    [string]$ChangenoteFile,
    [ValidateSet('', 'public', 'friends', 'private', 'unlisted')][string]$Visibility = '',
    [switch]$WithPreview,
    [switch]$MetadataOnly,
    [switch]$NoDescription,
    [switch]$AllowSameVersion,
    [switch]$Build,
    [switch]$SkipBuild,
    [string]$OutDir = $env:TEMP
)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
$PREVIEW_MAX = 1048576   # ISteamUGC::SetItemPreview: under 1 MB
$TITLE_MAX = 128         # k_cchPublishedDocumentTitleMax - 1
$TEXT_MAX = 8000         # k_cchPublishedDocumentDescriptionMax / k_cchPublishedDocumentChangeDescriptionMax

$script:errors = New-Object System.Collections.Generic.List[string]
$script:warnings = New-Object System.Collections.Generic.List[string]
function Add-Err([string]$m) { $script:errors.Add($m) }
function Add-Warn([string]$m) { $script:warnings.Add($m) }

function Resolve-From([string]$base, [string]$p) {
    if (-not $p) { return $null }
    if ($p -eq '~') { return $HOME }
    if ($p.StartsWith('~/') -or $p.StartsWith('~\')) { $p = Join-Path $HOME $p.Substring(2) }
    if (-not [IO.Path]::IsPathRooted($p)) { $p = Join-Path $base $p }
    return [IO.Path]::GetFullPath($p)
}

function Read-KeyValueFile([string]$path) {
    $h = @{}
    foreach ($l in [IO.File]::ReadAllLines($path, [Text.Encoding]::UTF8)) {
        if ($l -match '^\s*([^=#]+?)\s*=\s*(.*)$') { if (-not $h.ContainsKey($Matches[1])) { $h[$Matches[1]] = $Matches[2].Trim() } }
    }
    return $h
}

# Steam's VDF strings: keep newlines, avoid raw double quotes (escape handling in steamcmd is not documented).
function ConvertTo-VdfText([string]$s) {
    $s = ($s -replace "`r`n", "`n").TrimEnd()
    $s = [regex]::Replace($s, '\[url="([^"\]]*)"\]', '[url=$1]')
    $sb = New-Object System.Text.StringBuilder
    $open = $true
    foreach ($ch in $s.ToCharArray()) {
        if ($ch -eq '"') {
            if ($open) { [void]$sb.Append([char]0x201C) } else { [void]$sb.Append([char]0x201D) }
            $open = -not $open
        } else { [void]$sb.Append($ch) }
    }
    return $sb.ToString()
}

function Get-ChangelogSection([string]$path, [string]$ver) {
    if (-not $path -or -not (Test-Path $path)) { return $null }
    $out = New-Object System.Collections.Generic.List[string]
    $in = $false
    foreach ($l in [IO.File]::ReadAllLines($path, [Text.Encoding]::UTF8)) {
        if ($l -match '^##\s*\[([^\]]+)\]') {
            if ($in) { break }
            if ($Matches[1] -eq $ver) { $in = $true }
        }
        if ($in) { $out.Add($l) }
    }
    if ($out.Count -eq 0) { return $null }
    return ($out -join "`n")
}

# ---------- config ----------
if (-not (Test-Path $Config)) {
    Write-Host "No config at '$Config'. Create <repo>/.claude/workshop.json (see the skill's references/config.md)."
    exit 1
}
$cfgPath = (Resolve-Path $Config).Path
$cfgDir = Split-Path $cfgPath -Parent
if ((Split-Path $cfgDir -Leaf) -eq '.claude') { $root = Split-Path $cfgDir -Parent } else { $root = $cfgDir }
$cfg = [IO.File]::ReadAllText($cfgPath, [Text.Encoding]::UTF8) | ConvertFrom-Json

$appId = [string]$cfg.appId
if (-not $appId) { $appId = '108600' }
$itemId = [string]$cfg.publishedFileId
if (-not $itemId) { $itemId = '0' }
$workshopDir = Resolve-From $root $cfg.workshopDir
$contentDir = Join-Path $workshopDir 'Contents'
$descFile = Resolve-From $root $cfg.descriptionFile
$previewFile = Resolve-From $root $cfg.previewFile
$modInfoPath = Resolve-From $root $cfg.modInfo
$changelogPath = Resolve-From $root $cfg.changelog
$tagPrefix = $cfg.tagPrefix
if (-not $tagPrefix) { $tagPrefix = 'workshop/v' }
$title = [string]$cfg.title

# ---------- Status ----------
if ($Mode -eq 'Status') {
    if ($itemId -eq '0') { Write-Host 'No publishedFileId in the config yet.'; exit 1 }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $r = Invoke-RestMethod -Method Post -Uri 'https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/' `
        -Body @{ itemcount = 1; 'publishedfileids[0]' = $itemId }
    $d = $r.response.publishedfiledetails[0]
    if ([int]$d.result -ne 1) {
        Write-Host "Steam returned result=$($d.result) for $itemId. Private or friends-only items are not visible to this API; check the SteamCMD output or the item page instead."
        exit 0
    }
    $vis = @{ 0 = 'public'; 1 = 'friends-only'; 2 = 'private'; 3 = 'unlisted' }[[int]$d.visibility]
    [pscustomobject]@{
        id            = $d.publishedfileid
        title         = $d.title
        visibility    = $vis
        file_size_MB  = [math]::Round([double]$d.file_size / 1MB, 2)
        updated       = [DateTimeOffset]::FromUnixTimeSeconds([long]$d.time_updated).LocalDateTime
        created       = [DateTimeOffset]::FromUnixTimeSeconds([long]$d.time_created).LocalDateTime
        subscriptions = $d.subscriptions
        favorited     = $d.favorited
        views         = $d.views
        tags          = (($d.tags | ForEach-Object { $_.tag }) -join ', ')
        url           = "https://steamcommunity.com/sharedfiles/filedetails/?id=$itemId"
    } | Format-List
    exit 0
}

# ---------- version ----------
$modInfo = $null; $version = $null
if ($modInfoPath -and (Test-Path $modInfoPath)) {
    $modInfo = Read-KeyValueFile $modInfoPath
    $version = $modInfo['modversion']
    if (-not $version) { Add-Warn "mod.info ($modInfoPath) has no modversion=; version checks and the git tag are skipped." }
} else { Add-Err "modInfo not found: $modInfoPath" }

if ($Mode -eq 'Changelog') {
    $sec = Get-ChangelogSection $changelogPath $version
    if (-not $sec) { Write-Host "No '## [$version]' section in $changelogPath"; exit 1 }
    Write-Output $sec
    exit 0
}

# ---------- build ----------
$doBuild = ($Mode -eq 'Upload' -and -not $SkipBuild -and -not $MetadataOnly) -or ($Mode -ne 'Upload' -and $Build)
if ($doBuild) {
    Push-Location $root
    try {
        foreach ($c in @($cfg.testCommand, $cfg.buildCommand)) {
            if (-not $c) { continue }
            Write-Host ">> $c"
            cmd /c $c
            if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: $c (exit $LASTEXITCODE)"; exit 1 }
        }
    } finally { Pop-Location }
}

# ---------- checks ----------
if (-not $title) { Add-Err 'title is empty in the config.' }
elseif ($title.Length -gt $TITLE_MAX) { Add-Err "title is $($title.Length) chars (max $TITLE_MAX)." }

$description = $null
if (-not $NoDescription) {
    if ($descFile -and (Test-Path $descFile)) {
        $description = ConvertTo-VdfText ([IO.File]::ReadAllText($descFile, [Text.Encoding]::UTF8))
        if ($description.Length -gt $TEXT_MAX) { Add-Err "description is $($description.Length) chars (max $TEXT_MAX)." }
        if ($description.Contains('\')) { Add-Warn 'description contains backslashes; SteamCMD may treat them as escapes.' }
    } else { Add-Err "descriptionFile not found: $descFile (use -NoDescription to leave the page text alone)." }
}

$changenote = $null
if ($ChangenoteFile) {
    if (Test-Path $ChangenoteFile) {
        $changenote = ConvertTo-VdfText ([IO.File]::ReadAllText((Resolve-Path $ChangenoteFile).Path, [Text.Encoding]::UTF8))
        if ($changenote.Length -gt $TEXT_MAX) { Add-Err "changenote is $($changenote.Length) chars (max $TEXT_MAX)." }
    } else { Add-Err "ChangenoteFile not found: $ChangenoteFile" }
} elseif ($Mode -in @('Upload', 'Vdf') -and -not $MetadataOnly) {
    Add-Err 'Content uploads need -ChangenoteFile (players see it in the Change Notes tab).'
}

if ($WithPreview -or $itemId -eq '0') {
    if (-not $previewFile -or -not (Test-Path $previewFile)) { Add-Err "previewFile not found: $previewFile" }
    else {
        $pv = Get-Item $previewFile
        if ($pv.Length -ge $PREVIEW_MAX) { Add-Err ("preview is {0:N0} bytes; Steam needs it under {1:N0}." -f $pv.Length, $PREVIEW_MAX) }
        if ($pv.Extension -notmatch '^\.(gif|png|jpe?g)$') { Add-Err "preview must be .gif/.png/.jpg, got $($pv.Extension)." }
    }
}

if (-not $MetadataOnly) {
    if (-not (Test-Path $contentDir)) { Add-Err "Content folder missing: $contentDir (run the build/deploy first)." }
    else {
        Get-ChildItem $contentDir -Force | Where-Object { $_.Name -ne 'mods' } | ForEach-Object {
            Add-Warn "Contents has '$($_.Name)' besides mods/; it will be uploaded too."
        }
        # Project Zomboid (Build 42) layout
        if ($appId -eq '108600') {
            $mods = @(Get-ChildItem (Join-Path $contentDir 'mods') -Directory -ErrorAction SilentlyContinue)
            if ($mods.Count -eq 0) { Add-Err 'Contents/mods has no mod folders.' }
            foreach ($m in $mods) {
                if (-not (Test-Path (Join-Path $m.FullName 'common'))) { Add-Err "mods/$($m.Name) has no common/ folder (Build 42 expects one; keep a file in it)." }
                elseif (@(Get-ChildItem (Join-Path $m.FullName 'common') -Force).Count -eq 0) { Add-Warn "mods/$($m.Name)/common is empty; empty folders may not survive the upload." }
                $verDirs = @(Get-ChildItem $m.FullName -Directory | Where-Object { $_.Name -match '^\d+(\.\d+)*$' })
                if ($verDirs.Count -eq 0) { Add-Err "mods/$($m.Name) has no version folder (e.g. 42/)." }
                foreach ($v in $verDirs) {
                    if (-not (Test-Path (Join-Path $v.FullName 'mod.info'))) { Add-Err "mods/$($m.Name)/$($v.Name) has no mod.info." }
                }
            }
            if ($modInfo -and $modInfo['id']) {
                $deployed = Join-Path $contentDir ("mods/{0}/{1}/mod.info" -f $modInfo['id'], (Split-Path (Split-Path $modInfoPath -Parent) -Leaf))
                if (-not (Test-Path $deployed)) { Add-Err "Deployed mod.info not found at $deployed." }
                elseif ([IO.File]::ReadAllText($deployed) -ne [IO.File]::ReadAllText($modInfoPath)) {
                    Add-Err 'Deployed mod.info differs from the source one: the Workshop folder is stale, rebuild/deploy.'
                }
            }
        }
        # junk
        $junk = '(^|[\\/])(\.git[^\\/]*|\.svn|\.DS_Store|Thumbs\.db|desktop\.ini|\.idea|\.vscode|__MACOSX)([\\/]|$)|\.(bak|tmp|temp|orig|rej|log|psd|xcf|kra|blend\d?|java|class|iml|zip|7z|rar|swp)$|~$'
        $files = @(Get-ChildItem $contentDir -Recurse -File -Force)
        foreach ($f in $files) {
            $rel = $f.FullName.Substring($contentDir.Length + 1)
            if ($rel -match $junk) { Add-Err "junk file in upload: $rel" }
        }
        $total = ($files | Measure-Object Length -Sum).Sum
        Write-Host ("Content: {0} files, {1:N2} MB in {2}" -f $files.Count, ($total / 1MB), $contentDir)
        $files | Sort-Object Length -Descending | Select-Object -First 5 | ForEach-Object {
            Write-Host ("  {0,10:N0}  {1}" -f $_.Length, $_.FullName.Substring($contentDir.Length + 1))
        }
    }

    if ($version) {
        $tag = "$tagPrefix$version"
        $existing = git -C $root tag -l $tag 2>$null
        if ($existing -and -not $AllowSameVersion) {
            Add-Err "Version $version was already uploaded (git tag $tag). Bump modversion, or pass -AllowSameVersion for a hotfix re-upload."
        }
        if ($changelogPath -and -not (Get-ChangelogSection $changelogPath $version)) { Add-Warn "CHANGELOG has no '## [$version]' section." }
    }
    $dirty = git -C $root status --porcelain 2>$null
    if ($dirty) { Add-Warn 'Git working tree has uncommitted changes; the upload may not match any commit.' }
}

if ($itemId -eq '0' -and -not $Visibility) { Add-Err 'A new item needs -Visibility (use private for the first upload).' }

foreach ($w in $script:warnings) { Write-Host "WARN  $w" }
foreach ($e in $script:errors) { Write-Host "ERROR $e" }
if ($script:errors.Count -gt 0) { Write-Host "$($script:errors.Count) check(s) failed."; exit 1 }
Write-Host "Checks passed (version $version, item $itemId)."
if ($Mode -eq 'Check') { exit 0 }

# ---------- VDF ----------
$visCode = @{ public = 0; friends = 1; private = 2; unlisted = 3 }
$kv = New-Object System.Collections.Generic.List[string]
function Add-Kv([string]$k, [string]$v) { $kv.Add("`t`"$k`"`t`"$v`"") }
Add-Kv 'appid' $appId
Add-Kv 'publishedfileid' $itemId
if (-not $MetadataOnly) { Add-Kv 'contentfolder' ($contentDir -replace '\\', '/') }
if ($WithPreview -or $itemId -eq '0') { Add-Kv 'previewfile' ($previewFile -replace '\\', '/') }
if ($Visibility) { Add-Kv 'visibility' ([string]$visCode[$Visibility]) }
Add-Kv 'title' (ConvertTo-VdfText $title)
if ($description) { Add-Kv 'description' $description }
if ($changenote) { Add-Kv 'changenote' $changenote }
$vdf = "`"workshopitem`"`n{`n" + ($kv -join "`n") + "`n}`n"
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force $OutDir | Out-Null }
$vdfPath = Join-Path $OutDir "workshop_$itemId.vdf"
[IO.File]::WriteAllText($vdfPath, $vdf, $utf8)
Write-Host "VDF: $vdfPath"
if ($Mode -eq 'Vdf') { Write-Output $vdf; exit 0 }

# ---------- Upload ----------
$localPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'local.json'
if (-not (Test-Path $localPath)) { Write-Host "Missing $localPath with steamcmd path and steamUser (see references/setup.md)."; exit 3 }
$local = [IO.File]::ReadAllText($localPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
$steamcmd = Resolve-From $HOME $local.steamcmd
if (-not $steamcmd -or -not (Test-Path $steamcmd)) { Write-Host "steamcmd not found at '$($local.steamcmd)' (see references/setup.md)."; exit 3 }
if (-not $local.steamUser) { Write-Host "steamUser is empty in $localPath."; exit 3 }

Write-Host ">> steamcmd +login <user> +workshop_build_item $vdfPath"
$out = & $steamcmd '+@ShutdownOnFailedCommand' '1' '+@NoPromptForPassword' '1' '+login' $local.steamUser '+workshop_build_item' $vdfPath '+quit' 2>&1 |
    ForEach-Object { Write-Host $_; "$_" }
$text = ($out -join "`n")

if ($text -match 'Cached credentials not found|Login Failure|Invalid Password|Two-factor|Steam Guard|password:') {
    Write-Host 'LOGIN NEEDED: the cached SteamCMD login is missing or expired. The user must run steamcmd +login <user> in a terminal themselves.'
    exit 3
}
if ($text -match 'ERROR!|Failed to update workshop item|\bFAILED\b' -or $text -notmatch 'Success') {
    Write-Host 'UPLOAD FAILED (see the SteamCMD output above).'
    exit 2
}
if ($text -match 'PublishFileID\s*(\d+)') { $newId = $Matches[1] } else { $newId = $itemId }
if ($itemId -eq '0') { Write-Host "NEW ITEM: publishedFileId=$newId; put it in $cfgPath." }

# Mirror the page into workshop.txt so a fallback in-game upload does not overwrite it with stale text.
$wt = Join-Path $workshopDir 'workshop.txt'
$old = @{}
if (Test-Path $wt) { $old = Read-KeyValueFile $wt }
$visTxt = @{ public = 'public'; friends = 'friendsOnly'; private = 'private'; unlisted = 'unlisted' }
if ($Visibility) { $visLine = $visTxt[$Visibility] } elseif ($old['visibility']) { $visLine = $old['visibility'] } else { $visLine = 'private' }
$wtLines = New-Object System.Collections.Generic.List[string]
$wtLines.Add('version=1'); $wtLines.Add("id=$newId"); $wtLines.Add("title=$title")
$descSrc = $null
if ($descFile -and (Test-Path $descFile)) { $descSrc = [IO.File]::ReadAllText($descFile, [Text.Encoding]::UTF8) -replace "`r`n", "`n" }
if ($descSrc) { foreach ($l in $descSrc.TrimEnd().Split("`n")) { $wtLines.Add("description=$l") } }
$wtLines.Add("tags=$($old['tags'])"); $wtLines.Add("visibility=$visLine")
[IO.File]::WriteAllText($wt, (($wtLines -join "`r`n") + "`r`n"), $utf8)

if (-not $MetadataOnly -and $version) {
    $tag = "$tagPrefix$version"
    if (-not (git -C $root tag -l $tag 2>$null)) {
        git -C $root tag -a $tag -m "Steam Workshop upload $version (item $newId)" | Out-Null
        Write-Host "Tagged $tag (local; push it with the repo's usual push)."
    }
}
Write-Host "UPLOADED: https://steamcommunity.com/sharedfiles/filedetails/?id=$newId"
exit 0
