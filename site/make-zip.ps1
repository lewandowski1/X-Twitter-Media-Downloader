# Packs the extension three times. Run it again after changing the extension.
#   site\x-twitter-media-downloader.zip           the website's download: the files in a folder named
#                                                 x-twitter-media-downloader, ready for "Load unpacked"
#                                                 after unzipping
#   store\x-twitter-media-downloader.zip          for the Chrome Web Store, which wants manifest.json at the top
#   store\x-twitter-media-downloader-firefox.zip  for Firefox (addons.mozilla.org): the same, with Firefox's
#                                                 settings in manifest.json (see below)
#
#   powershell -ExecutionPolicy Bypass -File site\make-zip.ps1

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

$name = 'x-twitter-media-downloader'
$root = Split-Path $PSScriptRoot -Parent
# Everything in the extension folder except the website's files, the store zips and hidden files.
$files = Get-ChildItem $root -Force | Where-Object { $_.Name -notin 'site', 'store' -and $_.Name -notlike '.*' } |
    ForEach-Object { if ($_.PSIsContainer) { Get-ChildItem $_.FullName -Recurse -File } else { $_ } }

# Firefox needs an ID of its own (it can't change once the add-on is published) and a statement of
# what data the add-on collects (none). Version 140 is the first that knows that statement. It has
# no service workers or offscreen documents: background.js runs in a background page instead.
$gecko = @"
  "browser_specific_settings": {
    "gecko": {
      "id": "$name@nikma.xyz",
      "strict_min_version": "140.0",
      "data_collection_permissions": { "required": ["none"] }
    }
  },
"@
$firefoxFiles = $files | Where-Object { $_.Name -notlike 'offscreen.*' }
$manifest = [IO.File]::ReadAllText((Join-Path $root 'manifest.json'))
$firefoxManifest = ($manifest -replace '("manifest_version": 3,\r?\n)', "`$1$gecko`n") -replace '\r?\n\s*"minimum_chrome_version": "[^"]*",', ''
$firefoxManifest = $firefoxManifest.Replace('"service_worker": "background.js"', '"scripts": ["background.js"]').Replace(', "offscreen"', '')
foreach ($text in '"scripts": ["background.js"]', '"gecko"') {
    if (-not $firefoxManifest.Contains($text)) { throw "Firefox's manifest is missing $text" }
}
if ($firefoxManifest.Contains('offscreen')) { throw "Firefox's manifest still asks for offscreen" }

function Write-Zip($zip, $list, $prefix, $manifestText = $null) {
    New-Item -ItemType Directory -Path (Split-Path $zip) -Force | Out-Null
    if (Test-Path $zip) { Remove-Item $zip }
    # Entries are added one by one so their names use "/", which every unzip tool understands.
    $archive = [IO.Compression.ZipFile]::Open($zip, 'Create')
    try {
        foreach ($file in $list) {
            $entry = $prefix + $file.FullName.Substring($root.Length + 1).Replace('\', '/')
            if ($manifestText -and $entry -eq "${prefix}manifest.json") {
                $writer = New-Object IO.StreamWriter($archive.CreateEntry($entry, 'Optimal').Open(), (New-Object Text.UTF8Encoding($false)))
                $writer.Write($manifestText)
                $writer.Dispose()
            } else {
                [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $entry, 'Optimal') | Out-Null
            }
        }
    } finally {
        $archive.Dispose()
    }
}

Write-Zip (Join-Path $PSScriptRoot "$name.zip") $files "$name/"
Write-Zip (Join-Path $root "store\$name.zip") $files ''
Write-Zip (Join-Path $root "store\$name-firefox.zip") $firefoxFiles '' $firefoxManifest
foreach ($zip in (Join-Path $PSScriptRoot "$name.zip"), (Join-Path $root "store\$name.zip"), (Join-Path $root "store\$name-firefox.zip")) {
    '{0}  {1} KB' -f $zip.Substring($root.Length + 1), [math]::Round((Get-Item $zip).Length / 1KB)
}
