// Lettore per EPUB testuali (romanzi, light novel) basato sul manifest WebPub di Komga.
import { api } from './api.js';
import { call, hostFetch, platform } from './host.js';
import { prefs, savePrefs } from './state.js';
import { esc, icon, bookTitle } from './ui.js';

const THEMES = {
  dark: ['#15171e', '#d9dce6', 'Scuro'],
  black: ['#000000', '#c4c4c4', 'Nero'],
  sepia: ['#f3e9d2', '#4b3a24', 'Seppia'],
  light: ['#ffffff', '#1d1d1f', 'Chiaro'],
};
const FONTS = {
  serif: ['Georgia, "Palatino Linotype", "Book Antiqua", "Noto Serif", "DejaVu Serif", serif', 'Serif'],
  sans: ['"Segoe UI Variable Text", "Segoe UI", system-ui, "Noto Sans", "DejaVu Sans", sans-serif', 'Sans'],
  mono: ['"Cascadia Mono", Consolas, "Noto Sans Mono", "DejaVu Sans Mono", monospace', 'Mono'],
};
const DEVICE = platform === 'android'
  ? { id: 'komga-reader-android', name: 'Komga Reader (Android)' }
  : platform === 'linux'
    ? { id: 'komga-reader-linux', name: 'Komga Reader (Linux)' }
    : { id: 'komga-reader-windows', name: 'Komga Reader (Windows)' };

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const localPath = (href) => {
  const i = href.indexOf('/api/v1/');
  return i >= 0 ? href.slice(i) : href;
};
const norm = (h) => { try { return decodeURIComponent(localPath(h).split('#')[0]); } catch { return localPath(h).split('#')[0]; } };

function flattenToc(items, depth = 0, out = []) {
  for (const it of items || []) {
    out.push({ title: it.title || 'Senza titolo', href: it.href, depth });
    if (it.children?.length) flattenToc(it.children, depth + 1, out);
  }
  return out;
}

export class EpubReader {
  constructor(reader, book) {
    this.r = reader;
    this.book = book;
    this.index = 0;
    this.progression = 0;
    this.destroyed = false;
  }

  async open() {
    const r = this.r;
    r.stage.innerHTML = '<iframe class="r-epub" sandbox="allow-same-origin" title="Contenuto del libro"></iframe>';
    this.frame = r.stage.firstElementChild;
    this.frame.addEventListener('load', () => this.onFrameLoad());

    const manifest = await this.fetchManifest();
    this.order = (manifest.readingOrder || []).map((l) => ({ href: l.href, path: localPath(l.href), key: norm(l.href), type: l.type || 'application/xhtml+xml' }));
    if (!this.order.length) throw new Error('Il file EPUB non contiene capitoli leggibili.');
    this.toc = flattenToc(manifest.toc);
    for (const t of this.toc) {
      const ch = this.order.find((o) => o.key === norm(t.href));
      if (ch && !ch.title) ch.title = t.title;
    }

    r.count = this.order.length;
    r.el.querySelector('.r-total').textContent = r.count;
    r.el.querySelector('.r-slider').max = r.count;
    r.el.querySelector('.r-slider').style.direction = 'ltr';

    let start = { index: 0, progression: 0 };
    const remote = await this.fetchRemote();
    const local = prefs.epubPos[this.book.id];
    if (remote) start = remote;
    else if (local && !this.book.readProgress?.completed) start = local;
    r.renderPanel();
    this.goChapter(start.index, start.progression);
  }

  async fetchManifest() {
    const headers = { Accept: 'application/webpub+json, application/json;q=0.9, */*;q=0.8' };
    for (const suffix of ['/manifest/epub', '/manifest']) {
      const res = await hostFetch(`/api/v1/books/${this.book.id}${suffix}`, { headers });
      if (res.ok) return res.json();
    }
    throw new Error('Impossibile leggere la struttura dell\'EPUB dal server.');
  }

  async fetchRemote() {
    try {
      const res = await hostFetch(`/api/v1/books/${this.book.id}/progression`, { headers: { Accept: 'application/json' } });
      if (!res.ok || res.status === 204) return null;
      const p = await res.json();
      const key = norm(p?.locator?.href || '');
      const index = this.order.findIndex((o) => o.key === key);
      if (index < 0) return null;
      return { index, progression: p.locator.locations?.progression ?? 0 };
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ Navigazione
  goChapter(i, progression = 0, fragment = '') {
    if (this.destroyed) return;
    i = clamp(i, 0, this.order.length - 1);
    const samePage = i === this.index && this.frame.contentDocument?.readyState === 'complete' && this.loadedPath === this.order[i].path;
    this.index = i;
    this.pendingProgression = progression;
    this.pendingFragment = fragment;
    if (samePage) {
      this.restorePosition();
    } else {
      this.r.setLoading(true);
      this.frame.src = this.order[i].path;
    }
    this.updateUi();
  }

  next() {
    const w = this.frame.contentWindow;
    if (!w) return;
    const doc = w.document.documentElement;
    if (w.scrollY + w.innerHeight < doc.scrollHeight - 4) w.scrollBy({ top: w.innerHeight * 0.9, behavior: 'smooth' });
    else if (this.index < this.order.length - 1) this.goChapter(this.index + 1);
    else this.finish();
  }

  prev() {
    const w = this.frame.contentWindow;
    if (!w) return;
    if (w.scrollY > 2) w.scrollBy({ top: -w.innerHeight * 0.9, behavior: 'smooth' });
    else if (this.index > 0) this.goChapter(this.index - 1, 1);
    else this.r.hint('Sei all\'inizio del libro');
  }

  async finish() {
    this.progression = 1;
    this.saveLocal();
    if (!this.r.incognito) {
      try { await api.markBookRead(this.book.id); } catch { /* ignorato */ }
    }
    await this.r.fetchNeighbors();
    this.r.showBoundary('end');
  }

  // ------------------------------------------------------------------ Documento del capitolo
  onFrameLoad() {
    const doc = this.frame.contentDocument;
    if (!doc || this.destroyed) return;
    this.loadedPath = this.order[this.index].path;
    this.applyStyle();

    // Pulsante "capitolo successivo" in fondo al capitolo
    const nextBox = doc.createElement('div');
    nextBox.className = 'kr-next';
    nextBox.innerHTML = this.index < this.order.length - 1
      ? '<button type="button">Capitolo successivo →</button>'
      : '<button type="button">Fine del libro ✓</button>';
    nextBox.querySelector('button').addEventListener('click', () => (this.index < this.order.length - 1 ? this.goChapter(this.index + 1) : this.finish()));
    (doc.body || doc.documentElement).appendChild(nextBox);

    const win = this.frame.contentWindow;
    doc.addEventListener('keydown', (e) => this.r.onKey(e));
    doc.addEventListener('click', (e) => {
      const a = e.target.closest('a[href]');
      if (!a) {
        if (!e.target.closest('button') && !win.getSelection()?.toString()) this.r.toggleUi();
        return;
      }
      e.preventDefault();
      const url = new URL(a.getAttribute('href'), doc.baseURI);
      if (url.origin === location.origin) {
        const idx = this.order.findIndex((o) => o.key === norm(url.pathname));
        if (idx >= 0) this.goChapter(idx, 0, url.hash.slice(1));
      } else if (/^https?:$/.test(url.protocol)) {
        call('openExternal', { url: url.href });
      }
    });
    doc.addEventListener('mousemove', (e) => {
      if (e.clientY < 90 || e.clientY > win.innerHeight - 130) this.r.pokeUi();
    });
    win.addEventListener('scroll', () => {
      if (this.scrollRaf) return;
      this.scrollRaf = requestAnimationFrame(() => { this.scrollRaf = 0; this.onScroll(); });
    }, { passive: true });
    win.addEventListener('wheel', (e) => {
      if (e.ctrlKey) { e.preventDefault(); this.setFont(prefs.epub.fontSize + (e.deltaY < 0 ? 6 : -6)); }
    }, { passive: false });

    this.restorePosition();
    this.r.setLoading(false);
    this.frame.focus();
  }

  restorePosition() {
    const win = this.frame.contentWindow;
    const doc = this.frame.contentDocument;
    if (!win || !doc) return;
    if (this.pendingFragment) {
      doc.getElementById(this.pendingFragment)?.scrollIntoView();
    } else {
      const max = doc.documentElement.scrollHeight - win.innerHeight;
      win.scrollTo(0, Math.max(0, max * (this.pendingProgression || 0)));
    }
    this.pendingFragment = '';
    this.pendingProgression = 0;
    this.onScroll();
  }

  applyStyle() {
    const doc = this.frame.contentDocument;
    if (!doc) return;
    const p = prefs.epub;
    const [bg, fg] = THEMES[p.theme] || THEMES.dark;
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#8b5cf6';
    const dark = p.theme === 'dark' || p.theme === 'black';
    let st = doc.getElementById('kr-style');
    if (!st) {
      st = doc.createElement('style');
      st.id = 'kr-style';
      (doc.head || doc.documentElement).appendChild(st);
    }
    st.textContent = `
      html { background: ${bg} !important; color-scheme: ${dark ? 'dark' : 'light'}; scroll-behavior: auto; }
      body { background: transparent !important; color: ${fg} !important; max-width: ${p.width}em !important; margin: 0 auto !important;
        padding: 76px 36px 30px !important; font-family: ${FONTS[p.font]?.[0] || FONTS.serif[0]} !important; font-size: ${p.fontSize}% !important;
        line-height: ${p.lineHeight} !important; text-align: justify; hyphens: auto; -webkit-font-smoothing: antialiased; }
      body * { color: inherit !important; background-color: transparent !important; font-family: inherit !important; }
      p, li, div, span { line-height: inherit !important; }
      img, svg, video, image { max-width: 100% !important; height: auto !important; }
      a { color: ${accent} !important; }
      .kr-next { margin: 70px 0 50px; text-align: center; }
      .kr-next button { font: 600 15px/1 "Segoe UI", sans-serif !important; padding: 15px 28px; border-radius: 12px; border: 0;
        background: ${accent} !important; color: #fff !important; cursor: pointer; }
      ::selection { background: color-mix(in srgb, ${accent} 40%, transparent); }
      ::-webkit-scrollbar { width: 12px; } ::-webkit-scrollbar-thumb { background: ${dark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.2)'}; border-radius: 99px; border: 3px solid transparent; background-clip: padding-box; }`;
    this.r.el.style.setProperty('--epub-bg', bg);
  }

  onScroll() {
    const win = this.frame.contentWindow;
    const doc = this.frame.contentDocument;
    if (!win || !doc) return;
    const max = doc.documentElement.scrollHeight - win.innerHeight;
    this.progression = max > 0 ? clamp(win.scrollY / max, 0, 1) : 1;
    this.updateUi();
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 1500);
  }

  updateUi() {
    const r = this.r;
    r.page = this.index + 1;
    r.group = [r.page];
    r.updatePageUi();
    const total = Math.round(((this.index + this.progression) / this.order.length) * 100);
    const ch = this.order[this.index];
    r.el.querySelector('.r-pagelabel').textContent = `${this.index + 1}`;
    r.el.querySelector('.r-book').textContent = `${bookTitle(this.book)} · ${ch.title ? `${ch.title} · ` : ''}${total}%`;
    r.el.querySelector('.r-slider').style.setProperty('--pct', `${total}%`);
  }

  // ------------------------------------------------------------------ Salvataggio
  saveLocal() {
    prefs.epubPos[this.book.id] = { index: this.index, progression: Math.round(this.progression * 1000) / 1000 };
    savePrefs();
  }

  async flush() {
    clearTimeout(this.saveTimer);
    if (!this.order || this.r.incognito) return;
    this.saveLocal();
    const ch = this.order[this.index];
    const body = {
      modified: new Date().toISOString(),
      device: DEVICE,
      locator: {
        href: ch.href,
        type: ch.type,
        locations: { progression: this.progression, totalProgression: (this.index + this.progression) / this.order.length },
      },
    };
    try {
      await hostFetch(`/api/v1/books/${this.book.id}/progression`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch { /* il server potrebbe non supportarlo: resta la posizione locale */ }
  }

  // ------------------------------------------------------------------ Impostazioni
  setFont(size) {
    prefs.epub.fontSize = clamp(Math.round(size), 70, 220);
    savePrefs();
    this.keepPosition(() => this.applyStyle());
    this.r.hint(`Testo ${prefs.epub.fontSize}%`);
  }

  keepPosition(fn) {
    const p = this.progression;
    fn();
    this.pendingProgression = p;
    requestAnimationFrame(() => this.restorePosition());
  }

  renderPanel(panel) {
    const p = prefs.epub;
    const seg = (key, opts) => `<div class="segmented" data-ekey="${key}">${opts.map(([v, l]) => `<button data-v="${v}" class="${String(p[key]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    panel.innerHTML = `
      <div class="r-panel-head"><b>Lettura EPUB</b><button class="r-btn sm" data-r="settings">${icon('close')}</button></div>
      <h4>Tema</h4>${seg('theme', Object.entries(THEMES).map(([k, v]) => [k, v[2]]))}
      <h4>Carattere</h4>${seg('font', Object.entries(FONTS).map(([k, v]) => [k, v[1]]))}
      <h4>Dimensione testo <span class="r-val">${p.fontSize}%</span></h4><input type="range" class="range" style="width:100%" min="70" max="220" step="2" value="${p.fontSize}" data-erange="fontSize">
      <h4>Larghezza colonna <span class="r-val">${p.width}</span></h4><input type="range" class="range" style="width:100%" min="28" max="90" step="2" value="${p.width}" data-erange="width">
      <h4>Interlinea <span class="r-val">${p.lineHeight}</span></h4><input type="range" class="range" style="width:100%" min="1.2" max="2.4" step="0.1" value="${p.lineHeight}" data-erange="lineHeight">
      ${this.toc?.length ? `<h4>Indice</h4><div class="r-toc">${this.toc.map((t, i) => `<button data-toc="${i}" style="padding-left:${12 + t.depth * 14}px" class="${norm(t.href) === this.order[this.index]?.key ? 'on' : ''}">${esc(t.title)}</button>`).join('')}</div>` : ''}
      <small class="r-note">Usa ← → o Spazio per scorrere, + e − per la dimensione del testo.</small>`;
    panel.querySelectorAll('[data-ekey]').forEach((g) => g.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      p[g.dataset.ekey] = b.dataset.v;
      savePrefs();
      this.keepPosition(() => this.applyStyle());
      g.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x === b));
    }));
    panel.querySelectorAll('[data-erange]').forEach((t) => t.addEventListener('input', () => {
      p[t.dataset.erange] = +t.value;
      t.previousElementSibling.querySelector('.r-val').textContent = t.dataset.erange === 'fontSize' ? `${t.value}%` : t.value;
      savePrefs();
      this.keepPosition(() => this.applyStyle());
    }));
    panel.querySelectorAll('[data-toc]').forEach((b) => b.addEventListener('click', () => {
      const t = this.toc[+b.dataset.toc];
      const idx = this.order.findIndex((o) => o.key === norm(t.href));
      if (idx >= 0) this.goChapter(idx, 0, t.href.split('#')[1] || '');
    }));
  }

  onKey(e) {
    const win = this.frame?.contentWindow;
    switch (e.key) {
      case 'ArrowDown': win?.scrollBy({ top: win.innerHeight * 0.2, behavior: 'smooth' }); return true;
      case 'ArrowUp': win?.scrollBy({ top: -win.innerHeight * 0.2, behavior: 'smooth' }); return true;
      case 'ArrowRight': case 'PageDown': this.next(); return true;
      case 'ArrowLeft': case 'PageUp': this.prev(); return true;
      case ' ': if (e.shiftKey) this.prev(); else this.next(); return true;
      case 'Home': this.goChapter(0); return true;
      case 'End': this.goChapter(this.order.length - 1); return true;
      case '+': case '=': this.setFont(prefs.epub.fontSize + 6); return true;
      case '-': case '_': this.setFont(prefs.epub.fontSize - 6); return true;
      case '0': this.setFont(112); return true;
      case 'd': case 'D': case 'r': case 'R': case 'w': case 'W': case 't': case 'T': return true;
      default: return false;
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.flush();
    this.destroyed = true;
    clearTimeout(this.saveTimer);
    this.frame?.remove();
  }
}
