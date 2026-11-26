# Register the read-only Brevo credit check as a current-user task.
#
# This script registers a task only. It does not start the task, run the check or
# change any Brevo setting. The task runs only while this user is signed in and
# the laptop is awake and online; a missed start is run when the machine wakes.
#
# Activate only after owner approval:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-brevo-check-scheduler.ps1

$ErrorActionPreference = 'Stop'

$taskName = 'InventoryAI Brevo Credit Check'
$repoRoot = Split-Path -Parent $PSScriptRoot
$wrapper = Join-Path $repoRoot 'scripts\run-brevo-check.ps1'
if (-not (Test-Path -LiteralPath $wrapper)) { throw "wrapper not found: $wrapper" }

$action = New-ScheduledTaskAction `
    -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$wrapper`""

$start = (Get-Date).Date.AddHours(8)
if ($start -le (Get-Date)) { $start = $start.AddDays(1) }
$trigger = New-ScheduledTaskTrigger -Daily -At $start

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 10) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description 'Runs the read-only Brevo credit check daily after the integrity audit; records exit code and log locally.' `
    -Force | Out-Null

$info = Get-ScheduledTaskInfo -TaskName $taskName
[pscustomobject]@{
    TaskName = $taskName
    FirstRun = $start
    NextRunTime = $info.NextRunTime
    State = (Get-ScheduledTask -TaskName $taskName).State
} | Format-List
