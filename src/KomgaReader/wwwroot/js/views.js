// Schermate principali dell'applicazione.
import { api, img } from './api.js';
import { call, platform } from './host.js';
import { state, prefs, savePrefs, ACCENTS, applyAppearance, resetReaderDefaults, pinnedLibraries, unpinnedLibraries } from './state.js';
import {
  esc, icon, plural, fmtBytes, fmtDate, timeAgo, STATUS, DIRECTION, FORMAT, authorsByRole, seriesTitle, bookTitle, bookNumber,
  seriesCard, bookCard, collectionCard, readlistCard, shelf, skeletonCards, emptyState, loader, errorState, toast, toastError,
  infiniteList, downloadBook, downloadSeries, confirmDialog, objCache, openReorderLibraries,
} from './ui.js';
import { readBook, readSeries, markBook, markSeries, pickBookToRead, openBookMenu, openSeriesMenu, go } from './actions.js';
import { komfSettingsCard, bindKomfSettings } from './komf.js';
import { updateSettingsCard, bindUpdateSettings, bindLoginUpdate, RELEASES_URL } from './update.js';

const PAGE_SIZE = 60;
const main = () => document.getElementById('main');

// ====================================================================== HOME
export async function homeView(el, params, ctx) {
  if (state.libraries.length && !pinnedLibraries().length) {
    el.innerHTML = emptyState({ iconName: 'pinOff', title: 'Nessuna libreria bloccata', text: 'Tutte le librerie sono nel gruppo «Di più». Puoi bloccarne una dal menu a 3 punti accanto al suo nome, o dal pannello Riordina.', action: '<button class="btn primary" id="reorder-libs">Riordina le librerie</button>' });
    el.querySelector('#reorder-libs').addEventListener('click', openReorderLibraries);
    return;
  }
  el.innerHTML = `<div id="hero-slot"><div class="hero" style="min-height:300px;background:var(--surface)"></div></div>
    <section class="shelf"><div class="shelf-head"><h2>Caricamento…</h2></div><div class="shelf-track">${skeletonCards(9)}</div></section>`;

  const opts = { size: 24 };
  const settled = await Promise.allSettled([
    api.books({ read_status: 'IN_PROGRESS', sort: 'readProgress.readDate,desc', media_status: 'READY', deleted: false, ...opts }),
    api.booksOnDeck(opts),
    api.booksLatest(opts).catch(() => api.books({ sort: 'createdDate,desc', deleted: false, ...opts })),
    api.seriesNew({ oneshot: false, deleted: false, ...opts }),
    api.seriesUpdated({ oneshot: false, deleted: false, ...opts }),
    api.books({ read_status: 'READ', sort: 'readProgress.readDate,desc', deleted: false, ...opts }),
  ]);
  if (!ctx.alive()) return;
  const [keep, deck, latest, newSeries, updated, recent] = settled.map((r) => (r.status === 'fulfilled' ? r.value?.content || [] : []));
  const firstError = settled.find((r) => r.status === 'rejected');
  if (firstError && settled.every((r) => r.status === 'rejected')) {
    el.innerHTML = errorState(firstError.reason);
    return;
  }

  if (!state.libraries.length) {
    el.innerHTML = emptyState({ iconName: 'library', title: 'Nessuna libreria disponibile', text: 'Il tuo account non ha accesso a nessuna libreria, oppure il server non ne contiene ancora. Aggiungile dall\'interfaccia web di Komga.', action: `<button class="btn" data-action="open-server">${icon('external')}Apri Komga nel browser</button>` });
    return;
  }

  let hero = '';
  if (keep.length) {
    const b = keep[0];
    const pages = b.media?.pagesCount || 1;
    const pct = Math.round(((b.readProgress?.page || 0) / pages) * 100);
    hero = `
    <div class="hero">
      <div class="hero-bg" style="background-image:url('${img.book(b)}')"></div>
      <div class="hero-inner">
        <a href="#/book/${b.id}"><img class="hero-cover" src="${img.book(b)}" alt=""></a>
        <div class="hero-text">
          <div class="eyebrow">Riprendi da dove eri rimasto</div>
          <h2>${esc(b.seriesTitle)}</h2>
          <div class="sub">${bookNumber(b) && !b.oneshot ? `#${esc(bookNumber(b))} · ` : ''}${esc(bookTitle(b))} · letto ${timeAgo(b.readProgress?.readDate || b.readProgress?.lastModified)}</div>
          <div class="hero-progress"><div class="bar"><i style="width:${pct}%"></i></div><span>Pagina ${b.readProgress?.page} di ${pages}</span></div>
          <div class="hero-actions">
            <button class="btn primary lg" data-action="read-book" data-id="${b.id}">${icon('play')}Continua a leggere</button>
            <a class="btn lg" href="#/series/${b.seriesId}">${icon('library')}Vai alla serie</a>
          </div>
        </div>
      </div>
    </div>`;
  } else if (newSeries.length || updated.length) {
    const s = newSeries[0] || updated[0];
    objCache.set(s.id, s);
    hero = `
    <div class="hero">
      <div class="hero-bg" style="background-image:url('${img.series(s)}')"></div>
      <div class="hero-inner">
        <a href="#/series/${s.id}"><img class="hero-cover" src="${img.series(s)}" alt=""></a>
        <div class="hero-text">
          <div class="eyebrow">Novità nella tua libreria</div>
          <h2>${esc(seriesTitle(s))}</h2>
          <div class="sub">${plural(s.booksCount, 'libro', 'libri')}${STATUS[s.metadata?.status] ? ` · ${STATUS[s.metadata.status]}` : ''}</div>
          ${s.metadata?.summary || s.booksMetadata?.summary ? `<p>${esc(s.metadata.summary || s.booksMetadata.summary)}</p>` : ''}
          <div class="hero-actions">
            <button class="btn primary lg" data-action="read-series" data-id="${s.id}">${icon('play')}Inizia a leggere</button>
            <a class="btn lg" href="#/series/${s.id}">${icon('info')}Dettagli</a>
          </div>
        </div>
      </div>
    </div>`;
  }

  const shelves = [];
  if (keep.length) shelves.push(shelf({ title: 'Continua a leggere', iconName: 'bookmark', body: keep.map((b, i) => bookCard(b, i, { showSeries: true })).join('') }));
  if (deck.length) shelves.push(shelf({ title: 'Prossimi da leggere', iconName: 'flame', body: deck.map((b, i) => bookCard(b, i, { showSeries: true })).join('') }));
  if (latest.length) shelves.push(shelf({ title: 'Libri aggiunti di recente', iconName: 'sparkle', body: latest.map((b, i) => bookCard(b, i, { showSeries: true })).join('') }));
  if (newSeries.length) shelves.push(shelf({ title: 'Nuove serie', iconName: 'library', moreHref: '#/libraries/all?sort=createdDate,desc', body: newSeries.map((s, i) => seriesCard(s, i)).join('') }));
  if (updated.length) shelves.push(shelf({ title: 'Serie aggiornate', iconName: 'refresh', moreHref: '#/libraries/all?sort=lastModifiedDate,desc', body: updated.map((s, i) => seriesCard(s, i)).join('') }));
  if (recent.length) shelves.push(shelf({ title: 'Letti di recente', iconName: 'clock', body: recent.map((b, i) => bookCard(b, i, { showSeries: true })).join('') }));

  el.innerHTML = hero + (shelves.join('') || emptyState({ iconName: 'book', title: 'La tua libreria è vuota', text: 'Quando Komga avrà analizzato dei libri li troverai qui.' }));
}

// ====================================================================== LIBRERIA
const SERIES_SORTS = [
  ['metadata.titleSort,asc', 'Titolo (A → Z)'],
  ['metadata.titleSort,desc', 'Titolo (Z → A)'],
  ['createdDate,desc', 'Aggiunte di recente'],
  ['lastModifiedDate,desc', 'Aggiornate di recente'],
  ['booksMetadata.releaseDate,desc', 'Più recenti (uscita)'],
  ['booksMetadata.releaseDate,asc', 'Meno recenti (uscita)'],
  ['booksCount,desc', 'Numero di libri'],
];
const READ_FILTERS = [['', 'Tutte'], ['UNREAD', 'Da leggere'], ['IN_PROGRESS', 'In corso'], ['READ', 'Lette']];

export async function libraryView(el, params, ctx) {
  const id = params.id;
  const lib = id === 'all' ? null : state.libraries.find((l) => l.id === id);
  if (id !== 'all' && !lib) {
    el.innerHTML = emptyState({ iconName: 'alert', title: 'Libreria non trovata' });
    return;
  }
  const tab = params.query.get('tab') || 'series';
  const f = prefs.libraryFilters[id] || (prefs.libraryFilters[id] = { sort: 'metadata.titleSort,asc', read: '', status: '' });
  const extra = {};
  for (const k of ['genre', 'tag', 'publisher', 'author']) if (params.query.get(k)) extra[k] = params.query.get(k);
  const sortOverride = params.query.get('sort');
  const sort = sortOverride || f.sort;
  const extraChips = Object.entries(extra).map(([k, v]) => `<a class="chip accent" href="#/libraries/${id}" title="Rimuovi filtro">${esc({ genre: 'Genere', tag: 'Tag', publisher: 'Editore', author: 'Autore' }[k])}: ${esc(v)} ${icon('close')}</a>`).join('');
  const base = `#/libraries/${id}`;

  el.innerHTML = `
    <div class="page-head">
      <div class="grow">
        <div class="eyebrow">${lib ? (unpinnedLibraries().some((l) => l.id === lib.id) ? 'Libreria · in «Di più»' : 'Libreria') : (unpinnedLibraries().length ? 'Librerie bloccate' : 'Tutte le librerie')}</div>
        <h1>${esc(lib ? lib.name : 'La tua collezione')}<span class="count-pill" id="lib-count">…</span></h1>
      </div>
      <div class="segmented">
        <button class="${tab === 'series' ? 'on' : ''}" data-tab="series">${icon('library')}Serie</button>
        <button class="${tab === 'collections' ? 'on' : ''}" data-tab="collections">${icon('stack')}Collezioni</button>
        <button class="${tab === 'readlists' ? 'on' : ''}" data-tab="readlists">${icon('list')}Liste di lettura</button>
      </div>
      ${state.isAdmin && lib ? `<button class="btn" id="scan-btn" title="Cerca nuovi file nella libreria">${icon('refresh')}Scansiona</button>` : ''}
    </div>
    ${tab === 'series' ? `
    <div class="toolbar">
      <div class="filter-chips">${READ_FILTERS.map(([v, l]) => `<button class="chip${f.read === v ? ' on' : ''}" data-read="${v}">${l}</button>`).join('')}</div>
      ${extraChips}
      <div class="grow"></div>
      <select class="select" id="status-sel" title="Stato della serie">
        <option value="">Qualsiasi stato</option>
        ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
      <select class="select" id="sort-sel" title="Ordinamento">
        ${SERIES_SORTS.map(([k, v]) => `<option value="${k}" ${sort === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
    </div>` : '<div style="height:6px"></div>'}
    <div class="grid" id="grid">${skeletonCards(18)}</div>
    <div class="sentinel load-more" id="sentinel"></div>`;

  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => go(`${base}${b.dataset.tab === 'series' ? '' : `?tab=${b.dataset.tab}`}`)));
  el.querySelectorAll('[data-read]').forEach((b) => b.addEventListener('click', () => { f.read = b.dataset.read; savePrefs(); ctx.rerender(); }));
  el.querySelector('#status-sel')?.addEventListener('change', (e) => { f.status = e.target.value; savePrefs(); ctx.rerender(); });
  el.querySelector('#sort-sel')?.addEventListener('change', (e) => {
    f.sort = e.target.value;
    savePrefs();
    if (sortOverride) go(base); else ctx.rerender();
  });
  el.querySelector('#scan-btn')?.addEventListener('click', async () => {
    try {
      await api.scanLibrary(lib.id);
      toast({ type: 'ok', title: 'Scansione avviata', sub: `Komga sta analizzando “${lib.name}”` });
    } catch (err) { toastError(err); }
  });

  const libParam = lib ? { library_id: lib.id } : {};
  const grid = el.querySelector('#grid');
  const count = el.querySelector('#lib-count');
  let fetchPage;
  let render;
  let emptyMsg;
  if (tab === 'collections') {
    fetchPage = (page) => api.collections({ ...libParam, page, size: PAGE_SIZE });
    render = collectionCard;
    emptyMsg = { iconName: 'stack', title: 'Nessuna collezione', text: 'Le collezioni raggruppano serie correlate. Puoi crearle dall\'interfaccia web di Komga.' };
  } else if (tab === 'readlists') {
    fetchPage = (page) => api.readlists({ ...libParam, page, size: PAGE_SIZE });
    render = readlistCard;
    emptyMsg = { iconName: 'list', title: 'Nessuna lista di lettura', text: 'Le liste di lettura definiscono un ordine di lettura tra libri di serie diverse.' };
  } else {
    fetchPage = (page) => api.series({ ...libParam, ...extra, read_status: f.read, status: f.status, sort, deleted: false, page, size: PAGE_SIZE });
    render = seriesCard;
    emptyMsg = { iconName: 'search', title: 'Nessuna serie trovata', text: f.read || f.status || Object.keys(extra).length ? 'Prova a cambiare i filtri.' : 'Questa libreria non contiene ancora serie.' };
  }
  const list = infiniteList({
    container: grid, sentinel: el.querySelector('#sentinel'), root: main(), fetchPage, render,
    onTotal: (n) => { count.textContent = n ?? ''; },
    onEmpty: () => { grid.outerHTML = emptyState(emptyMsg); },
  });
  ctx.onCleanup(() => list.destroy());
  ctx.onRestore((y) => list.fill(y));
}

// ====================================================================== SERIE
export async function seriesView(el, params, ctx) {
  el.classList.add('flush');
  el.innerHTML = loader();
  const id = params.id;
  const [s, booksPage, collections] = await Promise.all([
    api.seriesOne(id),
    api.seriesBooks(id, { unpaged: true, sort: 'metadata.numberSort,asc', deleted: false }),
    api.seriesCollections(id).catch(() => []),
  ]);
  if (!ctx.alive()) return;
  objCache.set(s.id, s);
  const books = booksPage.content || [];
  const m = s.metadata || {};
  const bm = s.booksMetadata || {};
  const total = s.booksCount || books.length;
  const read = s.booksReadCount || 0;
  const allRead = total > 0 && read >= total;
  const target = pickBookToRead(books);
  const lib = state.libraries.find((l) => l.id === s.libraryId);
  const summary = m.summary || bm.summary || '';
  const year = bm.releaseDate ? new Date(bm.releaseDate).getFullYear() : '';
  const credits = authorsByRole(bm.authors);

  let primary = '';
  if (target) {
    const rp = target.readProgress;
    const label = rp && !rp.completed
      ? `Continua${books.length > 1 ? ` #${esc(bookNumber(target))}` : ''} · p. ${rp.page}`
      : allRead ? 'Rileggi' : read > 0 ? `Leggi #${esc(bookNumber(target))}` : 'Inizia a leggere';
    primary = `<button class="btn primary lg" data-action="read-book" data-id="${target.id}">${icon('play')}${label}</button>`;
  }

  const chips = [
    m.status && `<span class="chip ${m.status === 'ONGOING' ? 'ok' : m.status === 'ENDED' ? 'accent' : 'warn'}">${STATUS[m.status] || m.status}</span>`,
    year && `<span class="chip">${year}</span>`,
    `<span class="chip">${s.oneshot ? 'Volume unico' : plural(total, 'libro', 'libri')}${m.totalBookCount && m.totalBookCount > total ? ` su ${m.totalBookCount}` : ''}</span>`,
    m.publisher && `<a class="chip" href="#/libraries/all?publisher=${encodeURIComponent(m.publisher)}">${esc(m.publisher)}</a>`,
    m.ageRating && `<span class="chip">${m.ageRating}+</span>`,
    m.language && `<span class="chip">${esc(m.language.toUpperCase())}</span>`,
    m.readingDirection && DIRECTION[m.readingDirection] && `<span class="chip muted">${icon('arrows')}${DIRECTION[m.readingDirection]}</span>`,
  ].filter(Boolean).join('');

  const tags = [
    ...(m.genres || []).map((g) => `<a class="chip accent" href="#/libraries/all?genre=${encodeURIComponent(g)}">${esc(g)}</a>`),
    ...[...new Set([...(m.tags || []), ...(bm.tags || [])])].map((t) => `<a class="chip muted" href="#/libraries/all?tag=${encodeURIComponent(t)}">#${esc(t)}</a>`),
  ].join('');

  const links = (m.links || []).map((l) => `<button class="chip" data-ext="${esc(l.url)}">${icon('external')}${esc(l.label || l.url)}</button>`).join('');

  el.innerHTML = `
  <div class="detail-hero">
    <div class="hero-bg" style="background-image:url('${img.series(s)}')"></div>
    <div class="detail-grid">
      <img class="detail-cover" src="${img.series(s)}" alt="">
      <div class="detail-info">
        <div class="crumbs">${lib ? `<a href="#/libraries/${lib.id}">${esc(lib.name)}</a>` : ''}</div>
        <h1>${esc(seriesTitle(s))}</h1>
        <div class="chips">${chips}</div>
        ${total > 0 ? `<div class="progress-line"><div class="bar"><i style="width:${Math.round((read / total) * 100)}%"></i></div><span>${read} di ${total} letti</span></div>` : ''}
        <div class="actions">
          ${primary}
          ${allRead
            ? `<button class="btn lg" id="mark-unread">${icon('eyeOff')}Segna come non letta</button>`
            : `<button class="btn lg" id="mark-read">${icon('check')}Segna come letta</button>`}
          <button class="icon-btn outlined" id="dl-series" title="Scarica la serie (.zip)" style="width:48px;height:48px">${icon('download')}</button>
          <button class="icon-btn outlined" id="series-more" title="Altre azioni" style="width:48px;height:48px">${icon('more')}</button>
        </div>
        ${summary ? `<p class="summary clamp" id="summary">${esc(summary)}</p><button class="link-btn" id="more-sum" hidden>Mostra di più</button>` : ''}
        ${credits.size ? `<dl class="credits">${[...credits].map(([r, names]) => `<dt>${esc(r)}</dt><dd>${names.map(esc).join(', ')}</dd>`).join('')}</dl>` : ''}
        ${tags ? `<div class="chips" style="margin-top:18px;margin-bottom:0">${tags}</div>` : ''}
        ${links ? `<div class="chips" style="margin-top:12px;margin-bottom:0">${links}</div>` : ''}
        ${collections.length ? `<div class="chips" style="margin-top:12px;margin-bottom:0">${collections.map((c) => `<a class="chip" href="#/collections/${c.id}">${icon('stack')}${esc(c.name)}</a>`).join('')}</div>` : ''}
      </div>
    </div>
  </div>
  <section class="section">
    <div class="section-head">
      <h2>Libri<span class="count-pill">${books.length}</span></h2>
      <div class="grow"></div>
      <div class="filter-chips" id="book-filter">
        <button class="chip on" data-f="all">Tutti</button><button class="chip" data-f="unread">Da leggere</button><button class="chip" data-f="read">Letti</button>
      </div>
      <button class="icon-btn outlined" id="order-btn" title="Inverti ordine">${icon('sort')}</button>
      <div class="segmented">
        <button data-view="grid" class="${prefs.seriesView !== 'list' ? 'on' : ''}" title="Griglia">${icon('grid')}</button>
        <button data-view="list" class="${prefs.seriesView === 'list' ? 'on' : ''}" title="Elenco">${icon('rows')}</button>
      </div>
    </div>
    <div id="books"></div>
  </section>`;

  // Riassunto espandibile
  const sum = el.querySelector('#summary');
  const moreBtn = el.querySelector('#more-sum');
  if (sum && sum.scrollHeight > sum.clientHeight + 4) {
    moreBtn.hidden = false;
    moreBtn.addEventListener('click', () => {
      const clamped = sum.classList.toggle('clamp');
      moreBtn.textContent = clamped ? 'Mostra di più' : 'Mostra di meno';
    });
  }
  el.querySelectorAll('[data-ext]').forEach((b) => b.addEventListener('click', () => call('openExternal', { url: b.dataset.ext })));
  el.querySelector('#mark-read')?.addEventListener('click', () => markSeries(s, true));
  el.querySelector('#mark-unread')?.addEventListener('click', () => markSeries(s, false));
  el.querySelector('#dl-series').addEventListener('click', () => downloadSeries(s));
  el.querySelector('#series-more').addEventListener('click', (e) => openSeriesMenu(e.currentTarget, s));

  let filter = 'all';
  let desc = false;
  const box = el.querySelector('#books');
  const renderBooks = () => {
    let list = books.filter((b) => filter === 'all' || (filter === 'read' ? b.readProgress?.completed : !b.readProgress?.completed));
    if (desc) list = [...list].reverse();
    if (!list.length) {
      box.innerHTML = emptyState({ iconName: 'book', title: filter === 'read' ? 'Nessun libro letto' : filter === 'unread' ? 'Hai letto tutto!' : 'Nessun libro' });
      return;
    }
    if (prefs.seriesView === 'list') {
      box.innerHTML = `<div class="list">${list.map((b) => bookRow(b)).join('')}</div>`;
    } else {
      box.innerHTML = `<div class="grid">${list.map((b, i) => bookCard(b, i)).join('')}</div>`;
    }
  };
  el.querySelectorAll('#book-filter [data-f]').forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.f;
    el.querySelectorAll('#book-filter [data-f]').forEach((x) => x.classList.toggle('on', x === b));
    renderBooks();
  }));
  el.querySelector('#order-btn').addEventListener('click', () => { desc = !desc; renderBooks(); });
  el.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    prefs.seriesView = b.dataset.view;
    savePrefs();
    el.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('on', x === b));
    renderBooks();
  }));
  renderBooks();
}

function navBtn(b, ic, label) {
  return b
    ? `<a class="icon-btn outlined" href="#/book/${b.id}" title="${label}: ${esc(bookTitle(b))}" style="width:48px;height:48px">${icon(ic)}</a>`
    : `<span class="icon-btn outlined" style="width:48px;height:48px;opacity:.3" title="${label}: nessuno">${icon(ic)}</span>`;
}

function bookRow(b, { rl = '' } = {}) {
  objCache.set(b.id, b);
  const pages = b.media?.pagesCount || 0;
  const rp = b.readProgress;
  const pct = rp ? (rp.completed ? 100 : Math.round((rp.page / pages) * 100)) : 0;
  return `
  <a class="list-row" href="#/book/${b.id}">
    <div class="num">${esc(bookNumber(b))}</div>
    <img src="${img.book(b)}" alt="" loading="lazy">
    <div class="grow"><b>${esc(bookTitle(b))}</b><small>${plural(pages, 'pagina', 'pagine')}${b.metadata?.releaseDate ? ` · ${fmtDate(b.metadata.releaseDate)}` : ''} · ${FORMAT(b)} · ${esc(b.size || '')}</small></div>
    <div class="mini-bar">${rp ? `<div class="bar" title="${rp.completed ? 'Letto' : `Pagina ${rp.page} di ${pages}`}"><i style="width:${pct}%"></i></div>` : '<small>Da leggere</small>'}</div>
    <button class="icon-btn sm" data-action="read-book" data-id="${b.id}" ${rl ? `data-rl="${rl}"` : ''} title="Leggi">${icon('play')}</button>
    <button class="icon-btn sm card-menu-btn" style="position:static;opacity:1;background:transparent" data-action="book-menu" data-id="${b.id}" title="Altre azioni">${icon('more')}</button>
  </a>`;
}

// ====================================================================== LIBRO
export async function bookView(el, params, ctx) {
  el.classList.add('flush');
  el.innerHTML = loader();
  const id = params.id;
  const b = await api.book(id);
  const [prev, next, readlists] = await Promise.all([
    api.bookPrevious(id).catch(() => null),
    api.bookNext(id).catch(() => null),
    api.bookReadlists(id).catch(() => []),
  ]);
  if (!ctx.alive()) return;
  objCache.set(b.id, b);
  const m = b.metadata || {};
  const pages = b.media?.pagesCount || 0;
  const rp = b.readProgress;
  const inProgress = rp && !rp.completed;
  const lib = state.libraries.find((l) => l.id === b.libraryId);
  const credits = authorsByRole(m.authors);
  const ready = b.media?.status === 'READY';
  const fileName = (b.url || '').split(/[\\/]/).pop();

  const facts = [
    ['Formato', FORMAT(b)],
    ['Pagine', pages || '—'],
    ['Dimensione', b.size || fmtBytes(b.sizeBytes)],
    m.releaseDate && ['Data di uscita', fmtDate(m.releaseDate)],
    ['Aggiunto il', fmtDate(b.created)],
    m.isbn && ['ISBN', m.isbn],
    rp && ['Ultima lettura', timeAgo(rp.readDate || rp.lastModified)],
    fileName && ['File', fileName],
  ].filter(Boolean);

  el.innerHTML = `
  <div class="detail-hero">
    <div class="hero-bg" style="background-image:url('${img.book(b)}')"></div>
    <div class="detail-grid">
      <img class="detail-cover" src="${img.book(b)}" alt="">
      <div class="detail-info">
        <div class="crumbs">${lib ? `<a href="#/libraries/${lib.id}">${esc(lib.name)}</a> ${icon('right')}` : ''}<a href="#/series/${b.seriesId}">${esc(b.seriesTitle)}</a></div>
        <h1>${esc(bookTitle(b))}</h1>
        <div class="chips">
          ${bookNumber(b) && !b.oneshot ? `<span class="chip accent">#${esc(bookNumber(b))}</span>` : ''}
          ${rp?.completed ? `<span class="chip ok">${icon('check')}Letto</span>` : inProgress ? `<span class="chip warn">In lettura</span>` : '<span class="chip">Da leggere</span>'}
          ${!ready ? `<span class="chip warn">${icon('alert')}${b.media?.status === 'ERROR' ? 'Errore di analisi' : b.media?.status === 'UNSUPPORTED' ? 'Formato non supportato' : 'Non ancora analizzato'}</span>` : ''}
        </div>
        ${inProgress ? `<div class="progress-line"><div class="bar"><i style="width:${Math.round((rp.page / pages) * 100)}%"></i></div><span>Pagina ${rp.page} di ${pages}</span></div>` : ''}
        <div class="actions">
          <button class="btn primary lg" data-action="read-book" data-id="${b.id}" ${ready ? '' : 'disabled'}>${icon('play')}${inProgress ? 'Continua' : rp?.completed ? 'Rileggi' : 'Leggi'}</button>
          ${inProgress ? `<button class="btn lg" id="restart">${icon('refresh')}Dall'inizio</button>` : ''}
          ${rp?.completed
            ? `<button class="btn lg" id="unread">${icon('eyeOff')}Segna come non letto</button>`
            : `<button class="btn lg" id="read">${icon('check')}Segna come letto</button>`}
          <button class="icon-btn outlined" id="dl" title="Scarica il file" style="width:48px;height:48px">${icon('download')}</button>
          <span style="width:8px"></span>
          ${navBtn(prev, 'left', 'Libro precedente')}
          ${navBtn(next, 'right', 'Libro successivo')}
        </div>
        ${m.summary ? `<p class="summary" style="margin-bottom:22px">${esc(m.summary)}</p>` : ''}
        <div class="facts">${facts.map(([k, v]) => `<div class="fact"><small>${k}</small><b>${esc(v)}</b></div>`).join('')}</div>
        ${credits.size ? `<dl class="credits" style="margin-top:0">${[...credits].map(([r, names]) => `<dt>${esc(r)}</dt><dd>${names.map(esc).join(', ')}</dd>`).join('')}</dl>` : ''}
        ${m.tags?.length ? `<div class="chips" style="margin-top:18px">${m.tags.map((t) => `<span class="chip muted">#${esc(t)}</span>`).join('')}</div>` : ''}
        ${readlists.length ? `<div class="chips" style="margin-top:12px">${readlists.map((r) => `<a class="chip" href="#/readlists/${r.id}">${icon('list')}${esc(r.name)}</a>`).join('')}</div>` : ''}
      </div>
    </div>
  </div>`;

  el.querySelector('#restart')?.addEventListener('click', () => readBook(b.id, { page: 1 }));
  el.querySelector('#read')?.addEventListener('click', () => markBook(b, true));
  el.querySelector('#unread')?.addEventListener('click', () => markBook(b, false));
  el.querySelector('#dl').addEventListener('click', () => downloadBook(b));
}

// ====================================================================== COLLEZIONI / LISTE
export async function collectionsView(el, params, ctx) {
  listPage(el, ctx, {
    eyebrow: 'Raccolte', title: 'Collezioni', iconName: 'stack',
    fetchPage: (page) => api.collections({ page, size: PAGE_SIZE }),
    render: collectionCard,
    empty: { iconName: 'stack', title: 'Nessuna collezione', text: 'Le collezioni raggruppano serie correlate. Puoi crearle dall\'interfaccia web di Komga.' },
  });
}

export async function readlistsView(el, params, ctx) {
  listPage(el, ctx, {
    eyebrow: 'Raccolte', title: 'Liste di lettura', iconName: 'list',
    fetchPage: (page) => api.readlists({ page, size: PAGE_SIZE }),
    render: readlistCard,
    empty: { iconName: 'list', title: 'Nessuna lista di lettura', text: 'Le liste di lettura definiscono un ordine di lettura tra libri di serie diverse.' },
  });
}

function listPage(el, ctx, { eyebrow, title, fetchPage, render, empty, headExtra = '', before = '' }) {
  el.innerHTML = `
    <div class="page-head"><div class="grow"><div class="eyebrow">${esc(eyebrow)}</div><h1>${esc(title)}<span class="count-pill" id="lp-count">…</span></h1></div>${headExtra}</div>
    ${before}
    <div class="grid" id="grid">${skeletonCards(12)}</div>
    <div class="sentinel load-more" id="sentinel"></div>`;
  const grid = el.querySelector('#grid');
  const list = infiniteList({
    container: grid, sentinel: el.querySelector('#sentinel'), root: main(), fetchPage, render,
    onTotal: (n) => { el.querySelector('#lp-count').textContent = n ?? ''; },
    onEmpty: () => { grid.outerHTML = emptyState(empty); },
  });
  ctx.onCleanup(() => list.destroy());
  ctx.onRestore((y) => list.fill(y));
  return list;
}

export async function collectionView(el, params, ctx) {
  const c = await api.collection(params.id);
  if (!ctx.alive()) return;
  listPage(el, ctx, {
    eyebrow: 'Collezione', title: c.name,
    fetchPage: (page) => api.collectionSeries(c.id, { page, size: PAGE_SIZE, deleted: false }),
    render: seriesCard,
    empty: { iconName: 'stack', title: 'Collezione vuota' },
  });
}

export async function readlistView(el, params, ctx) {
  const r = await api.readlist(params.id);
  const all = await api.readlistBooks(r.id, { unpaged: true });
  if (!ctx.alive()) return;
  const books = all.content || [];
  const target = pickBookToRead(books);
  const done = books.filter((b) => b.readProgress?.completed).length;
  el.innerHTML = `
    <div class="page-head">
      <div class="grow">
        <div class="eyebrow">Lista di lettura</div>
        <h1>${esc(r.name)}<span class="count-pill">${books.length}</span></h1>
        ${r.summary ? `<p class="summary" style="margin-top:10px">${esc(r.summary)}</p>` : ''}
      </div>
      ${target ? `<button class="btn primary lg" data-action="read-book" data-id="${target.id}" data-rl="${r.id}">${icon('play')}${done ? 'Continua la lista' : 'Inizia la lista'}</button>` : ''}
    </div>
    ${books.length ? `<div class="progress-line"><div class="bar"><i style="width:${Math.round((done / books.length) * 100)}%"></i></div><span>${done} di ${books.length} letti</span></div>` : ''}
    <div class="grid">${books.map((b, i) => bookCard(b, i, { showSeries: true, rl: r.id })).join('')}</div>
    ${books.length ? '' : emptyState({ iconName: 'list', title: 'Lista vuota' })}`;
}

// ====================================================================== RICERCA
export async function searchView(el, params, ctx) {
  const q = params.query.get('q') || '';
  el.innerHTML = `<div class="page-head"><div class="grow"><div class="eyebrow">Ricerca</div><h1>“${esc(q)}”</h1></div></div>${loader()}`;
  if (!q.trim()) { el.innerHTML = emptyState({ iconName: 'search', title: 'Cosa vuoi leggere?', text: 'Scrivi nella barra in alto per cercare serie, libri, collezioni e liste di lettura.' }); return; }
  const [series, books, cols, rls] = await Promise.all([
    api.series({ search: q, allLibraries: true, size: 48, deleted: false }).catch(() => ({ content: [] })),
    api.books({ search: q, allLibraries: true, size: 48, deleted: false }).catch(() => ({ content: [] })),
    api.collections({ search: q, allLibraries: true, size: 24 }).catch(() => ({ content: [] })),
    api.readlists({ search: q, allLibraries: true, size: 24 }).catch(() => ({ content: [] })),
  ]);
  if (!ctx.alive()) return;
  const section = (title, items, render, total) => (items.length ? `
    <section style="margin-bottom:38px"><div class="section-head"><h2>${title}<span class="count-pill">${total ?? items.length}</span></h2></div>
    <div class="grid">${items.map(render).join('')}</div></section>` : '');
  const body = section('Serie', series.content, seriesCard, series.totalElements)
    + section('Libri', books.content, (b, i) => bookCard(b, i, { showSeries: true }), books.totalElements)
    + section('Collezioni', cols.content, collectionCard, cols.totalElements)
    + section('Liste di lettura', rls.content, readlistCard, rls.totalElements);
  el.innerHTML = `<div class="page-head"><div class="grow"><div class="eyebrow">Risultati della ricerca</div><h1>“${esc(q)}”</h1></div></div>`
    + (body || emptyState({ iconName: 'search', title: 'Nessun risultato', text: `Non ho trovato nulla per “${q}”. Prova con un altro termine.` }));
  // Memorizza le ricerche recenti
  prefs.recentSearches = [q, ...prefs.recentSearches.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  savePrefs();
}

// ====================================================================== IMPOSTAZIONI
export async function settingsView(el, params, ctx) {
  const r = prefs.reader;
  const seg = (name, value, options) => `<div class="segmented" data-seg="${name}">${options.map(([v, l, ic]) => `<button data-v="${v}" class="${String(value) === String(v) ? 'on' : ''}">${ic ? icon(ic) : ''}${l}</button>`).join('')}</div>`;
  const tog = (name, checked) => `<label class="toggle"><input type="checkbox" data-tog="${name}" ${checked ? 'checked' : ''}><span></span></label>`;
  const row = (title, sub, control) => `<div class="set-row"><div class="label"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</div>${control}</div>`;
  const kb = (keys, what) => `<div class="keys">${keys.map((k) => `<span class="kbd">${k}</span>`).join('')}</div><div>${what}</div>`;
  const profiles = state.host?.profiles || [];
  const user = state.user || {};

  el.innerHTML = `
  <div class="page-head"><div class="grow"><div class="eyebrow">Preferenze</div><h1>Impostazioni</h1></div></div>
  <div class="settings">
    ${updateSettingsCard(tog)}

    <div class="set-card">
      <h3>${icon('palette')}Aspetto</h3>
      ${row('Colore principale', 'Il colore d\'accento di tutta l\'interfaccia', `<div class="swatches">${Object.entries(ACCENTS).map(([k, [a, b, n]]) => `<button class="swatch${prefs.accent === k ? ' on' : ''}" data-accent="${k}" title="${n}" style="background:linear-gradient(135deg,${a},${b})"></button>`).join('')}</div>`)}
      ${row('Dimensione copertine', 'Quanto sono grandi le card nelle griglie', seg('cardSize', prefs.cardSize, [['s', 'Piccole'], ['m', 'Medie'], ['l', 'Grandi']]))}
      ${row('Animazioni', 'Transizioni ed effetti di movimento', tog('animations', prefs.animations))}
    </div>

    <div class="set-card">
      <h3>${icon('book')}Lettore — impostazioni predefinite</h3>
      ${row('Modalità di lettura', 'Le modifiche fatte durante la lettura valgono solo per quella serie', seg('reader.mode', r.mode, [['single', 'Singola', 'file'], ['double', 'Doppia', 'columns'], ['webtoon', 'Webtoon', 'scroll']]))}
      ${row('Direzione di lettura', 'Destra → sinistra per i manga', seg('reader.dir', r.dir, [['ltr', 'Sinistra → destra'], ['rtl', 'Destra → sinistra']]))}
      ${row('Rispetta la direzione della serie', 'Usa la direzione indicata nei metadati di Komga (manga, webtoon…)', tog('reader.respectSeriesDirection', r.respectSeriesDirection))}
      ${row('Adattamento pagina', '', seg('reader.fit', r.fit, [['screen', 'Schermo'], ['width', 'Larghezza'], ['height', 'Altezza'], ['original', 'Originale']]))}
      ${row('Sfondo', '', seg('reader.bg', r.bg, [['black', 'Nero'], ['gray', 'Grigio'], ['white', 'Bianco'], ['theme', 'Tema']]))}
      ${row('Copertina da sola', 'In doppia pagina mostra la prima pagina da sola', tog('reader.coverAlone', r.coverAlone))}
      ${row('Zone di clic', 'Clic sui lati della pagina per sfogliare', tog('reader.clickZones', r.clickZones))}
      ${row('Animazione cambio pagina', '', tog('reader.pageAnim', r.pageAnim))}
      ${row('Nascondi automaticamente i controlli', '', tog('reader.autoHideUi', r.autoHideUi))}
      ${row('Larghezza webtoon', `<span id="wtw">${r.webtoonWidth}%</span> della finestra`, `<input type="range" class="range" min="30" max="100" step="5" value="${r.webtoonWidth}" data-range="reader.webtoonWidth">`)}
      ${row('Spazio tra le pagine (webtoon)', '', tog('reader.webtoonGap', r.webtoonGap))}
      ${row('Pagine da precaricare', '<span id="prl">' + r.preload + '</span> pagine in anticipo', `<input type="range" class="range" min="1" max="10" step="1" value="${r.preload}" data-range="reader.preload">`)}
      ${row('Ripristina', 'Riporta il lettore alle impostazioni iniziali e dimentica quelle per serie', `<button class="btn sm" id="reset-reader">${icon('refresh')}Ripristina</button>`)}
    </div>

    <div class="set-card">
      <h3>${icon('server')}Server</h3>
      ${row(esc(state.profileName || 'Server'), `${esc(state.serverUrl)} · ${esc(user.email || '')}${state.isAdmin ? ' · amministratore' : ''}`, `<div style="display:flex;gap:8px"><button class="btn sm" data-action="open-server">${icon('external')}Apri nel browser</button><button class="btn sm" id="switch-srv">${icon('server')}Cambia server</button><button class="btn sm danger" id="logout">${icon('logout')}Esci</button></div>`)}
      ${profiles.length > 1 ? profiles.filter((p) => p.id !== state.host?.activeProfileId).map((p) => row(esc(p.name), esc(p.url), `<div style="display:flex;gap:8px"><button class="btn sm" data-use="${p.id}">Connetti</button><button class="icon-btn sm" data-del="${p.id}" title="Rimuovi">${icon('trash')}</button></div>`)).join('') : ''}
    </div>

    <div class="set-card">
      <h3>${icon('library')}Librerie</h3>
      ${row('Ordine e gruppo «Di più»', `${unpinnedLibraries().length ? `${plural(unpinnedLibraries().length, 'libreria sbloccata', 'librerie sbloccate')} in «Di più». ` : ''}${state.librarySettingsOnServer ? 'Salvato sul server: è lo stesso ordine dell\'interfaccia web di Komga.' : 'Salvato solo su questo dispositivo (il server non supporta le impostazioni dei client).'}`, `<button class="btn sm" id="reorder-libs">${icon('sort')}Riordina…</button>`)}
    </div>

    ${komfSettingsCard()}

    <div class="set-card">
      <h3>${icon('database')}Cache</h3>
      ${row('Copertine salvate sul disco', 'Rendono istantanee le griglie anche con connessioni lente', `<span class="chip" id="cache-size">…</span><button class="btn sm" id="clear-cache">${icon('trash')}Svuota</button>`)}
    </div>

    <div class="set-card">
      <h3>${icon('keyboard')}Scorciatoie da tastiera</h3>
      <div class="shortcuts">
        ${kb(['Ctrl', 'K'], 'Cerca')}
        ${kb(['Alt', '←'], 'Indietro')}
        ${kb(['→', '←'], 'Pagina successiva / precedente (segue la direzione di lettura)')}
        ${kb(['Spazio'], 'Avanti (scorre la pagina se è più alta dello schermo)')}
        ${kb(['Home', 'Fine'], 'Prima / ultima pagina')}
        ${kb(['[', ']'], 'Libro precedente / successivo')}
        ${kb(['F', 'F11'], 'Schermo intero')}
        ${kb(['D'], 'Cambia modalità (singola, doppia, webtoon)')}
        ${kb(['R'], 'Inverti direzione di lettura')}
        ${kb(['W'], 'Cambia adattamento pagina')}
        ${kb(['+', '−', '0'], 'Zoom (anche Ctrl + rotellina)')}
        ${kb(['T'], 'Miniature delle pagine')}
        ${kb(['M'], 'Mostra / nascondi i controlli')}
        ${kb(['Esc'], 'Chiudi il lettore')}
      </div>
    </div>

    <div class="set-card">
      <h3>${icon('info')}Informazioni</h3>
      ${row('Komga Reader', `Versione ${esc(state.host?.version || '')} · lettore per server <a href="#" data-extlink="https://komga.org" style="color:var(--accent)">Komga</a> · <a href="#" data-extlink="${RELEASES_URL}" style="color:var(--accent)">pagina delle release</a>`, '')}
    </div>
  </div>`;

  const setPath = (path, value) => {
    const keys = path.split('.');
    let o = prefs;
    while (keys.length > 1) o = o[keys.shift()];
    o[keys[0]] = value;
    savePrefs();
    applyAppearance();
  };
  el.querySelectorAll('[data-seg]').forEach((segEl) => segEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    segEl.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x === b));
    setPath(segEl.dataset.seg, b.dataset.v);
  }));
  el.querySelectorAll('[data-tog]').forEach((t) => t.addEventListener('change', () => setPath(t.dataset.tog, t.checked)));
  el.querySelectorAll('[data-range]').forEach((t) => t.addEventListener('input', () => {
    setPath(t.dataset.range, +t.value);
    el.querySelector('#wtw').textContent = `${prefs.reader.webtoonWidth}%`;
    el.querySelector('#prl').textContent = prefs.reader.preload;
  }));
  el.querySelectorAll('[data-accent]').forEach((b) => b.addEventListener('click', () => {
    setPath('accent', b.dataset.accent);
    el.querySelectorAll('[data-accent]').forEach((x) => x.classList.toggle('on', x === b));
  }));
  el.querySelectorAll('[data-extlink]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); call('openExternal', { url: a.dataset.extlink }); }));
  el.querySelector('#reorder-libs').addEventListener('click', openReorderLibraries);
  el.querySelector('#reset-reader').addEventListener('click', async () => {
    if (!await confirmDialog({ title: 'Ripristinare il lettore?', message: 'Le impostazioni del lettore torneranno quelle iniziali e verranno dimenticate le preferenze salvate per ogni serie.', confirmLabel: 'Ripristina' })) return;
    resetReaderDefaults();
    prefs.perSeries = {};
    savePrefs();
    ctx.rerender();
  });
  el.querySelector('#logout').addEventListener('click', async () => {
    if (!await confirmDialog({ title: 'Uscire dal server?', message: 'Le credenziali salvate per questo server resteranno disponibili nella schermata di accesso.', confirmLabel: 'Esci' })) return;
    window.dispatchEvent(new CustomEvent('kr:logout'));
  });
  el.querySelector('#switch-srv').addEventListener('click', () => window.dispatchEvent(new CustomEvent('kr:logout')));
  el.querySelectorAll('[data-use]').forEach((b) => b.addEventListener('click', () => window.dispatchEvent(new CustomEvent('kr:use-profile', { detail: b.dataset.use }))));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmDialog({ title: 'Rimuovere il server?', message: 'Verranno eliminate le credenziali salvate per questo server.', confirmLabel: 'Rimuovi', danger: true })) return;
    state.host = await call('deleteProfile', { id: b.dataset.del });
    ctx.rerender();
  }));
  bindKomfSettings(el, ctx);
  bindUpdateSettings(el);
  const sizeEl = el.querySelector('#cache-size');
  call('cacheInfo').then((r) => { sizeEl.textContent = fmtBytes(r?.bytes || 0); }).catch(() => { sizeEl.textContent = '—'; });
  el.querySelector('#clear-cache').addEventListener('click', async () => {
    const res = await call('clearCache');
    sizeEl.textContent = fmtBytes(0);
    toast({ type: 'ok', title: 'Cache svuotata', sub: `Liberati ${fmtBytes(res?.bytes || 0)}` });
  });
}

// ====================================================================== LOGIN
export function renderLogin(root, { host, onConnected, prefill = null, error = '' }) {
  const profiles = host?.profiles || [];
  let mode = prefill?.authType || 'basic';
  let showForm = !profiles.length || !!prefill;

  const draw = () => {
    root.innerHTML = `
    <div class="login">
      <div class="login-blob a"></div><div class="login-blob b"></div>
      <div class="login-card">
        <div class="login-side">
          <div class="brand"><img src="logo.png" alt=""><div class="brand-name">Komga<b>Reader</b></div></div>
          <h1>I tuoi fumetti, ovunque nella tua rete.</h1>
          <p>Collega il tuo server Komga e immergiti nella lettura di fumetti, manga e webtoon con un lettore veloce e curato.</p>
          <div class="feature-list">
            <div class="feature">${icon('book')}<div><b>Lettore completo</b>Pagina singola, doppia pagina, webtoon e manga da destra a sinistra.</div></div>
            <div class="feature">${icon('refresh')}<div><b>Avanzamento sincronizzato</b>Riprendi dallo stesso punto su ogni dispositivo.</div></div>
            <div class="feature">${icon('shield')}<div><b>Credenziali protette</b>${platform === 'android' ? 'Salvate cifrate con il Keystore di Android.' : platform === 'linux' ? 'Salvate nel portachiavi del sistema (o cifrate in un file solo tuo).' : 'Salvate cifrate con la protezione dati di Windows.'}</div></div>
          </div>
        </div>
        <div class="login-form">
          ${!showForm ? `
            <h2>Bentornato</h2>
            <div class="sub">Scegli il server a cui connetterti</div>
            ${error ? `<div class="form-error">${icon('alert')}<div>${esc(error)}</div></div>` : ''}
            <div class="profile-list">
              ${profiles.map((p) => `
                <div class="profile" data-profile="${p.id}">
                  <div class="srv-ico">${icon('server')}</div>
                  <div class="grow"><b>${esc(p.name)}</b><small>${esc(p.username || 'API key')} · ${esc(p.url)}</small></div>
                  <button class="icon-btn sm" data-del="${p.id}" title="Rimuovi">${icon('trash')}</button>
                  ${icon('right')}
                </div>`).join('')}
            </div>
            <button class="btn" id="add-srv" style="width:100%">${icon('server')}Aggiungi un altro server</button>
          ` : `
            <h2>${prefill ? 'Accedi a ' + esc(prefill.name) : 'Connettiti a Komga'}</h2>
            <div class="sub">${prefill ? 'Inserisci di nuovo le credenziali' : 'Inserisci l\'indirizzo del tuo server e le credenziali'}</div>
            <form id="login-form" autocomplete="off">
              <div class="field-row">
                <div class="field"><label>Indirizzo del server</label><input class="input" name="url" placeholder="http://192.168.1.10:25600" value="${esc(prefill?.url || '')}" required></div>
                <div class="field"><label>Nome (facoltativo)</label><input class="input" name="name" placeholder="Es. Casa" value="${esc(prefill?.name || '')}"></div>
              </div>
              <div class="field">
                <label>Metodo di accesso</label>
                <div class="segmented" id="auth-mode" style="width:fit-content">
                  <button type="button" data-m="basic" class="${mode === 'basic' ? 'on' : ''}">${icon('mail')}Email e password</button>
                  <button type="button" data-m="apikey" class="${mode === 'apikey' ? 'on' : ''}">${icon('key')}API key</button>
                </div>
              </div>
              <div id="basic-fields" ${mode === 'basic' ? '' : 'hidden'}>
                <div class="field"><label>Email</label><input class="input" name="username" type="email" placeholder="tu@esempio.it" value="${esc(prefill?.username || '')}"></div>
                <div class="field"><label>Password</label><input class="input" name="password" type="password" placeholder="••••••••"></div>
              </div>
              <div id="apikey-fields" ${mode === 'apikey' ? '' : 'hidden'}>
                <div class="field"><label>API key</label><input class="input" name="apiKey" type="password" placeholder="Generala in Komga: Account → API keys"></div>
              </div>
              <label class="check"><input type="checkbox" name="remember" checked><span class="box">${icon('check')}</span>Ricorda le credenziali su questo ${platform === 'android' ? 'dispositivo' : 'PC'}</label>
              <label class="check"><input type="checkbox" name="insecure" ${prefill?.insecure ? 'checked' : ''}><span class="box">${icon('check')}</span>Accetta certificati HTTPS non attendibili (autofirmati)</label>
              <div id="err">${error ? `<div class="form-error">${icon('alert')}<div>${esc(error)}</div></div>` : ''}</div>
              <div style="display:flex;gap:10px;margin-top:18px">
                ${profiles.length ? '<button type="button" class="btn ghost" id="back-list">Indietro</button>' : ''}
                <button class="btn primary lg" style="flex:1" id="connect">${icon('forward')}Connetti</button>
              </div>
            </form>
          `}
          <div class="login-foot" id="login-upd"></div>
        </div>
      </div>
    </div>`;

    bindLoginUpdate(root.querySelector('#login-upd'));
    root.querySelectorAll('[data-profile]').forEach((p) => p.addEventListener('click', async (e) => {
      if (e.target.closest('[data-del]')) return;
      const id = p.dataset.profile;
      p.style.opacity = '.6';
      p.insertAdjacentHTML('beforeend', '<div class="spinner"></div>');
      try {
        const st = await call('useProfile', { id });
        onConnected(st);
      } catch (err) {
        const prof = profiles.find((x) => x.id === id);
        if (err.code === 'need_password') { prefill = prof; showForm = true; error = err.message; mode = prof.authType; }
        else error = err.message;
        draw();
      }
    }));
    root.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!await confirmDialog({ title: 'Rimuovere il server?', message: 'Verranno eliminate le credenziali salvate.', confirmLabel: 'Rimuovi', danger: true })) return;
      host = await call('deleteProfile', { id: b.dataset.del });
      renderLogin(root, { host, onConnected });
    }));
    root.querySelector('#add-srv')?.addEventListener('click', () => { showForm = true; prefill = null; error = ''; draw(); });
    root.querySelector('#back-list')?.addEventListener('click', () => { showForm = false; prefill = null; error = ''; draw(); });
    root.querySelectorAll('#auth-mode [data-m]').forEach((b) => b.addEventListener('click', () => {
      mode = b.dataset.m;
      root.querySelectorAll('#auth-mode [data-m]').forEach((x) => x.classList.toggle('on', x === b));
      root.querySelector('#basic-fields').hidden = mode !== 'basic';
      root.querySelector('#apikey-fields').hidden = mode !== 'apikey';
    }));
    const form = root.querySelector('#login-form');
    if (form) {
      (form.url.value ? (mode === 'basic' ? (form.username.value ? form.password : form.username) : form.apiKey) : form.url).focus();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = root.querySelector('#connect');
        btn.disabled = true;
        btn.innerHTML = '<div class="spinner"></div>Connessione…';
        const fd = new FormData(form);
        try {
          const st = await call('connect', {
            profileId: prefill?.id, name: fd.get('name'), url: fd.get('url'), authType: mode,
            username: fd.get('username'), password: fd.get('password'), apiKey: fd.get('apiKey'),
            remember: !!fd.get('remember'), insecure: !!fd.get('insecure'),
          });
          onConnected(st);
        } catch (err) {
          btn.disabled = false;
          btn.innerHTML = `${icon('forward')}Connetti`;
          root.querySelector('#err').innerHTML = `<div class="form-error">${icon('alert')}<div>${esc(err.message)}</div></div>`;
        }
      });
    }
  };
  draw();
}
