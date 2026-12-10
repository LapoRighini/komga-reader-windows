import { hostFetch } from './host.js';

// Client dell'API REST di Komga. Tutte le richieste passano dal proxy nativo
// (stessa origine), che aggiunge l'autenticazione.

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let onUnauthorized = () => {};
let scopeProvider = () => null;
// Fornisce gli id delle librerie visibili (null = tutte) per escludere quelle nascoste.
export function setLibraryScope(fn) { scopeProvider = fn; }

// Come in Komga, le viste "tutte le librerie" mostrano solo le librerie appuntate;
// allLibraries: true (usato dalla ricerca) le include tutte.
function scoped(params) {
  if (params?.allLibraries) {
    const { allLibraries, ...rest } = params;
    return rest;
  }
  const ids = scopeProvider();
  if (!ids || params?.library_id) return params;
  // Un id inesistente fa restituire una lista vuota se tutte le librerie sono nascoste.
  return { ...params, library_id: ids.length ? ids : ['nessuna-libreria'] };
}

export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => u.append(k, x));
    else u.append(k, String(v));
  }
  const s = u.toString();
  return s ? `?${s}` : '';
}

async function request(method, path, { params, body, allow404 = false } = {}) {
  const opts = { method, headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await hostFetch(path + qs(params), opts);
  } catch (err) {
    throw new ApiError(0, 'Connessione al server non riuscita.');
  }
  if (res.status === 401) {
    onUnauthorized();
    throw new ApiError(401, 'Sessione scaduta: effettua di nuovo l\'accesso.');
  }
  if (allow404 && res.status === 404) return null;
  if (!res.ok) {
    let msg = '';
    try {
      const j = await res.json();
      msg = j.message || j.error || '';
    } catch { /* corpo non JSON */ }
    if (res.status === 503) msg = 'Server non raggiungibile' + (msg ? `: ${msg}` : '');
    if (res.status === 403) msg = 'Non hai i permessi per questa operazione.';
    throw new ApiError(res.status, msg || `Errore ${res.status}`);
  }
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const get = (p, params, o) => request('GET', p, { params, ...o });
const post = (p, body) => request('POST', p, { body });
const patch = (p, body) => request('PATCH', p, { body });
const del = (p) => request('DELETE', p);

export const api = {
  me: () => get('/api/v2/users/me'),
  libraries: () => get('/api/v1/libraries'),
  clientSettingsUser: () => get('/api/v1/client-settings/user/list'),
  saveClientSettingsUser: (settings) => request('PATCH', '/api/v1/client-settings/user', { body: settings }),
  scanLibrary: (id) => post(`/api/v1/libraries/${id}/scan`),

  series: (params) => get('/api/v1/series', scoped(params)),
  seriesNew: (params) => get('/api/v1/series/new', scoped(params)),
  seriesUpdated: (params) => get('/api/v1/series/updated', scoped(params)),
  seriesOne: (id) => get(`/api/v1/series/${id}`),
  seriesBooks: (id, params) => get(`/api/v1/series/${id}/books`, params),
  seriesCollections: (id) => get(`/api/v1/series/${id}/collections`),
  markSeriesRead: (id) => post(`/api/v1/series/${id}/read-progress`),
  markSeriesUnread: (id) => del(`/api/v1/series/${id}/read-progress`),

  books: (params) => get('/api/v1/books', scoped(params)),
  booksOnDeck: (params) => get('/api/v1/books/ondeck', scoped(params)),
  // /books/latest non filtra per libreria: con librerie nascoste si usa l'elenco ordinato per data.
  booksLatest: (params) => (scopeProvider()
    ? get('/api/v1/books', scoped({ sort: 'createdDate,desc', deleted: false, ...params }))
    : get('/api/v1/books/latest', params)),
  book: (id) => get(`/api/v1/books/${id}`),
  bookPages: (id) => get(`/api/v1/books/${id}/pages`),
  bookNext: (id) => get(`/api/v1/books/${id}/next`, null, { allow404: true }),
  bookPrevious: (id) => get(`/api/v1/books/${id}/previous`, null, { allow404: true }),
  bookReadlists: (id) => get(`/api/v1/books/${id}/readlists`),
  bookManifest: (id) => get(`/api/v1/books/${id}/manifest`),
  setProgress: (id, page) => patch(`/api/v1/books/${id}/read-progress`, { page }),
  markBookRead: (id) => patch(`/api/v1/books/${id}/read-progress`, { completed: true }),
  markBookUnread: (id) => del(`/api/v1/books/${id}/read-progress`),

  collections: (params) => get('/api/v1/collections', scoped(params)),
  collection: (id) => get(`/api/v1/collections/${id}`),
  collectionSeries: (id, params) => get(`/api/v1/collections/${id}/series`, scoped(params)),

  readlists: (params) => get('/api/v1/readlists', scoped(params)),
  readlist: (id) => get(`/api/v1/readlists/${id}`),
  readlistBooks: (id, params) => get(`/api/v1/readlists/${id}/books`, scoped(params)),
  readlistNext: (rid, bid) => get(`/api/v1/readlists/${rid}/books/${bid}/next`, null, { allow404: true }),
  readlistPrevious: (rid, bid) => get(`/api/v1/readlists/${rid}/books/${bid}/previous`, null, { allow404: true }),
};

// ---------------------------------------------------------------- Immagini
const ver = (d) => {
  const t = d ? Date.parse(d) : NaN;
  return Number.isFinite(t) ? `?v=${t}` : '';
};

// Formati che Chromium visualizza direttamente; gli altri vengono convertiti dal server.
const NATIVE_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/svg+xml']);

export const img = {
  series: (s) => `/api/v1/series/${s.id}/thumbnail${ver(s.lastModified)}`,
  book: (b) => `/api/v1/books/${b.id}/thumbnail${ver(b.lastModified)}`,
  collection: (c) => `/api/v1/collections/${c.id}/thumbnail${ver(c.lastModifiedDate)}`,
  readlist: (r) => `/api/v1/readlists/${r.id}/thumbnail${ver(r.lastModifiedDate)}`,
  page: (bookId, p) => `/api/v1/books/${bookId}/pages/${p.number}${p.mediaType && !NATIVE_TYPES.has(p.mediaType) ? '?convert=png' : ''}`,
  pageThumb: (bookId, n) => `/api/v1/books/${bookId}/pages/${n}/thumbnail`,
};

export const files = {
  book: (b) => `/api/v1/books/${b.id}/file`,
  series: (s) => `/api/v1/series/${s.id}/file`,
};
