param([switch]$KeepService)

# Stop the headless paper runner (if any) and the managed YUANSHI service.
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
if (-not $node) { throw '找不到 Node.js。请设置 YUANSHI_NODE 指向 node.exe。' }
$argsList = @((Join-Path $PSScriptRoot 'yuanshi-control.mjs'), 'stop')
if ($KeepService) { $argsList += '--keep-service' }
& $node @argsList
exit $LASTEXITCODE
