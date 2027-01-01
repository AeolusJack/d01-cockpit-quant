param(
  [string]$Timeframes = '',
  [int]$HorizonBars = 1,
  [string]$Symbols = '',
  [int]$HistoryBars = 0,
  [switch]$NoConfigure,
  [int]$Port = 0,
  [string]$Python = '',
  [string]$Repo = '',
  [string]$ServiceHome = ''
)

# Train ONE YUANSHI-Unified model for all timeframes/horizons (GPU by default).
# A model passing the per-profile gate becomes active for those profiles.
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
if (-not $node) { throw '找不到 Node.js（需要 >= 22.5）。请设置 YUANSHI_NODE。' }
if ($Port -gt 0) { $env:YUANXI_PORT = "$Port" }
if ($Python) { $env:YUANSHI_PYTHON = $Python }
if ($Repo) { $env:YUANSHI_REPO = $Repo }
if ($ServiceHome) { $env:YUANSHI_SERVICE_HOME = $ServiceHome }

$argsList = @((Join-Path $PSScriptRoot 'yuanshi-control.mjs'), 'train-unified', '--horizon', "$HorizonBars")
if ($Timeframes) { $argsList += @('--timeframes', $Timeframes) }
if ($Symbols) { $argsList += @('--symbols', $Symbols) }
if ($HistoryBars -gt 0) { $argsList += @('--bars', "$HistoryBars") }
if ($NoConfigure) { $argsList += '--no-configure' } else { $argsList += '--configure' }
& $node @argsList
exit $LASTEXITCODE
