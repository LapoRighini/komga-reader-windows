// Componenti e utilità condivise dell'interfaccia.
import { api, img, files } from './api.js';
import { call, on } from './host.js';
import { state, orderedLibraries, isLibraryPinned, setLibraryPinned, setLibraryOrder } from './state.js';

// ---------------------------------------------------------------- Testo
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function fmtBytes(n) {
  if (!n && n !== 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i === 0 ? 0 : 1).replace('.', ',')} ${u[i]}`;
}

export function fmtDate(d, opts = { year: 'numeric', month: 'long', day: 'numeric' }) {
  if (!d) return '';
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleDateString('it-IT', opts);
}

export function timeAgo(d) {
  if (!d) return '';
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return 'adesso';
  if (s < 3600) return `${Math.floor(s / 60)} min fa`;
  if (s < 86400) return `${Math.floor(s / 3600)} h fa`;
  if (s < 86400 * 7) { const g = Math.floor(s / 86400); return g === 1 ? 'ieri' : `${g} giorni fa`; }
  return fmtDate(d, { day: 'numeric', month: 'short', year: 'numeric' });
}

export const STATUS = { ENDED: 'Conclusa', ONGOING: 'In corso', ABANDONED: 'Abbandonata', HIATUS: 'In pausa' };
export const DIRECTION = { LEFT_TO_RIGHT: 'Sinistra → destra', RIGHT_TO_LEFT: 'Destra → sinistra (manga)', VERTICAL: 'Verticale', WEBTOON: 'Webtoon' };
export const ROLES = {
  writer: 'Testi', penciller: 'Disegni', inker: 'Chine', colorist: 'Colori', letterer: 'Lettering',
  cover: 'Copertina', editor: 'Editor', translator: 'Traduzione', author: 'Autore', artist: 'Artista',
};
export const FORMAT = (b) => {
  const m = b?.media || {};
  if (m.mediaProfile === 'PDF' || m.mediaType === 'application/pdf') return 'PDF';
  if (m.mediaProfile === 'EPUB' || m.mediaType === 'application/epub+zip') return 'EPUB';
  if (m.mediaType?.includes('rar')) return 'CBR';
  if (m.mediaType?.includes('7z')) return 'CB7';
  if (m.mediaType?.includes('zip')) return 'CBZ';
  return m.mediaType || '—';
};

export const seriesTitle = (s) => s?.metadata?.title || s?.name || '';
export const bookTitle = (b) => b?.metadata?.title || b?.name || '';
export const bookNumber = (b) => b?.metadata?.number || '';

export function authorsByRole(authors = []) {
  const map = new Map();
  for (const a of authors) {
    const role = ROLES[a.role?.toLowerCase()] || (a.role ? a.role[0].toUpperCase() + a.role.slice(1) : 'Autore');
    if (!map.has(role)) map.set(role, []);
    if (!map.get(role).includes(a.name)) map.get(role).push(a.name);
  }
  return map;
}

// ---------------------------------------------------------------- Icone (24x24, tratto)
const ICONS = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  library: 'M4 19V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z M10 19V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1z M16.2 6.3l1.9-.6a1 1 0 0 1 1.2.7l3.6 12.4a1 1 0 0 1-.7 1.2l-1.9.6a1 1 0 0 1-1.2-.7L15.5 7.5a1 1 0 0 1 .7-1.2z',
  stack: 'M12 2 2 7l10 5 10-5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  list: 'M8 6h13 M8 12h13 M8 18h13 M3.5 6h.01 M3.5 12h.01 M3.5 18h.01',
  settings: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3',
  play: 'M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z',
  check: 'M20 6 9 17l-5-5',
  download: 'M12 3v12 M7 10l5 5 5-5 M5 21h14',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  back: 'M19 12H5 M12 19l-7-7 7-7',
  forward: 'M5 12h14 M12 5l7 7-7 7',
  left: 'M15 18l-6-6 6-6',
  right: 'M9 18l6-6-6-6',
  down: 'M6 9l6 6 6-6',
  up: 'M18 15l-6-6-6 6',
  pin: 'M12 17v5 M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
  pinOff: 'M12 17v5 M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89 M2 2l20 20 M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11',
  menu: 'M4 6h16 M4 12h16 M4 18h16',
  close: 'M18 6 6 18 M6 6l12 12',
  maximize: 'M8 3H5a2 2 0 0 0-2 2v3 M21 8V5a2 2 0 0 0-2-2h-3 M3 16v3a2 2 0 0 0 2 2h3 M16 21h3a2 2 0 0 0 2-2v-3',
  minimize: 'M8 3v3a2 2 0 0 1-2 2H3 M21 8h-3a2 2 0 0 1-2-2V3 M3 16h3a2 2 0 0 1 2 2v3 M16 21v-3a2 2 0 0 1 2-2h3',
  book: 'M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M14 14h7v7h-7z M3 14h7v7H3z',
  rows: 'M3 5h18 M3 12h18 M3 19h18',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  server: 'M4 3h16a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M4 13h16a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z M7 7h.01 M7 17h.01',
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36L21 8 M21 3v5h-5',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.6 3.6 M6.6 6.6C3.9 8.3 2 12 2 12s3.5 7 10 7c1.9 0 3.6-.6 5-1.5 M9.9 9.9a3 3 0 0 0 4.2 4.2 M2 2l20 20',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2',
  sparkle: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z',
  flame: 'M12 22c4 0 7-2.7 7-7 0-4-3-6.5-4-10-2 1.5-3 3.5-3 6-1-1-2-2-2-4-2 2-5 5-5 8 0 4.3 3 7 7 7z',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 16v-4 M12 8h.01',
  external: 'M15 3h6v6 M10 14 21 3 M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
  trash: 'M3 6h18 M8 6V4h8v2 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6',
  key: 'M15 7a2 2 0 0 1 2 2 M21 9a6 6 0 0 1-7.7 5.7L11 17H9v2H7v2H3v-3.6l6.3-6.3A6 6 0 1 1 21 9z',
  user: 'M20 21a8 8 0 0 0-16 0 M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  mail: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M22 6l-10 7L2 6',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7 M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  sort: 'M3 6h18 M6 12h12 M10 18h4',
  arrows: 'M7 7h14 M17 3l4 4-4 4 M17 17H3 M7 13l-4 4 4 4',
  columns: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z M12 4v16',
  file: 'M6 2h9l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z M14 2v6h6',
  scroll: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z M12 7v9 M9 13l3 3 3-3',
  zoomIn: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3 M11 8v6 M8 11h6',
  zoomOut: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3 M8 11h6',
  skipNext: 'M5 4l10 8-10 8z M19 5v14',
  skipPrev: 'M19 20 9 12l10-8z M5 19V5',
  help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3 M12 17h.01',
  keyboard: 'M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z M6 10h.01 M10 10h.01 M14 10h.01 M18 10h.01 M7 14h10',
  palette: 'M12 22a10 10 0 1 1 10-10c0 2.8-2.2 4-4 4h-2a2 2 0 0 0-1.5 3.3A1.7 1.7 0 0 1 12 22z M7.5 11.5h.01 M10.5 7.5h.01 M15.5 7.5h.01',
  database: 'M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3z M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  alert: 'M12 9v4 M12 17h.01 M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  image: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z M21 15l-5-5L5 21',
  type: 'M4 7V4h16v3 M9 20h6 M12 4v16',
  bookmark: 'M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z',
  wand: 'M15 4V2 M15 16v-2 M8 9h2 M20 9h2 M17.8 11.8 19 13 M15 9h.01 M17.8 6.2 19 5 M3 21l9-9 M12.2 6.2 11 5',
  undo: 'M3 7v6h6 M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13',
  activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  upgrade: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M16 12l-4-4-4 4 M12 16V8',
  incognito: 'M3 11h18 M5 11l2-6h10l2 6 M7.5 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M16.5 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M10.5 16h3',
};

export function icon(name, cls = '') {
  const fill = name === 'play' ? ' fill' : '';
  return `<svg class="icon${fill} ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name] || ''}"/></svg>`;
}

// ---------------------------------------------------------------- Cache oggetti (per i menu contestuali)
export const objCache = new Map();

// ---------------------------------------------------------------- Card
function coverImg(src) {
  return `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" draggable="false"><span class="cover-fallback">${icon('image')}</span>`;
}

export function seriesCard(s, i = 0) {
  objCache.set(s.id, s);
  const total = s.booksCount || 0;
  const read = s.booksReadCount || 0;
  const inProgress = s.booksInProgressCount || 0;
  const unread = s.booksUnreadCount ?? Math.max(0, total - read - inProgress);
  const allRead = total > 0 && read >= total;
  const pct = total ? Math.round(((read + inProgress * 0.5) / total) * 100) : 0;
  const badge = allRead
    ? `<span class="badge read" title="Letta">${icon('check')}</span>`
    : unread > 0 ? `<span class="badge" title="${plural(unread, 'libro non letto', 'libri non letti')}">${unread}</span>` : '';
  const status = STATUS[s.metadata?.status];
  return `
  <a class="card series-card${allRead ? ' is-read' : ''}" href="#/series/${s.id}" style="--i:${i}" title="${esc(seriesTitle(s))}">
    <div class="cover">
      ${coverImg(img.series(s))}
      ${badge}
      ${(read + inProgress) > 0 && !allRead ? `<div class="cover-progress"><i style="width:${pct}%"></i></div>` : ''}
      <div class="cover-overlay"><button class="play-fab" data-action="read-series" data-id="${s.id}" title="Leggi">${icon('play')}</button></div>
      <button class="card-menu-btn" data-action="series-menu" data-id="${s.id}" title="Altre azioni">${icon('more')}</button>
    </div>
    <div class="card-title">${esc(seriesTitle(s))}</div>
    <div class="card-sub">${s.oneshot ? 'Volume unico' : plural(total, 'libro', 'libri')}${status ? ` · ${status}` : ''}</div>
  </a>`;
}

export function bookCard(b, i = 0, { showSeries = false, rl = '' } = {}) {
  const rlAttr = rl ? ` data-rl="${esc(rl)}"` : '';
  objCache.set(b.id, b);
  const pages = b.media?.pagesCount || 0;
  const rp = b.readProgress;
  const done = rp?.completed;
  const pct = rp && !done && pages ? Math.max(3, Math.round((rp.page / pages) * 100)) : 0;
  const num = bookNumber(b);
  const title = bookTitle(b);
  const sub = showSeries
    ? esc(b.seriesTitle || '')
    : (rp && !done ? `Pagina ${rp.page} di ${pages}` : plural(pages, 'pagina', 'pagine'));
  return `
  <a class="card book-card${done ? ' is-read' : ''}" href="#/book/${b.id}" style="--i:${i}" title="${esc(title)}">
    <div class="cover">
      ${coverImg(img.book(b))}
      ${done ? `<span class="badge read" title="Letto">${icon('check')}</span>` : (!rp ? '<span class="badge" title="Non letto" style="min-width:10px;width:10px;height:10px;padding:0;border-radius:50%"></span>' : '')}
      ${num && !b.oneshot ? `<span class="badge left">#${esc(num)}</span>` : ''}
      ${pct ? `<div class="cover-progress"><i style="width:${pct}%"></i></div>` : ''}
      <div class="cover-overlay"><button class="play-fab" data-action="read-book" data-id="${b.id}"${rlAttr} title="${rp && !done ? 'Continua' : 'Leggi'}">${icon('play')}</button></div>
      <button class="card-menu-btn" data-action="book-menu" data-id="${b.id}"${rlAttr} title="Altre azioni">${icon('more')}</button>
    </div>
    <div class="card-title">${esc(showSeries && num && !b.oneshot ? `${title}` : title)}</div>
    <div class="card-sub">${sub}</div>
  </a>`;
}

export function collectionCard(c, i = 0) {
  return `
  <a class="card" href="#/collections/${c.id}" style="--i:${i}" title="${esc(c.name)}">
    <div class="cover">${coverImg(img.collection(c))}<span class="badge left">${c.seriesIds?.length ?? 0}</span></div>
    <div class="card-title">${esc(c.name)}</div>
    <div class="card-sub">${plural(c.seriesIds?.length ?? 0, 'serie', 'serie')}${c.ordered ? ' · ordinata' : ''}</div>
  </a>`;
}

export function readlistCard(r, i = 0) {
  return `
  <a class="card" href="#/readlists/${r.id}" style="--i:${i}" title="${esc(r.name)}">
    <div class="cover">${coverImg(img.readlist(r))}<span class="badge left">${r.bookIds?.length ?? 0}</span></div>
    <div class="card-title">${esc(r.name)}</div>
    <div class="card-sub">${plural(r.bookIds?.length ?? 0, 'libro', 'libri')}</div>
  </a>`;
}

export function shelf({ title, iconName, moreHref, body, id = '' }) {
  return `
  <section class="shelf" ${id ? `id="${id}"` : ''}>
    <div class="shelf-head">
      <h2>${iconName ? icon(iconName) : ''}${esc(title)}</h2>
      <div class="grow"></div>
      ${moreHref ? `<a class="more" href="${moreHref}">Vedi tutto</a>` : ''}
      <div class="shelf-nav">
        <button class="icon-btn sm outlined" data-shelf="-1" title="Indietro">${icon('left')}</button>
        <button class="icon-btn sm outlined" data-shelf="1" title="Avanti">${icon('right')}</button>
      </div>
    </div>
    <div class="shelf-track">${body}</div>
  </section>`;
}

export function skeletonCards(n = 8) {
  return Array.from({ length: n }, (_, i) => `<div class="card" style="--i:${i}"><div class="cover"></div><div class="card-title" style="width:80%;height:14px;border-radius:6px;background:var(--surface-2)"></div></div>`).join('');
}

export function emptyState({ iconName = 'info', title, text = '', action = '' }) {
  return `<div class="empty"><div><div class="empty-ico" style="margin:0 auto 18px">${icon(iconName)}</div><h3>${esc(title)}</h3><p>${esc(text)}</p>${action}</div></div>`;
}

export const loader = () => '<div class="loader"><div class="spinner"></div></div>';

export function errorState(err, retryLabel = 'Riprova') {
  return emptyState({
    iconName: 'alert', title: 'Qualcosa è andato storto', text: err?.message || String(err),
    action: `<button class="btn" data-action="refresh">${icon('refresh')}${retryLabel}</button>`,
  });
}

// ---------------------------------------------------------------- Toast
export function toast({ type = 'info', title, sub = '', iconName, action, timeout = 4200, progress, sticky = false }) {
  const root = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const ico = iconName || (type === 'ok' ? 'check' : type === 'error' ? 'alert' : 'info');
  const render = () => {
    el.innerHTML = `${ico === 'spinner' ? '<span class="spinner"></span>' : icon(ico)}<div class="grow"><div class="t-title">${esc(title)}</div>${sub ? `<div class="t-sub">${esc(sub)}</div>` : ''}${progress !== undefined ? `<div class="bar"><i style="width:${progress == null ? 100 : Math.round(progress * 100)}%"></i></div>` : ''}</div>${action ? `<button class="btn sm">${esc(action.label)}</button>` : ''}<button class="icon-btn sm" data-close>${icon('close')}</button>`;
    el.querySelector('.btn')?.addEventListener('click', () => { action.fn(); close(); });
    el.querySelector('[data-close]').addEventListener('click', close);
  };
  let timer = 0;
  function close() {
    clearTimeout(timer);
    el.classList.add('out');
    setTimeout(() => el.remove(), 220);
  }
  render();
  root.appendChild(el);
  if (!sticky) timer = setTimeout(close, timeout);
  return {
    close,
    update(patch) {
      if (patch.title !== undefined) title = patch.title;
      if (patch.sub !== undefined) sub = patch.sub;
      if (patch.progress !== undefined) progress = patch.progress;
      const bar = el.querySelector('.bar i');
      const subEl = el.querySelector('.t-sub');
      if (bar && patch.progress !== undefined && patch.title === undefined) {
        bar.style.width = `${progress == null ? 100 : Math.round(progress * 100)}%`;
        if (subEl) subEl.textContent = sub;
      } else render();
    },
  };
}

export const toastError = (err) => toast({ type: 'error', title: 'Errore', sub: err?.message || String(err), timeout: 6000 });

// ---------------------------------------------------------------- Menu contestuale
let openMenuEl = null;
export function closeMenu() {
  openMenuEl?.remove();
  openMenuEl = null;
}

export function openMenu(anchor, items) {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.innerHTML = items.map((it, i) => {
    if (it === '-') return '<div class="menu-sep"></div>';
    if (it.title) return `<div class="menu-title">${esc(it.title)}</div>`;
    return `<button class="menu-item${it.danger ? ' danger' : ''}" data-i="${i}">${it.icon ? icon(it.icon) : ''}<span>${esc(it.label)}</span></button>`;
  }).join('');
  document.getElementById('layer-root').appendChild(menu);
  const r = anchor instanceof Element ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  let x = anchor instanceof Element ? r.right - mw : r.left;
  if (x < 8) x = r.left;
  x = Math.min(Math.max(8, x), innerWidth - mw - 8);
  let y = r.bottom + 6;
  if (y + mh > innerHeight - 8) y = Math.max(8, r.top - mh - 6);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-i]');
    if (!btn) return;
    const it = items[+btn.dataset.i];
    closeMenu();
    it.onClick?.();
  });
  openMenuEl = menu;
}

document.addEventListener('mousedown', (e) => { if (openMenuEl && !openMenuEl.contains(e.target)) closeMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
window.addEventListener('resize', closeMenu);

// ---------------------------------------------------------------- Dialoghi
export function confirmDialog({ title, message, confirmLabel = 'Conferma', danger = false }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-backdrop';
    back.innerHTML = `<div class="modal"><h3>${esc(title)}</h3><p>${esc(message)}</p><div class="modal-actions"><button class="btn ghost" data-r="0">Annulla</button><button class="btn ${danger ? 'danger' : 'primary'}" data-r="1">${esc(confirmLabel)}</button></div></div>`;
    const done = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } if (e.key === 'Enter') { e.stopPropagation(); done(true); } };
    back.addEventListener('click', (e) => {
      if (e.target === back) done(false);
      const b = e.target.closest('[data-r]');
      if (b) done(b.dataset.r === '1');
    });
    document.addEventListener('keydown', onKey, true);
    document.getElementById('layer-root').appendChild(back);
    back.querySelector('[data-r="1"]').focus();
  });
}

// ---------------------------------------------------------------- Librerie: riordina e blocca/sblocca
export const libColor = (id) => {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 70% 62%)`;
};

// Pannello "Riordina" come in Komga: frecce per l'ordine, puntina per bloccare/sbloccare.
// Ogni modifica è salvata subito (sul server, se Komga lo permette).
export function openReorderLibraries() {
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  const render = () => {
    const libs = orderedLibraries();
    back.innerHTML = `<div class="modal reorder">
      <h3>Riordina le librerie</h3>
      <p>Le librerie sbloccate finiscono nel gruppo «Di più» del menu e non compaiono nella home né nelle viste di tutte le librerie.
      ${state.librarySettingsOnServer ? 'Le modifiche valgono anche nell\'interfaccia web di Komga.' : 'Questo server Komga non salva le impostazioni dei client (serve la versione 1.20 o successiva): le modifiche valgono solo su questo dispositivo.'}</p>
      <div class="reorder-list">${libs.map((l, i) => {
        const pinned = isLibraryPinned(l.id);
        return `<div class="reorder-row${pinned ? '' : ' unpinned'}">
          <span class="lib-dot" style="background:${libColor(l.id)}"></span>
          <span class="name">${esc(l.name)}${pinned ? '' : '<small>in «Di più»</small>'}</span>
          <button class="icon-btn sm" data-move="${i},-1" ${i === 0 ? 'disabled' : ''} title="Sposta su">${icon('up')}</button>
          <button class="icon-btn sm" data-move="${i},1" ${i === libs.length - 1 ? 'disabled' : ''} title="Sposta giù">${icon('down')}</button>
          <button class="icon-btn sm pin${pinned ? ' on' : ''}" data-pin="${l.id}" title="${pinned ? 'Bloccata: clic per sbloccarla (sposta in «Di più»)' : 'Sbloccata: clic per bloccarla nel menu'}">${icon(pinned ? 'pin' : 'pinOff')}</button>
        </div>`;
      }).join('') || '<p>Nessuna libreria.</p>'}</div>
      <div class="modal-actions"><button class="btn primary" data-close>Fatto</button></div>
    </div>`;
  };
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  back.addEventListener('click', (e) => {
    if (e.target === back || e.target.closest('[data-close]')) return close();
    const mv = e.target.closest('[data-move]');
    if (mv) {
      const [i, d] = mv.dataset.move.split(',').map(Number);
      const ids = orderedLibraries().map((l) => l.id);
      [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
      setLibraryOrder(ids);
      render();
      return;
    }
    const pin = e.target.closest('[data-pin]');
    if (pin) {
      setLibraryPinned(pin.dataset.pin, !isLibraryPinned(pin.dataset.pin));
      render();
    }
  });
  document.addEventListener('keydown', onKey, true);
  render();
  document.getElementById('layer-root').appendChild(back);
}

// ---------------------------------------------------------------- Download
const downloads = new Map();

export async function startDownload(url, fileName) {
  try {
    const r = await call('download', { url, fileName });
    if (!r) return;
    const t = toast({
      iconName: 'download', title: 'Download in corso', sub: r.name, progress: 0, sticky: true,
      action: { label: 'Annulla', fn: () => call('cancelDownload', { id: r.id }) },
    });
    downloads.set(r.id, { t, name: r.name });
  } catch (err) {
    toastError(err);
  }
}

on('download-progress', (d) => {
  const dl = downloads.get(d.id);
  if (!dl) return;
  dl.t.update({ progress: d.total ? d.received / d.total : null, sub: `${dl.name} · ${fmtBytes(d.received)}${d.total ? ` di ${fmtBytes(d.total)}` : ''}` });
});
on('download-done', (d) => {
  const dl = downloads.get(d.id);
  downloads.delete(d.id);
  dl?.t.close();
  toast({ type: 'ok', title: 'Download completato', sub: dl?.name || d.path, timeout: 8000, action: { label: 'Mostra', fn: () => call('showInFolder', { path: d.path }) } });
});
on('download-error', (d) => {
  const dl = downloads.get(d.id);
  downloads.delete(d.id);
  dl?.t.close();
  toast({ type: d.cancelled ? 'info' : 'error', title: d.cancelled ? 'Download annullato' : 'Download non riuscito', sub: d.message });
});

export function downloadBook(b) {
  const name = (b.url || '').split(/[\\/]/).pop() || `${b.name}.cbz`;
  return startDownload(files.book(b), name);
}

export function downloadSeries(s) {
  return startDownload(files.series(s), `${seriesTitle(s)}.zip`);
}

// ---------------------------------------------------------------- Immagini: dissolvenza al caricamento
document.addEventListener('load', (e) => {
  if (e.target.tagName === 'IMG') e.target.classList.add('loaded');
}, true);
document.addEventListener('error', (e) => {
  if (e.target.tagName === 'IMG') e.target.classList.add('broken');
}, true);

// ---------------------------------------------------------------- Scaffali: frecce di scorrimento
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-shelf]');
  if (!btn) return;
  const track = btn.closest('.shelf').querySelector('.shelf-track');
  track.scrollBy({ left: +btn.dataset.shelf * track.clientWidth * 0.85, behavior: 'smooth' });
});

// ---------------------------------------------------------------- Scorrimento infinito
export function infiniteList({ container, sentinel, root, fetchPage, render, onTotal, onEmpty }) {
  let page = 0;
  let last = false;
  let inflight = null;
  let index = 0;
  let destroyed = false;

  async function doLoad() {
    sentinel.innerHTML = loader();
    try {
      const res = await fetchPage(page);
      if (destroyed) return;
      if (page === 0) {
        container.innerHTML = '';
        onTotal?.(res.totalElements);
        if (!res.content.length) onEmpty?.();
      }
      container.insertAdjacentHTML('beforeend', res.content.map((x) => render(x, index++)).join(''));
      last = res.last ?? res.content.length === 0;
      page++;
    } catch (err) {
      if (page === 0) container.innerHTML = errorState(err);
      else toastError(err);
      last = true;
    } finally {
      if (!destroyed) sentinel.innerHTML = '';
    }
  }

  function loadMore() {
    if (inflight) return inflight;
    if (last || destroyed) return Promise.resolve();
    inflight = doLoad().finally(() => {
      inflight = null;
      // Se il contenuto non riempie lo schermo carica subito la pagina successiva.
      if (!last && !destroyed && sentinel.getBoundingClientRect().top < root.clientHeight + 600) loadMore();
    });
    return inflight;
  }

  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) loadMore();
  }, { root, rootMargin: '900px 0px' });
  io.observe(sentinel);
  // La prima pagina si carica subito: su schermi piccoli i segnaposto spingono il sentinella fuori vista.
  loadMore();

  return {
    loadMore,
    /** Carica pagine finché il contenuto non raggiunge l'altezza richiesta (ripristino dello scroll). */
    async fill(height) {
      let guard = 0;
      while (!last && !destroyed && root.scrollHeight < height + root.clientHeight && guard++ < 50) {
        await loadMore();
      }
    },
    destroy() { destroyed = true; io.disconnect(); },
  };
}

export { api, img };
