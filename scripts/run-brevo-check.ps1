# Run the read-only Brevo credit check and record one local history line.
#
# This wrapper never sends email, reads or prints a credential, or changes a
# Brevo setting. It exists so a Task Scheduler entry can run the check from the
# server directory (where the normal .env loading applies) and keep the exit
# code, including 1 = FAILED and 2 = NOT VERIFIED.
#
# Run by hand:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-brevo-check.ps1

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$serverRoot = Join-Path $repoRoot 'server'
$scriptPath = Join-Path $serverRoot 'scripts\check-brevo.mjs'
if (-not (Test-Path -LiteralPath $scriptPath)) {
    throw "Brevo check not found: $scriptPath"
}

$logDir = Join-Path $env:LOCALAPPDATA 'InventoryAI\brevo-check'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logPath = Join-Path $logDir 'history.log'
$timestamp = (Get-Date).ToUniversalTime().ToString('o')

Push-Location $serverRoot
try {
    $output = & node 'scripts/check-brevo.mjs' 2>&1
    $code = $LASTEXITCODE
    if ($null -eq $code) { $code = 2 }

    $entry = @(
        "[$timestamp] exit=$code"
        (($output | Out-String).TrimEnd())
        ''
    ) -join [Environment]::NewLine
    Add-Content -LiteralPath $logPath -Value $entry

    $output | Write-Output
    exit $code
}
catch {
    $message = "check could not start: $($_.Exception.Message)"
    Add-Content -LiteralPath $logPath -Value "[$timestamp] exit=2 $message"
    Write-Error $message
    exit 2
}
finally {
    Pop-Location
}
