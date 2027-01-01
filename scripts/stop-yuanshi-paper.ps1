param([switch]$KeepService)

# Stop the paper runner and its session. By default also stops the managed service.
& (Join-Path $PSScriptRoot 'stop-yuanshi.ps1') @PSBoundParameters
exit $LASTEXITCODE
