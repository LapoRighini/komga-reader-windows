// Avvio dell'applicazione, layout, navigazione e ricerca.
import { api, img, setUnauthorizedHandler, setLibraryScope } from './api.js';
import { call, on, isNative } from './host.js';
import { state, prefs, loadPrefs, pinnedLibraries, unpinnedLibraries, isLibraryPinned, setLibraryPinned, libraryScope, loadLibrarySettings } from './state.js';
import { esc, icon, errorState, openMenu, closeMenu, toastError, toast, seriesTitle, bookTitle, openReorderLibraries, libColor } from './ui.js';
import { go } from './actions.js';
import {
  homeView, libraryView, seriesView, bookView, collectionsView, collectionView, readlistsView, readlistView,
  searchView, settingsView, renderLogin,
} from './views.js';
import { Reader } from './reader.js';
import { komfEnabled, autoIdentifyLibrary, resetLibraryMetadata } from './komf.js';
import { startAutoChecks, updateAvailable, updatesSupported, latestVersion, checkForUpdates, openUpdateDialog } from './update.js';

const $ = (id) => document.getElementById(id);
const mainEl = () => $('main');

// ====================================================================== Router
const ROUTES = [
  [/^\/?$/, homeView, 'home'],
  [/^\/libraries\/([^/]+)$/, libraryView, 'library'],
  [/^\/series\/([^/]+)$/, seriesView, 'series'],
  [/^\/book\/([^/]+)$/, bookView, 'book'],
  [/^\/collections$/, collectionsView, 'collections'],
  [/^\/collections\/([^/]+)$/, collectionView, 'collections'],
  [/^\/readlists$/, readlistsView, 'readlists'],
  [/^\/readlists\/([^/]+)$/, readlistView, 'readlists'],
  [/^\/search$/, searchView, 'search'],
  [/^\/settings$/, settingsView, 'settings'],
];

let token = 0;
let cleanups = [];
let restoreFn = null;
let currentKey = null;
const scrollPos = new Map();
const stack = [];
let reader = null;

function parseHash() {
  const raw = decodeURI(location.hash.replace(/^#/, '')) || '/';
  const [path, qs = ''] = raw.split('?');
  return { path, query: new URLSearchParams(qs), key: location.hash || '#/' };
}

async function route({ keepScroll = false } = {}) {
  const { path, query, key } = parseHash();

  // ---- Lettore (sovrapposto all'app)
  const readMatch = path.match(/^\/read\/([^/]+)$/);
  if (readMatch) {
    if (!stack.length || stack[stack.length - 1] !== key) stack.push(key);
    openReader(readMatch[1], query);
    return;
  }
  if (reader) {
    const r = reader;
    reader = null;
    call('setKeepAwake', { value: false }).catch(() => {});
    await r.close();
    $('reader-root').hidden = true;
    document.body.classList.remove('reading');
    call('setTitle', { title: '' });
  }

  // ---- Cronologia: capisce se si sta tornando indietro
  let isBack = false;
  if (stack.length >= 2 && stack[stack.length - 2] === key) {
    stack.pop();
    isBack = true;
  } else if (stack[stack.length - 1] !== key) {
    stack.push(key);
  }
  if (stack[stack.length - 1] === key && key === currentKey) keepScroll = true;
  if (stack.length > 200) stack.splice(0, 100);

  if (currentKey) scrollPos.set(currentKey, mainEl().scrollTop);
  const target = keepScroll || isBack ? (scrollPos.get(key) ?? 0) : 0;

  cleanups.forEach((fn) => { try { fn(); } catch { /* ignorato */ } });
  cleanups = [];
  restoreFn = null;
  const my = ++token;
  currentKey = key;

  const view = $('view');
  view.className = 'view';
  void view.offsetWidth; // riavvia l'animazione d'ingresso
  view.innerHTML = '';
  updateNavActive(path);

  const found = ROUTES.find(([rx]) => rx.test(path));
  if (!found) { go('#/'); return; }
  const [rx, handler] = found;
  const m = path.match(rx);
  const ctx = {
    alive: () => my === token,
    onCleanup: (fn) => cleanups.push(fn),
    onRestore: (fn) => { restoreFn = fn; },
    rerender: () => route({ keepScroll: true }),
  };
  try {
    await handler(view, { id: m[1], query }, ctx);
  } catch (err) {
    console.error(err);
    if (ctx.alive()) view.innerHTML = errorState(err);
  }
  if (!ctx.alive()) return;
  if (target > 0) {
    if (restoreFn) await restoreFn(target);
    mainEl().scrollTop = target;
  } else {
    mainEl().scrollTop = 0;
  }
}

function goBack() {
  if (stack.length >= 2) history.back();
  else go('#/');
}

// ====================================================================== Lettore
function openReader(bookId, query) {
  closeSearch();
  if (reader && reader.bookId === bookId) return;
  reader?.close();
  const root = $('reader-root');
  root.hidden = false;
  document.body.classList.add('reading');
  call('setKeepAwake', { value: true }).catch(() => {}); // Android: lo schermo resta acceso durante la lettura
  reader = new Reader(root, {
    bookId,
    startPage: query.get('page') ? +query.get('page') : null,
    readlistId: query.get('rl') || null,
    incognito: query.get('incognito') === '1',
    onExit: () => {
      if (stack.length >= 2) history.back();
      else go(reader?.book ? `#/series/${reader.book.seriesId}` : '#/');
    },
    onBookChange: (id, rl) => {
      const key = `#/read/${id}${rl ? `?rl=${rl}` : ''}`;
      history.replaceState(null, '', key);
      if (stack.length) stack[stack.length - 1] = key;
    },
  });
  reader.open();
}

// ====================================================================== Layout

let moreOpen = false;

const libLink = (l) => `<a class="nav-link" href="#/libraries/${l.id}" data-nav="lib-${l.id}" data-lib="${l.id}" title="${esc(l.name)}"><span class="lib-dot" style="background:${libColor(l.id)}"></span><span>${esc(l.name)}</span><button class="nav-more" data-lib-menu="${l.id}" title="Altre azioni">${icon('more')}</button></a>`;

function libraryMenuItems(id) {
  const lib = state.libraries.find((l) => l.id === id);
  const pinned = isLibraryPinned(id);
  return [
    { title: lib?.name || '' },
    pinned
      ? { icon: 'eyeOff', label: 'Sblocca (sposta in «Di più»)', onClick: () => pinLibrary(id, false) }
      : { icon: 'eye', label: 'Blocca (riporta tra le librerie)', onClick: () => pinLibrary(id, true) },
    ...(state.isAdmin ? [{ icon: 'refresh', label: 'Scansiona i file della libreria', onClick: () => scanLibraries([id]) }] : []),
    ...(komfEnabled() && lib ? [
      '-',
      { title: 'Metadati · Komf' },
      { icon: 'wand', label: 'Identifica tutta la libreria…', onClick: () => autoIdentifyLibrary(lib) },
      { icon: 'undo', label: 'Reimposta metadati della libreria…', danger: true, onClick: () => resetLibraryMetadata(lib) },
    ] : []),
    '-',
    { icon: 'sort', label: 'Riordina le librerie…', onClick: openReorderLibraries },
  ];
}

async function scanLibraries(ids) {
  try {
    await Promise.all(ids.map((id) => api.scanLibrary(id)));
    toast({ type: 'ok', title: 'Scansione avviata', sub: ids.length > 1 ? 'Komga sta analizzando tutte le librerie' : `Komga sta analizzando “${state.libraries.find((l) => l.id === ids[0])?.name || ''}”` });
  } catch (err) { toastError(err); }
}

function pinLibrary(id, pinned) {
  const lib = state.libraries.find((l) => l.id === id);
  if (!pinned) moreOpen = true;
  setLibraryPinned(id, pinned);
  toast({
    type: 'ok',
    title: pinned ? `“${lib?.name || 'Libreria'}” di nuovo tra le librerie` : `“${lib?.name || 'Libreria'}” spostata in «Di più»`,
    sub: pinned ? '' : 'Non compare più nella home e nelle viste di tutte le librerie.',
    action: { label: 'Annulla', fn: () => setLibraryPinned(id, !pinned) },
  });
}

function renderSidebar() {
  const pinned = pinnedLibraries();
  const unpinned = unpinnedLibraries();
  const current = parseHash().path.match(/^\/libraries\/([^/]+)$/)?.[1];
  if (current && unpinned.some((l) => l.id === current)) moreOpen = true;
  const u = state.user || {};
  const initial = (u.email || '?')[0].toUpperCase();
  $('sidebar').innerHTML = `
    <a class="brand" href="#/"><img src="logo.png" alt=""><div class="brand-name">Komga<b>Reader</b></div></a>
    <nav class="nav">
      <a class="nav-link" href="#/" data-nav="home">${icon('home')}<span>Home</span></a>
      <a class="nav-link" href="#/libraries/all" data-nav="lib-all">${icon('library')}<span>Tutte le librerie</span></a>
      <div class="nav-section with-action">Librerie<button class="nav-more" id="libs-menu" title="Azioni sulle librerie">${icon('more')}</button></div>
      ${pinned.map(libLink).join('') || `<div class="nav-note">${state.libraries.length ? 'Nessuna libreria appuntata' : 'Nessuna libreria'}</div>`}
      ${unpinned.length ? `<details class="nav-group" id="nav-more-group" ${moreOpen ? 'open' : ''}><summary class="nav-link">${icon('down')}<span>Di più</span><span class="nav-count">${unpinned.length}</span></summary>${unpinned.map(libLink).join('')}</details>` : ''}
      <div class="nav-section">Raccolte</div>
      <a class="nav-link" href="#/collections" data-nav="collections">${icon('stack')}<span>Collezioni</span></a>
      <a class="nav-link" href="#/readlists" data-nav="readlists">${icon('list')}<span>Liste di lettura</span></a>
    </nav>
    <div class="sidebar-footer">
      <a class="nav-link" href="#/settings" data-nav="settings">${icon('settings')}<span>Impostazioni</span></a>
      <div class="user-chip" id="user-chip" title="${esc(state.serverUrl)}">
        <div class="avatar">${esc(initial)}</div>
        <div class="user-meta"><b>${esc(u.email || 'Utente')}</b><small>${esc(state.profileName)}</small></div>
        ${icon('more')}
      </div>
    </div>`;
  $('nav-more-group')?.addEventListener('toggle', (e) => { moreOpen = e.currentTarget.open; });
  markUpdate();
  $('libs-menu').addEventListener('click', (e) => {
    openMenu(e.currentTarget, [
      { icon: 'sort', label: 'Riordina', onClick: openReorderLibraries },
      ...(state.isAdmin && state.libraries.length ? [{ icon: 'refresh', label: 'Scansiona tutte le librerie', onClick: () => scanLibraries(state.libraries.map((l) => l.id)) }] : []),
    ]);
  });
  $('sidebar').querySelectorAll('[data-lib-menu]').forEach((b) => b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu(b, libraryMenuItems(b.dataset.libMenu));
  }));
  $('sidebar').querySelectorAll('[data-lib]').forEach((a) => a.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openMenu({ x: e.clientX, y: e.clientY }, libraryMenuItems(a.dataset.lib));
  }));
  $('user-chip').addEventListener('click', (e) => {
    openMenu(e.currentTarget, [
      { title: state.serverUrl },
      { icon: 'settings', label: 'Impostazioni', onClick: () => go('#/settings') },
      ...(updatesSupported() ? [updateAvailable()
        ? { icon: 'upgrade', label: `Aggiorna alla versione ${latestVersion()}`, onClick: openUpdateDialog }
        : { icon: 'upgrade', label: 'Controlla aggiornamenti', onClick: () => checkForUpdates() }] : []),
      { icon: 'external', label: 'Apri Komga nel browser', onClick: () => call('openServer') },
      { icon: 'refresh', label: 'Ricarica librerie', onClick: reloadLibraries },
      '-',
      { icon: 'server', label: 'Cambia server', onClick: logout },
      { icon: 'logout', label: 'Esci', danger: true, onClick: logout },
    ]);
  });
}

// Menu laterale a scomparsa sugli schermi stretti (telefono)
function setDrawer(open) {
  document.body.classList.toggle('drawer-open', open);
  if (open && !document.querySelector('.drawer-backdrop')) {
    const b = document.createElement('div');
    b.className = 'drawer-backdrop';
    b.addEventListener('click', () => setDrawer(false));
    $('app').appendChild(b);
  }
}

function updateNavActive(path) {
  let key = 'home';
  if (path.startsWith('/libraries/')) key = `lib-${path.split('/')[2]}`;
  else if (path.startsWith('/collections')) key = 'collections';
  else if (path.startsWith('/readlists')) key = 'readlists';
  else if (path.startsWith('/settings')) key = 'settings';
  else if (path !== '/' && path !== '') key = '';
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === key));
}

function renderTopbar() {
  $('topbar').innerHTML = `
    <button class="icon-btn menu-btn" id="menu-btn" title="Menu">${icon('menu')}</button>
    <button class="icon-btn" id="nav-back" title="Indietro (Alt+←)">${icon('back')}</button>
    <button class="icon-btn" id="nav-fwd" title="Avanti (Alt+→)">${icon('forward')}</button>
    <div class="search" id="search">
      ${icon('search')}
      <input class="search-input" id="search-input" placeholder="Cerca serie, libri, collezioni…" autocomplete="off" spellcheck="false">
      <span class="kbd">Ctrl K</span>
      <div class="search-pop" id="search-pop" hidden></div>
    </div>
    <div class="topbar-spacer"></div>
    <button class="icon-btn" id="refresh-btn" title="Aggiorna (F5)">${icon('refresh')}</button>`;
  $('menu-btn').addEventListener('click', () => setDrawer(!document.body.classList.contains('drawer-open')));
  $('nav-back').addEventListener('click', goBack);
  $('nav-fwd').addEventListener('click', () => history.forward());
  $('refresh-btn').addEventListener('click', () => route({ keepScroll: true }));
  setupSearch();
}

async function reloadLibraries() {
  try {
    state.libraries = (await api.libraries()).sort((a, b) => a.name.localeCompare(b.name, 'it'));
    await loadLibrarySettings();
    renderSidebar();
    updateNavActive(parseHash().path);
    route({ keepScroll: true });
  } catch (err) { toastError(err); }
}

// ====================================================================== Ricerca rapida
let searchTimer = 0;
let searchSeq = 0;
function closeSearch() {
  const pop = $('search-pop');
  if (pop) pop.hidden = true;
}

function setupSearch() {
  const input = $('search-input');
  const pop = $('search-pop');
  let sel = -1;

  const items = () => [...pop.querySelectorAll('.search-item, .search-all')];
  const highlight = () => items().forEach((x, i) => x.classList.toggle('sel', i === sel));

  const showRecent = () => {
    if (!prefs.recentSearches.length) { pop.hidden = true; return; }
    pop.innerHTML = `<div class="search-group"><h4>Ricerche recenti</h4>${prefs.recentSearches.map((q) => `<a class="search-item" href="#/search?q=${encodeURIComponent(q)}">${icon('clock')}<div><b>${esc(q)}</b></div></a>`).join('')}</div>`;
    pop.hidden = false;
    sel = -1;
  };

  const run = async (q) => {
    const my = ++searchSeq;
    pop.innerHTML = '<div class="search-empty"><div class="spinner" style="margin:auto"></div></div>';
    pop.hidden = false;
    const [series, books, cols, rls] = await Promise.all([
      api.series({ search: q, allLibraries: true, size: 6, deleted: false }).catch(() => ({ content: [] })),
      api.books({ search: q, allLibraries: true, size: 6, deleted: false }).catch(() => ({ content: [] })),
      api.collections({ search: q, allLibraries: true, size: 3 }).catch(() => ({ content: [] })),
      api.readlists({ search: q, allLibraries: true, size: 3 }).catch(() => ({ content: [] })),
    ]);
    if (my !== searchSeq) return;
    const group = (title, list, fn) => (list.length ? `<div class="search-group"><h4>${title}</h4>${list.map(fn).join('')}</div>` : '');
    const html = group('Serie', series.content, (s) => `<a class="search-item" href="#/series/${s.id}"><img src="${img.series(s)}" alt=""><div><b>${esc(seriesTitle(s))}</b><small>${s.booksCount} libri</small></div></a>`)
      + group('Libri', books.content, (b) => `<a class="search-item" href="#/book/${b.id}"><img src="${img.book(b)}" alt=""><div><b>${esc(bookTitle(b))}</b><small>${esc(b.seriesTitle)}${b.metadata?.number ? ` · #${esc(b.metadata.number)}` : ''}</small></div></a>`)
      + group('Collezioni', cols.content, (c) => `<a class="search-item" href="#/collections/${c.id}"><img src="${img.collection(c)}" alt=""><div><b>${esc(c.name)}</b><small>${c.seriesIds.length} serie</small></div></a>`)
      + group('Liste di lettura', rls.content, (r) => `<a class="search-item" href="#/readlists/${r.id}"><img src="${img.readlist(r)}" alt=""><div><b>${esc(r.name)}</b><small>${r.bookIds.length} libri</small></div></a>`);
    pop.innerHTML = html
      ? `${html}<a class="search-all" href="#/search?q=${encodeURIComponent(q)}">Tutti i risultati per “${esc(q)}”</a>`
      : `<div class="search-empty">Nessun risultato per “${esc(q)}”</div>`;
    sel = -1;
  };

  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = input.value.trim();
    if (q.length < 2) { showRecent(); return; }
    searchTimer = setTimeout(() => run(q), 220);
  });
  input.addEventListener('focus', () => {
    if (input.value.trim().length >= 2) pop.hidden = false;
    else showRecent();
  });
  input.addEventListener('blur', () => setTimeout(() => { pop.hidden = true; }, 160));
  input.addEventListener('keydown', (e) => {
    const list = items();
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(list.length - 1, sel + 1); highlight(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(-1, sel - 1); highlight(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (sel >= 0 && list[sel]) { location.hash = list[sel].getAttribute('href'); }
      else if (input.value.trim()) go(`#/search?q=${encodeURIComponent(input.value.trim())}`);
      input.blur();
    } else if (e.key === 'Escape') { input.value = ''; input.blur(); }
  });
  pop.addEventListener('mousedown', (e) => e.preventDefault());
  pop.addEventListener('click', (e) => { if (e.target.closest('a')) input.blur(); });
}

// ====================================================================== Accesso / uscita
function showLogin(error = '') {
  reader?.close();
  reader = null;
  $('reader-root').hidden = true;
  $('app').hidden = true;
  const root = $('login-root');
  root.hidden = false;
  renderLogin(root, { host: state.host, error, onConnected: (st) => enterApp(st) });
}

async function enterApp(st) {
  state.host = st;
  state.user = st.user;
  state.serverUrl = st.serverUrl || '';
  state.isAdmin = (st.user?.roles || []).includes('ADMIN');
  state.profileName = (st.profiles || []).find((p) => p.id === st.activeProfileId)?.name || '';
  try {
    state.libraries = (await api.libraries()).sort((a, b) => a.name.localeCompare(b.name, 'it'));
  } catch (err) {
    showLogin(err.message);
    return;
  }
  await loadLibrarySettings();
  $('login-root').hidden = true;
  $('login-root').innerHTML = '';
  $('app').hidden = false;
  renderSidebar();
  renderTopbar();
  stack.length = 0;
  currentKey = null;
  scrollPos.clear();
  route();
}

async function logout() {
  try { state.host = await call('logout'); } catch { /* ignorato */ }
  location.hash = '#/';
  showLogin();
}

let unauthorizedShown = false;
setUnauthorizedHandler(() => {
  if (unauthorizedShown) return;
  unauthorizedShown = true;
  setTimeout(() => { unauthorizedShown = false; }, 3000);
  call('getState').then((st) => {
    state.host = st;
    showLogin('La sessione non è più valida: effettua di nuovo l\'accesso.');
  });
});

// ====================================================================== Eventi globali
window.addEventListener('hashchange', () => { setDrawer(false); route(); });
// Tasto Indietro di Android: chiude prima menu e finestre, poi torna indietro nella cronologia.
// Restituisce false quando non c'è più niente da chiudere (l'app va in secondo piano).
window.__krBack = () => {
  if (document.querySelector('#layer-root .menu')) { closeMenu(); return true; }
  if (document.querySelector('#layer-root .modal-backdrop')) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return true;
  }
  if (document.body.classList.contains('drawer-open')) { setDrawer(false); return true; }
  if (!$('login-root').hidden) return false;
  if (reader) { reader.requestExit(); return true; }
  if (!$('search-pop')?.hidden) { closeSearch(); return true; }
  if (stack.length >= 2) { history.back(); return true; }
  if (parseHash().path !== '/' && parseHash().path !== '') { go('#/'); return true; }
  return false;
};

$('sidebar').addEventListener('click', (e) => {
  if (e.target.closest('a[href]') && !e.target.closest('[data-lib-menu]')) setDrawer(false);
});
window.addEventListener('kr:refresh', () => { if (!reader) route({ keepScroll: true }); });
window.addEventListener('kr:logout', logout);
window.addEventListener('kr:libraries-changed', () => {
  renderSidebar();
  updateNavActive(parseHash().path);
  if (!reader) route({ keepScroll: true });
});
setLibraryScope(libraryScope);
window.addEventListener('kr:use-profile', async (e) => {
  try { enterApp(await call('useProfile', { id: e.detail })); } catch (err) { toastError(err); }
});

mainEl().addEventListener('scroll', () => {
  $('topbar').classList.toggle('scrolled', mainEl().scrollTop > 8);
}, { passive: true });

document.addEventListener('keydown', (e) => {
  if (reader) return; // il lettore gestisce i propri tasti
  const inField = e.target.matches('input, textarea, select');
  if ((e.ctrlKey && (e.key === 'k' || e.key === 'K' || e.key === 'f' || e.key === 'F')) || (e.key === '/' && !inField)) {
    e.preventDefault();
    $('search-input')?.focus();
    $('search-input')?.select();
  } else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); }
  else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); history.forward(); }
  else if (e.key === 'F5') { e.preventDefault(); route({ keepScroll: true }); }
  else if (e.key === 'F11') { e.preventDefault(); call('setFullscreen', {}); }
  else if (e.key === 'Backspace' && !inField && !$('app').hidden) { e.preventDefault(); goBack(); }
});

// Tasti laterali del mouse (indietro / avanti)
window.addEventListener('mouseup', (e) => {
  if (e.button === 3) { e.preventDefault(); if (reader) reader.requestExit(); else goBack(); }
  if (e.button === 4) { e.preventDefault(); history.forward(); }
});

on('fullscreen', (d) => {
  document.body.classList.toggle('fullscreen', !!d.value);
  reader?.onFullscreen(!!d.value);
});

// Android: l'app passa in secondo piano (potrebbe essere chiusa dal sistema): salva subito i progressi.
on('app-background', () => { reader?.flush()?.catch?.(() => {}); });

on('app-closing', async () => {
  try { await reader?.flush(); } catch { /* ignorato */ }
  call('quit');
});

if (!isNative) {
  window.addEventListener('beforeunload', () => { reader?.flush(); });
}

// Pallino su «Impostazioni» quando c'è una nuova versione.
function markUpdate() {
  document.querySelectorAll('[data-nav="settings"]').forEach((a) => {
    a.classList.toggle('has-update', updateAvailable());
    a.title = updateAvailable() ? 'Impostazioni · aggiornamento disponibile' : '';
  });
}
window.addEventListener('kr:update-changed', markUpdate);

// ====================================================================== Avvio
async function boot() {
  try {
    const st = await call('getState');
    state.host = st;
    loadPrefs(st.ui);
    if (st.connected) {
      await enterApp(st);
    } else if (st.activeProfileId) {
      try {
        await enterApp(await call('useProfile', { id: st.activeProfileId }));
      } catch (err) {
        state.host = await call('getState');
        showLogin(err.message);
      }
    } else {
      showLogin();
    }
  } catch (err) {
    console.error(err);
    document.body.insertAdjacentHTML('beforeend', `<div class="empty">${esc(err.message)}</div>`);
  } finally {
    const bootEl = $('boot');
    bootEl.style.transition = 'opacity .3s';
    bootEl.style.opacity = '0';
    setTimeout(() => bootEl.remove(), 320);
    startAutoChecks();
  }
}

boot();
window.__kr = { state, prefs, route, toast };
