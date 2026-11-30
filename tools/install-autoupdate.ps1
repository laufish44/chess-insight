# Registers a Windows scheduled task that runs tools\update.ps1 at logon and every day at 12:00.
#   powershell -ExecutionPolicy Bypass -File tools\install-autoupdate.ps1
#   powershell -ExecutionPolicy Bypass -File tools\install-autoupdate.ps1 -Uninstall
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$name = 'Chess Insight Auto-Update'

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output "Aufgabe '$name' entfernt."
  exit 0
}

$dir = Split-Path $PSScriptRoot -Parent
$script = Join-Path $PSScriptRoot 'update.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`" -Dir `"$dir`""
$triggers = @(
  (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME),
  (New-ScheduledTaskTrigger -Daily -At 12:00)
)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Settings $settings -Description 'Holt neue Versionen von Chess Insight von GitHub.' -Force | Out-Null
Write-Output "Aufgabe '$name' eingerichtet (bei Anmeldung + täglich 12:00) für $dir"
& $script -Dir $dir
