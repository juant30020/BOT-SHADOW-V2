# Restaura un ZIP creado por versiones anteriores. Solo toma datos: el codigo que traiga se ignora,
# porque devolveria SHADOW a una version vieja. Los respaldos nuevos usan `shadow-cli restore`.
param([Parameter(Mandatory=$true)][string]$Archive)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ArchivePath = (Resolve-Path -LiteralPath $Archive).Path
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) ("shadow-restore-" + [guid]::NewGuid().ToString("N"))
$Items = @(".env", "baileys_auth_info", "data", "purga\data", "config\integration.json", "config\owners.json", "config\soundStickers.json", "config\settings.json", "config\update.json")

try {
    Expand-Archive -LiteralPath $ArchivePath -DestinationPath $Temp
    if (-not (Test-Path -LiteralPath (Join-Path $Temp "manifest.json"))) { throw "El archivo no es un respaldo de SHADOW." }

    & node (Join-Path $PSScriptRoot "shadow-cli.js") backup
    if ($LASTEXITCODE -ne 0) { throw "No se pudo guardar la copia previa. No se cambio nada." }

    $Count = 0
    foreach ($Item in $Items) {
        $Source = Join-Path $Temp $Item
        if (-not (Test-Path -LiteralPath $Source)) { continue }
        $Target = Join-Path $Root $Item
        if (Test-Path -LiteralPath $Source -PathType Container) {
            # La sesion se reemplaza entera: mezclar claves de dos momentos la invalida.
            if ($Item -eq "baileys_auth_info" -and (Test-Path -LiteralPath $Target)) { Remove-Item -LiteralPath $Target -Recurse -Force }
            New-Item -ItemType Directory -Force -Path $Target | Out-Null
            Get-ChildItem -LiteralPath $Source -Force | Copy-Item -Destination $Target -Recurse -Force
        } else {
            New-Item -ItemType Directory -Force -Path (Split-Path $Target) | Out-Null
            Copy-Item -LiteralPath $Source -Destination $Target -Force
        }
        $Count++
    }
    Write-Host "[OK] $Count elementos restaurados. Los datos anteriores estan en el respaldo recien creado."
} finally {
    if (Test-Path -LiteralPath $Temp) { Remove-Item -LiteralPath $Temp -Recurse -Force }
}
