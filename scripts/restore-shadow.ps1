param(
    [Parameter(Mandatory=$true)][string]$Archive,
    [switch]$TestOnly
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$ArchivePath = Resolve-Path $Archive
$TestRoot = Join-Path ([System.IO.Path]::GetTempPath()) "SHADOW-restore-$PID"
$TempZip = Join-Path $TestRoot "restore"

New-Item -ItemType Directory -Force -Path $TempZip | Out-Null
Expand-Archive -LiteralPath $ArchivePath -DestinationPath $TempZip -Force

$Manifest = Join-Path $TempZip "manifest.json"
if (-not (Test-Path $Manifest)) {
    throw "El archivo no contiene un manifest válido."
}
$Data = Get-Content -Raw -LiteralPath $Manifest | ConvertFrom-Json
if ($TestOnly) {
    Write-Host "[OK] Restauración de prueba validada en: $TempZip"
    Write-Host "Elementos: $($Data.items -join ', ')"
    exit 0
}

$Lock = Join-Path $Root ".shadow-instance.lock"
if (Test-Path $Lock) {
    $Alive = $false
    try {
        $LockData = Get-Content -Raw -LiteralPath $Lock | ConvertFrom-Json
        $Alive = [bool](Get-Process -Id ([int]$LockData.pid) -ErrorAction SilentlyContinue)
    } catch {}
    if ($Alive) { throw "SHADOW está ejecutándose. Detén el proceso antes de restaurar." }
    Remove-Item -LiteralPath $Lock -Force
}

$Items = @(".env","baileys_auth_info","config","data","purga","notifications")
foreach ($Item in $Items) {
    $Source = Join-Path $TempZip $Item
    if (Test-Path $Source) {
        $Target = Join-Path $Root $Item
        if (Test-Path $Target) {
            $Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
            $Existing = "$Target.pre-restore-$Stamp"
            Move-Item -LiteralPath $Target -Destination $Existing
        }
        Copy-Item -LiteralPath $Source -Destination $Target -Recurse -Force
    }
}

Write-Host "[OK] Restauración completada. Revisa el estado antes de iniciar SHADOW."
