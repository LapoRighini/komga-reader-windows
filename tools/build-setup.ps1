# Compila Komga Reader per Windows: l'exe singolo (dist\KomgaReader.exe) e l'installer (dist\KomgaReader-Setup.exe).
# Serve il .NET SDK 10 e Inno Setup 6.7 o successivo (winget install JRSoftware.InnoSetup).
param(
    # Solo per i test: un'altra versione e un'altra cartella di destinazione.
    [string]$Version = '',
    [string]$OutDir = '',
    # Percorso di ISCC.exe, se Inno Setup non è nel percorso predefinito.
    [string]$Iscc = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$project = Join-Path $root 'src/KomgaReader/KomgaReader.csproj'
$version = if ($Version) { $Version } else { ([xml](Get-Content $project)).Project.PropertyGroup.Version | Where-Object { $_ } | Select-Object -First 1 }
$out = if ($OutDir) { $OutDir } else { Join-Path $root 'dist' }

$onPath = Get-Command ISCC.exe -ErrorAction SilentlyContinue
$compiler = @(
    $Iscc,
    $(if ($onPath) { $onPath.Source }),
    (Join-Path $env:LOCALAPPDATA 'Programs/Inno Setup 6/ISCC.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6/ISCC.exe'),
    (Join-Path $env:ProgramFiles 'Inno Setup 6/ISCC.exe')
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $compiler) { throw 'Inno Setup non trovato: installalo con «winget install JRSoftware.InnoSetup» oppure indica -Iscc.' }

Write-Host "Komga Reader $version per Windows"
New-Item -ItemType Directory -Force $out | Out-Null
dotnet publish $project -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true `
    -p:EnableCompressionInSingleFile=true -p:DebugType=none -p:Version=$version -o $out --nologo -v quiet
if ($LASTEXITCODE -ne 0) { throw 'Compilazione non riuscita' }

$exe = Join-Path $out 'KomgaReader.exe'
& $compiler /Q "/DAppVersion=$version" "/DSourceExe=$exe" "/O$out" (Join-Path $root 'packaging/windows/KomgaReader.iss')
if ($LASTEXITCODE -ne 0) { throw 'Creazione dell''installer non riuscita' }

foreach ($f in 'KomgaReader.exe', 'KomgaReader-Setup.exe') {
    $item = Get-Item (Join-Path $out $f)
    '{0,-24} {1,12:N0} byte  sha256 {2}' -f $f, $item.Length, (Get-FileHash $item -Algorithm SHA256).Hash.ToLowerInvariant()
}
