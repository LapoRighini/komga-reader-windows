// Stato globale e preferenze (salvate dall'app nativa in settings.json).
import { call } from './host.js';

export const state = {
  host: null,        // stato restituito da getState
  user: null,
  libraries: [],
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
  seriesView: 'grid',
  libraryFilters: {},
  recentSearches: [],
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

export function applyAppearance() {
  const root = document.documentElement;
  root.dataset.accent = ACCENTS[prefs.accent] ? prefs.accent : 'violet';
  root.dataset.cards = prefs.cardSize;
  root.classList.toggle('no-anim', !prefs.animations);
}
