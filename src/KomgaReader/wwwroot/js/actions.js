// Azioni comuni su libri e serie (menu contestuali, segna come letto, lettura rapida).
import { api } from './api.js';
import { call } from './host.js';
import { komfEnabled, openIdentifyDialog, autoIdentifySeries, resetSeriesMetadata } from './komf.js';
import {
  openMenu, toast, toastError, confirmDialog, downloadBook, downloadSeries, seriesTitle, bookTitle, objCache,
} from './ui.js';

export const go = (hash) => { location.hash = hash; };
export const refreshView = () => window.dispatchEvent(new CustomEvent('kr:refresh'));

export function readBook(id, { page, rl, incognito } = {}) {
  const q = new URLSearchParams();
  if (page) q.set('page', page);
  if (rl) q.set('rl', rl);
  if (incognito) q.set('incognito', '1');
  const s = q.toString();
  go(`#/read/${id}${s ? `?${s}` : ''}`);
}

/** Sceglie il libro da cui riprendere una serie: in corso, poi il primo non letto, altrimenti il primo. */
export function pickBookToRead(books) {
  return books.find((b) => b.readProgress && !b.readProgress.completed)
    || books.find((b) => !b.readProgress?.completed)
    || books[0];
}

export async function readSeries(seriesId) {
  try {
    const page = await api.seriesBooks(seriesId, { unpaged: true, sort: 'metadata.numberSort,asc' });
    const target = pickBookToRead(page.content || []);
    if (!target) {
      toast({ title: 'Questa serie non contiene libri' });
      return;
    }
    readBook(target.id);
  } catch (err) {
    toastError(err);
  }
}

export async function markBook(b, read) {
  try {
    if (read) await api.markBookRead(b.id);
    else await api.markBookUnread(b.id);
    toast({ type: 'ok', title: read ? 'Segnato come letto' : 'Segnato come non letto', sub: bookTitle(b) });
    refreshView();
  } catch (err) {
    toastError(err);
  }
}

export async function markSeries(s, read) {
  const ok = await confirmDialog({
    title: read ? 'Segnare tutta la serie come letta?' : 'Segnare tutta la serie come non letta?',
    message: read
      ? `Tutti i libri di “${seriesTitle(s)}” verranno segnati come letti.`
      : `L'avanzamento di lettura di tutti i libri di “${seriesTitle(s)}” verrà azzerato.`,
    confirmLabel: read ? 'Segna come letta' : 'Azzera avanzamento',
    danger: !read,
  });
  if (!ok) return;
  try {
    if (read) await api.markSeriesRead(s.id);
    else await api.markSeriesUnread(s.id);
    toast({ type: 'ok', title: read ? 'Serie segnata come letta' : 'Avanzamento azzerato', sub: seriesTitle(s) });
    refreshView();
  } catch (err) {
    toastError(err);
  }
}

export function openBookMenu(anchor, b, { rl } = {}) {
  const rp = b.readProgress;
  const inProgress = rp && !rp.completed;
  openMenu(anchor, [
    { title: bookTitle(b) },
    { icon: 'play', label: inProgress ? `Continua (pagina ${rp.page})` : 'Leggi', onClick: () => readBook(b.id, { rl }) },
    ...(rp ? [{ icon: 'refresh', label: 'Leggi dall\'inizio', onClick: () => readBook(b.id, { page: 1, rl }) }] : []),
    { icon: 'incognito', label: 'Leggi in incognito', onClick: () => readBook(b.id, { rl, incognito: true }) },
    '-',
    rp?.completed
      ? { icon: 'eyeOff', label: 'Segna come non letto', onClick: () => markBook(b, false) }
      : { icon: 'check', label: 'Segna come letto', onClick: () => markBook(b, true) },
    ...(rp && !rp.completed ? [{ icon: 'eyeOff', label: 'Azzera avanzamento', onClick: () => markBook(b, false) }] : []),
    '-',
    { icon: 'info', label: 'Dettagli libro', onClick: () => go(`#/book/${b.id}`) },
    { icon: 'library', label: 'Vai alla serie', onClick: () => go(`#/series/${b.seriesId}`) },
    { icon: 'download', label: 'Scarica file', onClick: () => downloadBook(b) },
  ]);
}

export function openSeriesMenu(anchor, s) {
  const allRead = s.booksCount > 0 && s.booksReadCount >= s.booksCount;
  const anyRead = (s.booksReadCount || 0) + (s.booksInProgressCount || 0) > 0;
  openMenu(anchor, [
    { title: seriesTitle(s) },
    { icon: 'play', label: anyRead && !allRead ? 'Continua a leggere' : 'Leggi', onClick: () => readSeries(s.id) },
    { icon: 'info', label: 'Apri la serie', onClick: () => go(`#/series/${s.id}`) },
    '-',
    ...(!allRead ? [{ icon: 'check', label: 'Segna serie come letta', onClick: () => markSeries(s, true) }] : []),
    ...(anyRead ? [{ icon: 'eyeOff', label: 'Segna serie come non letta', onClick: () => markSeries(s, false) }] : []),
    '-',
    { icon: 'download', label: 'Scarica serie (.zip)', onClick: () => downloadSeries(s) },
    ...(komfEnabled() ? [
      '-',
      { title: 'Metadati · Komf' },
      { icon: 'search', label: 'Identifica…', onClick: () => openIdentifyDialog(s) },
      { icon: 'wand', label: 'Identificazione automatica', onClick: () => autoIdentifySeries(s) },
      { icon: 'undo', label: 'Reimposta metadati…', danger: true, onClick: () => resetSeriesMetadata(s) },
    ] : []),
  ]);
}

// Gestione centralizzata dei pulsanti con data-action
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const { action, id, rl } = el.dataset;
  const handlers = {
    'read-book': () => readBook(id, { rl }),
    'read-series': () => readSeries(id),
    'book-menu': () => { const b = objCache.get(id); if (b) openBookMenu(el, b, { rl }); },
    'series-menu': () => { const s = objCache.get(id); if (s) openSeriesMenu(el, s); },
    refresh: () => refreshView(),
    'open-server': () => call('openServer'),
  };
  if (!handlers[action]) return;
  e.preventDefault();
  e.stopPropagation();
  handlers[action]();
});

// Tasto destro sulle card: stesso menu del pulsante "altre azioni"
document.addEventListener('contextmenu', (e) => {
  const card = e.target.closest('.card, .list-row');
  const btn = card?.querySelector('[data-action="book-menu"], [data-action="series-menu"]');
  e.preventDefault();
  if (!btn) return;
  const b = objCache.get(btn.dataset.id);
  if (!b) return;
  const at = { x: e.clientX, y: e.clientY };
  if (btn.dataset.action === 'book-menu') openBookMenu(at, b, { rl: btn.dataset.rl });
  else openSeriesMenu(at, b);
});
