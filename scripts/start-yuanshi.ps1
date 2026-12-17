param(
  [int]$Port = 8787,
  [switch]$NoAutoTrain,
  [switch]$AutoPromote,
  [string]$Python = $env:YUANSHI_PYTHON,
  [string]$Repo = $env:YUANSHI_REPO,
  [string]$ServiceHome = $env:YUANSHI_SERVICE_HOME
)

# Start the external YUANSHI model service next to D-01.
# The service never receives exchange keys and never sends orders.
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path -Parent $repoRoot
$harness = Split-Path -Parent $workspace

if (-not $Repo) {
  foreach ($candidate in @((Join-Path $workspace 'Project-YUANSHI'), (Join-Path $repoRoot '..\Project-YUANSHI'))) {
    if (Test-Path (Join-Path $candidate 'yuanxi_service\__main__.py')) { $Repo = (Resolve-Path $candidate).Path; break }
  }
}
if (-not $Repo -or -not (Test-Path (Join-Path $Repo 'yuanxi_service\__main__.py'))) {
  throw '找不到 Project-YUANSHI/yuanxi_service。请把两个仓库放在同一目录，或设置 YUANSHI_REPO 指向 Project-YUANSHI 根目录。'
}

if (-not $Python) {
  foreach ($candidate in @(
      (Join-Path $repoRoot '.venv\Scripts\python.exe'),
      (Join-Path $workspace '.venv\Scripts\python.exe'),
      (Join-Path $harness '.venv\Scripts\python.exe'),
      (Join-Path $Repo '.venv\Scripts\python.exe')
    )) {
    if (Test-Path $candidate) { $Python = $candidate; break }
  }
}
if (-not $Python) {
  $found = Get-Command python -ErrorAction SilentlyContinue
  if ($found) { $Python = $found.Source }
}
if (-not $Python) {
  throw '找不到 Python。请设置 YUANSHI_PYTHON 指向安装了 numpy 与 torch 的 python.exe。'
}

if (-not $ServiceHome) {
  $root = if ($env:D01_STATE_DIR) { $env:D01_STATE_DIR } else { Join-Path $env:USERPROFILE '.dsh\d01-quant' }
  $ServiceHome = Join-Path $root 'state\yuanxi\service'
}
New-Item -ItemType Directory -Force -Path $ServiceHome | Out-Null

$argsList = @('-m', 'yuanxi_service', 'serve', '--host', '127.0.0.1', '--port', "$Port", '--home', $ServiceHome)
if ($NoAutoTrain) { $argsList += '--no-auto-train' }
if ($AutoPromote) { $argsList += '--auto-promote' }

Write-Host "YUANSHI service: repo=$Repo"
Write-Host "                 python=$Python"
Write-Host "                 home=$ServiceHome"
Write-Host "                 url=http://127.0.0.1:$Port"
if ($env:YUANSHI_SERVICE_TOKEN) { Write-Host '                 token: enabled via YUANSHI_SERVICE_TOKEN' }
Push-Location $Repo
try {
  & $Python @argsList
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
