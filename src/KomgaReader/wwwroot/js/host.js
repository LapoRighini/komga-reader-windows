// Ponte verso l'applicazione nativa: Windows (WPF + WebView2), Linux (GTK + WebKitGTK) o Android (WebView).
// Se la pagina gira in un normale browser (sviluppo con il server finto) usa un'implementazione di ripiego.

const webview = window.chrome?.webview;
const android = window.KomgaAndroid;
const linux = window.webkit?.messageHandlers?.kr;
const pending = new Map();
const listeners = new Map();
let seq = 0;

export const isNative = !!(webview || android || linux);
export const platform = webview ? 'windows' : android ? 'android' : linux ? 'linux' : 'browser';
document.documentElement.dataset.platform = platform;

function receive(msg) {
  if (!msg) return;
  if (msg.event) {
    emit(msg.event, msg.data);
    return;
  }
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.ok) p.resolve(msg.result);
  else p.reject(Object.assign(new Error(msg.error || 'Errore'), { code: msg.code }));
}

if (webview) webview.addEventListener('message', (e) => receive(e.data));
// Le app Android e Linux rispondono chiamando window.__krNative.receive(messaggio).
if (android || linux) window.__krNative = { receive };

function emit(event, data) {
  (listeners.get(event) || []).forEach((fn) => {
    try { fn(data); } catch (err) { console.error(err); }
  });
}

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, []);
  listeners.get(event).push(fn);
  return () => listeners.set(event, listeners.get(event).filter((f) => f !== fn));
}

export function call(method, args = {}) {
  if (!isNative) return shim(method, args);
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    if (webview) webview.postMessage({ id, method, args });
    else (android || linux).postMessage(JSON.stringify({ id, method, args }));
  });
}

// fetch verso il proxy dell'app. Su Android (e per sicurezza su Linux) il motore web non passa sempre il corpo
// delle richieste intercettate, quindi quelle che inviano dati passano dal ponte nativo.
export async function hostFetch(url, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  if (!(android || linux) || method === 'GET' || method === 'HEAD') return fetch(url, opts);
  const r = await call('http', { method, path: url, headers: opts.headers || {}, body: opts.body ?? null });
  const empty = [101, 204, 205, 304].includes(r.status);
  return new Response(empty ? null : (r.body ?? ''), { status: r.status, headers: { 'Content-Type': r.contentType || 'application/json' } });
}

// ---------------------------------------------------------------- Ripiego per il browser (solo sviluppo)
const SHIM_KEY = 'komga-reader-shim';
const shimState = () => JSON.parse(localStorage.getItem(SHIM_KEY) || '{"profiles":[],"ui":null}');
const shimSave = (s) => localStorage.setItem(SHIM_KEY, JSON.stringify(s));
let shimConnected = false;
let shimUser = null;

async function shimFetchUser() {
  const r = await fetch('/api/v2/users/me');
  if (!r.ok) throw new Error('Email o password non corretti.');
  return r.json();
}

function shimStateNode() {
  const s = shimState();
  return {
    version: 'dev', profiles: s.profiles, activeProfileId: s.activeProfileId || null, connected: shimConnected,
    serverUrl: location.origin, user: shimUser, ui: s.ui, fullscreen: !!document.fullscreenElement, dev: true,
    komfUrl: (shimConnected && s.profiles.find((p) => p.id === s.activeProfileId)?.komfUrl) || null,
  };
}

async function shim(method, args) {
  const s = shimState();
  switch (method) {
    case 'getState':
      if (s.activeProfileId && !shimConnected) {
        try { shimUser = await shimFetchUser(); shimConnected = true; } catch { /* non connesso */ }
      }
      return shimStateNode();
    case 'connect': {
      shimUser = await shimFetchUser();
      shimConnected = true;
      const profile = { id: args.profileId || Math.random().toString(36).slice(2), name: args.name || 'Server di prova', url: args.url, authType: args.authType, username: args.username, insecure: !!args.insecure, hasSecret: true };
      s.profiles = [profile, ...s.profiles.filter((p) => p.id !== profile.id)];
      s.activeProfileId = profile.id;
      shimSave(s);
      return shimStateNode();
    }
    case 'useProfile':
      shimUser = await shimFetchUser();
      shimConnected = true;
      s.activeProfileId = args.id;
      shimSave(s);
      return shimStateNode();
    case 'deleteProfile':
      s.profiles = s.profiles.filter((p) => p.id !== args.id);
      if (s.activeProfileId === args.id) { s.activeProfileId = null; shimConnected = false; }
      shimSave(s);
      return shimStateNode();
    case 'logout':
      s.activeProfileId = null; shimConnected = false; shimSave(s);
      return shimStateNode();
    case 'saveUi':
      s.ui = args.ui; shimSave(s);
      return null;
    case 'setKomfUrl': {
      // Nel browser il server di prova risponde anche alle richieste /komf/…
      const p = s.profiles.find((x) => x.id === s.activeProfileId);
      if (!p) throw new Error('Non connesso a nessun server.');
      let u = String(args.url || '').trim().replace(/\/+$/, '');
      if (u && !/^https?:\/\//i.test(u)) u = `http://${u}`;
      p.komfUrl = u || null;
      shimSave(s);
      return shimStateNode();
    }
    case 'setFullscreen': {
      const want = args.value ?? !document.fullscreenElement;
      try {
        if (want && !document.fullscreenElement) await document.documentElement.requestFullscreen();
        if (!want && document.fullscreenElement) await document.exitFullscreen();
      } catch { /* ignorato */ }
      setTimeout(() => emit('fullscreen', { value: !!document.fullscreenElement }), 50);
      return want;
    }
    case 'setTitle':
      document.title = args.title ? `${args.title} — Komga Reader` : 'Komga Reader';
      return null;
    case 'download': {
      const a = document.createElement('a');
      a.href = args.url; a.download = args.fileName || '';
      a.click();
      return null;
    }
    case 'openExternal':
      window.open(args.url, '_blank');
      return null;
    case 'cacheInfo':
    case 'clearCache':
      return { bytes: 0 };
    default:
      return null;
  }
}
