<#
  NHL Points Race launcher.
  Starts the server (if it isn't already running) and opens the app in your browser.

  Usage:  .\launch.ps1                 # default port 3000
          .\launch.ps1 -Port 8080      # different port
          .\launch.ps1 -NoBrowser      # don't open a browser tab
  Stop the server with Ctrl+C (or close this window).
#>
param(
  [int]$Port = 3000,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$Host.UI.RawUI.WindowTitle = "NHL Points Race (port $Port)"
$url = "http://localhost:$Port"

function Pause-AndExit([int]$code) {
  if ($Host.Name -eq 'ConsoleHost') { Read-Host 'Press Enter to close' | Out-Null }
  exit $code
}

function Test-Server {
  try {
    Invoke-WebRequest -Uri "$url/api/status" -UseBasicParsing -TimeoutSec 2 | Out-Null
    return $true
  } catch { return $false }
}

# 1. Find Node.js (also works in a window opened before Node was installed).
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  foreach ($p in "$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe") {
    if (Test-Path $p) { $node = $p; break }
  }
}
if (-not $node) {
  Write-Host 'Node.js was not found. Install it with:' -ForegroundColor Red
  Write-Host '  winget install OpenJS.NodeJS.LTS'
  Pause-AndExit 1
}
Write-Host "Using Node $(& $node --version) ($node)" -ForegroundColor DarkGray

# 2. Already running? Just open it.
if (Test-Server) {
  Write-Host "NHL Points Race is already running at $url" -ForegroundColor Green
  if (-not $NoBrowser) { Start-Process $url }
  exit 0
}

# 3. First run: build the historical cache.
if (-not (Get-ChildItem -Path 'data\seasons' -Filter '*.json' -ErrorAction SilentlyContinue)) {
  Write-Host 'No cached data yet - downloading all seasons (one time, a few minutes)...' -ForegroundColor Yellow
  & $node 'scripts\init-data.js'
  if ($LASTEXITCODE -ne 0) { Write-Host 'Some seasons failed to download; continuing with what was cached.' -ForegroundColor Yellow }
}

# 4. Start the server in this window, open the browser once it answers.
$env:PORT = "$Port"
$server = Start-Process -FilePath $node -ArgumentList 'server.js' -NoNewWindow -PassThru
$ready = $false
for ($i = 0; $i -lt 40 -and -not $server.HasExited; $i++) {
  if (Test-Server) { $ready = $true; break }
  Start-Sleep -Milliseconds 250
}
if (-not $ready) {
  Write-Host "The server did not start. Is port $Port in use by another program? Try: .\launch.ps1 -Port 3001" -ForegroundColor Red
  if (-not $server.HasExited) { Stop-Process -Id $server.Id -Force }
  Pause-AndExit 1
}

Write-Host ''
Write-Host "  NHL Points Race is running at $url" -ForegroundColor Green
Write-Host '  Press Ctrl+C or close this window to stop it.' -ForegroundColor DarkGray
Write-Host ''
if (-not $NoBrowser) { Start-Process $url }

try {
  $server.WaitForExit()
} finally {
  if (-not $server.HasExited) { Stop-Process -Id $server.Id -Force }
}
