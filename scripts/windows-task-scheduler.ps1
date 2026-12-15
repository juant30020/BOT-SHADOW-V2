param(
    [ValidateSet("install", "uninstall", "status", "run")]
    [string]$Action = "status",
    [switch]$AtStartup
)

$ErrorActionPreference = "Stop"
$TaskName = "BOT-SHADOW-AutoStart"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$NodeExe = (Get-Command node -ErrorAction Stop).Source
$SupervisorScript = Join-Path $Root "scripts\shadow-supervisor.js"

if ($Action -eq "status") {
    $Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $Task) {
        Write-Host "[INFO] La tarea programada '$TaskName' no está instalada."
        exit 0
    }
    $Info = Get-ScheduledTaskInfo -TaskName $TaskName
    Write-Host "[OK] Tarea '$TaskName' instalada."
    Write-Host "Estado: $($Task.State)"
    Write-Host "Última ejecución: $($Info.LastRunTime)"
    Write-Host "Último resultado: $($Info.LastTaskResult)"
    exit 0
}

if ($Action -eq "uninstall") {
    $Existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $Existing) {
        Write-Host "[INFO] La tarea '$TaskName' no existía."
        exit 0
    }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "[OK] Inicio automático '$TaskName' eliminado."
    exit 0
}

if ($Action -eq "run") {
    Start-ScheduledTask -TaskName $TaskName
    Write-Host "[OK] Tarea '$TaskName' iniciada."
    exit 0
}

$TaskAction = New-ScheduledTaskAction -Execute $NodeExe -Argument "`"$SupervisorScript`" start-bg" -WorkingDirectory $Root.Path
$Trigger = if ($AtStartup) {
    New-ScheduledTaskTrigger -AtStartup
} else {
    New-ScheduledTaskTrigger -AtLogOn
}
$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $TaskAction `
    -Trigger $Trigger `
    -Settings $Settings `
    -Description "Inicio automático 24/7 de BOT-SHADOW Control Center" `
    -Force | Out-Null

Write-Host "[OK] Tarea '$TaskName' configurada en: $($Root.Path)"
Write-Host "[INFO] Si cambias de letra de unidad USB, vuelve a ejecutar esta opción para actualizar la ruta."
