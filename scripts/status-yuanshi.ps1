param([int]$Port = 0)

# Show service / runner / session / paper state.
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
if ($Port -gt 0) { $env:YUANXI_PORT = "$Port" }
& $node (Join-Path $PSScriptRoot 'yuanshi-control.mjs') status @args
exit $LASTEXITCODE
