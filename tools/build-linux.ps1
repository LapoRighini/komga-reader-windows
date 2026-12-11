# Compila Komga Reader per Linux e crea i pacchetti per Debian/Ubuntu (.deb) e Arch (.pkg.tar.zst).
# Serve Docker (Docker Desktop su Windows): i pacchetti vengono creati in container debian:trixie e archlinux.
# Risultato in dist/linux:
#   komga-reader_<versione>_amd64.deb
#   komga-reader-<versione>-1-x86_64.pkg.tar.zst
#   komga-reader-<versione>-linux-x64.tar.gz   (eseguibile e file comuni, usato dal PKGBUILD)
param(
    [string]$DebianImage = 'debian:trixie',
    [string]$ArchImage = 'archlinux:latest',
    # Solo per i test: un'altra versione e un'altra cartella di destinazione.
    [string]$Version = '',
    [string]$OutDir = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$project = Join-Path $root 'src/KomgaReader.Linux/KomgaReader.Linux.csproj'
$version = if ($Version) { $Version } else { ([xml](Get-Content $project)).Project.PropertyGroup.Version | Where-Object { $_ } | Select-Object -First 1 }
$out = if ($OutDir) { $OutDir } else { Join-Path $root 'dist/linux' }
$stage = Join-Path $out "komga-reader-$version"

Write-Host "Komga Reader $version per Linux"
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force (Join-Path $stage 'lib') | Out-Null

# Eseguibile unico autosufficiente (non serve installare .NET).
dotnet publish $project -c Release -r linux-x64 --self-contained -p:PublishSingleFile=true -p:DebugType=none -p:Version=$version `
    -o (Join-Path $stage 'lib') --nologo -v quiet
if ($LASTEXITCODE -ne 0) { throw 'Compilazione non riuscita' }
Copy-Item (Join-Path $root 'packaging/linux/it.komgareader.KomgaReader.desktop') $stage
Copy-Item (Join-Path $root 'packaging/linux/it.komgareader.KomgaReader.png') $stage

$tarball = "komga-reader-$version-linux-x64.tar.gz"
# tar di Windows (bsdtar): quello di Git Bash non capisce i percorsi C:\...
& "$env:SystemRoot\System32\tar.exe" -czf (Join-Path $out $tarball) -C $out "komga-reader-$version"
if ($LASTEXITCODE -ne 0) { throw 'Archivio non creato' }

# .deb
docker run --rm -v "${root}:/src:ro" -v "${out}:/out" $DebianImage `
    sh /src/packaging/linux/build-deb.sh "/out/komga-reader-$version" $version /out
if ($LASTEXITCODE -ne 0) { throw 'Pacchetto .deb non creato' }

# Arch: makepkg non può girare come root, quindi usa un utente apposito.
$arch = @"
set -e
pacman -Sy --noconfirm --needed base-devel >/dev/null
id builder >/dev/null 2>&1 || useradd -m builder
mkdir /home/builder/pkg
cp /src/packaging/arch/PKGBUILD /out/$tarball /home/builder/pkg/
sed -i 's/^pkgver=.*/pkgver=$version/' /home/builder/pkg/PKGBUILD
chown -R builder /home/builder/pkg
su builder -c 'cd ~/pkg && makepkg --nodeps --noconfirm'
cp /home/builder/pkg/*.pkg.tar.zst /out/
"@
docker run --rm -v "${root}:/src:ro" -v "${out}:/out" $ArchImage bash -c ($arch -replace "`r", '')
if ($LASTEXITCODE -ne 0) { throw 'Pacchetto Arch non creato' }

Remove-Item -Recurse -Force $stage
Get-ChildItem $out | ForEach-Object {
    $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    '{0,-48} {1,12:N0} byte  sha256 {2}' -f $_.Name, $_.Length, $hash
}
