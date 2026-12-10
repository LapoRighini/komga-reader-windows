// Stato globale e preferenze (salvate dall'app nativa in settings.json).
import { call } from './host.js';
import { api } from './api.js';

export const state = {
  host: null,        // stato restituito da getState
  user: null,
  libraries: [],
  librarySettings: {},       // impostazione client "webui.libraries" di Komga
  librarySettingsOnServer: false,
  isAdmin: false,
  serverUrl: '',
  profileName: '',
};

export const ACCENTS = {
  violet: ['#8b5cf6', '#ec4899', 'Viola'],
  blue: ['#3b82f6', '#06b6d4', 'Oceano'],
  emerald: ['#10b981', '#a3e635', 'Smeraldo'],
  sunset: ['#f97316', '#f43f5e', 'Tramonto'],
  rose: ['#f43f5e', '#a855f7', 'Rosa'],
  gold: ['#f59e0b', '#fde047', 'Oro'],
};

const DEFAULTS = {
  accent: 'violet',
  cardSize: 'm',
  animations: true,
  autoUpdate: true,          // controlla gli aggiornamenti all'avvio
  skipVersion: '',           // versione che l'utente ha scelto di saltare
  seriesView: 'grid',
  libraryFilters: {},
  recentSearches: [],
  localLibrarySettings: {},  // profileId -> { libraryId: { unpinned, order } } (solo server senza impostazioni client)
  reader: {
    mode: 'single',          // single | double | webtoon
    dir: 'ltr',              // ltr | rtl
    fit: 'screen',           // screen | width | height | original
    bg: 'black',             // black | gray | white | theme
    coverAlone: true,
    webtoonWidth: 70,
    webtoonGap: false,
    preload: 4,
    clickZones: true,
    pageAnim: true,
    autoHideUi: true,
    respectSeriesDirection: true,
  },
  perSeries: {},             // seriesId -> { mode, dir, fit }
  epub: { fontSize: 112, theme: 'dark', width: 46, lineHeight: 1.7, font: 'serif' },
  epubPos: {},               // bookId -> { index, progression }
};

function merge(target, src) {
  for (const [k, v] of Object.entries(src || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      merge(target[k], v);
    } else if (v !== undefined) {
      target[k] = v;
    }
  }
  return target;
}

export const prefs = structuredClone(DEFAULTS);

export function loadPrefs(ui) {
  merge(prefs, ui || {});
  applyAppearance();
}

let saveTimer = 0;
export function savePrefs() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => call('saveUi', { ui: prefs }).catch(() => {}), 400);
}

export function resetReaderDefaults() {
  prefs.reader = structuredClone(DEFAULTS.reader);
  savePrefs();
}

// ---------------------------------------------------------------- Librerie appuntate / "Di più"
// Stessa funzione dell'interfaccia web di Komga: ogni libreria può essere "sbloccata" (spostata
// nel gruppo "Di più") e riordinata. La scelta è salvata sul server, per utente, nell'impostazione
// client "webui.libraries" ({ idLibreria: { unpinned, order } }), quindi è condivisa con Komga.
// Con server Komga più vecchi di 1.20 (senza impostazioni client) viene salvata solo su questo dispositivo.
export const LIBRARY_SETTING_KEY = 'webui.libraries';

const profileKey = () => state.host?.activeProfileId || 'default';

function parseLibrarySettings(list) {
  try {
    const raw = list?.[LIBRARY_SETTING_KEY]?.value;
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export async function loadLibrarySettings() {
  try {
    state.librarySettings = parseLibrarySettings(await api.clientSettingsUser());
    state.librarySettingsOnServer = true;
  } catch {
    state.librarySettings = structuredClone(prefs.localLibrarySettings[profileKey()] || {});
    state.librarySettingsOnServer = false;
  }
}

const applyChanges = (target, changes) => {
  for (const [id, patch] of Object.entries(changes)) target[id] = { ...target[id], ...patch };
  return target;
};

let saveChain = Promise.resolve();

function saveLibrarySettings(changes) {
  // Effetto immediato nell'interfaccia; il salvataggio sul server avviene in coda, uno alla volta.
  applyChanges(state.librarySettings, changes);
  window.dispatchEvent(new CustomEvent('kr:libraries-changed'));
  saveChain = saveChain.then(() => persistLibrarySettings(changes));
  return saveChain;
}

async function persistLibrarySettings(changes) {
  if (state.librarySettingsOnServer) {
    try {
      // Si rilegge il valore del server prima di scrivere, per non perdere modifiche fatte da Komga web.
      const current = applyChanges(parseLibrarySettings(await api.clientSettingsUser()), changes);
      await api.saveClientSettingsUser({ [LIBRARY_SETTING_KEY]: { value: JSON.stringify(current) } });
      state.librarySettings = current;
      return;
    } catch {
      state.librarySettingsOnServer = false;
    }
  }
  prefs.localLibrarySettings[profileKey()] = structuredClone(state.librarySettings);
  savePrefs();
}

const libSetting = (id) => state.librarySettings?.[id] || {};

// Ordine come in Komga: per "order", a parità resta l'ordine alfabetico.
export const orderedLibraries = () => [...state.libraries].sort((a, b) => (libSetting(a.id).order || 0) - (libSetting(b.id).order || 0));
export const isLibraryPinned = (id) => !libSetting(id).unpinned;
export const pinnedLibraries = () => orderedLibraries().filter((l) => isLibraryPinned(l.id));
export const unpinnedLibraries = () => orderedLibraries().filter((l) => !isLibraryPinned(l.id));

export const setLibraryPinned = (id, pinned) => saveLibrarySettings({ [id]: { unpinned: !pinned } });

export function setLibraryOrder(ids) {
  const changes = {};
  ids.forEach((id, i) => { changes[id] = { order: i }; });
  return saveLibrarySettings(changes);
}

// Librerie da interrogare per le viste "tutte le librerie": null = tutte (nessuna in "Di più").
export function libraryScope() {
  if (!unpinnedLibraries().length) return null;
  return pinnedLibraries().map((l) => l.id);
}

export function applyAppearance() {
  const root = document.documentElement;
  root.dataset.accent = ACCENTS[prefs.accent] ? prefs.accent : 'violet';
  root.dataset.cards = prefs.cardSize;
  root.classList.toggle('no-anim', !prefs.animations);
}
