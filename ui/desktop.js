/* Modulor desktop — ponte tra l'editor (lo stesso file HTML della versione web) e l'app Tauri.
 *
 * L'editor resta identico: questo file
 *  - carica le configurazioni da Library/Configurations PRIMA di avviare l'editor e gli passa un archivio
 *    (window.MODULOR_STORE) al posto di localStorage; ogni modifica viene salvata da sola dopo 500 ms;
 *  - sostituisce le esportazioni del browser con finestre di salvataggio native;
 *  - aggiunge Salva in libreria (Library/Tiles), Salva / Apri / Esporta timeline (.modulor);
 *  - mostra la finestra di recupero quando non si può scrivere, senza mai dire «salvato» se non è vero.
 *
 * Tutto sta dentro questa funzione: l'editor dichiara variabili globali con let/const e un nome uguale qui
 * fuori lo romperebbe.
 */
(function () {
'use strict';
const TA = window.__TAURI__;
if (!TA) return;   /* aperto in un browser normale: l'editor funziona da solo con localStorage */

const invoke = TA.core.invoke, dlg = TA.dialog, opener = TA.opener, win = TA.window.getCurrentWindow();
const FORMAT = 1;   /* versione del formato .modulor scritta da questa app */
let APPV = '1.0.0', LIB = null, notes = [];
const $ = id => document.getElementById(id);
const esc = t => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const base = p => String(p || '').split(/[\\/]/).pop();
const join = (d, f) => d ? d.replace(/[\\/]+$/, '') + (d.indexOf('\\') >= 0 ? '\\' : '/') + f : f;
const dirOf = p => { const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); return i > 0 ? p.slice(0, i) : null; };
const pngOf = c => c.toDataURL('image/png').split(',')[1];
const today = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + z(d.getHours()) + '.' + z(d.getMinutes()); };
const isStorageErr = s => s === 'NOLIB' || /permesso|Impossibile (scrivere|creare|sostituire)|Scrittura|non completata|dimensione attesa|denied|read-only|sola lettura/i.test(s);
const say = t => { try { msg(t); } catch (e) {} };   /* msg è la notifica dell'editor */

/* ================================================================ configurazioni */
const FILES = { settings: 'settings.json', rotations: 'rotations.json', transitions: 'transitions.json' };
const KEYFILE = { 'tw-keys': 'settings', 'tw-alert': 'settings', 'desk-export': 'settings', 'tw-size': 'settings', 'tw-saved': 'rotations', 'tw-trans': 'transitions' };
const mem = {}, dirty = new Set(), blocked = new Set();
let tmr = 0, saving = null, failEpisode = false;
const STORE = {
  get: k => (k in mem ? mem[k] : null),
  set: (k, v) => { v = String(v); if (mem[k] === v) return; mem[k] = v; mark(KEYFILE[k]); },
  del: k => { if (mem[k] == null) return; delete mem[k]; mark(KEYFILE[k]); }
};
function mark(f) { if (!f) return; dirty.add(f); ind('pending'); clearTimeout(tmr); tmr = setTimeout(flush, 500); }
const parseJ = (v, d) => { try { return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
const head = f => ({ format: 'modulor-' + f, version: 1, app: 'Modulor', appVersion: APPV, savedAt: new Date().toISOString() });
function docFor(f) {
  if (f === 'settings') {
    const k = parseJ(mem['tw-keys'], {}), hue = k.hue, pl = k.plock; delete k.hue; delete k.plock;
    return Object.assign(head(f), {
      _info: 'Impostazioni di Modulor, salvate automaticamente. shortcuts: scorciatoie (azione -> combinazione, vuoto = nessuna). highlightHue: tonalità di evidenziazione 0-360. infiniteCursor: Cursore infinito. svgNoticeDismissed: avviso sull\'SVG già chiuso. exportFolder: ultima cartella di esportazione (non è la Library). Un valore null vuol dire «predefinito».',
      shortcuts: k, highlightHue: hue === undefined ? null : +hue, infiniteCursor: pl === undefined ? null : !!+pl,
      svgNoticeDismissed: mem['tw-alert'] === '1', exportFolder: mem['desk-export'] || null, exportSizes: parseJ(mem['tw-size'], null)
    });
  }
  if (f === 'rotations') {
    const a = parseJ(mem['tw-saved'], []);
    return Object.assign(head(f), {
      _info: 'Rotazioni salvate in Manuale. name: nome; size: lato del modulo che si ripete; rows: una stringa per riga, ogni cifra 0-3 è un quarto di giro in senso orario.',
      rotations: a.map(s => ({ name: s.nm, size: s.n, rows: Array.from({ length: s.n }, (_, r) => Array.from({ length: s.n }, (_, c) => (s.a[r * 32 + c] || 0) & 3).join('')) }))
    });
  }
  const a = parseJ(mem['tw-trans'], []);
  return Object.assign(head(f), {
    _info: 'Transizioni a maschera personalizzate. steps: numero di passi; order: 64 valori (griglia 8x8 riga per riga) con il passo in cui si rivela ciascun modulo (= steps: mai).',
    transitions: a.map(t => ({ name: t.name, steps: t.N, order: t.ord }))
  });
}
function absorb(f, d) {
  if (f === 'settings') {
    const k = Object.assign({}, d.shortcuts || {});
    if (d.highlightHue != null) k.hue = d.highlightHue;
    if (d.infiniteCursor != null) k.plock = d.infiniteCursor ? 1 : 0;
    if (Object.keys(k).length) mem['tw-keys'] = JSON.stringify(k);
    if (d.svgNoticeDismissed) mem['tw-alert'] = '1';
    if (d.exportSizes) mem['tw-size'] = JSON.stringify(d.exportSizes);
    if (d.exportFolder) mem['desk-export'] = String(d.exportFolder);
  } else if (f === 'rotations') {
    mem['tw-saved'] = JSON.stringify((d.rotations || []).map(s => {
      const a = new Array(1024).fill(0);
      (s.rows || []).forEach((row, r) => [...String(row)].forEach((ch, c) => { if (r < 32 && c < 32) a[r * 32 + c] = (+ch || 0) & 3; }));
      return { nm: String(s.name || 'Rotazione'), n: Math.max(1, Math.min(32, +s.size || 8)), a };
    }));
  } else {
    mem['tw-trans'] = JSON.stringify((d.transitions || []).map(t => ({ name: String(t.name || 'Personalizzata'), N: Math.max(1, +t.steps || 1), ord: (t.order || []).slice(0, 64) })));
  }
}
/* Le versioni future aggiungeranno qui le conversioni dei file più vecchi (mai scartando dati). */
const MIGRATE = { settings: {}, rotations: {}, transitions: {} };

async function loadConfigs() {
  for (const f of Object.keys(FILES)) {
    let t;
    try { t = await invoke('config_read', { name: FILES[f] }); }
    catch (e) { blocked.add(f); notes.push('Non riesco a leggere ' + FILES[f] + ' (' + e + '): finché non si risolve non lo sovrascrivo.'); continue; }
    if (t == null) continue;
    let d;
    try { d = JSON.parse(t); }
    catch (e) {
      try { const to = await invoke('config_set_aside', { name: FILES[f] }); notes.push(FILES[f] + ' era danneggiato: l\'ho messo da parte come «' + base(to) + '» e riparto dai valori predefiniti.'); }
      catch (e2) { blocked.add(f); notes.push(FILES[f] + ' è danneggiato e non riesco a spostarlo: non lo sovrascrivo.'); }
      continue;
    }
    if (d.format !== 'modulor-' + f) { blocked.add(f); notes.push(FILES[f] + ' non sembra un file di Modulor: non lo uso e non lo sovrascrivo.'); continue; }
    let v = +d.version || 0;
    while (v < 1 && MIGRATE[f][v]) { d = MIGRATE[f][v](d); v = +d.version; }
    if (v > 1) { blocked.add(f); notes.push(FILES[f] + ' viene da una versione più recente di Modulor: lo leggo ma non lo sovrascrivo.'); }
    absorb(f, d);
  }
}

async function flush() {
  clearTimeout(tmr);
  if (saving) { await saving; if (!dirty.size) return true; }
  if (!dirty.size) { ind('saved'); return true; }
  if (!LIB || !LIB.active) { ind('error'); autoProblem('Nessuna cartella Library scrivibile.'); return false; }
  const list = [...dirty].filter(f => !blocked.has(f));
  if (!list.length) { ind('blocked'); return true; }
  saving = (async () => {
    let err = null;
    for (const f of list) {
      dirty.delete(f);   /* se cambia di nuovo mentre scrivo torna sporco da solo */
      try { await invoke('config_write', { name: FILES[f], content: JSON.stringify(docFor(f), null, 2) }); }
      catch (e) { err = String(e); dirty.add(f); }
    }
    return err;
  })();
  const err = await saving; saving = null;
  if (err) { ind('error', err); autoProblem(err); return false; }
  failEpisode = false;
  if ([...dirty].some(f => !blocked.has(f))) { ind('pending'); tmr = setTimeout(flush, 500); } else ind('saved');
  return true;
}
/* un solo avviso per episodio: la finestra non si ripresenta finché un salvataggio non riesce */
function autoProblem(err) {
  if (failEpisode) return;
  failEpisode = true;
  recover({ reason: 'auto', error: err }).then(r => { if (r === true) flush(); });
}

/* indicatore discreto in alto */
let indT = 0;
function ind(state, err) {
  const e = $('dsave'); if (!e) return;
  clearTimeout(indT); e.className = ''; e.title = '';
  if (state === 'pending') { e.textContent = 'Salvataggio…'; }
  else if (state === 'saved') { e.textContent = '✓ Salvato'; e.className = 'ok'; indT = setTimeout(() => e.classList.add('fade'), 1600); }
  else if (state === 'blocked') { e.textContent = 'Alcune impostazioni non si salvano'; e.className = 'err'; e.title = 'Vedi Impostazioni'; }
  else { e.textContent = '● Non salvato'; e.className = 'err'; e.title = (err ? err + '\n' : '') + 'Clicca per scegliere dove salvare'; }
}

/* ================================================================ finestre */
function css() {
  const s = document.createElement('style');
  s.textContent = `
#dsave{font-size:12px;color:var(--mu);margin:0 4px 0 2px;white-space:nowrap;transition:opacity .6s}#dsave.ok{color:var(--mu)}#dsave.fade{opacity:.35}#dsave.err{color:#ff8a7a;cursor:pointer}
.dk{width:min(560px,calc(100% - 28px))}.dk .gd{padding:20px 22px}.dk h2{margin:0 0 8px}.dk p{margin:6px 0;color:var(--tx)}.dk .mu{color:var(--mu)}
.dk .box{border:1px solid var(--ln);border-radius:8px;padding:10px 12px;margin:10px 0}.dk .box b{display:block;margin-bottom:4px}
.dk code,.libp{font:12px ui-monospace,Menlo,Consolas,monospace;background:var(--bg);border:1px solid var(--ln);border-radius:5px;padding:2px 6px;word-break:break-all;user-select:text}
.dk .er{color:#ff8a7a;min-height:1.2em}.dk .row{flex-wrap:wrap}
.dk input.nm{flex:1;height:32px;background:var(--bg);border:1px solid var(--ln);border-radius:6px;color:var(--tx);padding:0 10px}
.tll{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;max-height:52vh;overflow:auto;margin:10px 0}
.tll button{display:flex;flex-direction:column;gap:5px;align-items:stretch;text-align:left;padding:6px}.tll img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:5px;background:#fff}
.tll small{display:block}.tll button{justify-content:flex-start;min-width:0}.tll .nm{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;line-height:1.3;flex:none}.libp{display:block;margin:6px 0}`;
  document.head.append(s);
}
function modal(cls) { const d = document.createElement('dialog'); d.className = 'dk ' + (cls || ''); d.innerHTML = '<div class="gd"></div>'; document.body.append(d); d.addEventListener('cancel', e => e.preventDefault()); return d; }

/* --- recupero: la cartella non è scrivibile --- */
let recovering = null;
function recover(ctx) {
  if (recovering) return recovering;
  recovering = new Promise(res => {
    const d = modal(), g = d.firstChild, mac = LIB && LIB.platform === 'macos';
    const where = (LIB && (LIB.active || LIB.portable)) || 'la cartella Library';
    const why = ctx.reason === 'start' ? 'Modulor non può salvare i dati perché non ha il permesso di scrivere in questa posizione:'
      : ctx.reason === 'close' ? 'Alcune modifiche alle impostazioni non sono state salvate perché Modulor non riesce a scrivere in:'
      : 'Modulor non è riuscito a salvare perché non può scrivere in:';
    g.innerHTML = `<h2>Modulor non riesce a salvare</h2><p>${why}</p><p><code>${esc(where)}</code></p>
${ctx.error && ctx.error !== 'NOLIB' ? `<p class="mu">Dettaglio: ${esc(ctx.error)}</p>` : ''}
${LIB && LIB.problem && ctx.reason === 'start' ? `<p class="mu">${esc(LIB.problem)}</p>` : ''}
<p class="mu">Finché non scegli, il lavoro aperto e le modifiche non salvate restano in memoria.</p>
${LIB && LIB.translocated ? `<div class="box"><b>macOS sta eseguendo Modulor da una copia temporanea di sola lettura</b>Succede con le app scaricate e non ancora spostate. Chiudi Modulor, trascina con il Finder <i>Modulor.app</i> fuori dalla cartella Modulor e poi di nuovo dentro, e riaprila: da quel momento la cartella Library accanto all'app funziona.</div>` : ''}
<div class="box"><b>1 · Scegli un'altra posizione</b>Cartella consigliata: <code>${esc(LIB ? LIB.suggested : '')}</code>
<div class="row"><button class="b on" data-a="sug">Usa la cartella consigliata</button><button class="b" data-a="pick">Scegli un'altra cartella…</button></div>
<div class="mu">Modulor la ricorderà ai prossimi avvii. In una cartella qualsiasi crea una sottocartella «Modulor Library».</div></div>
<div class="box"><b>2 · Sposta tutta la cartella Modulor</b>Chiudi Modulor, sposta l'intera cartella <i>Modulor</i> (l'app insieme alla cartella Library) in un posto dove puoi scrivere, per esempio Documenti${mac ? '' : ' o il Desktop'}, e riapri l'app. Così app e dati restano insieme.
<div class="row"><button class="b" data-a="quit">Chiudi Modulor</button></div></div>
<p class="er"></p><div class="row"><span class="sp"></span>${ctx.reason === 'close' ? '<button class="b" data-a="force">Chiudi senza salvare</button>' : ''}<button class="b" data-a="no">Annulla</button></div>`;
    const er = g.querySelector('.er');
    const done = v => { d.close(); d.remove(); res(v); };
    const tryPath = async p => {
      er.textContent = 'Provo a scrivere…';
      try {
        const was = LIB && LIB.active;
        LIB = await invoke('library_choose', { path: p });
        er.textContent = '';
        if (LIB.notice) notes.push(LIB.notice);
        if (was !== LIB.active && started) await adoptNewLibrary();
        libUI();
        say('Library: ' + LIB.active);
        done(true);
      } catch (e) { er.textContent = 'Neanche qui Modulor può scrivere (' + e + '). Scegli un\'altra cartella.'; }
    };
    g.onclick = async e => {
      const a = e.target.closest('[data-a]'); if (!a) return;
      const k = a.dataset.a;
      if (k === 'sug') { if (LIB) tryPath(LIB.suggested); }
      else if (k === 'pick') { const p = await dlg.open({ directory: true, title: 'Dove salva Modulor i suoi dati?' }); if (p) tryPath(p); }
      else if (k === 'quit') {
        const ok = await dlg.ask('Le modifiche alle impostazioni non salvate andranno perse. Il lavoro aperto (modulo, timeline) va esportato prima, se ti serve.\n\nChiudere Modulor?', { title: 'Chiudi Modulor', kind: 'warning', okLabel: 'Chiudi', cancelLabel: 'Annulla' });
        if (ok) { done('quit'); quit(); }
      }
      else if (k === 'force') done('quit');
      else done(false);
    };
    d.showModal();
  }).finally(() => { recovering = null; });
  return recovering;
}
/* nuova Library scelta mentre l'app è aperta: i file che lì mancano vengono scritti, quelli che ci sono non si toccano
   (salvo le modifiche fatte e non ancora salvate, che vincono) */
async function adoptNewLibrary() {
  let existing = 0;
  for (const f of Object.keys(FILES)) {
    blocked.delete(f);
    let t = null; try { t = await invoke('config_read', { name: FILES[f] }); } catch (e) {}
    if (t == null) dirty.add(f); else if (!dirty.has(f)) existing++;
  }
  if (existing) notes.push('Nella cartella scelta c\'erano già impostazioni salvate: le userà al prossimo avvio. Le modifiche fatte da ora vengono salvate lì.');
  failEpisode = false;
  await flush();
}

/* --- piccole finestre: nome, scelta, messaggio --- */
function askName(title, label, def, okLabel) {
  return new Promise(res => {
    const d = modal(), g = d.firstChild;
    g.innerHTML = `<h2>${esc(title)}</h2><p class="mu">${esc(label)}</p><div class="row"><input class="nm" maxlength="80"></div><div class="row"><span class="sp"></span><button class="b" data-a="no">Annulla</button><button class="b on" data-a="ok">${esc(okLabel || 'Salva')}</button></div>`;
    const inp = g.querySelector('input'); inp.value = def || '';
    const done = v => { d.close(); d.remove(); res(v); };
    g.onclick = e => { const a = e.target.closest('[data-a]'); if (!a) return; if (a.dataset.a === 'ok') { const v = inp.value.trim(); if (v) done(v); else inp.focus(); } else done(null); };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') { const v = inp.value.trim(); if (v) done(v); } if (e.key === 'Escape') done(null); };
    d.showModal(); inp.focus(); inp.select();
  });
}
function choice(title, text, buttons) {
  return new Promise(res => {
    const d = modal(), g = d.firstChild;
    g.innerHTML = `<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="row"><span class="sp"></span>${buttons.map(([t, v, on]) => `<button class="b${on ? ' on' : ''}" data-a="${v}">${esc(t)}</button>`).join('')}</div>`;
    g.onclick = e => { const a = e.target.closest('[data-a]'); if (!a) return; d.close(); d.remove(); res(a.dataset.a); };
    d.showModal();
  });
}
const fail = (title, e) => dlg.message(String(e && e.message || e), { title, kind: 'error' });

/* operazione sulla Library: se fallisce per i permessi propone il recupero e riprova; se l'utente annulla, niente è perso */
async function libOp(fn, title) {
  for (;;) {
    try { return await fn(); }
    catch (e) {
      const s = String(e);
      if (s === 'EXISTS') throw e;
      if (!isStorageErr(s)) { await fail(title, s); return null; }
      const r = await recover({ reason: 'op', error: s });
      if (r !== true) { say(title + ': annullato, il lavoro resta aperto'); return null; }
    }
  }
}

/* ================================================================ esportazioni (fuori dalla Library) */
const exportDir = () => mem['desk-export'] || null;
async function pickExportDir() {
  const p = await dlg.open({ directory: true, title: 'Cartella di esportazione', defaultPath: exportDir() || undefined });
  if (!p) return null;
  if (!(await invoke('dir_writable', { path: p }))) { await fail('Esportazione', 'Modulor non può scrivere in ' + p + '. Scegli un\'altra cartella.'); return null; }
  STORE.set('desk-export', p); say('Esporto in: ' + p); return p;
}
const outDir = async () => exportDir() || await TA.path.downloadDir();
async function writePng(c, name, what) {
  try { const dir = await outDir(); await invoke('export_write', { path: join(dir, name), data: pngOf(c) }); say(what + ' salvato in ' + dir); return true; }
  catch (e) { await fail('Esportazione non riuscita', e); return false; }
}
const stamp = () => today().replace(/[:]/g, '.');
async function exportTile() { if (await writePng(scaled(tile, exSize('m')), 'modulor-modulo ' + stamp() + '.png', 'Modulo')) tileBase = tileSig(); }
async function exportPattern() {
  const S = exSize('p'), c = document.createElement('canvas'); c.width = c.height = S;
  pat(c.getContext('2d'), (F0() || items.find(x => x.t == 'f')).rot, n, S, false);
  await writePng(c, 'modulor-pattern ' + stamp() + '.png', 'Pattern');
}
async function exportFrames() {
  if (animSrc == null) return say('Scegli prima la sorgente');
  const root = exportDir() || (LIB && LIB.active ? join(LIB.active, 'Frames') : await TA.path.downloadDir());
  const dir = join(root, (project.name || stamp()).replace(/[\\/:*?"<>|]/g, '-'));
  const F = flat(), S = exSize('p'), c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  for (let i = 0; i < F.length; i++) {
    pat(g, F[i].rot, 8, S, false);
    try { await invoke('export_write', { path: join(dir, (i + 1) + '.png'), data: pngOf(c) }); }
    catch (e) { return fail('Esportazione dei frame interrotta', e); }
  }
  say('Frames salvati in ' + dir);
}

/* ================================================================ libreria dei moduli (Library/Tiles) */
function imgOf(b64) { return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Immagine non leggibile')); im.src = 'data:image/png;base64,' + b64; }); }
async function saveTileToLibrary(name, overwrite) {
  return libOp(() => invoke('tile_save', { name, png: pngOf(tile), overwrite: !!overwrite }), 'Salva in libreria');
}
async function saveTileUI() {
  const name = await askName('Salva in libreria', 'Il modulo viene salvato come PNG in Library/Tiles.', 'Modulo ' + today());
  if (!name) return;
  let r;
  try { r = await saveTileToLibrary(name, false); }
  catch (e) {
    if (String(e) !== 'EXISTS') return;
    if (!(await dlg.ask('Esiste già un modulo chiamato «' + name + '». Vuoi sostituirlo?', { title: 'Salva in libreria', kind: 'warning', okLabel: 'Sostituisci', cancelLabel: 'Annulla' }))) return;
    try { r = await saveTileToLibrary(name, true); } catch (e2) { return; }
  }
  if (r) { tileBase = tileSig(); say('Modulo salvato in libreria: ' + r.name); }
}
async function loadIntoEditor(b64) {
  const im = await imgOf(b64);
  if (anim) { const R0 = clamp(Math.max(im.naturalWidth, im.naturalHeight), 64, 4096); svgC.width = svgC.height = R0; const g = svgC.getContext('2d'); g.clearRect(0, 0, R0, R0); g.drawImage(im, 0, 0, R0, R0); animSrc = 'svg'; srcUI(); }
  else { snap(); tc.fillStyle = '#fff'; tc.fillRect(0, 0, T, T); tc.drawImage(im, 0, 0, T, T); }
  draw();
}
/* per il futuro pannello della libreria: elenco, anteprime, carica, rinomina, elimina */
window.ModulorLibrary = {
  info: () => invoke('library_info'),
  tiles: () => invoke('tiles_list'),
  thumbnail: file => invoke('tile_read', { file }).then(b => 'data:image/png;base64,' + b),
  saveCurrent: (name, overwrite) => saveTileToLibrary(name, overwrite),
  load: async file => loadIntoEditor(await invoke('tile_read', { file })),
  rename: (file, name) => invoke('tile_rename', { file, name }),
  remove: file => invoke('tile_delete', { file }),
  timelines: () => invoke('timelines_list'),
  openTimeline: path => openTimelinePath(path)
};

/* ================================================================ timeline (.modulor) */
let project = { name: null, created: null, path: null }, tlBase = '', tileBase = '';
const rows = a => Array.from({ length: 8 }, (_, r) => Array.from({ length: 8 }, (_, c) => (a[r * 32 + c] || 0) & 3).join(''));
const unrows = rs => { const a = new Uint8Array(1024); (rs || []).forEach((row, r) => [...String(row)].forEach((ch, c) => { if (r < 32 && c < 32) a[r * 32 + c] = (+ch || 0) & 3; })); return a; };
function slideOf(x) {
  if (x.sl) return { name: x.sl[0], variant: x.sl[1] };
  const pr = SLP.find(p => x.name.indexOf(p.name + ' · ') === 0); if (!pr) return null;
  const v = pr.vs.findIndex(v => x.name === pr.name + ' · ' + v[0]); return v < 0 ? null : { name: pr.name, variant: v };
}
function tlItemsOut() {
  return items.map(x => {
    if (x.t === 'f') { const m = {}; for (const k in x.mem) m[k] = rows(x.mem[k]); return { type: 'frame', len: x.len, rot: rows(x.rot), mem: m }; }
    if (x.base) { const s = slideOf(x); if (!s) throw new Error('La transizione «' + x.name + '» non si può salvare.'); return { type: 'transition', kind: 'slide', name: x.name, N: x.N, N0: x.N0, slide: s }; }
    return { type: 'transition', kind: 'mask', name: x.name, N: x.N, N0: x.N0, ord0: (x.ord0 || x.ord).slice(), ord: x.ord.slice() };
  });
}
function framesDoc() {
  return {
    format: 'modulor-timeline', version: FORMAT,
    _info: 'Sequenza dell\'animazione. grid: celle per lato. items: frame (len = durata in frame, rot = righe di cifre 0-3, quarti di giro orari; mem = rotazione tenuta da ogni modalità) e transizioni (mask: ord = passo in cui si rivela ciascuna cella 8x8; slide: transizione a scorrimento per nome e variante). fps e loop: riproduzione. rotation: impostazioni di rotazione dell\'Animazione.',
    grid: 8, fps, loop, rotation: saveLS(), source: { kind: animSrc }, items: tlItemsOut()
  };
}
const tlSig = () => { try { return JSON.stringify([animSrc, fps, loop, tlItemsOut()]); } catch (e) { return String(Math.random()); } };
function tileSig() { const d = tc.getImageData(0, 0, tile.width, tile.height).data; let h = 2166136261; for (let i = 0; i < d.length; i += 7) h = Math.imul(h ^ d[i], 16777619); return String(h >>> 0); }
function buildProject(name) {
  const src = curTile(), now = new Date().toISOString(), th = document.createElement('canvas'); th.width = th.height = 256;
  const first = items.find(x => x.t === 'f'); pat(th.getContext('2d'), first ? first.rot : new Uint8Array(1024), 8, 256, false);
  const fr = framesDoc();
  const manifest = {
    format: 'modulor-project', formatVersion: FORMAT, app: 'Modulor', appVersion: APPV, name,
    created: project.created || now, modified: now,
    tile: { file: 'tile/source.png', format: 'png', width: src.width, height: src.height, source: animSrc === 'bmp' ? 'modulo bitmap di Modulor' : 'importato (SVG rasterizzato o immagine)' },
    timeline: { file: 'timeline/frames.json', items: items.length, frames: flat().length, fps },
    preview: 'preview/thumbnail.png',
    compatibility: { minimumFormat: 1, note: 'Le versioni future leggono questo formato e lo convertono se serve, senza scartare dati.' }
  };
  return { manifest: JSON.stringify(manifest, null, 2), frames: JSON.stringify(fr, null, 2), tile: pngOf(src), thumb: pngOf(th) };
}
function checkReady() {
  if (!anim) { say('Salva timeline funziona in Animazione'); return false; }
  if (animSrc == null) { say('Scegli prima la sorgente (Importa SVG o Usa modulo bitmap)'); return false; }
  return true;
}
async function saveTimeline() {
  if (!checkReady()) return;
  const name = await askName('Salva timeline', 'La timeline viene salvata in Library/Timelines con una copia del suo modulo, così resta completa anche se il modulo cambia.', project.name || 'Timeline ' + today());
  if (!name) return;
  let data; try { data = buildProject(name); } catch (e) { return fail('Salva timeline', e); }
  const same = project.name === name && project.path && LIB && LIB.active && project.path.indexOf(LIB.active) === 0;
  const write = ow => invoke('timeline_write', { path: null, name, overwrite: ow, manifest: data.manifest, frames: data.frames, tile: data.tile, thumb: data.thumb });
  let path;
  try { path = await libOp(() => write(same), 'Salva timeline'); }
  catch (e) {
    if (String(e) !== 'EXISTS') return;
    if (!(await dlg.ask('Esiste già una timeline chiamata «' + name + '». Vuoi sostituirla?', { title: 'Salva timeline', kind: 'warning', okLabel: 'Sostituisci', cancelLabel: 'Annulla' }))) return;
    try { path = await libOp(() => write(true), 'Salva timeline'); } catch (e2) { return; }
  }
  if (!path) return;
  const m = JSON.parse(data.manifest);
  project = { name, created: m.created, path }; tlBase = tlSig();
  say('Timeline salvata: ' + name);
}
/* migrazioni dei progetti: chiave = versione da cui partire */
const MIGRATE_PROJECT = {};
async function openTimelinePath(path) {
  let pr;
  try { pr = await invoke('timeline_read', { path }); } catch (e) { return fail('Apri timeline', e); }
  let man, fr;
  try { man = JSON.parse(pr.manifest); fr = JSON.parse(pr.frames); } catch (e) { return fail('Apri timeline', 'Il progetto è danneggiato: ' + e.message); }
  if (man.format !== 'modulor-project') return fail('Apri timeline', 'Questo file non è un progetto Modulor.');
  let v = +man.formatVersion || 0;
  if (v > FORMAT) return fail('Apri timeline', 'Questo progetto è stato salvato con una versione più recente di Modulor (formato ' + v + '; questa versione apre fino al formato ' + FORMAT + '). Aggiorna Modulor per aprirlo: il file non è stato modificato.');
  while (v < FORMAT) {
    if (!MIGRATE_PROJECT[v]) return fail('Apri timeline', 'Il formato ' + v + ' di questo progetto non è supportato. Il file non è stato modificato.');
    [man, fr] = MIGRATE_PROJECT[v](man, fr); v = +man.formatVersion;
  }
  const out = [], lost = [];
  for (const it of fr.items || []) {
    if (it.type === 'frame') { const f = mkF(unrows(it.rot)); f.len = clamp(+it.len || 1, 1, 9999); f.mem = {}; for (const k in it.mem || {}) f.mem[k] = unrows(it.mem[k]); out.push(f); }
    else if (it.kind === 'slide') {
      const pp = it.slide && SLP.find(p => p.name === it.slide.name), vi = it.slide ? +it.slide.variant : -1;
      if (!pp || !pp.vs[vi]) { lost.push(it.name); continue; }
      out.push({ id: ++uid, t: 't', name: it.name, N: clamp(+it.N || pp.N, 1, 64), N0: pp.N, base: pp.vs[vi][1], sl: [pp.name, vi] });
    } else if (it.kind === 'mask') {
      const o0 = (it.ord0 || it.ord || []).slice(0, 64), o = (it.ord || o0).slice(0, 64);
      if (o.length !== 64) { lost.push(it.name); continue; }
      out.push({ id: ++uid, t: 't', name: String(it.name), N: clamp(+it.N || 1, 1, 64), N0: +it.N0 || +it.N || 1, ord0: o0, ord: o });
    }
  }
  if (!out.some(x => x.t === 'f')) return fail('Apri timeline', 'Il progetto non contiene frame.');
  if (lost.length) {
    const go = await dlg.ask('Queste transizioni non esistono in questa versione di Modulor e verrebbero tolte:\n' + lost.join('\n') + '\n\nIl file resta com\'è finché non salvi. Aprire lo stesso?', { title: 'Apri timeline', kind: 'warning', okLabel: 'Apri', cancelLabel: 'Annulla' });
    if (!go) return;
  }
  let im; try { im = await imgOf(pr.tile); } catch (e) { return fail('Apri timeline', 'Il modulo dentro il progetto non è leggibile.'); }
  if (!anim) setMd(true);
  stopPv(); pause();
  if (fr.rotation) { try { loadLS(Object.assign(defLS(), fr.rotation)); } catch (e) {} }
  const R0 = clamp(Math.max(im.naturalWidth, im.naturalHeight), 64, 4096);
  svgC.width = svgC.height = R0; const g = svgC.getContext('2d'); g.clearRect(0, 0, R0, R0); g.drawImage(im, 0, 0, R0, R0);
  animSrc = 'svg'; srcUI();
  items = out; sel = new Set([items[0].id]); tAnc = items[0].id; p = 0; ah.length = 0; ar.length = 0;
  fps = clamp(+fr.fps || 8, 1, 15); $('fps').value = fps; $('fv').textContent = fps;
  loop = !!fr.loop; $('loop').classList.toggle('on', loop);
  project = { name: man.name || base(path).replace(/\.modulor$/i, ''), created: man.created || null, path };
  render(); tlBase = tlSig();
  say('Timeline aperta: ' + project.name);
}
async function browse(tiles) {
  const d = modal(), g = d.firstChild; d.style.width = 'min(' + (tiles ? 960 : 720) + 'px,calc(100% - 28px))';
  g.innerHTML = `<div class="row"><h2 style="margin:0">${tiles ? 'Libreria moduli' : 'Libreria timeline'}</h2><span class="sp"></span><button class="b" data-a="file">Sfoglia…</button><button class="b" data-a="no">Chiudi</button></div><div class="tll"></div>`;
  const list = g.querySelector('.tll'), done = () => { d.close(); d.remove(); };
  if (tiles) list.style.cssText = 'grid-template-columns:repeat(auto-fill,minmax(100px,1fr));height:72vh;max-height:72vh;align-content:start';
  d.onclose = () => d.remove();
  let pop = null; const shut = () => { if (pop) pop.remove(); pop = null; };
  async function act(k, it) {
    try {
      if (k === 'show') return await opener.revealItemInDir(it.path);
      if (k === 'del') {
        if (!(await dlg.ask('Eliminare «' + it.label + '»?', { title: 'Elimina', kind: 'warning' }))) return;
        await invoke(tiles ? 'tile_delete' : 'timeline_delete', { file: it.file });
      } else {
        const name = await askName('Rinomina', 'Nuovo nome', it.label);
        if (!name || name === it.label) return;
        if (tiles) await invoke('tile_rename', { file: it.file, name });
        else {
          const pr = await invoke('timeline_read', { path: it.path }), man = JSON.parse(pr.manifest); man.name = name;
          const np = await invoke('timeline_write', { path: null, name, overwrite: false, manifest: JSON.stringify(man, null, 2), frames: pr.frames, tile: pr.tile, thumb: it.thumb });
          await invoke('timeline_delete', { file: it.file });
          if (project.path === it.path) { project.name = name; project.path = np; }
        }
      }
      await fill();
    } catch (e) { await fail('Libreria', String(e) === 'EXISTS' ? 'Esiste già un elemento con questo nome.' : e); }
  }
  function menu(x, y, it) {
    shut(); pop = document.createElement('div');
    const r = d.getBoundingClientRect();
    pop.style.cssText = `position:fixed;left:${Math.min(x, innerWidth - 180)}px;top:${Math.min(y, innerHeight - 130)}px;z-index:9;display:flex;flex-direction:column;gap:4px;padding:6px;background:var(--bg);border:1px solid var(--ln);border-radius:8px`;
    [['Elimina', 'del'], ['Rinomina', 'ren'], ['Mostra nella cartella', 'show']].forEach(([t, k]) => { const b = document.createElement('button'); b.className = 'b'; b.textContent = t; b.onclick = e => { e.stopPropagation(); shut(); act(k, it); }; pop.append(b); });
    d.append(pop);
  }
  async function fill() {
    list.innerHTML = '';
    if (!LIB || !LIB.active) { list.textContent = 'Nessuna cartella Library.'; return; }
    const L = await invoke(tiles ? 'tiles_list' : 'timelines_list');
    if (!L.length) list.textContent = 'Ancora niente di salvato.';
    for (const t of L) {
      let label = String(t.name).replace(/\.(png|modulor)$/i, ''); if (!tiles) try { label = JSON.parse(t.manifest).name || label; } catch (e) {}
      const it = { label, path: t.path, file: t.file || base(t.path), thumb: t.thumb };
      const src = tiles ? await invoke('tile_read', { file: it.file }) : t.thumb;
      const b = document.createElement('button'); b.className = 'b'; b.style.position = 'relative';
      b.innerHTML = `<img src="data:image/png;base64,${src || ''}"><small class="nm" title="${esc(label)}">${esc(label)}</small><span class="more" style="position:absolute;right:8px;top:8px;padding:0 6px;border-radius:5px;background:var(--bg);visibility:hidden">⋯</span>`;
      const m = b.querySelector('.more');
      b.onmouseenter = () => m.style.visibility = 'visible'; b.onmouseleave = () => m.style.visibility = 'hidden';
      b.oncontextmenu = e => { e.preventDefault(); menu(e.clientX, e.clientY, it); };
      b.onclick = async e => {
        e.stopPropagation();
        if (e.target === m) return menu(e.clientX, e.clientY, it);
        if (pop) return shut();
        done(); if (tiles) loadIntoEditor(src); else openTimelinePath(it.path);
      };
      list.append(b);
    }
  }
  g.onclick = async e => {
    shut(); const a = e.target.closest('[data-a]'); if (!a) return;
    if (a.dataset.a === 'no') done();
    else if (tiles) { done(); $('fi').click(); }
    else { const p = await dlg.open({ title: 'Apri timeline', filters: [{ name: 'Progetto Modulor', extensions: ['modulor'] }] }); if (p) { done(); openTimelinePath(p); } }
  };
  d.showModal();
  fill().catch(e => { list.textContent = String(e); });
}
function fullscreenUI() {
  if (!LIB || LIB.platform !== 'windows') return;
  const bar = el('<div style="position:fixed;top:0;left:0;right:0;z-index:999;display:none;justify-content:flex-end;gap:4px;padding:4px;background:var(--bg);border-bottom:1px solid var(--ln)"><button class="b" data-w="min">—</button><button class="b" data-w="res">❐</button><button class="b" data-w="x">✕</button></div>');
  document.body.append(bar); let full = false;
  const set = async v => { full = v; await win.setFullscreen(v); if (!v) { await win.unmaximize(); bar.style.display = 'none'; } };
  win.onResized(async () => { if (!full && await win.isMaximized()) { await win.unmaximize(); await set(true); } });
  addEventListener('mousemove', e => { if (full && e.clientY < 4) bar.style.display = 'flex'; else if (e.clientY > 48) bar.style.display = 'none'; });
  bar.onclick = e => { const k = e.target.dataset.w; if (k === 'min') win.minimize(); else if (k === 'res') set(false); else if (k === 'x') closeFlow(); };
}

/* ================================================================ chiusura */
let quitting = false, closing = false;
function unsaved() {
  const u = [];
  try { if (tileSig() !== tileBase) u.push('il modulo disegnato'); } catch (e) {}
  try { if (animSrc != null && tlSig() !== tlBase) u.push('la timeline dell\'animazione'); } catch (e) {}
  return u;
}
async function closeFlow() {
  if (closing) return; closing = true;
  try {
    if (dirty.size && !(await flush())) {
      const r = await recover({ reason: 'close' });
      if (r === true) { if (!(await flush())) return; }
      else if (r !== 'quit') return;
    }
    const u = unsaved();
    if (u.length) {
      const c = await choice('Chiudere Modulor?', 'Non hai salvato ' + u.join(' e ') + ': chiudendo ora va perso.', [['Annulla', 'no', 1], ['Chiudi senza salvare', 'quit']]);
      if (c !== 'quit') return;
    }
    quit();
  } catch (e) { quit(); }
  finally { closing = false; }
}
function quit() { if (quitting) return; quitting = true; invoke('app_quit').catch(() => win.destroy()); }

/* ================================================================ interfaccia */
function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; }
function replaceHTML(node, from, to) { if (node && node.innerHTML.indexOf(from) >= 0) node.innerHTML = node.innerHTML.replace(from, to); }
function libUI() {
  const box = $('dlib'); if (!box) return;
  const a = LIB && LIB.active;
  box.innerHTML = `<h3 class="st">Cartella Library</h3><p class="kx">Qui Modulor salva da solo le configurazioni (Configurations), i moduli (Tiles) e le timeline (Timelines).</p>
<span class="libp">${a ? esc(a) : 'Nessuna: le modifiche restano solo in memoria'}</span>
${LIB && LIB.usingAlternative ? `<p class="kx">È una posizione alternativa, scelta perché la cartella Library accanto all'app (<code>${esc(LIB.portable)}</code>) non era scrivibile.</p>` : ''}
${notes.length ? `<p class="kx" style="color:#ff8a7a">${notes.map(esc).join('<br>')}</p>` : ''}
<div class="row">${a ? '<button class="b" id="dlibshow">Mostra nella cartella</button>' : '<button class="b" id="dlibfix">Scegli dove salvare…</button>'}
${LIB && LIB.usingAlternative && LIB.portableWritable ? '<button class="b" id="dlibback">Torna alla Library accanto all\'app</button>' : ''}</div>`;
  const sh = $('dlibshow'); if (sh) sh.onclick = () => opener.revealItemInDir(join(a, 'Configurations')).catch(e => fail('Mostra nella cartella', e));
  const fx = $('dlibfix'); if (fx) fx.onclick = () => recover({ reason: 'op' }).then(r => { if (r === true) flush(); });
  const bk = $('dlibback'); if (bk) bk.onclick = async () => {
    if (!(await dlg.ask('Modulor userà di nuovo la cartella Library accanto all\'app. I dati salvati in ' + a + ' restano lì: se ti servono, copiali tu. Continuare?', { title: 'Cartella Library', okLabel: 'Continua', cancelLabel: 'Annulla' }))) return;
    try { LIB = await invoke('library_use_portable'); await adoptNewLibrary(); libUI(); } catch (e) { fail('Cartella Library', e); }
  };
}
function patchSettings() {
  const kd = $('kd'); if (!kd) return;
  ['kdl', 'kdc'].forEach(i => { const b = $(i); if (b) { const s = b.nextElementSibling; if (s && s.tagName === 'SMALL') s.remove(); b.remove(); } });
  const g = kd.querySelector('.gd');
  const auto = [...g.querySelectorAll('p.kx')].find(p => /Salvataggio automatico/.test(p.textContent));
  if (auto) auto.innerHTML = '<b>Salvataggio automatico.</b> Ogni modifica a scorciatoie, tonalità, Cursore infinito, rotazioni salvate e transizioni personalizzate viene salvata da sola, mezzo secondo dopo, nella cartella Library/Configurations (l\'indicatore in alto dice se è andata a buon fine). <b>Non</b> vengono salvati da soli il modulo, il pattern e la timeline: usa <i>Salva in libreria</i>, <i>Salva timeline</i> o le esportazioni.';
  const cl = $('kclr'); if (cl && cl.nextElementSibling) cl.nextElementSibling.textContent = 'Riporta impostazioni, rotazioni salvate e transizioni personalizzate ai valori iniziali e riscrive i file in Library/Configurations. Moduli e timeline salvati non vengono toccati. Il lavoro aperto resta com\'è. Chiede conferma due volte.';
  const lib = el('<div id="dlib"></div>'); g.append(el('<hr class="sep">')); g.append(lib); libUI();
  $('ksb').addEventListener('click', async () => { try { LIB = await invoke('library_info'); } catch (e) {} libUI(); });
}
function topbar() {
  const top = $('top'), split = $('savem').parentNode;
  $('savet').onclick = saveTileUI; $('savem').onclick = exportTile;
  $('savep').onclick = () => (anim ? exportFrames() : exportPattern());
  $('fold').title = 'Cartella di esportazione'; $('fold').onclick = pickExportDir;
  const lib = el('<button class="b" id="dlibsave">Sfoglia libreria</button>'); $('savet').after(lib); lib.onclick = () => browse(true);
  const tl = el('<span id="dtl" class="split"><button class="b" id="dtopen">Sfoglia libreria</button><button class="b" id="dtsave">Salva timeline</button></span>');
  top.insertBefore(tl, split);
  $('dtopen').onclick = () => browse(false); $('dtsave').onclick = saveTimeline;
  const ind0 = el('<span id="dsave"></span>'); top.insertBefore(ind0, $('help'));
  ind0.onclick = () => { if (ind0.classList.contains('err')) recover({ reason: 'op' }).then(r => { if (r === true) flush(); }); };
}
const DESK = {
  onMode(a) {
    $('savep').textContent = a ? 'Salva frames' : 'Esporta pattern';
    $('savet').hidden = a; $('savem').hidden = a; const l = $('dlibsave'); if (l) l.hidden = a; const t = $('dtl'); if (t) t.hidden = !a;
  }
};

/* ================================================================ avvio */
async function boot() {
  css();
  try { LIB = await invoke('library_info'); APPV = LIB.appVersion || APPV; } catch (e) { LIB = null; }
  if (!LIB || !LIB.active) await recover({ reason: 'start' });
  if (LIB && LIB.active) await loadConfigs();
  if (LIB && LIB.notice) notes.push(LIB.notice);
  window.MODULOR_STORE = STORE; window.MODULOR_DESKTOP = DESK;
  /* avvia l'editor: il suo codice è nel tag <script type="text/modulor"> */
  const sc = document.createElement('script'); sc.textContent = $('appsrc').textContent; document.body.append(sc);
  started = true;
  document.documentElement.classList.add('desk');
  topbar(); patchSettings(); fullscreenUI(); DESK.onMode(anim);
  tlBase = tlSig(); tileBase = tileSig();
  /* il modulo iniziale si disegna da un'immagine che arriva un attimo dopo: quella è la base «non modificata» */
  setTimeout(() => { if (!hist.length) tileBase = tileSig(); }, 600);
  ind(LIB && LIB.active ? (blocked.size ? 'blocked' : 'saved') : 'error');
  win.onCloseRequested(ev => { ev.preventDefault(); closeFlow(); });
  TA.event.listen('modulor-quit-requested', () => closeFlow());
  addEventListener('blur', () => { if (dirty.size) flush(); });
  /* niente ricarica della pagina (si perderebbe il lavoro) né menu del browser */
  addEventListener('keydown', e => { const k = e.key.toLowerCase(); if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && k === 'r')) e.preventDefault(); }, true);
  addEventListener('contextmenu', e => { if (!e.target.closest('input,textarea,[contenteditable="true"]')) e.preventDefault(); });
  invoke('frontend_ready').catch(() => {});
  if (notes.length && !(LIB && LIB.notice && notes.length === 1)) dlg.message(notes.join('\n\n'), { title: 'Modulor', kind: 'warning' });
  else if (LIB && LIB.notice) say(LIB.notice);
}
let started = false;
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
