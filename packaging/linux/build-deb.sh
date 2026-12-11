#!/bin/sh
# Crea il pacchetto .deb di Komga Reader (Debian 12+, Ubuntu 24.04+).
# Uso: build-deb.sh <cartella del pacchetto preparato> <versione> <cartella di destinazione>
# La cartella preparata contiene l'eseguibile komga-reader, il file .desktop e l'icona (vedi tools/build-linux.ps1).
set -eu
SRC=$1
VERSION=$2
OUT=$3
ROOT=$(mktemp -d)
# mktemp crea la cartella con permessi 700: nel pacchetto diventerebbe la radice "/" (illeggibile agli utenti).
chmod 755 "$ROOT"
trap 'rm -rf "$ROOT"' EXIT

install -d "$ROOT/DEBIAN" "$ROOT/usr/lib/komga-reader" "$ROOT/usr/bin" \
  "$ROOT/usr/share/applications" "$ROOT/usr/share/icons/hicolor/256x256/apps"
# L'eseguibile .NET "single file" non va mai passato a strip: si romperebbe.
for f in "$SRC"/lib/*; do install -m 755 "$f" "$ROOT/usr/lib/komga-reader/"; done
echo deb > "$ROOT/usr/lib/komga-reader/package-kind"
chmod 644 "$ROOT/usr/lib/komga-reader/package-kind"
ln -s ../lib/komga-reader/komga-reader "$ROOT/usr/bin/komga-reader"
install -m 644 "$SRC/it.komgareader.KomgaReader.desktop" "$ROOT/usr/share/applications/"
install -m 644 "$SRC/it.komgareader.KomgaReader.png" "$ROOT/usr/share/icons/hicolor/256x256/apps/"

SIZE=$(du -sk --exclude=DEBIAN "$ROOT" | cut -f1)
cat > "$ROOT/DEBIAN/control" <<CONTROL
Package: komga-reader
Version: $VERSION
Architecture: amd64
Maintainer: Komga Reader <noreply@users.noreply.github.com>
Installed-Size: $SIZE
Depends: libc6, libgcc-s1, libstdc++6, libgtk-4-1, libwebkitgtk-6.0-4, libssl3t64 | libssl3, ca-certificates
Recommends: libsecret-tools, pkexec | policykit-1
Section: graphics
Priority: optional
Homepage: https://github.com/Solaire97/komga-reader-windows
Description: Lettore per server Komga
 Legge fumetti, manga ed ebook da un server Komga: librerie, serie, raccolte,
 liste di lettura, lettore di immagini ed EPUB, avanzamento sincronizzato,
 integrazione con Komf e aggiornamenti automatici.
CONTROL

mkdir -p "$OUT"
dpkg-deb --build --root-owner-group -Zxz "$ROOT" "$OUT/komga-reader_${VERSION}_amd64.deb"
