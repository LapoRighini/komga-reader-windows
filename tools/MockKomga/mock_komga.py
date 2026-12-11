"""
Server Komga finto, solo per sviluppo e test di Komga Reader.

Implementa la parte dell'API REST di Komga usata dall'app, con dati inventati e
immagini SVG generate al volo. Nessuna dipendenza esterna.

Uso:
    python mock_komga.py [--port 25699] [--ui ../../src/KomgaReader/wwwroot] [--require-auth] [--komf-port 25701]

Fa anche da Komf finto (API /api/komga/metadata/…, /api/jobs…): sulla stessa porta (e sotto /komf/…
per i test nel browser) oppure, con --komf-port, su una porta separata come un vero Komf.
Ricerca: qualsiasi titolo dà 6 risultati, "zzz" nessuno. Identificazione automatica: "Il Cartografo" non viene
trovato, "Ombre su Venezia" fallisce con un errore del sito.

Con --release-dir fa anche da GitHub finto per gli aggiornamenti dell'app: /gh/releases/latest descrive una
release (--release-tag) con i file KomgaReader.exe / KomgaReader.apk / pacchetti Linux (.deb, .pkg.tar.zst) di
quella cartella, scaricabili da
/gh/download/<nome>. Varianti: /gh/bad/… (impronta SHA-256 sbagliata), /gh/none/… (nessuna release),
/gh/limited/… (limite di richieste di GitHub). L'app va puntata lì con KOMGA_UPDATE_URL (Windows) o con
il comando devUpdateSource (build di debug Android).

Credenziali (con --require-auth): demo@komga.local / demo  oppure  API key "demo-key".
"""
import argparse
import base64
import copy
import hashlib
import io
import json
import math
import os
import random
import re
import threading
import time
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

EMAIL, PASSWORD, API_KEY = "demo@komga.local", "demo", "demo-key"
NOW = datetime(2026, 12, 9, 20, 0, tzinfo=timezone.utc)
LOCK = threading.Lock()


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def h(s):
    return int(hashlib.md5(s.encode()).hexdigest(), 16)


# ----------------------------------------------------------------------------- Dati
LIBRARIES = [
    {"id": "lib-manga", "name": "Manga", "dir": "RIGHT_TO_LEFT"},
    {"id": "lib-comics", "name": "Fumetti", "dir": "LEFT_TO_RIGHT"},
    {"id": "lib-webtoon", "name": "Webtoon", "dir": "WEBTOON"},
    {"id": "lib-novels", "name": "Romanzi", "dir": ""},
]

SERIES_DEF = [
    ("lib-manga", "Lama d'Ossidiana", 9, "ONGOING", ["Azione", "Fantasy"], "Edizioni Aurora"),
    ("lib-manga", "Il Giardino dei Ciliegi di Ferro", 6, "ENDED", ["Dramma", "Storico"], "Edizioni Aurora"),
    ("lib-manga", "Cronache del Vento Blu", 12, "ONGOING", ["Avventura", "Fantasy"], "Sakura Press"),
    ("lib-manga", "La Ragazza del Faro", 4, "ENDED", ["Slice of life", "Romantico"], "Sakura Press"),
    ("lib-manga", "Kaito e il Drago di Carta", 7, "HIATUS", ["Avventura", "Commedia"], "Edizioni Aurora"),
    ("lib-manga", "Notti a Neo-Kyoto", 5, "ONGOING", ["Fantascienza", "Thriller"], "Neon Comics"),
    ("lib-comics", "Capitan Nebbia", 10, "ONGOING", ["Supereroi", "Azione"], "Faro Editore"),
    ("lib-comics", "La Città Sommersa", 3, "ENDED", ["Fantascienza", "Mistero"], "Faro Editore"),
    ("lib-comics", "Ombre su Venezia", 6, "ENDED", ["Noir", "Giallo"], "Laguna Fumetti"),
    ("lib-comics", "Lupi d'Argento", 8, "ABANDONED", ["Western", "Azione"], "Laguna Fumetti"),
    ("lib-comics", "Il Cartografo", 1, "ENDED", ["Avventura"], "Faro Editore"),
    ("lib-comics", "Stazione Orbitale 9", 5, "ONGOING", ["Fantascienza"], "Neon Comics"),
    ("lib-webtoon", "Fiori nel Cemento", 14, "ONGOING", ["Romantico", "Dramma"], "Scroll Studio"),
    ("lib-webtoon", "L'Ultimo Livello", 11, "ONGOING", ["Azione", "Fantasy"], "Scroll Studio"),
    ("lib-webtoon", "Caffè di Mezzanotte", 8, "ENDED", ["Slice of life"], "Scroll Studio"),
    ("lib-novels", "Il Mare d'Inverno", 2, "ENDED", ["Narrativa"], "Pagine Libere"),
]

SUMMARIES = [
    "Una spada forgiata nella lava di un vulcano dimenticato passa di mano in mano, e ogni proprietario ne paga il prezzo. Una saga epica di onore, tradimento e redenzione.",
    "In un paese dove gli alberi sono di metallo, una giovane giardiniera scopre un segreto che potrebbe cambiare il destino dell'impero.",
    "Tre amici partono a bordo di un dirigibile alla ricerca della leggendaria isola dove nasce il vento. Avventura, amicizia e mappe misteriose.",
    "Ogni notte la luce del faro si accende da sola. Ogni mattina, sulla spiaggia, c'è una lettera nuova.",
    "Un ragazzo costruisce un drago di carta che una notte prende vita. Insieme attraverseranno un mondo fatto di origami.",
    "Neo-Kyoto, 2099. Un'investigatrice privata con un braccio cibernetico indaga su una serie di sparizioni nei quartieri al neon.",
]

AUTHORS = ["Marta Ricci", "Kenji Arata", "Luca Bianchi", "Yuki Morimoto", "Sofia Conti", "Davide Ferri", "Aiko Tanaka", "Paolo Greco"]
TAGS = ["colori", "bianco e nero", "premiato", "da collezione", "edizione speciale", "classico"]


def build_data():
    rnd = random.Random(42)
    series, books = [], []
    for si, (lib, title, n, status, genres, pub) in enumerate(SERIES_DEF):
        sid = f"s{si:03d}"
        created = NOW - timedelta(days=400 - si * 22)
        lib_dir = next(l["dir"] for l in LIBRARIES if l["id"] == lib)
        is_novel = lib == "lib-novels"
        s = {
            "id": sid, "libraryId": lib, "name": title, "url": f"/data/{lib}/{title}",
            "created": iso(created), "lastModified": iso(created + timedelta(days=30 + si)),
            "fileLastModified": iso(created), "booksCount": n, "deleted": False, "oneshot": n == 1 and lib == "lib-comics",
            "metadata": {
                "status": status, "title": title, "titleSort": title, "summary": SUMMARIES[si % len(SUMMARIES)] if si % 4 != 3 else "",
                "readingDirection": lib_dir, "publisher": pub, "ageRating": rnd.choice([None, 12, 14, 16]),
                "language": "it", "genres": genres, "tags": rnd.sample(TAGS, 2), "totalBookCount": n + (3 if status == "ONGOING" else 0) if si % 3 == 0 else None,
                "sharingLabels": [], "links": [{"label": "Sito dell'editore", "url": "https://example.com"}] if si % 2 == 0 else [],
                "alternateTitles": [],
            },
            "booksMetadata": {
                "authors": [{"name": AUTHORS[si % 8], "role": "writer"}, {"name": AUTHORS[(si + 3) % 8], "role": "penciller"}, {"name": AUTHORS[(si + 5) % 8], "role": "colorist"}],
                "tags": [], "releaseDate": f"{2014 + si % 11}-0{1 + si % 9}-15", "summary": "",
            },
            "_hue": (si * 47) % 360, "_kind": "novel" if is_novel else ("webtoon" if lib == "lib-webtoon" else "page"),
        }
        series.append(s)
        for bi in range(n):
            bid = f"{sid}b{bi + 1:02d}"
            pages = 0 if is_novel else (rnd.randint(10, 16) if lib == "lib-webtoon" else rnd.randint(18, 34))
            bcreated = created + timedelta(days=bi * 9)
            size = rnd.randint(25, 180) * 1024 * 1024 if not is_novel else 2 * 1024 * 1024
            ext = "epub" if is_novel else ("cbr" if si % 5 == 2 else "cbz")
            books.append({
                "id": bid, "seriesId": sid, "seriesTitle": title, "libraryId": lib,
                "name": f"{title} {bi + 1:02d}", "url": f"/data/{lib}/{title}/{title} v{bi + 1:02d}.{ext}", "number": bi + 1,
                "created": iso(bcreated), "lastModified": iso(bcreated), "fileLastModified": iso(bcreated),
                "sizeBytes": size, "size": f"{size / 1024 / 1024:.1f} MiB", "deleted": False, "fileHash": "", "oneshot": s["oneshot"],
                "media": {
                    "status": "READY", "mediaType": "application/epub+zip" if is_novel else ("application/x-rar-compressed; version=4" if ext == "cbr" else "application/zip"),
                    "pagesCount": 6 if is_novel else pages, "comment": "", "epubDivinaCompatible": False, "epubIsKepub": False,
                    "mediaProfile": "EPUB" if is_novel else "DIVINA",
                },
                "metadata": {
                    "title": f"Volume {bi + 1}" if lib != "lib-webtoon" else f"Episodio {bi + 1}",
                    "summary": f"Il volume {bi + 1} di {title}. " + SUMMARIES[(si + bi) % len(SUMMARIES)] if bi % 2 == 0 else "",
                    "number": str(bi + 1), "numberSort": bi + 1, "releaseDate": f"{2014 + si % 11 + bi // 4}-{1 + (bi * 3) % 12:02d}-01",
                    "authors": s["booksMetadata"]["authors"], "tags": [], "isbn": f"978-88-{rnd.randint(10000, 99999)}-{rnd.randint(100, 999)}-{bi}" if si % 2 else "",
                    "links": [],
                },
                "readProgress": None,
                "_pages": pages, "_hue": (s["_hue"] + bi * 11) % 360, "_kind": s["_kind"], "_wide": {12} if (si == 0 and pages > 14) else set(),
            })
    return series, books


SERIES, BOOKS = build_data()
SERIES_BY_ID = {s["id"]: s for s in SERIES}
BOOKS_BY_ID = {b["id"]: b for b in BOOKS}
PROGRESS = {}
PROGRESSION = {}
CLIENT_SETTINGS_USER = {}  # chiave -> {"value": stringa}, come /api/v1/client-settings di Komga


def set_progress(bid, page=None, completed=None):
    b = BOOKS_BY_ID[bid]
    count = b["media"]["pagesCount"]
    if completed:
        page = count
    page = max(1, min(count, page or 1))
    done = bool(completed) or page >= count
    PROGRESS[bid] = {"page": page, "completed": done, "readDate": iso(datetime.now(timezone.utc)), "created": iso(NOW), "lastModified": iso(datetime.now(timezone.utc)), "deviceId": "", "deviceName": ""}


# Avanzamento iniziale
for i, (bid, page) in enumerate([("s000b01", None), ("s000b02", None), ("s000b03", 14), ("s006b01", None), ("s006b02", 9), ("s012b01", None), ("s012b02", None), ("s012b03", 5), ("s007b01", None), ("s007b02", None), ("s007b03", None)]):
    set_progress(bid, page, completed=page is None)
    PROGRESS[bid]["readDate"] = iso(NOW - timedelta(hours=3 + i * 7))

COLLECTIONS = [
    {"id": "c1", "name": "Capolavori", "ordered": False, "seriesIds": ["s001", "s007", "s008", "s003"]},
    {"id": "c2", "name": "Fantascienza", "ordered": True, "seriesIds": ["s005", "s007", "s011"]},
    {"id": "c3", "name": "Da leggere d'estate", "ordered": False, "seriesIds": ["s003", "s004", "s014"]},
]
READLISTS = [
    {"id": "r1", "name": "Evento Crossover", "summary": "L'ordine di lettura consigliato per l'evento che unisce Capitan Nebbia e Stazione Orbitale 9.", "ordered": True,
     "bookIds": ["s006b03", "s011b01", "s006b04", "s011b02", "s006b05"]},
    {"id": "r2", "name": "Il meglio del noir", "summary": "", "ordered": True, "bookIds": ["s008b01", "s008b02", "s005b01"]},
]
for c in COLLECTIONS + READLISTS:
    c.update({"createdDate": iso(NOW - timedelta(days=30)), "lastModifiedDate": iso(NOW - timedelta(days=2)), "filtered": False})


def public(obj):
    return {k: v for k, v in obj.items() if not k.startswith("_")}


def book_dto(b):
    d = public(b)
    d["readProgress"] = PROGRESS.get(b["id"])
    return d


def series_dto(s):
    d = public(s)
    bs = [b for b in BOOKS if b["seriesId"] == s["id"]]
    read = sum(1 for b in bs if PROGRESS.get(b["id"], {}).get("completed"))
    inprog = sum(1 for b in bs if b["id"] in PROGRESS and not PROGRESS[b["id"]]["completed"])
    d.update({"booksCount": len(bs), "booksReadCount": read, "booksInProgressCount": inprog, "booksUnreadCount": len(bs) - read - inprog})
    return d


def series_books(sid):
    return sorted([b for b in BOOKS if b["seriesId"] == sid], key=lambda b: b["number"])


def read_status(b):
    p = PROGRESS.get(b["id"])
    return "UNREAD" if not p else ("READ" if p["completed"] else "IN_PROGRESS")


def series_read_status(s):
    d = series_dto(s)
    if d["booksReadCount"] == d["booksCount"]:
        return "READ"
    if d["booksReadCount"] + d["booksInProgressCount"] == 0:
        return "UNREAD"
    return "IN_PROGRESS"


def paginate(items, q):
    if q.get("unpaged", ["false"])[0] == "true":
        return page_dto(items, 0, max(1, len(items)), len(items))
    page = int(q.get("page", ["0"])[0])
    size = int(q.get("size", ["20"])[0])
    return page_dto(items[page * size:(page + 1) * size], page, size, len(items))


def page_dto(content, page, size, total):
    pages = max(1, math.ceil(total / size)) if size else 1
    return {"content": content, "pageable": {"pageNumber": page, "pageSize": size}, "totalElements": total, "totalPages": pages,
            "last": page >= pages - 1, "first": page == 0, "number": page, "size": size, "numberOfElements": len(content), "empty": not content}


def sort_items(items, sort, keys):
    if not sort:
        return items
    field, _, direction = sort[0].partition(",")
    fn = keys.get(field)
    if not fn:
        return items
    return sorted(items, key=fn, reverse=direction == "desc")


SERIES_SORT = {
    "metadata.titleSort": lambda s: s["metadata"]["titleSort"].lower(),
    "createdDate": lambda s: s["created"], "lastModifiedDate": lambda s: s["lastModified"],
    "booksMetadata.releaseDate": lambda s: s["booksMetadata"]["releaseDate"], "booksCount": lambda s: s["booksCount"],
}
BOOK_SORT = {
    "metadata.numberSort": lambda b: (b["seriesId"], b["number"]), "createdDate": lambda b: b["created"],
    "readProgress.readDate": lambda b: (PROGRESS.get(b["id"]) or {}).get("readDate", ""), "metadata.releaseDate": lambda b: b["metadata"]["releaseDate"],
}


# ----------------------------------------------------------------------------- Immagini SVG
def esc(t):
    return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("'", "&#39;")


def cover_svg(title, subtitle, hue, w=600, hgt=900):
    hue2 = (hue + 50) % 360
    rnd = random.Random(h(title + subtitle))
    shapes = "".join(
        f'<circle cx="{rnd.randint(0, w)}" cy="{rnd.randint(0, hgt)}" r="{rnd.randint(40, 220)}" fill="hsl({(hue + rnd.randint(-40, 40)) % 360},80%,{rnd.randint(55, 75)}%)" opacity="{rnd.uniform(.12, .35):.2f}"/>'
        for _ in range(7))
    words = title.split()
    lines, cur = [], ""
    for wd in words:
        if len(cur) + len(wd) > 14 and cur:
            lines.append(cur)
            cur = wd
        else:
            cur = (cur + " " + wd).strip()
    lines.append(cur)
    text = "".join(f'<text x="44" y="{hgt - 230 + i * 62}" font-size="54" font-weight="800" fill="#fff" font-family="Segoe UI, sans-serif">{esc(l)}</text>' for i, l in enumerate(lines[:3]))
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{hgt}" viewBox="0 0 {w} {hgt}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl({hue},70%,45%)"/><stop offset="1" stop-color="hsl({hue2},75%,22%)"/></linearGradient>
<linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset=".45" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".75"/></linearGradient></defs>
<rect width="{w}" height="{hgt}" fill="url(#g)"/>{shapes}
<path d="M{w*0.15} {hgt*0.62} Q {w*0.5} {hgt*0.1} {w*0.85} {hgt*0.62}" stroke="#fff" stroke-opacity=".5" stroke-width="10" fill="none"/>
<circle cx="{w*0.5}" cy="{hgt*0.36}" r="{w*0.16}" fill="#fff" opacity=".85"/>
<rect width="{w}" height="{hgt}" fill="url(#f)"/>
<text x="44" y="80" font-size="26" font-weight="700" fill="#fff" opacity=".85" letter-spacing="4" font-family="Segoe UI, sans-serif">{esc(subtitle.upper())}</text>
{text}</svg>'''


def page_svg(b, n):
    kind = b["_kind"]
    hue = b["_hue"]
    if n == 1 and kind != "webtoon":
        return cover_svg(b["seriesTitle"], b["metadata"]["title"], hue, 1000, 1500)
    wide = n in b["_wide"]
    w, hgt = (2000, 1500) if wide else ((800, 2200) if kind == "webtoon" else (1000, 1500))
    rnd = random.Random(h(b["id"] + str(n)))
    panels = []
    if kind == "webtoon":
        y = 60
        while y < hgt - 200:
            ph = rnd.randint(380, 700)
            panels.append((60, y, w - 120, min(ph, hgt - 60 - y)))
            y += ph + rnd.randint(80, 220)
    else:
        rows = rnd.choice([2, 3, 3, 4])
        y = 50
        rh = (hgt - 100 - (rows - 1) * 24) / rows
        for _ in range(rows):
            cols = rnd.choice([1, 2, 2, 3]) if not wide else rnd.choice([2, 3, 4])
            x = 50
            cw = (w - 100 - (cols - 1) * 24) / cols
            for _ in range(cols):
                panels.append((x, y, cw, rh))
                x += cw + 24
            y += rh + 24
    body = ""
    for i, (x, y, pw, ph) in enumerate(panels):
        ph2 = (hue + i * 23) % 360
        body += f'<rect x="{x:.0f}" y="{y:.0f}" width="{pw:.0f}" height="{ph:.0f}" rx="6" fill="hsl({ph2},45%,{rnd.randint(70, 88)}%)" stroke="#111" stroke-width="6"/>'
        body += f'<circle cx="{x + pw * rnd.uniform(.3, .7):.0f}" cy="{y + ph * rnd.uniform(.35, .65):.0f}" r="{min(pw, ph) * rnd.uniform(.12, .25):.0f}" fill="hsl({(ph2 + 180) % 360},55%,45%)" opacity=".8"/>'
        if rnd.random() < .5:
            bx, by = x + 30, y + 30
            body += f'<rect x="{bx:.0f}" y="{by:.0f}" width="{min(pw - 60, 300):.0f}" height="90" rx="40" fill="#fff" stroke="#111" stroke-width="4"/>'
            body += f'<text x="{bx + 30:.0f}" y="{by + 56:.0f}" font-size="30" font-family="Segoe UI, sans-serif" fill="#111">Pagina {n}…</text>'
    bg = "#fafafa"
    label = f'<text x="{w - 40}" y="{hgt - 16}" text-anchor="end" font-size="26" fill="#666" font-family="Segoe UI, sans-serif">{esc(b["seriesTitle"])} · {n}{" · doppia pagina" if wide else ""}</text>'
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{hgt}" viewBox="0 0 {w} {hgt}"><rect width="{w}" height="{hgt}" fill="{bg}"/>{body}{label}</svg>'


def page_dims(b, n):
    if n == 1 and b["_kind"] != "webtoon":
        return 1000, 1500
    if n in b["_wide"]:
        return 2000, 1500
    return (800, 2200) if b["_kind"] == "webtoon" else (1000, 1500)


# ----------------------------------------------------------------------------- EPUB
CHAPTERS = [("Capitolo 1 — Il porto", 9), ("Capitolo 2 — La tempesta", 12), ("Capitolo 3 — Il faro", 8), ("Capitolo 4 — Le lettere", 11), ("Capitolo 5 — Il ritorno", 10), ("Epilogo", 4)]
LOREM = ("Il vento soffiava dal mare portando con sé l'odore del sale e delle alghe. Le barche dondolavano nel porto, legate alle bitte come cani impazienti. "
         "Anna camminava lungo il molo con le mani in tasca, contando i passi come faceva da bambina, quando ogni asse di legno era un numero e ogni numero un desiderio. "
         "Il cielo, a occidente, si stava tingendo di un viola profondo che prometteva pioggia. ")


def chapter_xhtml(book, i):
    title, paras = CHAPTERS[i]
    rnd = random.Random(h(book["id"] + str(i)))
    body = "".join(f"<p>{LOREM[rnd.randint(0, 60):]}{LOREM}</p>" for _ in range(paras))
    nxt = f'<p><a href="chapter{i + 2}.xhtml">Vai al capitolo successivo</a></p>' if i < len(CHAPTERS) - 1 else ""
    return f'''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>{esc(title)}</title><link rel="stylesheet" href="../Styles/style.css"/></head>
<body><h1>{esc(title)}</h1><h3>{esc(book["seriesTitle"])} · {esc(book["metadata"]["title"])}</h3>{body}{nxt}</body></html>'''


def manifest(book, base):
    href = lambda p: f"{base}/api/v1/books/{book['id']}/resource/{p}"
    order = [{"href": href(f"OEBPS/Text/chapter{i + 1}.xhtml"), "type": "application/xhtml+xml"} for i in range(len(CHAPTERS))]
    toc = [{"href": href(f"OEBPS/Text/chapter{i + 1}.xhtml"), "title": t} for i, (t, _) in enumerate(CHAPTERS)]
    return {"metadata": {"title": book["metadata"]["title"], "identifier": book["id"]}, "links": [], "readingOrder": order, "resources": [], "toc": toc}


# ----------------------------------------------------------------------------- Komf finto
KOMF_PROVIDERS = {"MANGA_UPDATES": "MangaUpdates", "ANILIST": "AniList", "MANGADEX": "MangaDex"}
KOMF_JOBS = {}       # id -> operazione
KOMF_RESULTS = {}    # id risultato -> titolo (per le copertine)
KOMF_DELAY = 2.0     # durata simulata di un'operazione, in secondi


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def komf_job(sid, kind, provider=None, provider_id=None):
    jid = str(uuid.uuid4())
    KOMF_JOBS[jid] = {"id": jid, "seriesId": sid, "status": "RUNNING", "message": None, "startedAt": now_iso(), "finishedAt": None,
                      "_done": time.time() + KOMF_DELAY, "_ended": None, "_kind": kind, "_provider": provider, "_pid": provider_id, "_events": []}
    return KOMF_JOBS[jid]


def komf_apply(s, provider, pid):
    s.setdefault("_orig", {"metadata": copy.deepcopy(s["metadata"]), "hue": s["_hue"]})
    name = KOMF_PROVIDERS.get(provider, provider)
    m = s["metadata"]
    base = s["_orig"]["metadata"]["summary"] or "Una serie senza trama."
    m["summary"] = f"[{name} #{pid}] {base}"
    m["genres"] = sorted(set(s["_orig"]["metadata"]["genres"]) | {"Importato da Komf"})
    m["links"] = [{"label": name, "url": f"https://example.com/{provider.lower()}/{pid}"}]
    s["_hue"] = (s["_orig"]["hue"] + 150) % 360
    s["lastModified"] = iso(datetime.now(timezone.utc))


def komf_reset(s):
    if "_orig" in s:
        s["metadata"] = copy.deepcopy(s["_orig"]["metadata"])
        s["_hue"] = s["_orig"]["hue"]
    s["lastModified"] = iso(datetime.now(timezone.utc))


def komf_tick(job):
    """Conclude l'operazione quando è passato il tempo simulato (chiamare con LOCK)."""
    if job["status"] != "RUNNING" or time.time() < job["_done"]:
        return
    s = SERIES_BY_ID.get(job["seriesId"])
    ev = job["_events"]
    provider = job["_provider"] or "MANGA_UPDATES"
    title = s["metadata"]["title"] if s else ""
    if job["_kind"] == "match" and "Ombre" in title:
        msg = "ResponseException: status code 429 Too Many Requests"
        ev.append(("ProviderErrorEvent", {"provider": provider, "message": msg}))
        job.update(status="FAILED", message=f"{provider}\n{msg}")
    elif job["_kind"] == "match" and "Cartografo" in title:
        job.update(status="COMPLETED")   # nessuna corrispondenza: finisce senza ProviderCompletedEvent
    else:
        books = [b for b in BOOKS if b["seriesId"] == job["seriesId"]]
        ev.append(("ProviderSeriesEvent", {"provider": provider}))
        ev.append(("ProviderBookEvent", {"provider": provider, "totalBooks": len(books), "bookProgress": len(books)}))
        ev.append(("ProviderCompletedEvent", {"provider": provider}))
        ev.append(("PostProcessingStartEvent", {}))
        komf_apply(s, provider, job["_pid"] or str(h(title) % 100000))
        job.update(status="COMPLETED")
    job["finishedAt"] = now_iso()
    job["_ended"] = time.time()
    print(f"  komf: operazione {job['_kind']} su {job['seriesId']} -> {job['status']}", flush=True)


def is_komf_path(path):
    return path.startswith("/api/komga/") or path == "/api/jobs" or path.startswith("/api/jobs/")


# ----------------------------------------------------------------------------- GitHub finto (aggiornamenti)
RELEASE = {"dir": None, "tag": "v1.3.1"}
RELEASE_NOTES = """## What's new

- **Test update** served by the mock server
  - Nested detail with `code`
- Second item, see the [release page](https://github.com/Solaire97/komga-reader-windows/releases)

## Install

- **Windows**: download `KomgaReader.exe` and run it.
"""


ASSET_RE = re.compile(r"KomgaReader(?:-Setup)?\.exe|KomgaReader\.apk|komga-reader_[\d.]+_amd64\.deb|komga-reader-[\d.]+-\d+-x86_64\.pkg\.tar\.zst")


def gh_release(host, variant):
    assets = []
    for name in sorted(os.listdir(RELEASE["dir"])):
        p = os.path.join(RELEASE["dir"], name)
        if not ASSET_RE.fullmatch(name) or not os.path.isfile(p):
            continue
        with open(p, "rb") as f:
            digest = hashlib.sha256(f.read()).hexdigest()
        if variant == "bad":
            digest = "0" * 64
        assets.append({"name": name, "size": os.path.getsize(p), "digest": "sha256:" + digest,
                       "browser_download_url": f"http://{host}/gh/download/{name}"})
    tag = RELEASE["tag"]
    return {"tag_name": tag, "name": f"Komga Reader {tag.lstrip('v')}", "body": RELEASE_NOTES, "prerelease": False,
            "html_url": f"https://github.com/Solaire97/komga-reader-windows/releases/tag/{tag}",
            "published_at": iso(NOW), "assets": assets}


# ----------------------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    server_version = "MockKomga/1.0"
    ui_dir = None
    require_auth = False
    komf_only = False

    def log_message(self, fmt, *args):
        pass

    # -- risposte
    def send(self, code, body=b"", ctype="application/json", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def svg(self, s):
        self.send(200, s, "image/svg+xml")

    def authorized(self):
        if not self.require_auth:
            return True
        if self.headers.get("X-API-Key") == API_KEY:
            return True
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Basic "):
            try:
                user, _, pw = base64.b64decode(auth[6:]).decode().partition(":")
                return user == EMAIL and pw == PASSWORD
            except Exception:
                return False
        return False

    def do_GET(self): self.dispatch("GET")
    def do_POST(self): self.dispatch("POST")
    def do_PATCH(self): self.dispatch("PATCH")
    def do_PUT(self): self.dispatch("PUT")
    def do_DELETE(self): self.dispatch("DELETE")

    def github(self, path):
        m = re.fullmatch(r"/gh/(?:(bad|none|limited)/)?releases/latest", path)
        if m:
            variant = m.group(1)
            if variant == "none":
                return self.send(404, {"message": "Not Found"})
            if variant == "limited":
                return self.send(403, {"message": "API rate limit exceeded"})
            return self.send(200, gh_release(self.headers.get("Host") or "127.0.0.1", variant))
        m = re.fullmatch(r"/gh/download/([^/]+)", path)
        if not m or not ASSET_RE.fullmatch(m.group(1)) or not os.path.isfile(os.path.join(RELEASE["dir"], m.group(1))):
            return self.send(404, b"", "text/plain")
        p = os.path.join(RELEASE["dir"], m.group(1))
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(os.path.getsize(p)))
        self.end_headers()
        with open(p, "rb") as f:   # a pezzi e con pause, per vedere l'avanzamento
            while chunk := f.read(512 * 1024):
                self.wfile.write(chunk)
                time.sleep(0.04)

    def body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def dispatch(self, method):
        url = urlparse(self.path)
        path = unquote(url.path)
        q = parse_qs(url.query)
        if path.startswith("/gh/") and RELEASE["dir"]:
            return self.github(path)
        if path.startswith("/komf/api/"):   # test nel browser: /komf/… come il proxy dell'app
            path = path[len("/komf"):]
        if is_komf_path(path):
            try:
                return self.komf(method, path, q)
            except Exception as e:
                return self.send(500, {"message": f"{type(e).__name__} :{e}"})
        if self.komf_only:
            return self.send(404, b"", "text/plain")
        if not path.startswith("/api/"):
            return self.static(path)
        if not self.authorized():
            return self.send(401, {"error": "Unauthorized"}, extra={"WWW-Authenticate": 'Basic realm="Realm"'})
        try:
            with LOCK:
                self.api(method, path, q)
        except KeyError:
            self.send(404, {"error": "Not Found"})
        except Exception as e:
            self.send(500, {"error": str(e)})

    def static(self, path):
        if not self.ui_dir:
            return self.send(404, "no ui", "text/plain")
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        full = os.path.normpath(os.path.join(self.ui_dir, rel))
        if not full.startswith(os.path.normpath(self.ui_dir)) or not os.path.isfile(full):
            return self.send(404, "not found", "text/plain")
        ext = os.path.splitext(full)[1]
        ctype = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml"}.get(ext, "application/octet-stream")
        with open(full, "rb") as f:
            self.send(200, f.read(), ctype, {"Cache-Control": "no-cache"})

    def api(self, method, path, q):
        m = lambda rx: re.fullmatch(rx, path)
        host = f"http://{self.headers.get('Host')}"

        if path in ("/api/v2/users/me", "/api/v1/users/me"):
            return self.send(200, {"id": "u1", "email": EMAIL, "roles": ["ADMIN", "FILE_DOWNLOAD", "PAGE_STREAMING"], "sharedAllLibraries": True, "sharedLibrariesIds": [], "labelsAllow": [], "labelsExclude": []})
        if path == "/api/v1/client-settings/user/list":
            return self.send(200, CLIENT_SETTINGS_USER)
        if path == "/api/v1/client-settings/user" and method == "PATCH":
            for k, v in self.body_json().items():
                CLIENT_SETTINGS_USER[k] = {"value": v["value"]}
            print(f"  impostazioni utente: {CLIENT_SETTINGS_USER}", flush=True)
            return self.send(204)
        if path == "/api/v1/libraries":
            return self.send(200, [{"id": l["id"], "name": l["name"], "root": f"/data/{l['id']}", "unavailable": False} for l in LIBRARIES])
        if (r := m(r"/api/v1/libraries/([^/]+)/scan")) and method == "POST":
            return self.send(202, b"")

        # ---- serie
        if path in ("/api/v1/series", "/api/v1/series/new", "/api/v1/series/updated"):
            items = [s for s in SERIES]
            if "library_id" in q: items = [s for s in items if s["libraryId"] in q["library_id"]]
            if "search" in q: items = [s for s in items if q["search"][0].lower() in s["name"].lower()]
            if "status" in q: items = [s for s in items if s["metadata"]["status"] in q["status"]]
            if "genre" in q: items = [s for s in items if set(q["genre"]) & set(s["metadata"]["genres"])]
            if "tag" in q: items = [s for s in items if set(q["tag"]) & set(s["metadata"]["tags"])]
            if "publisher" in q: items = [s for s in items if s["metadata"]["publisher"] in q["publisher"]]
            if "read_status" in q: items = [s for s in items if series_read_status(s) in q["read_status"]]
            if q.get("oneshot") == ["false"]: items = [s for s in items if not s["oneshot"]]
            sort = q.get("sort") or (["createdDate,desc"] if path.endswith("/new") else ["lastModifiedDate,desc"] if path.endswith("/updated") else ["metadata.titleSort,asc"])
            items = sort_items(items, sort, SERIES_SORT)
            return self.send(200, paginate([series_dto(s) for s in items], q))
        if r := m(r"/api/v1/series/([^/]+)"):
            return self.send(200, series_dto(SERIES_BY_ID[r[1]]))
        if r := m(r"/api/v1/series/([^/]+)/thumbnail"):
            s = SERIES_BY_ID[r[1]]
            return self.svg(cover_svg(s["name"], s["metadata"]["publisher"], s["_hue"], 300, 450))
        if r := m(r"/api/v1/series/([^/]+)/books"):
            bs = series_books(r[1])
            if "read_status" in q: bs = [b for b in bs if read_status(b) in q["read_status"]]
            if q.get("sort", [""])[0].endswith("desc"): bs.reverse()
            return self.send(200, paginate([book_dto(b) for b in bs], q))
        if r := m(r"/api/v1/series/([^/]+)/collections"):
            return self.send(200, [c for c in COLLECTIONS if r[1] in c["seriesIds"]])
        if r := m(r"/api/v1/series/([^/]+)/read-progress"):
            for b in series_books(r[1]):
                if method == "POST": set_progress(b["id"], completed=True)
                elif method == "DELETE": PROGRESS.pop(b["id"], None)
            return self.send(204)
        if r := m(r"/api/v1/series/([^/]+)/file"):
            return self.zip_file(f"{SERIES_BY_ID[r[1]]['name']}.zip")

        # ---- libri
        if path in ("/api/v1/books", "/api/v1/books/latest"):
            items = list(BOOKS)
            if "library_id" in q: items = [b for b in items if b["libraryId"] in q["library_id"]]
            if "search" in q: items = [b for b in items if q["search"][0].lower() in (b["name"] + b["metadata"]["title"]).lower()]
            if "read_status" in q: items = [b for b in items if read_status(b) in q["read_status"]]
            sort = q.get("sort") or (["createdDate,desc"] if path.endswith("latest") else ["metadata.numberSort,asc"])
            items = sort_items(items, sort, BOOK_SORT)
            return self.send(200, paginate([book_dto(b) for b in items], q))
        if path == "/api/v1/books/ondeck":
            out = []
            for s in SERIES:
                bs = series_books(s["id"])
                st = [read_status(b) for b in bs]
                if "READ" in st and "IN_PROGRESS" not in st and "UNREAD" in st:
                    out.append(bs[st.index("UNREAD")])
            if "library_id" in q: out = [b for b in out if b["libraryId"] in q["library_id"]]
            return self.send(200, paginate([book_dto(b) for b in out], q))
        if r := m(r"/api/v1/books/([^/]+)"):
            return self.send(200, book_dto(BOOKS_BY_ID[r[1]]))
        if r := m(r"/api/v1/books/([^/]+)/thumbnail"):
            b = BOOKS_BY_ID[r[1]]
            return self.svg(cover_svg(b["seriesTitle"], b["metadata"]["title"], b["_hue"], 300, 450))
        if r := m(r"/api/v1/books/([^/]+)/pages"):
            b = BOOKS_BY_ID[r[1]]
            if b["_kind"] == "novel":
                return self.send(400, {"error": "Book is not a divina"})
            return self.send(200, [{"number": n, "fileName": f"{n:03d}.svg", "mediaType": "image/svg+xml", "width": page_dims(b, n)[0], "height": page_dims(b, n)[1], "sizeBytes": 50000, "size": "48.8 KiB"} for n in range(1, b["_pages"] + 1)])
        if r := m(r"/api/v1/books/([^/]+)/pages/(\d+)"):
            b = BOOKS_BY_ID[r[1]]
            n = int(r[2])
            if not 1 <= n <= b["_pages"]: raise KeyError
            return self.svg(page_svg(b, n))
        if r := m(r"/api/v1/books/([^/]+)/pages/(\d+)/thumbnail"):
            b = BOOKS_BY_ID[r[1]]
            return self.svg(page_svg(b, int(r[2])))
        if r := m(r"/api/v1/books/([^/]+)/(next|previous)"):
            b = BOOKS_BY_ID[r[1]]
            bs = series_books(b["seriesId"])
            i = bs.index(b) + (1 if r[2] == "next" else -1)
            if 0 <= i < len(bs):
                return self.send(200, book_dto(bs[i]))
            return self.send(404, {"error": "Not Found"})
        if r := m(r"/api/v1/books/([^/]+)/readlists"):
            return self.send(200, [rl for rl in READLISTS if r[1] in rl["bookIds"]])
        if r := m(r"/api/v1/books/([^/]+)/read-progress"):
            if method == "PATCH":
                body = self.body_json()
                set_progress(r[1], body.get("page"), body.get("completed"))
                print(f"  progresso {r[1]}: {PROGRESS[r[1]]['page']} {'(letto)' if PROGRESS[r[1]]['completed'] else ''}", flush=True)
            elif method == "DELETE":
                PROGRESS.pop(r[1], None)
            return self.send(204)
        if r := m(r"/api/v1/books/([^/]+)/file"):
            b = BOOKS_BY_ID[r[1]]
            return self.zip_file(b["url"].split("/")[-1])
        if r := m(r"/api/v1/books/([^/]+)/manifest(/epub)?"):
            return self.send(200, manifest(BOOKS_BY_ID[r[1]], host), "application/webpub+json")
        if r := m(r"/api/v1/books/([^/]+)/resource/(.+)"):
            b = BOOKS_BY_ID[r[1]]
            res = r[2]
            if res.endswith(".css"):
                return self.send(200, "body { font-family: serif; } h1 { color: #a33; }", "text/css")
            ch = re.search(r"chapter(\d+)\.xhtml", res)
            if ch:
                return self.send(200, chapter_xhtml(b, int(ch[1]) - 1), "application/xhtml+xml")
            raise KeyError
        if r := m(r"/api/v1/books/([^/]+)/progression"):
            if method == "PUT":
                body = self.body_json()
                PROGRESSION[r[1]] = body
                tot = body.get("locator", {}).get("locations", {}).get("totalProgression") or 0
                b = BOOKS_BY_ID[r[1]]
                set_progress(r[1], max(1, round(tot * b["media"]["pagesCount"])), completed=tot >= 0.999)
                return self.send(204)
            if r[1] in PROGRESSION:
                return self.send(200, PROGRESSION[r[1]])
            return self.send(204)

        # ---- collezioni e liste
        if path == "/api/v1/collections":
            items = [c for c in COLLECTIONS if "search" not in q or q["search"][0].lower() in c["name"].lower()]
            if "library_id" in q: items = [c for c in items if any(SERIES_BY_ID[i]["libraryId"] in q["library_id"] for i in c["seriesIds"])]
            return self.send(200, paginate(items, q))
        if r := m(r"/api/v1/collections/([^/]+)"):
            return self.send(200, next(c for c in COLLECTIONS if c["id"] == r[1]))
        if r := m(r"/api/v1/collections/([^/]+)/thumbnail"):
            c = next(c for c in COLLECTIONS if c["id"] == r[1])
            return self.svg(cover_svg(c["name"], "Collezione", h(c["id"]) % 360, 300, 450))
        if r := m(r"/api/v1/collections/([^/]+)/series"):
            c = next(c for c in COLLECTIONS if c["id"] == r[1])
            ss = [SERIES_BY_ID[i] for i in c["seriesIds"]]
            if "library_id" in q: ss = [x for x in ss if x["libraryId"] in q["library_id"]]
            return self.send(200, paginate([series_dto(x) for x in ss], q))
        if path == "/api/v1/readlists":
            items = [c for c in READLISTS if "search" not in q or q["search"][0].lower() in c["name"].lower()]
            if "library_id" in q: items = [c for c in items if any(BOOKS_BY_ID[i]["libraryId"] in q["library_id"] for i in c["bookIds"])]
            return self.send(200, paginate(items, q))
        if r := m(r"/api/v1/readlists/([^/]+)"):
            return self.send(200, next(c for c in READLISTS if c["id"] == r[1]))
        if r := m(r"/api/v1/readlists/([^/]+)/thumbnail"):
            c = next(c for c in READLISTS if c["id"] == r[1])
            return self.svg(cover_svg(c["name"], "Lista di lettura", h(c["id"]) % 360, 300, 450))
        if r := m(r"/api/v1/readlists/([^/]+)/books"):
            c = next(c for c in READLISTS if c["id"] == r[1])
            bs = [BOOKS_BY_ID[i] for i in c["bookIds"]]
            if "library_id" in q: bs = [x for x in bs if x["libraryId"] in q["library_id"]]
            return self.send(200, paginate([book_dto(x) for x in bs], q))
        if r := m(r"/api/v1/readlists/([^/]+)/books/([^/]+)/(next|previous)"):
            c = next(c for c in READLISTS if c["id"] == r[1])
            i = c["bookIds"].index(r[2]) + (1 if r[3] == "next" else -1)
            if 0 <= i < len(c["bookIds"]):
                return self.send(200, book_dto(BOOKS_BY_ID[c["bookIds"][i]]))
            return self.send(404, {"error": "Not Found"})
        raise KeyError(path)

    # -- Komf (nessuna autenticazione, come il vero Komf)
    def komf(self, method, path, q):
        m = lambda rx: re.fullmatch(rx, path)
        one = lambda k: (q.get(k) or [None])[0]
        if path == "/api/komga/media-server/connected":
            return self.send(200, {"success": True, "httpStatusCode": 200, "errorMessage": None})
        if path == "/api/komga/media-server/libraries":
            return self.send(200, [{"id": l["id"], "name": l["name"], "roots": [f"/data/{l['id']}"]} for l in LIBRARIES])
        if path == "/api/komga/metadata/providers":
            return self.send(200, list(KOMF_PROVIDERS))
        if path == "/api/komga/metadata/search":
            name = (one("name") or "").strip()
            if not name:
                return self.send(400, b"")
            time.sleep(0.8)
            if name.lower() == "zzz":
                return self.send(200, [])
            out = []
            for prov, suffix in [("MANGA_UPDATES", ""), ("ANILIST", ""), ("MANGADEX", ""), ("MANGA_UPDATES", " (Light Novel)"), ("ANILIST", ": Gaiden"), ("MANGADEX", " - Edizione Deluxe")]:
                rid = str(h(prov + name + suffix) % 100000)
                KOMF_RESULTS[rid] = name + suffix
                out.append({"url": f"https://example.com/{prov.lower()}/{rid}", "imageUrl": None, "title": name + suffix, "provider": prov, "resultId": rid})
            print(f"  komf: ricerca {name!r} -> {len(out)} risultati", flush=True)
            return self.send(200, out)
        if path == "/api/komga/metadata/series-cover":
            rid = one("providerSeriesId") or ""
            title = KOMF_RESULTS.get(rid, "Copertina")
            return self.svg(cover_svg(title, KOMF_PROVIDERS.get(one("provider"), "Komf"), h(rid) % 360, 300, 450))
        with LOCK:
            for j in KOMF_JOBS.values():
                komf_tick(j)
            if path == "/api/komga/metadata/identify" and method == "POST":
                b = self.body_json()
                job = komf_job(b["seriesId"], "identify", b["provider"], b["providerSeriesId"])
                print(f"  komf: identifica {b['seriesId']} con {b['provider']} {b['providerSeriesId']}", flush=True)
                return self.send(200, {"jobId": job["id"]})
            if (r := m(r"/api/komga/metadata/match/library/([^/]+)/series/([^/]+)")) and method == "POST":
                return self.send(200, {"jobId": komf_job(r[2], "match")["id"]})
            if (r := m(r"/api/komga/metadata/match/library/([^/]+)")) and method == "POST":
                for s in SERIES:
                    if s["libraryId"] == r[1]:
                        komf_job(s["id"], "match")
                print(f"  komf: identificazione automatica della libreria {r[1]}", flush=True)
                return self.send(202, b"")
            if (r := m(r"/api/komga/metadata/reset/library/([^/]+)/series/([^/]+)")) and method == "POST":
                komf_reset(SERIES_BY_ID[r[2]])
                print(f"  komf: reimposta {r[2]} (removeComicInfo={one('removeComicInfo')})", flush=True)
                return self.send(204)
            if (r := m(r"/api/komga/metadata/reset/library/([^/]+)")) and method == "POST":
                for s in SERIES:
                    if s["libraryId"] == r[1]:
                        komf_reset(s)
                print(f"  komf: reimposta la libreria {r[1]} (removeComicInfo={one('removeComicInfo')})", flush=True)
                return self.send(204)
            if path == "/api/jobs":
                size = int(one("pageSize") or 1000)
                page = int(one("page") or 1)
                jobs = sorted(KOMF_JOBS.values(), key=lambda j: j["startedAt"], reverse=True)
                pub = [public(j) for j in jobs[(page - 1) * size: page * size]]
                return self.send(200, {"content": pub, "totalPages": max(1, math.ceil(len(jobs) / size)), "currentPage": page})
            if r := m(r"/api/jobs/([^/]+)"):
                job = KOMF_JOBS.get(r[1])
                return self.send(200, public(job)) if job else self.send(404, b"")
        if r := m(r"/api/jobs/([^/]+)/events"):
            # Come Komf: il flusso resta aperto finché l'operazione non finisce, poi si chiude.
            job = KOMF_JOBS.get(r[1])
            if not job or (job["_ended"] and time.time() - job["_ended"] > 1):
                return self.send(200, "event: EventStreamNotFoundEvent\ndata: \n\n", "text/event-stream")
            while True:
                with LOCK:
                    komf_tick(job)
                    if job["status"] != "RUNNING":
                        break
                time.sleep(0.2)
            text = "".join(f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in job["_events"])
            return self.send(200, text, "text/event-stream")
        return self.send(404, b"")

    def zip_file(self, name):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("LEGGIMI.txt", "File di prova generato da MockKomga.\n" * 2000)
        self.send(200, buf.getvalue(), "application/zip", {"Content-Disposition": f'attachment; filename="{name}"'})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=25699)
    ap.add_argument("--ui", default=None, help="cartella wwwroot da servire (test nel browser)")
    ap.add_argument("--require-auth", action="store_true")
    ap.add_argument("--komf-port", type=int, default=0, help="porta di un Komf finto separato (0 = nessuno)")
    ap.add_argument("--release-dir", default=None, help="cartella con KomgaReader.exe/.apk/.deb/.pkg.tar.zst per il GitHub finto")
    ap.add_argument("--release-tag", default="v1.3.1")
    a = ap.parse_args()
    RELEASE["dir"] = os.path.abspath(a.release_dir) if a.release_dir else None
    RELEASE["tag"] = a.release_tag
    Handler.ui_dir = os.path.abspath(a.ui) if a.ui else None
    Handler.require_auth = a.require_auth
    if a.komf_port:
        komf_handler = type("KomfHandler", (Handler,), {"komf_only": True, "server_version": "MockKomf/1.0"})
        komf_srv = ThreadingHTTPServer(("127.0.0.1", a.komf_port), komf_handler)
        threading.Thread(target=komf_srv.serve_forever, daemon=True).start()
        print(f"Komf finto in ascolto su http://127.0.0.1:{a.komf_port}", flush=True)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print(f"MockKomga in ascolto su http://127.0.0.1:{a.port}  (auth: {'sì' if a.require_auth else 'no'}, ui: {Handler.ui_dir})", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
