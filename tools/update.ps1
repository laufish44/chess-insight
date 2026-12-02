# Chess Insight updater.
# Fetches the latest release from GitHub into the extension folder. The extension notices the
# newer manifest on disk and reloads itself (within a few hours, or immediately via
# "Jetzt prüfen" in the dashboard settings).
#
#   powershell -ExecutionPolicy Bypass -File tools\update.ps1            # update this folder
#   powershell -ExecutionPolicy Bypass -File tools\update.ps1 -Dir C:\x  # update another folder
param(
  [string]$Dir = (Split-Path $PSScriptRoot -Parent),
  [string]$Repo = 'laufish44/chess-insight'
)
$ErrorActionPreference = 'Stop'

$manifestPath = Join-Path $Dir 'manifest.json'
if (-not (Test-Path $manifestPath)) { throw "Kein manifest.json in $Dir" }
$manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json
if ($manifest.name -ne 'Chess Insight') { throw "$Dir ist kein Chess-Insight-Ordner" }
$current = [version]$manifest.version

# Git checkout: just pull
if (Test-Path (Join-Path $Dir '.git')) {
  git -C $Dir pull --ff-only
  exit $LASTEXITCODE
}

# Release ZIP: gh (works for private repos) or the public GitHub API
$useGh = [bool](Get-Command gh -ErrorAction SilentlyContinue)
if ($useGh) {
  $tag = gh release view -R $Repo --json tagName -q .tagName
} else {
  $rel = Invoke-RestMethod "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ 'User-Agent' = 'chess-insight-updater' }
  $tag = $rel.tag_name
}
$latest = [version]($tag.TrimStart('v'))
if ($latest -le $current) { Write-Output "Chess Insight ist aktuell ($current)."; exit 0 }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("chess-insight-update-" + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null
try {
  # the folder package is "chess-insight-vX.Y.Z.zip"; "webstore-*.zip" is for the add-on stores
  if ($useGh) {
    gh release download $tag -R $Repo -p 'chess-insight-v*.zip' -D $tmp
    $zip = Get-ChildItem $tmp -Filter 'chess-insight-v*.zip' | Select-Object -First 1
  } else {
    $asset = $rel.assets | Where-Object { $_.name -like 'chess-insight-v*.zip' } | Select-Object -First 1
    $zip = Join-Path $tmp $asset.name
    Invoke-WebRequest $asset.browser_download_url -OutFile $zip -Headers @{ 'User-Agent' = 'chess-insight-updater' }
    $zip = Get-Item $zip
  }
  $extract = Join-Path $tmp 'x'
  Expand-Archive $zip.FullName -DestinationPath $extract
  $src = Join-Path $extract 'chess-insight'
  $newManifest = Get-Content (Join-Path $src 'manifest.json') -Raw | ConvertFrom-Json
  if ($newManifest.name -ne 'Chess Insight') { throw 'Unerwarteter Inhalt im Release-ZIP' }
  # mirror the release into the extension folder (your games/analyses live in the browser, not here;
  # Chrome, Edge and Opera GX can all load this same folder)
  robocopy $src $Dir /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy fehlgeschlagen ($LASTEXITCODE)" }
  Write-Output "Chess Insight aktualisiert: $current -> $latest"
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
exit 0
