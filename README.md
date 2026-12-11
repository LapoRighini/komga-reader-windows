# Komga Reader for Windows, Linux and Android

An app for browsing and reading comics, manga, webtoons and EPUB books from a [Komga](https://komga.org) server, on Windows and Linux PCs (Debian, Ubuntu, Arch) and on Android phones and tablets. It can also work with [Komf](https://github.com/Snd-R/komf) to fetch series metadata automatically.

The app's interface is in Italian; the labels quoted below are the ones you will see on screen, with their English meaning.

## Getting started

**Windows** (10 version 1809 or later, 64-bit): from the repository's **Releases** page download either

- `KomgaReader-Setup.exe`, the installer: it installs the app for your user only (no administrator password) in `%LOCALAPPDATA%\Programs\Komga Reader`, adds it to the Start menu and, if you want, to the desktop, and lets you remove it from «Impostazioni di Windows» → «App» → «App installate»
- or `KomgaReader.exe`, a single file to open with nothing to install (keep it in a folder of yours, such as Documents)

The WebView2 engine they use already ships with Windows 11 and recent Windows 10; if it is missing, the installer says so and offers Microsoft's download page. Windows may show a SmartScreen warning the first time, because the files are not signed: choose «Ulteriori informazioni» → «Esegui comunque» (More info → Run anyway).

**Linux** (64-bit PC): download the package for your system from the **Releases** page and install it, then open «Komga Reader» from the applications menu (or run `komga-reader`):

- **Debian 12 or later, Ubuntu 24.04 or later** and derivatives: `komga-reader_<version>_amd64.deb`
  ```sh
  sudo apt install ./komga-reader_1.5.0_amd64.deb
  ```
- **Arch Linux** and derivatives: `komga-reader-<version>-1-x86_64.pkg.tar.zst`
  ```sh
  sudo pacman -U komga-reader-1.5.0-1-x86_64.pkg.tar.zst
  ```

The package installs what it needs (GTK 4 and WebKitGTK); .NET is built into the app.

**Android** (8.0 or later): download `KomgaReader.apk` from the **Releases** page on your phone and open it. The first time, Android asks you to allow installs from that source (your browser or Files app).

You only need to download it once: the app updates itself (from version 1.3.0 on Windows and Android, from 1.4.0 on Linux; see [Automatic updates](#automatic-updates)).

On first launch, enter:
- the **server address**, for example `http://192.168.1.10:25600` (the `http://` part is optional)
- the **email and password** of your Komga account, or an **API key** (Komga → Account → API keys)

Credentials are stored encrypted: on Windows with your user account (DPAPI), on Android with the device Keystore, on Linux in the system keyring (GNOME Keyring, KWallet… through `secret-tool`) or, if there is none, encrypted with a key kept in a file that only your user can read. You can save several servers and switch between them from the user menu at the bottom of the sidebar.

## Features

- **Home**: pick up where you left off, on deck, recently added books, new series, updated series
- **Libraries**: read / unread / in-progress filters, series status, sorting, genres and tags; library scan (for administrators)
- **Hiding a library** (like "More" in the Komga web interface): open the ⋯ menu next to the library, or right-click it, and choose **Sblocca** (Unpin). The library moves to the «Di più» (More) group at the bottom of the list, and its content disappears from Home, «Tutte le librerie» (All libraries), collections and read lists; it can still be opened from «Di più» and found through search. **Blocca** (Pin) brings it back. ⋯ → **Riordina** (Reorder) also changes the order. The choice is saved on the server in your user settings (Komga 1.20 or later), so it also applies to the web interface and your other devices; with older Komga versions it stays on that device only
- **Series and books**: details, authors, progress, mark as read / unread, file downloads
- **Collections and read lists**, **instant search** (Ctrl+K)
- **Comic reader**: single page, double page (cover on its own, wide pages shown whole), continuous-scroll webtoon mode, right-to-left reading for manga, fit to screen / width / height, zoom, thumbnails, backgrounds, full screen, automatic jump to the next volume, incognito mode
- **EPUB reader**: themes (dark, black, sepia, light), font, size, width and line spacing; chapter list
- Reading progress is saved on the Komga server, so it stays in sync with the web interface and other apps
- Reader settings remembered per series; 6 interface colours to choose from; on-disk cover cache

### Metadata with Komf

[Komf](https://github.com/Snd-R/komf) is a separate service that looks up series metadata (summary, genres, authors, covers…) on MangaUpdates, AniList, MangaDex, MyAnimeList and other sites, and writes it into Komga. Komga Reader offers the same functions as the Komf browser extension for the Komga web interface:

- **Setup**: «Impostazioni» (Settings) → «Komf», enter Komf's address (typically `http://<server>:8085`) and press «Salva» (Save). The address is saved per Komga server. «Verifica» (Check) confirms that Komf responds and is connected to the same Komga server; «Apri Komf» (Open Komf) opens Komf's own web interface, where its settings live (which sites to use, language, what to update)
- **Series** (⋯ menu on a series card or page, under «Metadati · Komf»):
  - «Identifica…» (Identify): searches every configured site and shows the results with cover and source; filter by site, pick the right one and press «Applica» (Apply) (or double-click it)
  - «Identificazione automatica» (Auto-identify): Komf finds the best match on its own; if nothing is found the app says so and offers the manual search
  - «Reimposta metadati…» (Reset metadata): restores the original metadata of the series and its books; optionally also removes `ComicInfo.xml` from the files
- **Libraries** (⋯ menu next to a library): auto-identify every series in the library, or reset the metadata of the whole library
- **Activity**: «Impostazioni» → «Komf» → «Attività» lists recent Komf jobs (completed, failed with the reason, in progress), including those started from the Komga web interface or automatically

Requests to Komf go through the app, like those to Komga, so there are no CORS problems, and Komf never receives your Komga credentials. It uses the current Komf API (`/api/komga/...`, as in Komf 2.x); very old Komf versions that only offer the earlier API are not supported.

### Automatic updates

The app checks this repository's [Releases](https://github.com/Solaire97/komga-reader-windows/releases) page at startup (and every 12 hours while it stays open). When a newer version is published:

- a notice appears, and a dot marks «Impostazioni» (Settings) in the sidebar
- «Novità» (What's new) shows the release notes; «Scarica e installa» (Download and install) downloads the new `KomgaReader-Setup.exe`, `KomgaReader.exe`, `KomgaReader.apk` or Linux package, whichever matches how the app was installed
- before installing, the file is checked against the SHA-256 checksum that GitHub publishes for it: if it does not match, nothing is installed
- **Windows, installed with the installer**: «Riavvia e aggiorna» (Restart and update) closes the app and runs the new installer without questions (you only see its progress bar); it updates the app in the same folder and reopens it
- **Windows, single `KomgaReader.exe`**: «Riavvia e aggiorna» replaces the exe in place and reopens the app on the new version. The exe must sit in a folder you can write to (Desktop, Documents, Downloads...); if it cannot be replaced, the app says so and shows the downloaded file
- **Linux**: «Riavvia e aggiorna» (Restart and update) installs the new package with `apt` (Debian, Ubuntu) or `pacman` (Arch), asking for your administrator password in the system window (polkit), then reopens the app on the new version. This works when the app was installed from the `.deb` or Arch package
- **Android**: «Installa» (Install) hands the APK to the Android installer, which asks for confirmation. The first time, Android asks you to allow Komga Reader to install apps («Consenti da questa fonte»); after you allow it and go back, the install continues by itself. When the update is done Android closes the app: open it again. Updates only install if the APK is signed with the same key as the installed app

To check by hand, press «Controlla aggiornamenti» (Check for updates): it is in the «Aggiornamenti» (Updates) section at the top of «Impostazioni», in the user menu at the bottom of the sidebar, and at the bottom of the sign-in screen, so you can update even when the server cannot be reached. The «Aggiornamenti» section also shows the installed version and turns the startup check on or off («Controlla all'avvio»). «Salta questa versione» (Skip this version) stops the notice for that version. The check needs no account: it reads GitHub's public API (`/repos/.../releases/latest`).

### On phones and tablets

- Sidebar menu behind the ☰ button at the top left; interface adapted to small screens
- In the reader: swipe to turn pages (following manga reading direction), pinch to zoom, tap the centre to show the controls
- The Android Back button closes menus, dialogs and the reader, then goes back to the previous page
- The screen stays on while reading; downloads go to the `Download/Komga` folder

## Reader shortcuts

| Key | Action |
|---|---|
| ← → / Space / PgUp PgDn | Previous / next page |
| Home / End | First / last page |
| D | Switch mode: single → double → webtoon |
| R | Reading direction |
| W | Switch fit: screen → width → height → original |
| T | Thumbnails |
| M | Show / hide controls |
| + / − / 0 | Zoom |
| [ / ] | Previous / next volume |
| F or F11 | Full screen |
| Esc or Backspace | Close the reader |
| Enter | At the end of a volume, open the next one |
| ? or H | All shortcuts |

## App data

**Windows**
- Settings and saved servers: `%APPDATA%\KomgaReader\settings.json`
- Cover cache, log (`app.log`) and web engine data: `%LOCALAPPDATA%\KomgaReader`
- Uninstalling asks whether to delete these as well; by default they stay, so a reinstall finds your servers again

**Linux**
- Settings and saved servers: `~/.config/komga-reader/settings.json`
- Log (`app.log`) and web engine data: `~/.local/share/komga-reader`
- Cover cache: `~/.cache/komga-reader`
- Downloads go straight to the `Komga` folder inside your Downloads folder

## Building

### Windows

Requires the .NET SDK 10 or later and, for the installer, [Inno Setup](https://jrsoftware.org/isinfo.php) 6.7 or later (`winget install JRSoftware.InnoSetup`):

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-setup.ps1
```

This creates `dist\KomgaReader.exe` (the single exe) and `dist\KomgaReader-Setup.exe` (the installer, from `packaging\windows\KomgaReader.iss`). Only the exe, without Inno Setup:

```powershell
dotnet publish src\KomgaReader -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none -o dist
```

The installer also puts a `package-kind` file (containing `setup`) next to the exe: that is how the app knows to update itself with the new installer rather than by replacing the exe. To update, the app runs it with `/SILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /RELAUNCH=1 /WAITPID=<pid>`: the installer waits for the app to close, updates it and reopens it.

The interface lives in `src\KomgaReader\wwwroot` (HTML, CSS and JavaScript) and is embedded in the executable. The code shared by the Windows and Linux apps (connection to Komga and Komf, proxy, settings, credentials, updates) is in `src\KomgaReader.Core`; `src\KomgaReader` is the Windows window (WPF + WebView2). `tools\MockKomga` contains a small fake Komga server with made-up data, used for testing (`python tools\MockKomga\mock_komga.py --port 25699`; user `demo@komga.local`, password `demo`). It also acts as a fake Komf, on the same port or on a separate one with `--komf-port 25701`, and, with `--release-dir <folder> --release-tag v1.5.1`, as a fake GitHub release serving the `KomgaReader-Setup.exe`, `KomgaReader.exe`, `KomgaReader.apk` and Linux packages in that folder (`/gh/releases/latest`), for testing updates: point the Windows or Linux app at it with the `KOMGA_UPDATE_URL` environment variable.

### Linux

The Linux app (`src\KomgaReader.Linux`) is a GTK 4 window with WebKitGTK 6.0 (through [GirCore](https://gircore.github.io)) around the same interface. On Windows, with the .NET SDK 10 and Docker Desktop, this builds both packages in `debian:trixie` and `archlinux` containers:

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-linux.ps1
```

The result is in `dist\linux`: `komga-reader_<version>_amd64.deb`, `komga-reader-<version>-1-x86_64.pkg.tar.zst` and `komga-reader-<version>-linux-x64.tar.gz` (the program on its own, used by the PKGBUILD). On a Linux machine you can do the same by hand: `dotnet publish src/KomgaReader.Linux -c Release -r linux-x64 --self-contained -p:PublishSingleFile=true -p:DebugType=none`, then `packaging/linux/build-deb.sh` (Debian) or `makepkg` with `packaging/arch/PKGBUILD` (Arch). Never run `strip` on the executable: it is a .NET single-file bundle and would break.

### Publishing a release

Create a GitHub release whose tag is the version (for example `v1.5.1`, matching `<Version>` in `KomgaReader.csproj` and `KomgaReader.Linux.csproj`, and `versionName` in `android/app/build.gradle`, with `versionCode` increased) and attach files named exactly `KomgaReader-Setup.exe`, `KomgaReader.exe`, `KomgaReader.apk`, `komga-reader_<version>_amd64.deb` and `komga-reader-<version>-1-x86_64.pkg.tar.zst`. The apps pick up the release marked *Latest*; pre-releases and drafts are ignored.

### Android

Requires JDK 17 or later and the Android SDK (platform 35, build-tools 35.0.0), set in `android\local.properties` (`sdk.dir=...`) or in the `ANDROID_HOME` variable:

```powershell
cd android
.\gradlew.bat assembleRelease
```

The APK ends up in `android\app\build\outputs\apk\release`. The Android app uses the same interface from `src\KomgaReader\wwwroot` (copied into the assets at build time) inside a WebView; the Java code in `android\app\src\main\java` bridges it to the server, as the Windows app does.

To sign the release build, the file `<user folder>\Android\keystore\komga-reader.properties` (or the one named by the `KOMGA_KEYSTORE_PROPERTIES` variable) must contain `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. If it is missing, the APK is signed with the debug key. Keep the key safe: updates only install over the previous version if they are signed with the same key.
