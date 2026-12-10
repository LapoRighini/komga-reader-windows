# Komga Reader per Windows e Android

App per sfogliare e leggere fumetti, manga, webtoon e libri EPUB da un server [Komga](https://komga.org), su PC Windows e su telefoni e tablet Android.

## Avvio

**Windows**: scarica `KomgaReader.exe` dalla pagina **Releases** della repository (oppure compilalo, vedi sotto) e aprilo. È un file unico: non serve installare niente (il motore WebView2 è già presente in Windows 11).

**Android** (8.0 o successivo): scarica `KomgaReader.apk` dalla pagina **Releases** sul telefono e aprilo. Android chiede di consentire l'installazione da quella fonte (browser o app File) la prima volta.

Alla prima apertura inserisci:
- **Indirizzo del server**, ad esempio `http://192.168.1.10:25600` (va bene anche senza `http://`)
- **Email e password** del tuo account Komga, oppure una **API key** (Komga → Account → API keys)

Le credenziali vengono salvate cifrate: su Windows con l'account utente (DPAPI), su Android con il Keystore del dispositivo. Puoi salvare più server e passare dall'uno all'altro dal menu utente in fondo alla barra laterale.

## Funzioni

- **Home**: riprendi da dove eri rimasto, prossimi da leggere, aggiunti di recente, nuove serie, serie aggiornate
- **Librerie**: filtri letto / da leggere / in corso, stato, ordinamento, generi e tag; scansione (per gli amministratori)
- **Nascondere una libreria** (come «Di più» nell'interfaccia web di Komga): dal menu ⋯ accanto alla libreria, o con il tasto destro, scegli **Sblocca**. La libreria passa nel gruppo «Di più» in fondo all'elenco e i suoi contenuti spariscono da Home, «Tutte le librerie», collezioni e liste di lettura; resta raggiungibile da «Di più» e dalla ricerca. **Blocca** la riporta tra le altre. Da ⋯ → **Riordina** puoi anche cambiare l'ordine. La scelta è salvata sul server tra le impostazioni del tuo utente (Komga 1.20 o successivo), quindi vale anche per l'interfaccia web e per gli altri dispositivi; con versioni più vecchie di Komga resta solo su quel dispositivo
- **Serie e libri**: dettagli, autori, avanzamento, segna come letto / da leggere, download dei file
- **Collezioni e liste di lettura**, **ricerca istantanea** (Ctrl+K)
- **Lettore fumetti**: pagina singola, doppia pagina (copertina da sola, pagine larghe intere), webtoon a scorrimento continuo, lettura da destra a sinistra per i manga, adattamento a schermo / larghezza / altezza, zoom, miniature, sfondi, schermo intero, passaggio automatico al volume successivo, modalità incognito
- **Lettore EPUB**: temi (scuro, nero, seppia, chiaro), carattere, dimensione, larghezza e interlinea; indice dei capitoli
- L'avanzamento di lettura viene salvato sul server Komga, quindi resta allineato con l'interfaccia web e le altre app
- Impostazioni del lettore ricordate per ogni serie; 6 colori a scelta per l'interfaccia; cache delle copertine su disco

### Su telefono e tablet

- Menu laterale con il pulsante ☰ in alto a sinistra; interfaccia adattata agli schermi piccoli
- Nel lettore: scorri con il dito per girare pagina (segue il verso di lettura dei manga), allarga o stringi con due dita per lo zoom, tocca il centro per mostrare i controlli
- Il tasto Indietro di Android chiude menu, finestre e lettore, poi torna alla pagina precedente
- Durante la lettura lo schermo resta acceso; i download finiscono nella cartella `Download/Komga`

## Scorciatoie del lettore

| Tasto | Azione |
|---|---|
| ← → / Spazio / PagSu PagGiù | Pagina precedente / successiva |
| Home / Fine | Prima / ultima pagina |
| D | Cambia modalità: singola → doppia → webtoon |
| R | Direzione di lettura |
| W | Cambia adattamento: schermo → larghezza → altezza → originale |
| T | Miniature |
| M | Mostra / nasconde i controlli |
| + / − / 0 | Zoom |
| [ / ] | Volume precedente / successivo |
| F o F11 | Schermo intero |
| Esc o Backspace | Esci dal lettore |
| Invio | A fine volume, apre il successivo |
| ? o H | Tutte le scorciatoie |

## Dati dell'app (Windows)

- Impostazioni e server salvati: `%APPDATA%\KomgaReader\settings.json`
- Cache copertine, log (`app.log`) e dati del motore web: `%LOCALAPPDATA%\KomgaReader`

## Ricompilare

### Windows

Serve il .NET SDK 10 o successivo:

```powershell
dotnet publish src\KomgaReader -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none -o dist
```

L'interfaccia è in `src\KomgaReader\wwwroot` (HTML, CSS e JavaScript), incorporata nell'eseguibile. In `tools\MockKomga` c'è un piccolo server Komga finto, con dati inventati, usato per i test (`python tools\MockKomga\mock_komga.py --port 25699`; utente `demo@komga.local`, password `demo`).

### Android

Servono un JDK 17 o successivo e l'Android SDK (piattaforma 35, build-tools 35.0.0), indicato in `android\local.properties` (`sdk.dir=...`) o nella variabile `ANDROID_HOME`:

```powershell
cd android
.\gradlew.bat assembleRelease
```

L'APK esce in `android\app\build\outputs\apk\release`. L'app Android usa la stessa interfaccia di `src\KomgaReader\wwwroot` (copiata negli asset durante la compilazione) dentro una WebView; il codice Java in `android\app\src\main\java` fa da ponte verso il server, come fa l'app Windows.

Per firmare la versione da distribuire, il file `<cartella utente>\Android\keystore\komga-reader.properties` (oppure quello indicato dalla variabile `KOMGA_KEYSTORE_PROPERTIES`) deve contenere `storeFile`, `storePassword`, `keyAlias` e `keyPassword`. Se manca, l'APK viene firmato con la chiave di debug. Conserva la chiave: gli aggiornamenti si installano sopra la versione precedente solo se sono firmati con la stessa chiave.
