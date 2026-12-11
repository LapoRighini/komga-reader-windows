// Aggiornamenti automatici: l'app legge l'ultima release pubblica su GitHub, scarica il nuovo exe, APK o pacchetto,
// ne verifica l'impronta SHA-256 e lo installa (Windows: sostituisce l'exe e riavvia; Android: installer di sistema;
// Linux: apt o pacman con la password di amministratore, poi riavvia).
import { call, on, isNative, platform } from './host.js';
import { prefs, savePrefs, state } from './state.js';
import { esc, icon, toast, fmtBytes, fmtDate } from './ui.js';

export const RELEASES_URL = 'https://github.com/Solaire97/komga-reader-windows/releases';
// Su Linux solo se l'app è installata dal pacchetto .deb o Arch.
export const updatesSupported = () => isNative && state.host?.updates !== false;

const u = { info: null, checking: null, checkedAt: null, downloading: false, ready: false, progress: null, error: '', path: '' };
let progressToast = null;
let noticeToast = null;
let notified = '';

const changed = () => window.dispatchEvent(new CustomEvent('kr:update-changed'));
export const updateAvailable = () => !!u.info?.available && u.info.latest !== prefs.skipVersion;
export const latestVersion = () => u.info?.latest || '';
const installLabel = () => (platform === 'android' ? 'Installa' : 'Riavvia e aggiorna');

export function checkForUpdates({ silent = false } = {}) {
  if (!updatesSupported()) return Promise.resolve(null);
  if (u.checking) return u.checking;
  u.error = '';
  u.checking = call('checkUpdate').then((info) => {
    u.info = info;
    u.ready = !!info?.ready;
    u.checkedAt = new Date();
    if (!silent && info && !info.available) toast({ type: 'ok', title: 'Hai l\'ultima versione', sub: `Komga Reader ${info.current}` });
    if (!silent && info?.available) openUpdateDialog();
    return info;
  }).catch((err) => {
    u.error = err.message;
    if (!silent) toast({ type: 'error', title: 'Controllo non riuscito', sub: err.message, timeout: 7000 });
    return null;
  }).finally(() => {
    u.checking = null;
    changed();
  });
  changed();
  return u.checking;
}

// All'avvio (e poi ogni 12 ore): un avviso discreto, una sola volta per versione.
export async function autoCheck() {
  if (!updatesSupported() || !prefs.autoUpdate || u.downloading) return;
  const info = await checkForUpdates({ silent: true });
  if (!info?.available || info.latest === prefs.skipVersion || notified === info.latest) return;
  notified = info.latest;
  noticeToast = toast({
    iconName: 'upgrade', title: `È disponibile Komga Reader ${info.latest}`, sub: `Hai la versione ${info.current}`,
    sticky: true, action: { label: 'Novità', fn: openUpdateDialog },
  });
}

export function startAutoChecks() {
  setTimeout(autoCheck, 3000);
  setInterval(autoCheck, 12 * 3600 * 1000);
}

export async function downloadUpdate() {
  if (u.downloading || !u.info?.available) return;
  if (u.ready) { installUpdate(); return; }
  noticeToast?.close();
  noticeToast = null;
  u.downloading = true;
  u.progress = { received: 0, total: u.info.size || 0 };
  changed();
  progressToast = toast({
    iconName: 'download', title: `Download di Komga Reader ${u.info.latest}`, sub: fmtBytes(u.info.size || 0), progress: 0, sticky: true,
    action: { label: 'Annulla', fn: () => call('cancelUpdate') },
  });
  try {
    const r = await call('downloadUpdate');
    u.ready = true;
    u.path = r?.path || '';
    progressToast?.close();
    toast({
      type: 'ok', title: 'Aggiornamento pronto', sticky: true,
      sub: `Versione ${u.info.latest} scaricata e verificata`,
      action: { label: installLabel(), fn: installUpdate },
    });
  } catch (err) {
    progressToast?.close();
    const cancelled = /annullat/i.test(err.message);
    toast({ type: cancelled ? 'info' : 'error', title: cancelled ? 'Download annullato' : 'Aggiornamento non riuscito', sub: cancelled ? '' : err.message, timeout: 8000 });
  } finally {
    u.downloading = false;
    u.progress = null;
    progressToast = null;
    changed();
  }
}

export async function installUpdate() {
  let wait = null;
  if (platform === 'linux') {
    wait = toast({ iconName: 'spinner', title: 'Installazione…', sub: 'Inserisci la password di amministratore, se richiesta.', sticky: true });
  }
  try {
    const r = await call('installUpdate');
    wait?.close();
    if (r?.needsPermission) {
      toast({
        iconName: 'info', title: 'Consenti l\'installazione', timeout: 14000,
        sub: 'Attiva «Consenti da questa fonte» per Komga Reader e torna all\'app: l\'installazione riparte da sola.',
      });
    } else if (platform === 'android') {
      toast({ iconName: 'spinner', title: 'Installazione…', sub: 'Conferma l\'aggiornamento nella finestra di Android.', timeout: 8000 });
    } else {
      toast({ iconName: 'spinner', title: 'Riavvio in corso…', sub: 'Komga Reader si chiude e si riapre con la nuova versione.', sticky: true });
    }
  } catch (err) {
    wait?.close();
    toast({
      type: 'error', title: 'Installazione non riuscita', sub: err.message, timeout: 12000,
      action: u.path && platform !== 'android' ? { label: 'Mostra file', fn: () => call('showInFolder', { path: u.path }) } : undefined,
    });
  }
}

on('update-progress', (d) => {
  u.progress = d;
  progressToast?.update({
    progress: d.total ? d.received / d.total : null,
    sub: `${fmtBytes(d.received)}${d.total ? ` di ${fmtBytes(d.total)}` : ''}`,
  });
  window.dispatchEvent(new CustomEvent('kr:update-progress'));
});

// Esito dell'installer di Android quando non va a buon fine (se riesce, Android chiude e sostituisce l'app).
on('update-install-result', (d) => {
  if (d?.ok) return;
  toast({ type: d?.cancelled ? 'info' : 'error', title: d?.cancelled ? 'Aggiornamento annullato' : 'Installazione non riuscita', sub: d?.message || '', timeout: 9000 });
});

// ---------------------------------------------------------------- Schermata di accesso
// Le impostazioni si aprono solo dopo l'accesso: qui si può controllare anche se il server non risponde.
export function bindLoginUpdate(el) {
  if (!el) return;
  const render = () => {
    if (!el.isConnected) { window.removeEventListener('kr:update-changed', render); return; }
    const version = `Komga Reader ${esc(state.host?.version || '')}`;
    if (!updatesSupported()) { el.innerHTML = version; return; }
    el.innerHTML = updateAvailable()
      ? `${version} · <button type="button" class="link-btn new" data-lu="notes">${icon('upgrade')}È disponibile la ${esc(u.info.latest)}</button>`
      : `${version} · <button type="button" class="link-btn" data-lu="check"${u.checking ? ' disabled' : ''}>${u.checking ? '<span class="spinner"></span>Controllo…' : `${icon('refresh')}Controlla aggiornamenti`}</button>`;
  };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lu]');
    if (!b) return;
    if (b.dataset.lu === 'notes') openUpdateDialog();
    else checkForUpdates();
  });
  window.addEventListener('kr:update-changed', render);
  render();
}

// ---------------------------------------------------------------- Note di rilascio (Markdown essenziale)
function inline(s) {
  return esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, (m, text, url) => `<a href="#" data-extlink="${url}">${text}</a>`);
}

export function renderNotes(md) {
  const out = [];
  let depth = 0;
  const setDepth = (d) => {
    while (depth < d) { out.push('<ul>'); depth++; }
    while (depth > d) { out.push('</ul>'); depth--; }
  };
  for (const raw of String(md || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    const li = line.match(/^(\s*)[-*]\s+(.*)$/);
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (li) {
      setDepth(li[1].length >= 2 ? 2 : 1);
      out.push(`<li>${inline(li[2])}</li>`);
    } else if (h) {
      setDepth(0);
      out.push(`<h4>${inline(h[1])}</h4>`);
    } else if (line.trim()) {
      setDepth(0);
      out.push(`<p>${inline(line.trim())}</p>`);
    }
  }
  setDepth(0);
  return out.join('');
}

// ---------------------------------------------------------------- Finestra «Novità»
export function openUpdateDialog() {
  const info = u.info;
  if (!info?.available) return;
  document.querySelector('.update-modal')?.closest('.modal-backdrop')?.remove();
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `
    <div class="modal update-modal" role="dialog" aria-label="Aggiornamento disponibile">
      <div class="upd-head">
        <div class="upd-badge">${icon('upgrade')}</div>
        <div class="grow"><h3>Komga Reader ${esc(info.latest)}</h3>
          <small>Hai la versione ${esc(info.current)}${info.publishedAt ? ` · pubblicata il ${esc(fmtDate(info.publishedAt))}` : ''}${info.size ? ` · ${fmtBytes(info.size)}` : ''}</small></div>
      </div>
      <div class="upd-notes">${renderNotes(info.notes) || '<p>Nessuna nota per questa versione.</p>'}</div>
      <div class="upd-foot">${icon('check')}<span>${info.sha256 ? 'Il file viene verificato con l\'impronta SHA-256 pubblicata su GitHub prima dell\'installazione.' : 'Scaricato dalla pagina delle release su GitHub.'}</span></div>
      <div class="modal-actions">
        <button class="btn ghost" data-a="skip">Salta questa versione</button>
        <span class="grow"></span>
        <button class="btn ghost" data-a="later">Più tardi</button>
        <button class="btn primary" data-a="go">${icon(u.ready ? 'upgrade' : 'download')}${u.ready ? installLabel() : 'Scarica e installa'}</button>
      </div>
    </div>`;
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  back.addEventListener('click', (e) => {
    if (e.target === back) { close(); return; }
    const link = e.target.closest('[data-extlink]');
    if (link) { e.preventDefault(); call('openExternal', { url: link.dataset.extlink }); return; }
    const b = e.target.closest('[data-a]');
    if (!b) return;
    close();
    if (b.dataset.a === 'skip') {
      prefs.skipVersion = info.latest;
      savePrefs();
      changed();
      toast({ title: `Versione ${info.latest} saltata`, sub: 'Non verrà più segnalata. Puoi installarla dalle Impostazioni.' });
    } else if (b.dataset.a === 'go') {
      if (u.ready) installUpdate();
      else downloadUpdate();
    }
  });
  document.addEventListener('keydown', onKey, true);
  document.getElementById('layer-root').appendChild(back);
  back.querySelector('[data-a="go"]').focus();
}

// ---------------------------------------------------------------- Impostazioni
export function updateSettingsCard(tog) {
  const version = esc(state.host?.version || '');
  if (!updatesSupported()) {
    return `
    <div class="set-card">
      <h3>${icon('upgrade')}Aggiornamenti</h3>
      <div class="set-row"><div class="label"><b>Komga Reader ${version}</b><small>Gli aggiornamenti automatici funzionano nelle app per Windows e Android e nei pacchetti per Debian e Arch. Le versioni sono sulla <a href="#" data-extlink="${RELEASES_URL}" style="color:var(--accent)">pagina delle release</a>.</small></div></div>
    </div>`;
  }
  return `
    <div class="set-card" id="updates">
      <h3>${icon('upgrade')}Aggiornamenti</h3>
      <div class="set-row"><div class="label"><b>Komga Reader ${version}</b><small class="upd-status" id="upd-status"></small></div><div class="upd-actions" id="upd-actions"></div></div>
      <div class="set-row"><div class="label"><b>Controlla all'avvio</b><small>Avvisa quando esce una nuova versione su GitHub</small></div>${tog('autoUpdate', prefs.autoUpdate)}</div>
    </div>`;
}

const checkedAt = () => (u.checkedAt ? ` · controllato alle ${u.checkedAt.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}` : '');

export function bindUpdateSettings(el) {
  const statusEl = el.querySelector('#upd-status');
  const actionsEl = el.querySelector('#upd-actions');
  if (!statusEl) return;
  const render = () => {
    if (!statusEl.isConnected) {
      window.removeEventListener('kr:update-changed', render);
      window.removeEventListener('kr:update-progress', render);
      return;
    }
    const info = u.info;
    let status;
    let actions = '';
    if (u.checking) {
      status = '<span class="spinner"></span>Controllo in corso…';
    } else if (u.downloading) {
      const p = u.progress;
      status = `<span class="spinner"></span>Download della ${esc(info?.latest)}${p?.total ? ` · ${Math.round((p.received / p.total) * 100)}%` : ''}`;
      actions = '<button class="btn sm" data-u="cancel">Annulla</button>';
    } else if (info?.available && u.ready) {
      status = `<span class="dot ok"></span>La versione ${esc(info.latest)} è scaricata e pronta`;
      actions = `<button class="btn sm" data-u="notes">Novità</button><button class="btn sm primary" data-u="install">${icon('upgrade')}${installLabel()}</button>`;
    } else if (info?.available) {
      status = `<span class="dot new"></span>È disponibile la versione ${esc(info.latest)}${info.latest === prefs.skipVersion ? ' (saltata)' : ''}`;
      actions = `<button class="btn sm" data-u="notes">Novità</button><button class="btn sm primary" data-u="download">${icon('download')}Scarica e installa</button>`;
    } else if (u.error) {
      status = `<span class="dot bad"></span>${esc(u.error)}`;
    } else if (info) {
      status = `<span class="dot ok"></span>Hai l'ultima versione${checkedAt()}`;
    } else {
      status = 'Non ancora controllato';
    }
    // Il pulsante resta sempre al suo posto (disattivato durante il controllo), tranne durante il download.
    if (!u.downloading) {
      actions += `<button class="btn sm${info?.available ? '' : ' primary'}" data-u="check"${u.checking ? ' disabled' : ''}>${icon('refresh')}Controlla aggiornamenti</button>`;
    }
    statusEl.innerHTML = status;
    actionsEl.innerHTML = actions;
  };
  actionsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-u]');
    if (!b) return;
    const a = b.dataset.u;
    if (a === 'check') checkForUpdates();
    else if (a === 'notes') openUpdateDialog();
    else if (a === 'download') downloadUpdate();
    else if (a === 'install') installUpdate();
    else if (a === 'cancel') call('cancelUpdate');
  });
  window.addEventListener('kr:update-changed', render);
  window.addEventListener('kr:update-progress', render);
  render();
  if (!u.info && !u.checking && !u.error) checkForUpdates({ silent: true });
}
