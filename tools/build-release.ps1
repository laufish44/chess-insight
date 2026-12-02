# Builds the two release packages from the current git HEAD:
#   chess-insight-vX.Y.Z.zip           folder "chess-insight\" inside - load unpacked in Chrome, Edge,
#                                      Opera / Opera GX; used by tools\update.ps1
#   webstore-chess-insight-vX.Y.Z.zip  manifest.json at the root, without tools\ - for uploading to the
#                                      Chrome Web Store, Microsoft Edge Add-ons or Opera add-ons
# The webstore name sorts after the folder package on purpose: older update.ps1 versions pick the
# first *.zip of a release.
#
#   powershell -ExecutionPolicy Bypass -File tools\build-release.ps1 [-OutDir <folder>]
param([string]$OutDir = (Get-Location).Path)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$version = (Get-Content (Join-Path $repo 'manifest.json') -Raw | ConvertFrom-Json).version
if (git -C $repo status --porcelain) { Write-Warning 'Uncommitted changes are NOT included (packages are built from HEAD).' }

$folderZip = Join-Path $OutDir "chess-insight-v$version.zip"
$storeZip = Join-Path $OutDir "webstore-chess-insight-v$version.zip"
git -C $repo archive --format=zip --prefix=chess-insight/ -o $folderZip HEAD
git -C $repo archive --format=zip -o $storeZip HEAD -- . ':(exclude)tools' ':(exclude).gitignore'
Get-Item $folderZip, $storeZip | ForEach-Object { '{0}  {1:N1} MB' -f $_.Name, ($_.Length / 1MB) }
