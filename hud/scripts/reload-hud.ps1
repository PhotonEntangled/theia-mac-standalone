param(
  [int]$Port = 3000,
  [switch]$SkipTypecheck
)

$ErrorActionPreference = 'Stop'

$WorkspaceRoot = Split-Path -Parent $PSScriptRoot
Set-Location $WorkspaceRoot

if (-not $SkipTypecheck) {
  Write-Output '[hud:reload] Running tsc --noEmit...'
  & node node_modules\typescript\bin\tsc --noEmit
  if ($LASTEXITCODE -ne 0) {
    Write-Error "[hud:reload] tsc --noEmit failed with exit code $LASTEXITCODE. Aborting reload."
    exit $LASTEXITCODE
  }
}

Write-Output "[hud:reload] Stopping existing HUD listener on port $Port (leaving port 3100 untouched)..."
$conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
foreach ($c in $conns) {
  if ($c.OwningProcess -gt 0) {
    Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
  }
}

$portClosed = $false
for ($i = 0; $i -lt 25; $i++) {
  $stillListening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if (-not $stillListening) {
    $portClosed = $true
    break
  }
  Start-Sleep -Milliseconds 200
}
if (-not $portClosed) {
  Write-Error "[hud:reload] Port $Port did not close within 5 seconds."
  exit 1
}

Write-Output '[hud:reload] Building production standalone bundle (build-next.js)...'
& node electron-scripts/build-next.js
if ($LASTEXITCODE -ne 0) {
  Write-Error "[hud:reload] build-next.js failed with exit code $LASTEXITCODE."
  exit $LASTEXITCODE
}

$metaPath = Join-Path $WorkspaceRoot '.next\build-prod\standalone\.build-meta.json'
if (-not (Test-Path $metaPath)) {
  Write-Error "[hud:reload] Missing .build-meta.json at $metaPath after build."
  exit 1
}
$expectedMeta = Get-Content $metaPath -Raw | ConvertFrom-Json
$expectedBuiltAt = [string]$expectedMeta.builtAt

Write-Output "[hud:reload] Launching HUD server on port $Port..."
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $WorkspaceRoot 'start-aletheia-jarvis.ps1') -Port $Port -Mode start -NoWindow
if ($LASTEXITCODE -ne 0) {
  Write-Error "[hud:reload] start-aletheia-jarvis.ps1 exited with $LASTEXITCODE."
  exit $LASTEXITCODE
}

$connectorsUrl = "http://127.0.0.1:$Port/api/aletheia/connectors"
$verified = $false
$livePayload = $null
for ($i = 0; $i -lt 40; $i++) {
  try {
    $resp = Invoke-WebRequest -Uri $connectorsUrl -UseBasicParsing -TimeoutSec 3
    if ($resp.StatusCode -eq 200) {
      $parsed = $resp.Content | ConvertFrom-Json
      if ($parsed.ok -eq $true -and $parsed.buildInfo -and ([string]$parsed.buildInfo.builtAt -eq $expectedBuiltAt)) {
        $livePayload = $parsed
        $verified = $true
        break
      }
    }
  } catch {}
  Start-Sleep -Milliseconds 500
}

if (-not $verified) {
  Write-Error "[hud:reload] Timed out waiting for $connectorsUrl to report builtAt=$expectedBuiltAt."
  exit 1
}

$ids = @($livePayload.connectors | ForEach-Object { $_.id })
if (-not ($ids -contains 'civitai') -or -not ($ids -contains 'runpod')) {
  Write-Error "[hud:reload] Connectors list missing civitai or runpod: $($ids -join ', ')"
  exit 1
}

$summary = ($livePayload.connectors | ForEach-Object { "$($_.id):hasKey=$($_.hasKey)" }) -join ', '
Write-Output "[hud:reload] OK gitHead=$($livePayload.buildInfo.gitHead) builtAt=$($livePayload.buildInfo.builtAt) connectors=[$summary]"
exit 0
