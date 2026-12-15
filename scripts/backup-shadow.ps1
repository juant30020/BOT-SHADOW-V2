param(
    [string]$Destination = "",
    [switch]$ForceStopped
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$DefaultDestination = Join-Path $env:USERPROFILE "Documents\SHADOW-BACKUPS"
$Base = if ($Destination) { $Destination } else { $DefaultDestination }
$Backup = Join-Path $Base "SHADOW-$Stamp"

$Lock = Join-Path $Root ".shadow-instance.lock"
if ((Test-Path $Lock) -and -not $ForceStopped) {
    try {
        $LockData = Get-Content -Raw -LiteralPath $Lock | ConvertFrom-Json
        $Running = Get-Process -Id ([int]$LockData.pid) -ErrorAction SilentlyContinue
        if ($Running) {
            Write-Host "[BLOQUEADO] SHADOW parece estar ejecutándose (.shadow-instance.lock). Deténlo antes de respaldar."
            exit 2
        }
    } catch {}
    Remove-Item -LiteralPath $Lock -Force
}

New-Item -ItemType Directory -Force -Path $Backup | Out-Null
$Items = @(
    ".env",
    "baileys_auth_info",
    "config",
    "data",
    "purga",
    "notifications"
)

foreach ($Item in $Items) {
    $Source = Join-Path $Root $Item
    if (Test-Path $Source) {
        $Target = Join-Path $Backup $Item
        Copy-Item -LiteralPath $Source -Destination $Target -Recurse -Force
    }
}

$Manifest = @{
    createdAt = (Get-Date).ToUniversalTime().ToString("o")
    root = $Root.Path
    items = @($Items | Where-Object { Test-Path (Join-Path $Root $_) })
}
$Manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $Backup "manifest.json") -Encoding UTF8

$Archive = "$Backup.zip"
Compress-Archive -Path (Join-Path $Backup "*") -DestinationPath $Archive -CompressionLevel Optimal
Write-Host "[OK] Respaldo creado: $Archive"
Write-Host "[INFO] Conserva este archivo fuera de la carpeta del proyecto."
