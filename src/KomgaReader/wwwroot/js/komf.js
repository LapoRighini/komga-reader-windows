// Integrazione con Komf (Komga and Kavita Metadata Fetcher, https://github.com/Snd-R/komf).
// Komf cerca i metadati delle serie (trama, generi, autori, copertine…) su MangaUpdates, AniList, MangaDex,
// MyAnimeList e altri siti, e li scrive in Komga. Qui ci sono le stesse funzioni dell'estensione web di Komf:
// identificazione manuale (ricerca), identificazione automatica e ripristino dei metadati, per serie o libreria.
// Le richieste passano dal proxy dell'app (/komf/…), che le inoltra all'indirizzo di Komf salvato per il
// server attivo: niente CORS né contenuti misti, e Komf non riceve mai le credenziali di Komga.
import { call, hostFetch } from './host.js';
import { state } from './state.js';
import { api } from './api.js';
import { esc, icon, plural, timeAgo, toast, toastError, emptyState, seriesTitle, confirmDialog } from './ui.js';

export const PROVIDERS = {
  MANGA_BAKA: 'MangaBaka', BOOK_WALKER: 'BookWalker', MANGADEX: 'MangaDex', MANGA_UPDATES: 'MangaUpdates',
  ANILIST: 'AniList', MAL: 'MyAnimeList', COMIC_VINE: 'Comic Vine', BANGUMI: 'Bangumi', YEN_PRESS: 'Yen Press',
  VIZ: 'VIZ', WEBTOONS: 'Webtoons', NAUTILJON: 'Nautiljon', KODANSHA: 'Kodansha', HENTAG: 'Hentag',
};
export const providerName = (p) => PROVIDERS[p] || String(p || '').replace(/_/g, ' ');
// Komf salva gli errori dei siti come "PROVIDER\nmessaggio".
const jobMessage = (m) => String(m || '').replace(/^([A-Z_]+)\n/, (_, p) => `${providerName(p)}: `);

export class KomfError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Indirizzo di Komf del server Komga attivo ('' se non configurato). */
export const komfUrl = () => state.host?.komfUrl || '';
export const komfEnabled = () => !!komfUrl();

export async function setKomfUrl(url) {
  state.host = await call('setKomfUrl', { url });
  window.dispatchEvent(new CustomEvent('kr:komf-changed'));
  return komfUrl();
}

const refreshView = () => window.dispatchEvent(new CustomEvent('kr:refresh'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- Client HTTP
function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    u.append(k, String(v));
  }
  const s = u.toString();
  return s ? `?${s}` : '';
}

async function request(method, path, { params, body, text = false } = {}) {
  const opts = { method, headers: { Accept: text ? 'text/event-stream' : 'application/json' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await hostFetch(`/komf${path}${qs(params)}`, opts);
  } catch {
    throw new KomfError(0, 'Komf non raggiungibile.');
  }
  const raw = await res.text().catch(() => '');
  if (!res.ok) {
    let msg = '';
    try {
      const j = JSON.parse(raw);
      msg = j.message || j.error || '';
    } catch {
      msg = raw.length < 200 ? raw.trim() : '';
    }
    if (res.status === 503) msg = `Komf non raggiungibile${msg ? `: ${msg}` : '.'}`;
    throw new KomfError(res.status, msg || `Komf ha risposto con l'errore ${res.status}.`);
  }
  if (text) return raw;
  return raw ? JSON.parse(raw) : null;
}

const enc = encodeURIComponent;
const MS = '/api/komga';

export const komf = {
  connected: () => request('GET', `${MS}/media-server/connected`),
  libraries: () => request('GET', `${MS}/media-server/libraries`),
  providers: (libraryId) => request('GET', `${MS}/metadata/providers`, { params: { libraryId } }),
  search: (name, { seriesId, libraryId } = {}) => request('GET', `${MS}/metadata/search`, { params: { name, seriesId, libraryId } }),
  identify: (body) => request('POST', `${MS}/metadata/identify`, { body }),
  matchSeries: (libraryId, seriesId) => request('POST', `${MS}/metadata/match/library/${enc(libraryId)}/series/${enc(seriesId)}`),
  matchLibrary: (libraryId) => request('POST', `${MS}/metadata/match/library/${enc(libraryId)}`),
  resetSeries: (libraryId, seriesId, removeComicInfo) => request('POST', `${MS}/metadata/reset/library/${enc(libraryId)}/series/${enc(seriesId)}`, { params: { removeComicInfo } }),
  resetLibrary: (libraryId, removeComicInfo) => request('POST', `${MS}/metadata/reset/library/${enc(libraryId)}`, { params: { removeComicInfo } }),
  jobs: (params) => request('GET', '/api/jobs', { params }),
  job: (id) => request('GET', `/api/jobs/${enc(id)}`),
  jobEvents: (id) => request('GET', `/api/jobs/${enc(id)}/events`, { text: true }),
};

const komfCover = (libraryId, provider, providerSeriesId) => `/komf${MS}/metadata/series-cover${qs({ libraryId, provider, providerSeriesId })}`;

// ---------------------------------------------------------------- Operazioni (job) di Komf
function parseSse(text) {
  const out = [];
  for (const block of String(text || '').split(/\r?\n\r?\n/)) {
    let event = '';
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!event && !data.length) continue;
    let payload = data.join('\n');
    try { payload = payload ? JSON.parse(payload) : null; } catch { /* testo semplice */ }
    out.push({ event: event || 'message', data: payload });
  }
  return out;
}

/**
 * Attende la fine di un'operazione di Komf e ne riassume l'esito:
 * { outcome: 'done' | 'nomatch' | 'error' | 'running', provider?, message? }.
 * Il flusso di eventi (SSE) si chiude quando l'operazione termina e Komf lo ripete dall'inizio,
 * quindi basta una sola richiesta; se non è più disponibile si controlla lo stato salvato.
 */
export async function followJob(jobId, { manual = false, maxWait = 30 * 60e3 } = {}) {
  let events = null;
  try {
    events = parseSse(await komf.jobEvents(jobId));
  } catch { /* si ripiega sullo stato dell'operazione */ }
  const streamed = !!events && !events.some((e) => e.event === 'EventStreamNotFoundEvent');

  let job = null;
  const started = Date.now();
  for (let i = 0; ; i++) {
    try { job = await komf.job(jobId); } catch { job = null; }
    if (job && job.status !== 'RUNNING') break;
    if (streamed && i >= 10) break;
    if (Date.now() - started > maxWait) break;
    await sleep(streamed ? 400 : 1500);
  }

  const list = streamed ? events : [];
  const err = list.find((e) => e.event === 'ProviderErrorEvent' || e.event === 'ProcessingErrorEvent');
  if (err || job?.status === 'FAILED') {
    const d = err?.data;
    const fromEvent = d && typeof d === 'object' ? `${d.provider ? `${providerName(d.provider)}: ` : ''}${d.message || ''}` : '';
    const fromJob = jobMessage(job?.message);
    return { outcome: 'error', message: fromEvent || fromJob || 'Operazione non riuscita.' };
  }
  const completed = list.find((e) => e.event === 'ProviderCompletedEvent');
  if (completed) return { outcome: 'done', provider: completed.data?.provider };
  if (job?.status === 'RUNNING' || (!streamed && !job)) return { outcome: 'running' };
  // Un'identificazione automatica che finisce senza "ProviderCompleted" non ha trovato la serie.
  if (streamed && !manual) return { outcome: 'nomatch' };
  return { outcome: 'done' };
}

async function runJob({ series, start, working, manual = false, provider }) {
  const name = seriesTitle(series);
  const t = toast({ iconName: 'spinner', title: 'Komf al lavoro', sub: `${name} · ${working}`, sticky: true });
  try {
    const { jobId } = await start();
    const r = await followJob(jobId, { manual });
    t.close();
    if (r.outcome === 'error') {
      toast({ type: 'error', title: 'Komf: operazione non riuscita', sub: `${name} · ${r.message}`, timeout: 10000 });
    } else if (r.outcome === 'nomatch') {
      toast({
        title: 'Nessuna corrispondenza trovata', sub: `Komf non ha trovato “${name}”: prova a cercarla a mano.`, timeout: 10000,
        action: { label: 'Identifica…', fn: () => openIdentifyDialog(series) },
      });
    } else if (r.outcome === 'running') {
      toast({ title: 'Komf sta ancora lavorando', sub: `${name} · l'esito comparirà in Impostazioni → Komf → Attività`, timeout: 8000 });
    } else {
      const p = r.provider || provider;
      toast({ type: 'ok', title: 'Metadati aggiornati', sub: `${name}${p ? ` · da ${providerName(p)}` : ''}` });
      refreshView();
    }
  } catch (err) {
    t.close();
    toastError(err);
  }
}

// ---------------------------------------------------------------- Azioni su una serie
export function autoIdentifySeries(s) {
  return runJob({
    series: s,
    working: 'ricerca automatica dei metadati…',
    start: () => komf.matchSeries(s.libraryId, s.id),
  });
}

/** Ricerca manuale: si sceglie il risultato giusto tra quelli dei vari siti. */
export function openIdentifyDialog(s) {
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `<div class="modal komf-modal" role="dialog" aria-label="Identifica con Komf">
    <div class="komf-head"><h3>Identifica con Komf</h3><button class="icon-btn sm" data-close title="Chiudi">${icon('close')}</button></div>
    <p>Cerca “${esc(seriesTitle(s))}” sui siti configurati in Komf e scegli il risultato giusto: Komf ne scaricherà trama, generi, autori e copertina e li salverà in Komga.</p>
    <form class="komf-search" autocomplete="off">
      <input class="input" name="q" value="${esc(seriesTitle(s))}" placeholder="Titolo da cercare" spellcheck="false" enterkeyhint="search">
      <button class="btn primary" type="submit">${icon('search')}<span>Cerca</span></button>
    </form>
    <div class="komf-providers filter-chips" hidden></div>
    <div class="komf-results"></div>
    <div class="modal-actions">
      <span class="hint">Scegli il risultato corretto</span>
      <button class="btn ghost" data-close>Annulla</button>
      <button class="btn primary" id="komf-apply" disabled>${icon('check')}Applica</button>
    </div>
  </div>`;
  const resultsEl = back.querySelector('.komf-results');
  const provEl = back.querySelector('.komf-providers');
  const applyBtn = back.querySelector('#komf-apply');
  const hint = back.querySelector('.hint');
  let results = [];
  let filter = '';
  let selected = -1;
  let seq = 0;

  const close = () => {
    back.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  };

  const updateApply = () => {
    const r = results[selected];
    applyBtn.disabled = !r;
    hint.textContent = r ? `${r.title} · ${providerName(r.provider)}` : 'Scegli il risultato corretto';
  };

  const coverHtml = (r) => {
    const proxied = komfCover(s.libraryId, r.provider, r.resultId);
    const direct = r.imageUrl && /^https:\/\//i.test(r.imageUrl) ? r.imageUrl : '';
    return `<img src="${esc(direct || proxied)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"${direct ? ` data-fallback="${esc(proxied)}"` : ''}>`;
  };

  const render = () => {
    const list = results.map((r, i) => [r, i]).filter(([r]) => !filter || r.provider === filter);
    if (!list.length) {
      resultsEl.innerHTML = emptyState({ iconName: 'search', title: 'Nessun risultato', text: 'Prova con un altro titolo, per esempio quello originale o quello inglese.' });
      return;
    }
    resultsEl.innerHTML = list.map(([r, i]) => `
      <div class="komf-result${i === selected ? ' on' : ''}" tabindex="0" data-i="${i}" title="${esc(r.title)}">
        <div class="k-cover">${icon('image')}${coverHtml(r)}</div>
        <b>${esc(r.title)}</b>
        <span class="chip">${esc(providerName(r.provider))}</span>
        ${r.url ? `<button class="icon-btn sm k-open" data-open="${i}" title="Apri la pagina su ${esc(providerName(r.provider))}">${icon('external')}</button>` : ''}
      </div>`).join('');
  };

  const renderProviders = () => {
    const counts = {};
    results.forEach((r) => { counts[r.provider] = (counts[r.provider] || 0) + 1; });
    const keys = Object.keys(counts);
    provEl.hidden = keys.length < 2;
    provEl.innerHTML = [
      `<button class="chip${!filter ? ' on' : ''}" data-p="">Tutti · ${results.length}</button>`,
      ...keys.map((k) => `<button class="chip${filter === k ? ' on' : ''}" data-p="${esc(k)}">${esc(providerName(k))} · ${counts[k]}</button>`),
    ].join('');
  };

  const search = async (q) => {
    q = q.trim();
    if (!q) return;
    const my = ++seq;
    selected = -1;
    results = [];
    updateApply();
    provEl.hidden = true;
    resultsEl.innerHTML = '<div class="loader"><div class="spinner"></div></div>';
    try {
      const res = await komf.search(q, { seriesId: s.id, libraryId: s.libraryId });
      if (my !== seq || !back.isConnected) return;
      results = Array.isArray(res) ? res : [];
      filter = '';
      renderProviders();
      render();
    } catch (err) {
      if (my !== seq || !back.isConnected) return;
      resultsEl.innerHTML = `<div class="form-error">${icon('alert')}<div>${esc(err.message)}</div></div>`;
    }
  };

  const apply = () => {
    const r = results[selected];
    if (!r) return;
    close();
    runJob({
      series: s,
      manual: true,
      provider: r.provider,
      working: `importazione da ${providerName(r.provider)}…`,
      start: () => komf.identify({ libraryId: s.libraryId, seriesId: s.id, provider: r.provider, providerSeriesId: r.resultId }),
    });
  };

  const select = (card) => {
    selected = +card.dataset.i;
    resultsEl.querySelectorAll('.komf-result').forEach((c) => c.classList.toggle('on', c === card));
    updateApply();
  };

  back.addEventListener('click', (e) => {
    if (e.target === back || e.target.closest('[data-close]')) {
      e.preventDefault();
      close();
      return;
    }
    const open = e.target.closest('[data-open]');
    if (open) {
      const r = results[+open.dataset.open];
      if (r?.url) call('openExternal', { url: r.url });
      return;
    }
    const p = e.target.closest('[data-p]');
    if (p) {
      filter = p.dataset.p;
      renderProviders();
      render();
      return;
    }
    const card = e.target.closest('.komf-result');
    if (card) select(card);
  });
  back.addEventListener('dblclick', (e) => {
    const card = e.target.closest('.komf-result');
    if (!card || e.target.closest('[data-open]')) return;
    select(card);
    apply();
  });
  resultsEl.addEventListener('keydown', (e) => {
    const card = e.target.closest('.komf-result');
    if (card && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      if (selected === +card.dataset.i && e.key === 'Enter') apply();
      else select(card);
    }
  });
  // Copertina diretta del sito non disponibile (es. protezione hotlink): si chiede a Komf.
  resultsEl.addEventListener('error', (e) => {
    const im = e.target;
    if (im.tagName === 'IMG' && im.dataset.fallback) {
      const next = im.dataset.fallback;
      delete im.dataset.fallback;
      im.classList.remove('broken');
      im.src = next;
    }
  }, true);
  back.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    search(e.currentTarget.q.value);
  });
  applyBtn.addEventListener('click', apply);
  document.addEventListener('keydown', onKey, true);
  document.getElementById('layer-root').appendChild(back);
  search(seriesTitle(s));
}

// Conferma per il ripristino, con l'opzione (distruttiva) di togliere ComicInfo.xml dai file.
function resetDialog({ title, message, confirmLabel }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-backdrop';
    back.innerHTML = `<div class="modal"><h3>${esc(title)}</h3><p>${esc(message)}</p>
      <label class="check"><input type="checkbox" name="ci"><span class="box">${icon('check')}</span>Rimuovi anche ComicInfo.xml dai file dei libri</label>
      <p class="komf-note">Con questa opzione Komf modifica gli archivi sul server: i metadati scritti nei file andranno persi.</p>
      <div class="modal-actions"><button class="btn ghost" data-r="0">Annulla</button><button class="btn danger" data-r="1">${esc(confirmLabel)}</button></div></div>`;
    const done = (ok) => {
      const removeComicInfo = back.querySelector('[name=ci]').checked;
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(ok ? { removeComicInfo } : null);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
    back.addEventListener('click', (e) => {
      if (e.target === back) done(false);
      const b = e.target.closest('[data-r]');
      if (b) done(b.dataset.r === '1');
    });
    document.addEventListener('keydown', onKey, true);
    document.getElementById('layer-root').appendChild(back);
    back.querySelector('[data-r="0"]').focus();
  });
}

export async function resetSeriesMetadata(s) {
  const r = await resetDialog({
    title: 'Reimpostare i metadati della serie?',
    message: `Komf riporterà ai valori iniziali i metadati di “${seriesTitle(s)}” e dei suoi libri (titolo, trama, generi, autori…) e toglierà le copertine che aveva caricato.`,
    confirmLabel: 'Reimposta',
  });
  if (!r) return;
  try {
    await komf.resetSeries(s.libraryId, s.id, r.removeComicInfo);
    toast({ type: 'ok', title: 'Metadati reimpostati', sub: seriesTitle(s) });
    refreshView();
  } catch (err) {
    toastError(err);
  }
}

// ---------------------------------------------------------------- Azioni su una libreria
export async function autoIdentifyLibrary(lib) {
  const ok = await confirmDialog({
    title: `Identificare tutta “${lib.name}”?`,
    message: 'Komf cercherà automaticamente i metadati di ogni serie della libreria e aggiornerà quelle che trova. Con molte serie può richiedere parecchio tempo: l\'avanzamento è in Impostazioni → Komf → Attività.',
    confirmLabel: 'Avvia',
  });
  if (!ok) return;
  try {
    await komf.matchLibrary(lib.id);
    toast({ type: 'ok', title: 'Identificazione avviata', sub: `Komf sta analizzando “${lib.name}”`, timeout: 7000, action: { label: 'Attività', fn: openKomfJobs } });
  } catch (err) {
    toastError(err);
  }
}

export async function resetLibraryMetadata(lib) {
  const r = await resetDialog({
    title: `Reimpostare i metadati di “${lib.name}”?`,
    message: 'Komf riporterà ai valori iniziali i metadati di tutte le serie e di tutti i libri della libreria e toglierà le copertine che aveva caricato.',
    confirmLabel: 'Reimposta tutto',
  });
  if (!r) return;
  try {
    await komf.resetLibrary(lib.id, r.removeComicInfo);
    toast({ type: 'ok', title: 'Metadati della libreria reimpostati', sub: lib.name });
    refreshView();
  } catch (err) {
    toastError(err);
  }
}

// ---------------------------------------------------------------- Attività recenti
const titleCache = new Map();

async function seriesName(id) {
  if (!titleCache.has(id)) {
    titleCache.set(id, api.seriesOne(id).then((s) => seriesTitle(s)).catch(() => null));
  }
  return titleCache.get(id);
}

function duration(job) {
  if (!job.finishedAt) return '';
  const sec = Math.max(0, Math.round((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000));
  return sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min ${sec % 60} s`;
}

export function openKomfJobs() {
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `<div class="modal komf-modal" role="dialog" aria-label="Attività di Komf">
    <div class="komf-head"><h3>Attività di Komf</h3><button class="icon-btn sm" data-refresh title="Aggiorna">${icon('refresh')}</button><button class="icon-btn sm" data-close title="Chiudi">${icon('close')}</button></div>
    <p>Le ultime identificazioni eseguite da Komf, anche quelle avviate da Komga web o in automatico.</p>
    <div class="komf-jobs"><div class="loader"><div class="spinner"></div></div></div>
  </div>`;
  const listEl = back.querySelector('.komf-jobs');
  let timer = 0;
  let alive = true;

  const close = () => {
    alive = false;
    clearTimeout(timer);
    back.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };

  const load = async () => {
    clearTimeout(timer);
    try {
      const page = await komf.jobs({ page: 1, pageSize: 50 });
      if (!alive) return;
      const jobs = (page?.content || []).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
      if (!jobs.length) {
        listEl.innerHTML = emptyState({ iconName: 'wand', title: 'Nessuna attività', text: 'Qui compariranno le identificazioni eseguite da Komf.' });
        return;
      }
      const names = await Promise.all(jobs.map((j) => seriesName(j.seriesId)));
      if (!alive) return;
      listEl.innerHTML = jobs.map((j, i) => {
        const cls = j.status === 'RUNNING' ? 'run' : j.status === 'FAILED' ? 'err' : 'ok';
        const ico = j.status === 'RUNNING' ? '<span class="spinner"></span>' : icon(j.status === 'FAILED' ? 'alert' : 'check');
        const label = j.status === 'RUNNING' ? 'In corso' : j.status === 'FAILED' ? 'Non riuscita' : 'Completata';
        const name = names[i] ? `<a href="#/series/${esc(j.seriesId)}" data-close>${esc(names[i])}</a>` : `<b>Serie ${esc(j.seriesId)}</b>`;
        const d = duration(j);
        return `<div class="komf-job ${cls}">${ico}<div class="grow">${name}<small>${label} · ${timeAgo(j.startedAt)}${d ? ` · ${d}` : ''}</small>${j.status === 'FAILED' && j.message ? `<small class="msg">${esc(jobMessage(j.message))}</small>` : ''}</div></div>`;
      }).join('');
      if (jobs.some((j) => j.status === 'RUNNING')) timer = setTimeout(load, 3000);
    } catch (err) {
      if (alive) listEl.innerHTML = `<div class="form-error">${icon('alert')}<div>${esc(err.message)}</div></div>`;
    }
  };

  back.addEventListener('click', (e) => {
    if (e.target === back || e.target.closest('[data-close]')) return close();
    if (e.target.closest('[data-refresh]')) load();
  });
  document.addEventListener('keydown', onKey, true);
  document.getElementById('layer-root').appendChild(back);
  load();
}

// ---------------------------------------------------------------- Impostazioni
/** Verifica che Komf risponda e che sia collegato allo stesso server Komga. */
export async function checkKomf() {
  try {
    const c = await komf.connected();
    if (!c?.success) {
      return { ok: false, message: `Komf risponde ma non riesce a collegarsi a Komga${c?.errorMessage ? `: ${c.errorMessage}` : c?.httpStatusCode ? ` (errore ${c.httpStatusCode})` : ''}.` };
    }
    const libs = await komf.libraries().catch(() => null);
    if (Array.isArray(libs) && libs.length && state.libraries.length) {
      const ours = new Set(state.libraries.map((l) => l.id));
      if (!libs.some((l) => ours.has(l.id?.value ?? l.id))) {
        return { ok: false, message: 'Komf è collegato a un altro server Komga: le sue librerie non corrispondono a quelle di questo server.' };
      }
    }
    return { ok: true, message: `Collegato${Array.isArray(libs) ? ` · Komf vede ${plural(libs.length, 'libreria', 'librerie')}` : ''}` };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

export function komfSettingsCard() {
  const url = komfUrl();
  return `
    <div class="set-card" id="komf-card">
      <h3>${icon('wand')}Komf — metadati automatici</h3>
      <div class="set-row"><div class="label"><b>Indirizzo di Komf</b><small>Komf cerca trama, generi, autori e copertine su MangaUpdates, AniList, MangaDex, MyAnimeList e altri siti e li salva in Komga. Di solito è sullo stesso computer di Komga, porta 8085.</small></div></div>
      <form class="komf-url-row" id="komf-form" autocomplete="off">
        <input class="input" name="url" placeholder="http://192.168.1.10:8085" value="${esc(url)}" spellcheck="false" inputmode="url">
        <button class="btn primary" type="submit">Salva</button>
        ${url ? '<button class="btn" type="button" id="komf-remove">Rimuovi</button>' : ''}
      </form>
      ${url ? `
      <div class="set-row">
        <div class="label"><b>Stato</b><small class="komf-status" id="komf-status"><span class="dot"></span><span>Verifica in corso…</span></small></div>
        <div class="komf-actions">
          <button class="btn sm" id="komf-check">${icon('refresh')}Verifica</button>
          <button class="btn sm" id="komf-jobs">${icon('activity')}Attività</button>
          <button class="btn sm" id="komf-open">${icon('external')}Apri Komf</button>
        </div>
      </div>
      <div class="set-row"><div class="label"><small>Le funzioni di Komf sono nel menu <b class="inline">⋯</b> di ogni serie (Identifica, Identificazione automatica, Reimposta metadati) e di ogni libreria. Le impostazioni di Komf (siti da usare, lingua, cosa aggiornare) si cambiano dalla sua interfaccia web: «Apri Komf».</small></div></div>` : ''}
    </div>`;
}

export function bindKomfSettings(el, ctx) {
  const form = el.querySelector('#komf-form');
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const saved = await setKomfUrl(form.url.value.trim());
      toast({ type: 'ok', title: saved ? 'Komf collegato' : 'Komf rimosso', sub: saved || '' });
      ctx.rerender();
    } catch (err) {
      toastError(err);
    }
  });
  el.querySelector('#komf-remove')?.addEventListener('click', async () => {
    try {
      await setKomfUrl('');
      toast({ type: 'ok', title: 'Komf rimosso' });
      ctx.rerender();
    } catch (err) {
      toastError(err);
    }
  });
  const statusEl = el.querySelector('#komf-status');
  if (!statusEl) return;
  const check = async () => {
    statusEl.className = 'komf-status';
    statusEl.lastElementChild.textContent = 'Verifica in corso…';
    const r = await checkKomf();
    if (!ctx.alive()) return;
    statusEl.className = `komf-status ${r.ok ? 'ok' : 'err'}`;
    statusEl.lastElementChild.textContent = r.message;
  };
  el.querySelector('#komf-check').addEventListener('click', check);
  el.querySelector('#komf-jobs').addEventListener('click', openKomfJobs);
  el.querySelector('#komf-open').addEventListener('click', () => call('openExternal', { url: komfUrl() }));
  check();
}
