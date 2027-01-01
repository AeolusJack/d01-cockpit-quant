param(
  [ValidateSet('yuanshi', 'unified', 'macro', 'mtf', 'ys', 'rules')][string]$Engine = 'yuanshi',
  [string]$Timeframe = 'auto',
  [int]$HorizonBars = 1,
  [double]$ProfitPct = 2,
  [double]$LossPct = 1,
  [double]$Hours = 24,
  [int]$MaxTrades = 40,
  [string]$Symbols = '',
  [int]$HistoryBars = 0,
  [int]$TickSeconds = 0,
  [switch]$ForceTrain,
  [int]$Port = 0,
  [string]$Python = '',
  [string]$Repo = '',
  [string]$ServiceHome = ''
)

# Start the model service and a headless D-01 paper session.
# This wrapper refuses to run when trading.mode=live; it never sends real orders.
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

$argsList = @(
  (Join-Path $PSScriptRoot 'yuanshi-control.mjs'), 'start-paper',
  '--engine', $Engine,
  '--profit', "$ProfitPct", '--loss', "$LossPct", '--hours', "$Hours", '--trades', "$MaxTrades"
)
# Model engines need a timeframe / active model; rules is the classic D-01 path
# and must not pass `--timeframe auto` or trigger any training.
if ($Engine -ne 'rules') {
  $argsList += @('--timeframe', $Timeframe, '--horizon', "$HorizonBars")
}
# Symbols / history bars / force-train only apply to model engines. engine=macro
# trades the deployed macro live model: no force-train (the macro loop trains
# itself via its own 7-day schedule and the training room).
if ($Engine -eq 'yuanshi' -or $Engine -eq 'unified' -or $Engine -eq 'mtf' -or $Engine -eq 'macro') {
  if ($Symbols) { $argsList += @('--symbols', $Symbols) }
  if ($HistoryBars -gt 0) { $argsList += @('--bars', "$HistoryBars") }
  if ($ForceTrain -and $Engine -ne 'macro') { $argsList += '--force-train' }
}
if ($TickSeconds -gt 0) { $argsList += @('--tick-seconds', "$TickSeconds") }
& $node @argsList
exit $LASTEXITCODE
