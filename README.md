# Komga Reader per Windows

App desktop per sfogliare e leggere fumetti, manga, webtoon e libri EPUB da un server [Komga](https://komga.org).

## Avvio

Scarica `KomgaReader.exe` dalla pagina **Releases** della repository (oppure compilalo, vedi sotto) e aprilo. È un file unico: non serve installare niente (il motore WebView2 è già presente in Windows 11).

Alla prima apertura inserisci:
- **Indirizzo del server**, ad esempio `http://192.168.1.10:25600` (va bene anche senza `http://`)
- **Email e password** del tuo account Komga, oppure una **API key** (Komga → Account → API keys)

Le credenziali vengono salvate cifrate con l'account Windows (DPAPI). Puoi salvare più server e passare dall'uno all'altro dal menu utente in basso a sinistra.

## Funzioni

- **Home**: riprendi da dove eri rimasto, prossimi da leggere, aggiunti di recente, nuove serie, serie aggiornate
- **Librerie**: filtri letto / da leggere / in corso, stato, ordinamento, generi e tag; scansione (per gli amministratori)
- **Serie e libri**: dettagli, autori, avanzamento, segna come letto / da leggere, download dei file
- **Collezioni e liste di lettura**, **ricerca istantanea** (Ctrl+K)
- **Lettore fumetti**: pagina singola, doppia pagina (copertina da sola, pagine larghe intere), webtoon a scorrimento continuo, lettura da destra a sinistra per i manga, adattamento a schermo / larghezza / altezza, zoom, miniature, sfondi, schermo intero, passaggio automatico al volume successivo, modalità incognito
- **Lettore EPUB**: temi (scuro, nero, seppia, chiaro), carattere, dimensione, larghezza e interlinea; indice dei capitoli
- L'avanzamento di lettura viene salvato sul server Komga, quindi resta allineato con l'interfaccia web e le altre app
- Impostazioni del lettore ricordate per ogni serie; 6 colori a scelta per l'interfaccia; cache delle copertine su disco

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

## Dati dell'app

- Impostazioni e server salvati: `%APPDATA%\KomgaReader\settings.json`
- Cache copertine, log (`app.log`) e dati del motore web: `%LOCALAPPDATA%\KomgaReader`

## Ricompilare

Serve il .NET SDK 10 o successivo:

```powershell
dotnet publish src\KomgaReader -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none -o dist
```

L'interfaccia è in `src\KomgaReader\wwwroot` (HTML, CSS e JavaScript), incorporata nell'eseguibile. In `tools\MockKomga` c'è un piccolo server Komga finto, con dati inventati, usato per i test (`python tools\MockKomga\mock_komga.py --port 25699`; utente `demo@komga.local`, password `demo`).
