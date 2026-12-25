param(
  [int]$Port = 0,
  [switch]$Foreground,
  [switch]$NoAutoTrain,
  [switch]$AutoPromote,
  [string]$Python = '',
  [string]$Repo = '',
  [string]$ServiceHome = ''
)

# Start the external YUANSHI model service in the background.
# Use start-yuanshi-paper.ps1 for the model service plus a paper trading runner.
$ErrorActionPreference = 'Stop'
$node = $env:YUANSHI_NODE
if (-not $node) {
  $found = Get-Command node -ErrorAction SilentlyContinue
  if ($found) { $node = $found.Source }
}
if (-not $node) {
  foreach ($candidate in @(
      (Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'),
      (Join-Path $env:ProgramFiles 'nodejs\node.exe')
    )) {
    if (Test-Path $candidate) { $node = $candidate; break }
  }
}
if (-not $node) { throw '找不到 Node.js（需要 >= 22.5）。请设置 YUANSHI_NODE 指向 node.exe。' }
if ($Port -gt 0) { $env:YUANXI_PORT = "$Port" }
if ($Python) { $env:YUANSHI_PYTHON = $Python }
if ($Repo) { $env:YUANSHI_REPO = $Repo }
if ($ServiceHome) { $env:YUANSHI_SERVICE_HOME = $ServiceHome }

$argsList = @((Join-Path $PSScriptRoot 'yuanshi-control.mjs'), 'start')
if ($Foreground) { $argsList += '--foreground' }
if ($NoAutoTrain) { $argsList += '--no-auto-train' }
if ($AutoPromote) { $argsList += '--auto-promote' }
& $node @argsList
exit $LASTEXITCODE
