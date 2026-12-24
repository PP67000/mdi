{
'use strict';
const $ = id => document.getElementById(id);
const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(k => k != null)); return n; };
const icon = name => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); s.setAttribute('class', 'i'); u.setAttribute('href', '#i-' + name); s.append(u); return s; };

const DEFAULT_CATS = ['Courses', 'Restaurant', 'Carburant', 'Transport', 'Maison', 'Santé', 'Loisirs', 'Vêtements', 'Abonnements', 'Cadeaux', 'Autre'];
const PAYMENTS = ['Carte', 'Espèces', 'Autre'];

/* ---------- Formats ---------- */
const eurFmt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const euros = cents => eurFmt.format(cents / 100);
const toInput = cents => (cents / 100).toFixed(2).replace('.', ',');
const parseEuros = s => {
  const c = String(s).replace(/[\s\u00a0\u202f€]/g, '').replace(',', '.');
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(c)) return null;
  const v = Math.round(parseFloat(c) * 100);
  return v > 0 && v <= 1e10 ? v : null;
};
const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => iso(new Date());
const local = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d || 1); };
const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && iso(local(s)) === s;
const shift = (m, n) => { const d = local(m); return iso(new Date(d.getFullYear(), d.getMonth() + n, 1)).slice(0, 7); };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const monthLabel = m => cap(local(m).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }));
const frDate = s => s.split('-').reverse().join('/');
const dayLabel = s => {
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (s === today()) return "Aujourd'hui";
  if (s === iso(y)) return 'Hier';
  return cap(local(s).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', ...(s.slice(0, 4) !== today().slice(0, 4) && { year: 'numeric' }) }));
};
const sum = list => list.reduce((t, e) => t + e.amountCents, 0);

/* ---------- État ---------- */
let db, expenses = [], cats = DEFAULT_CATS, budget = 0, loaded = false;
let signedIn = false;
let month = today().slice(0, 7), filter = null;
let draft = null; // dépense en cours : {id, isNew, old, receipt, blob} ; receipt = {id, type}, blob = nouveau reçu pas encore enregistré

let toastTimer;
const toast = text => { $('toast').textContent = text; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, 5000); };
const status = text => { $('status').textContent = text || ''; $('status').hidden = !text; };
const open = id => { if (!$(id).open) $(id).showModal(); };
const close = id => { if ($(id).open) $(id).close(); };
let stop = null;
const busy = (text, onStop, stopLabel) => { $('busyText').textContent = text; stop = onStop || null; $('bStop').hidden = !onStop; $('bStop').textContent = stopLabel || 'Annuler'; open('dBusy'); };
const idle = () => { stop = null; close('dBusy'); };

const reason = e => e && e.name === 'QuotaExceededError' ? "L'iPhone manque de place. Libère de l'espace et réessaie." : "Ferme l'app, rouvre-la et réessaie.";

/* ---------- Stockage ----------
   L'app travaille sur une copie dans l'appareil (IndexedDB), utilisable sans réseau.
   « outbox » garde ce qui n'est pas encore envoyé au compte Cloudflare. */
const STORES = ['expenses', 'receipts', 'settings', 'outbox'];
const openDb = () => new Promise((ok, no) => {
  const q = indexedDB.open('mdi-cloud', 1);
  q.onupgradeneeded = () => { const d = q.result; d.createObjectStore('expenses', { keyPath: 'id' }); d.createObjectStore('receipts'); d.createObjectStore('settings'); d.createObjectStore('outbox', { keyPath: 'id' }); };
  q.onsuccess = () => { q.result.onclose = () => { db = null; }; ok(q.result); };
  q.onerror = () => no(q.error);
});
/* Une transaction : tout est écrit, ou rien */
const tx = async (mode, work) => {
  if (!db) db = await openDb();
  return new Promise((ok, no) => {
    const t = db.transaction(STORES, mode);
    const q = work(n => t.objectStore(n));
    t.oncomplete = () => ok(q && q.result); t.onabort = t.onerror = () => no(t.error || new Error('stockage'));
  });
};
const setting = (key, value) => tx('readwrite', s => s('settings').put(value, key));
const getSetting = key => tx('readonly', s => s('settings').get(key));
const byDate = (a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : -1;
/* Heure de modification, toujours plus récente que la version remplacée même si l'horloge retarde */
const stamp = old => Math.max(Date.now(), (old || 0) + 1);
const known = id => expenses.find(x => x.id === id)?.updated;
const putExpense = async (e, blob, oldReceipt) => {
  const buf = blob && await blob.arrayBuffer(), { id, updated: _, ...body } = e, updated = stamp(known(id)); // Safari garde mieux des octets qu'un Blob
  await tx('readwrite', s => {
    if (oldReceipt && oldReceipt.id !== e.receipt?.id) s('receipts').delete(oldReceipt.id);
    if (buf) s('receipts').put({ type: blob.type, buf, sent: false }, e.receipt.id);
    s('expenses').put({ id, ...body, updated }); s('outbox').put({ id: 'e:' + id, body, updated });
  });
  expenses = [...expenses.filter(x => x.id !== id), { id, ...body, updated }].sort(byDate);
  sync();
};
const dropExpense = async e => {
  await tx('readwrite', s => { s('expenses').delete(e.id); if (e.receipt) s('receipts').delete(e.receipt.id); s('outbox').put({ id: 'e:' + e.id, body: null, updated: stamp(known(e.id)) }); });
  expenses = expenses.filter(x => x.id !== e.id); sync();
};
const shareSetting = async (key, value) => { // réglage commun aux appareils
  const updated = stamp(await getSetting('at:' + key));
  await tx('readwrite', s => { s('settings').put(value, key); s('settings').put(updated, 'at:' + key); s('outbox').put({ id: 's:' + key, body: value, updated }); });
  sync();
};
const load = async () => {
  const [list, c, b] = [await tx('readonly', s => s('expenses').getAll()), await getSetting('categories'), await getSetting('budget')];
  expenses = list.sort(byDate); cats = c?.length ? c : DEFAULT_CATS; budget = b || 0; loaded = true;
};

/* ---------- Synchronisation ---------- */
const api = async (path, options = {}) => {
  let a;
  try { a = await fetch('/api/' + path, { credentials: 'same-origin', cache: 'no-store', ...options }); } catch { throw { code: 'reseau' }; }
  if (a.ok) return a;
  throw { code: a.status === 401 ? 'connexion' : a.status === 404 ? 'absent' : a.status === 429 ? 'attente' : a.status === 503 ? 'reglage' : 'serveur' };
};
const post = (path, data) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
const apply = ({ items, seq }) => tx('readwrite', s => {
  for (const it of items) {
    const q = s('outbox').get(it.id);
    q.onsuccess = () => {
      const mine = q.result, isExpense = it.id.startsWith('e:'), id = it.id.slice(2);
      if (mine && mine.updated >= it.updated) { // ma modification est plus récente : elle partira ensuite
        if (it.body === null && mine.body?.receipt) { const f = s('receipts').get(mine.body.receipt.id); f.onsuccess = () => { if (f.result) s('receipts').put({ ...f.result, sent: false }, mine.body.receipt.id); }; }
        return;
      }
      if (mine) s('outbox').delete(it.id);
      if (!isExpense) { s('settings').put(it.body, id); s('settings').put(it.updated, 'at:' + id); return; }
      const old = s('expenses').get(id);
      old.onsuccess = () => {
        const rec = old.result?.receipt;
        if (rec && rec.id !== it.body?.receipt?.id) s('receipts').delete(rec.id);
        if (it.body) s('expenses').put({ ...it.body, id, updated: it.updated }); else s('expenses').delete(id);
      };
    };
  }
  s('settings').put(seq, 'seq');
});
const pullAll = async () => {
  for (let more = true, any = false; ; ) {
    if (!more) { if (any) { await load(); render(); if ($('dCats').open) drawCats(); } return; }
    const page = await (await api('sync?since=' + (await getSetting('seq') || 0))).json();
    if (page.items.length) { await apply(page); any = true; }
    more = page.more;
  }
};
const pushAll = async () => {
  for (;;) {
    const all = await tx('readonly', s => s('outbox').getAll()); showSync('envoi', all.length);
    if (!all.length) return;
    const batch = [];
    for (const o of all.slice(0, 20)) {
      const rec = o.body?.receipt;
      if (rec) {
        const f = await tx('readonly', s => s('receipts').get(rec.id));
        if (f && !f.sent) {
          await api('files/' + rec.id, { method: 'PUT', headers: { 'content-type': f.type }, body: f.buf });
          await tx('readwrite', s => { const q = s('receipts').get(rec.id); q.onsuccess = () => { if (q.result) s('receipts').put({ ...q.result, sent: true }, rec.id); }; });
        }
      }
      batch.push(o);
    }
    await post('sync', { items: batch });
    await tx('readwrite', s => { for (const o of batch) { const q = s('outbox').get(o.id); q.onsuccess = () => { if (q.result && q.result.updated === o.updated) s('outbox').delete(o.id); }; } });
  }
};
const showSync = async (state, count) => {
  const n = count ?? await tx('readonly', s => s('outbox').count());
  $('sync').textContent = state === 'envoi' ? (n ? n + ' à envoyer…' : 'Mise à jour…') : n ? n + (n > 1 ? ' modifications' : ' modification') + ' à envoyer' + (state === 'reseau' ? ', hors ligne' : '') : state === 'reseau' ? 'Hors ligne' : state === 'ok' ? 'Enregistré en ligne' : 'Pas à jour';
};
let running = null, again = false;
const sync = () => {
  if (running) { again = true; return running; }
  return running = (async () => {
    try {
      do { again = false; await showSync('envoi'); await pullAll(); await pushAll(); } while (again);
      await showSync('ok'); if (/en panne|APP_PASSWORD/.test($('status').textContent)) status(''); return null;
    } catch (e) {
      const code = e?.code; if (!code) console.error(e);
      await showSync(code === 'reseau' ? 'reseau' : 'erreur').catch(() => {});
      if (code === 'connexion') askLogin();
      else if (code === 'reglage') status("Le mot de passe de l'app manque ou fait moins de 12 caractères. Corrige APP_PASSWORD dans les réglages Cloudflare.");
      else if (code && code !== 'reseau') status("L'enregistrement en ligne est en panne pour le moment. Tes dépenses restent dans cet appareil et partiront plus tard.");
      return code || 'erreur';
    } finally { running = null; }
  })();
};
const askLogin = () => { $('loginErr').hidden = true; open('dLogin'); };
const signIn = async () => {
  $('bLogin').disabled = true; $('loginErr').hidden = true;
  const say = t => { $('loginErr').textContent = t; $('loginErr').hidden = false; };
  try {
    await post('login', { password: $('password').value });
    $('password').value = ''; $('loginErr').hidden = true;
    const code = await sync();
    if (code) say('Connexion réussie, mais le chargement a échoué. Réessaie.');
    else { await setting('logged', true); signedIn = true; await load(); render(); close('dLogin'); }
  } catch (e) {
    say({ connexion: 'Mot de passe incorrect.', attente: "Trop d'essais. Attends un quart d'heure.", reseau: 'Pas de connexion internet.', reglage: "Le mot de passe choisi dans Cloudflare manque ou fait moins de 12 caractères." }[e?.code] || 'Le service ne répond pas. Réessaie dans un instant.');
  }
  $('bLogin').disabled = false;
};
const signOut = async () => {
  if (await tx('readonly', s => s('outbox').count())) { toast("Des modifications ne sont pas encore envoyées. Attends « Enregistré en ligne », puis réessaie."); return; }
  try { await post('logout', {}); } catch { toast('Pas de connexion internet : réessaie plus tard.'); return; }
  await tx('readwrite', s => { for (const n of STORES) s(n).clear(); }); location.reload();
};

/* ---------- Affichage ---------- */
const inMonth = m => expenses.filter(e => e.date.startsWith(m));
const row = e => {
  const sub = [e.merchant ? e.category : '', e.note].filter(Boolean).join(' · ');
  return el('button', { className: 'row', onclick: () => edit(e) },
    el('span', {}, el('b', { textContent: e.merchant || e.category }), sub ? el('small', { textContent: sub }) : null),
    e.receipt ? icon('rec') : null, el('span', { className: 'num', textContent: euros(e.amountCents) }));
};
const days = (list, box) => {
  let day = null;
  for (const e of list) {
    if (e.date !== day) {
      day = e.date;
      box.append(el('div', { className: 'day' }, el('span', { textContent: dayLabel(day) }), el('span', { className: 'num', textContent: euros(sum(list.filter(x => x.date === day))) })));
    }
    box.append(row(e));
  }
};
const renderTicket = (items, total) => {
  const t = $('ticket'), prev = sum(inMonth(shift(month, -1))), diff = total - prev;
  t.replaceChildren(el('small', { textContent: 'Total du mois' }), el('span', { className: 'total num', textContent: loaded ? euros(total) : '…' }));
  if (!loaded) return;
  t.append(el('small', { textContent: items.length + (items.length > 1 ? ' dépenses' : ' dépense') + (prev ? ', ' + (diff < 0 ? '−' : '+') + euros(Math.abs(diff)) + ' par rapport au mois précédent' : '') }), el('span', { className: 'cut' }));
  if (!budget) { t.append(el('span', { className: 'left', textContent: 'Définir un budget mensuel' })); return; }
  const left = budget - total, over = left < 0;
  const bar = el('i', { className: over ? 'over' : total > budget * .8 ? 'warn' : '' });
  bar.style.width = Math.min(100, total / budget * 100) + '%';
  t.append(el('span', { className: 'gauge' }, bar), el('span', { className: 'left' + (over ? ' over' : ''), textContent: over ? 'Budget dépassé de ' + euros(-left) : 'Il te reste ' + euros(left) }));
  let info = 'sur un budget de ' + euros(budget);
  if (!over && month === today().slice(0, 7)) {
    const d = new Date(), n = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() + 1;
    info += ', soit ' + euros(Math.floor(left / n)) + " par jour jusqu'à la fin du mois";
  }
  t.append(el('small', { textContent: info }));
};
const render = () => {
  const items = inMonth(month), total = sum(items), box = document.createDocumentFragment();
  const last = expenses.length && expenses[0].date.slice(0, 7) > today().slice(0, 7) ? expenses[0].date.slice(0, 7) : today().slice(0, 7);
  $('month').textContent = monthLabel(month);
  $('bNext').disabled = month >= last;
  renderTicket(items, total);
  const q = $('searchBox').hidden ? '' : $('search').value.trim().toLowerCase();
  if (q) {
    const found = expenses.filter(e => [e.merchant, e.note, e.category, toInput(e.amountCents), frDate(e.date)].join(' ').toLowerCase().includes(q));
    box.append(el('h2', { textContent: found.length ? found.length + ' trouvée' + (found.length > 1 ? 's' : '') + ', ' + euros(sum(found)) : 'Aucune dépense trouvée' }));
    days(found.slice(0, 200), box);
    $('list').replaceChildren(box); return;
  }
  const by = {};
  for (const e of items) by[e.category] = (by[e.category] || 0) + e.amountCents;
  if (filter && !by[filter]) filter = null;
  const order = Object.keys(by).sort((a, b) => by[b] - by[a]);
  if (order.length) box.append(el('h2', { textContent: 'Par catégorie' }));
  for (const c of order) {
    const bar = el('i'); bar.style.width = by[c] / total * 100 + '%';
    const b = el('button', { className: 'cat' + (filter === c ? ' on' : filter ? ' dim' : ''), onclick: () => { filter = filter === c ? null : c; render(); } },
      el('span', {}, el('span', { textContent: c }), el('span', { className: 'num', textContent: euros(by[c]) })), el('div', { className: 'track' }, bar));
    b.setAttribute('aria-pressed', filter === c); box.append(b);
  }
  if (order.length) box.append(el('h2', { textContent: filter ? 'Dépenses, ' + filter : 'Dépenses' }));
  days(filter ? items.filter(e => e.category === filter) : items, box);
  if (!items.length && loaded) box.append(el('div', { className: 'empty' }, el('b', { textContent: 'Aucune dépense en ' + monthLabel(month).toLowerCase() }),
    expenses.length ? 'Photographie un ticket ou ajoute une dépense à la main.' : "Photographie un ticket pour commencer. Pour retrouver celles de ton Android, ouvre le menu puis « Reprendre une sauvegarde »."));
  $('list').replaceChildren(box);
};

/* ---------- Reçus ---------- */
const loadScript = src => new Promise((ok, no) => {
  if (document.querySelector('script[src="' + src + '"]')?.dataset.ok) return ok();
  const s = el('script', { src, onload: () => { s.dataset.ok = 1; ok(); }, onerror: () => { s.remove(); no(new Error('script')); } });
  document.head.append(s);
});
const loadPdfJs = async () => {
  await loadScript('vendor/pdf.min.js');
  await loadScript('vendor/pdf.worker.min.js'); // chargé dans la page, sans worker
  return window.pdfjsLib;
};
const jpeg = (canvas, q = .82) => new Promise((ok, no) => canvas.toBlob(b => b ? ok(b) : no(new Error('image')), 'image/jpeg', q));
const canvasOf = (w, h) => { const c = el('canvas', { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) }), x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); return [c, x]; };
const pdfPages = async (blob, maxPages, maxSide = 1600) => {
  const lib = await loadPdfJs(), doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise, out = [];
  try {
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
      const p = await doc.getPage(n), v = p.getViewport({ scale: 1 }), view = p.getViewport({ scale: maxSide / Math.max(v.width, v.height) });
      const [c, x] = canvasOf(view.width, view.height);
      await p.render({ canvasContext: x, viewport: view }).promise;
      out.push(await jpeg(c)); c.width = c.height = 0;
    }
  } finally { doc.destroy(); }
  return out;
};
const isPdf = async f => f.type === 'application/pdf' || new TextDecoder().decode(await f.slice(0, 4).arrayBuffer()) === '%PDF';
/* Copie de l'appareil, sinon téléchargement (gardé ensuite pour le hors ligne) */
const receiptBlob = async r => {
  let a = await tx('readonly', s => s('receipts').get(r.id));
  if (!a) { a = { type: r.type, buf: await (await api('files/' + r.id)).arrayBuffer(), sent: true }; await tx('readwrite', s => s('receipts').put(a, r.id)); }
  return new Blob([a.buf], { type: a.type });
};
const pagesOf = (blob, max = 10) => blob.type === 'application/pdf' ? pdfPages(blob, max) : Promise.resolve([blob]);

/* Texte d'une facture PDF, ligne par ligne (vide pour un PDF scanné) */
const pdfText = async blob => {
  const lib = await loadPdfJs(), doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise, lines = [];
  try {
    for (let n = 1; n <= Math.min(doc.numPages, 2); n++) {
      const items = (await (await doc.getPage(n)).getTextContent()).items.filter(i => i.str && i.str.trim()).map(i => ({ s: i.str, x: i.transform[4], y: i.transform[5] }));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      let line = [], y = null;
      const flush = () => { if (line.length) lines.push(line.sort((a, b) => a.x - b.x).map(i => i.s).join(' ')); line = []; };
      for (const i of items) { if (y === null || Math.abs(i.y - y) > 4) { flush(); y = i.y; } line.push(i); }
      flush();
    }
  } finally { doc.destroy(); }
  return lines.join('\n');
};
/* Lecture des photos dans le téléphone, avec Tesseract : aucune image n'est envoyée */
let reader;
const ocr = async pages => {
  await loadScript('vendor/tesseract/tesseract.min.js');
  const dir = new URL('vendor/tesseract/', location.href).href;
  reader ||= window.Tesseract.createWorker('fra', 1, { workerPath: dir + 'worker.min.js', corePath: dir.replace(/\/$/, ''), langPath: dir.replace(/\/$/, ''), workerBlobURL: false, cacheMethod: 'none' }).catch(e => { reader = null; throw e; });
  const w = await reader, out = [];
  for (const p of pages) {
    const url = URL.createObjectURL(p), img = el('img', { src: url }); await img.decode(); URL.revokeObjectURL(url);
    const [c, x] = canvasOf(img.naturalWidth, img.naturalHeight); x.drawImage(img, 0, 0);
    out.push((await w.recognize(window.scan.flatten(c))).data.text); c.width = c.height = 0;
  }
  return out.join('\n');
};
const readReceipt = async blob => {
  if (blob.type === 'application/pdf') { const t = await pdfText(blob); if (t.replace(/\s/g, '').length > 40) return window.parseReceipt(t, today()); }
  return window.parseReceipt(await ocr(await pagesOf(blob, 2)), today());
};

/* ---------- Scanner : caméra, cadre bleu, recadrage ---------- */
const canvasFrom = (src, w, h, max = 3000) => { const k = Math.min(1, max / Math.max(w, h)), [c, x] = canvasOf(w * k, h * k); x.drawImage(src, 0, 0, c.width, c.height); return c; };
let stream = null, seek = null, frame = null, misses = 0;
const stopCam = () => { clearTimeout(seek); seek = null; stream?.getTracks().forEach(t => t.stop()); stream = null; $('video').srcObject = null; };
const look = () => {
  const v = $('video'), p = $('live').firstElementChild;
  if (!stream) return;
  if (v.videoWidth) {
    const q = window.scan.find(v, v.videoWidth, v.videoHeight);
    if (q) { // suit le ticket en douceur, sauf grand mouvement
      const far = !frame || q.some((c, i) => Math.hypot(c[0] - frame[i][0], c[1] - frame[i][1]) > .12);
      frame = far ? q : q.map((c, i) => c.map((n, j) => frame[i][j] + (n - frame[i][j]) * .5)); misses = 0;
    } else if (++misses > 4) frame = null;
    p.toggleAttribute('hidden', !frame); $('bShoot').classList.toggle('on', !!frame);
    $('camText').textContent = frame ? 'Ticket repéré, ne bouge plus' : 'Cadre le ticket en entier, sur un fond plus sombre';
    if (frame) { // la vidéo remplit l'écran en débordant : même calcul pour le cadre
      const W = v.clientWidth, H = v.clientHeight, k = Math.max(W / v.videoWidth, H / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
      p.setAttribute('points', frame.map(([x, y]) => (x * w - (w - W) / 2) / W + ',' + (y * h - (h - H) / 2) / H).join(' '));
    }
  }
  seek = setTimeout(look, 130);
};
const openCam = async () => {
  frame = null; misses = 9; $('live').firstElementChild.setAttribute('hidden', '');
  $('bShoot').hidden = false; $('camPhoto').hidden = true; $('camText').textContent = 'Ouverture de la caméra…'; open('dCam');
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } } });
    if (!$('dCam').open) { s.getTracks().forEach(t => t.stop()); return; }
    stopCam(); stream = s; $('video').srcObject = s; await $('video').play(); look();
  } catch { // refus ou caméra occupée : l'appareil photo de l'iPhone reste possible
    stopCam(); $('bShoot').hidden = true; $('camPhoto').hidden = false;
    $('camText').textContent = "La caméra n'est pas autorisée dans l'app. Prends la photo avec l'appareil photo.";
  }
};
const shoot = () => {
  const v = $('video'); if (!stream || !v.videoWidth) return;
  const c = canvasFrom(v, v.videoWidth, v.videoHeight), q = window.scan.find(c, c.width, c.height) || frame;
  close('dCam'); stopCam(); takePhoto(c, q, false);
};
/* Coins ajustables au doigt. Rend l'image recadrée, l'image entière, ou null si on annule */
const crop = (canvas, found) => new Promise(done => {
  const q = (found || [[.08, .08], [.92, .08], [.92, .92], [.08, .92]]).map(p => [...p]), box = $('cropBox'), line = $('cropLine').firstElementChild;
  const names = ['haut gauche', 'haut droit', 'bas droit', 'bas gauche'];
  const dots = q.map((p, i) => {
    const b = el('button', { type: 'button', className: 'corner' }); b.setAttribute('aria-label', 'Coin ' + names[i]);
    const move = (x, y) => { p[0] = Math.min(1, Math.max(0, x)); p[1] = Math.min(1, Math.max(0, y)); draw(); };
    let grab = null;
    b.onpointerdown = e => { const r = box.getBoundingClientRect(); b.setPointerCapture(e.pointerId); grab = [p[0] - e.clientX / r.width, p[1] - e.clientY / r.height]; e.preventDefault(); };
    b.onpointermove = e => { if (!grab) return; const r = box.getBoundingClientRect(); move(e.clientX / r.width + grab[0], e.clientY / r.height + grab[1]); };
    b.onpointerup = b.onpointercancel = () => { grab = null; };
    b.onkeydown = e => { const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (d) { e.preventDefault(); move(p[0] + d[0] * .01, p[1] + d[1] * .01); } };
    return b;
  });
  const draw = () => { line.setAttribute('points', q.map(p => p.join(',')).join(' ')); dots.forEach((d, i) => { d.style.left = q[i][0] * 100 + '%'; d.style.top = q[i][1] * 100 + '%'; }); };
  const fit = () => {
    const s = $('cropStage').getBoundingClientRect(), top = $('dCrop').querySelector('.head').offsetHeight, foot = $('dCrop').querySelector('.shoot').offsetHeight;
    const W = s.width - 40, H = s.height - top - foot - 24, k = Math.min(W / canvas.width, H / canvas.height), w = canvas.width * k, h = canvas.height * k;
    Object.assign(box.style, { width: w + 'px', height: h + 'px', left: (s.width - w) / 2 + 'px', top: top + 4 + (H - h) / 2 + 'px' });
  };
  const end = result => { window.removeEventListener('resize', fit); $('dCrop').oncancel = null; close('dCrop'); box.replaceChildren($('cropLine')); done(result); };
  box.replaceChildren(canvas, $('cropLine'), ...dots); draw(); open('dCrop'); fit(); window.addEventListener('resize', fit);
  $('bCrop').onclick = () => end(window.scan.warp(canvas, q));
  $('bWhole').onclick = () => end(canvasFrom(canvas, canvas.width, canvas.height, 1800));
  $('bCropX').onclick = () => end(null);
  $('dCrop').oncancel = e => { e.preventDefault(); end(null); };
});
const takePhoto = async (canvas, found, intoForm) => {
  const c = await crop(canvas, found); canvas.width = canvas.height = 0;
  if (c) await takeBlob(await jpeg(c, .78), intoForm);
};

const takeFile = async (file, intoForm) => {
  if (!file) return;
  let blob, photo;
  busy('Préparation du reçu…');
  try {
    if (await isPdf(file)) blob = new Blob([file], { type: 'application/pdf' });
    else { const url = URL.createObjectURL(file); try { const img = el('img', { src: url }); await img.decode(); photo = canvasFrom(img, img.naturalWidth, img.naturalHeight); } finally { URL.revokeObjectURL(url); } }
  } catch { idle(); toast('Impossible de lire ce fichier. Essaie avec une photo ou un PDF.'); return; }
  idle();
  if (photo) await takePhoto(photo, window.scan.find(photo, photo.width, photo.height), intoForm); else await takeBlob(blob, intoForm);
};
const takeBlob = async (blob, intoForm) => {
  let info = null, note = "Lecture impossible sur ce reçu : saisis les informations à la main. Le reçu est bien joint.";
  const skipped = Symbol('à la main');
  try {
    const skip = new Promise(ok => busy('Lecture du ticket…', () => ok(skipped), 'Saisir à la main'));
    info = await Promise.race([readReceipt(blob), skip]);
    if (info === skipped) { info = null; note = 'Saisis les informations à la main. Le reçu est bien joint.'; }
    else note = info.amountCents ? "Informations lues sur le ticket : vérifie le montant et la date avant d'enregistrer." : "Le montant n'est pas lisible : saisis-le à la main. Le reçu est bien joint.";
  } catch (e) { console.error(e); }
  idle();
  if (!intoForm) edit(null);
  if (!draft) return;
  draft.blob = blob; draft.receipt = null; showReceipt();
  $('editNote').textContent = note; $('editNote').hidden = false;
  if (!info) return;
  if (info.amountCents && !$('amount').value.trim()) $('amount').value = toInput(info.amountCents);
  if (info.merchant && !$('merchant').value.trim()) $('merchant').value = info.merchant;
  if (draft.isNew) {
    if (info.date) $('date').value = info.date;
    if (cats.includes(info.category)) pick('cats', info.category);
  }
};

/* ---------- Fiche d'une dépense ---------- */
const chips = (box, name, list, on) => $(box).replaceChildren(...list.map((v, n) =>
  el('label', {}, el('input', { type: 'radio', name, value: v, id: name + n, checked: v === on }), el('span', { textContent: v }))));
const pick = (box, v) => { for (const i of $(box).querySelectorAll('input')) i.checked = i.value === v; };
const picked = box => $(box).querySelector('input:checked')?.value;
let thumbUrl;
const showReceipt = async () => {
  const d = draft, has = !!(d.blob || d.receipt), t = $('thumb');
  t.hidden = $('bNoReceipt').hidden = !has;
  $('receiptLabel').textContent = has ? 'Remplacer' : 'Joindre un reçu';
  t.replaceChildren();
  if (thumbUrl) { URL.revokeObjectURL(thumbUrl); thumbUrl = null; }
  if (!has) return;
  const type = (d.blob || d.receipt).type;
  try {
    const blob = d.blob || await receiptBlob(d.receipt), p = type === 'application/pdf' ? (await pdfPages(blob, 1, 1000))[0] : blob;
    if (draft === d && !t.childNodes.length) t.append(el('img', { alt: '', src: thumbUrl = URL.createObjectURL(p) }));
  } catch { if (draft === d) t.textContent = type === 'application/pdf' ? 'Facture PDF jointe' : "Ce reçu ne s'affiche pas"; }
};
const edit = e => {
  const s = e || { amountCents: 0, date: today(), category: cats[0], payment: 'Carte', merchant: '', note: '' };
  draft = { id: e ? e.id : null, isNew: !e, old: e, receipt: e ? e.receipt : null, blob: null };
  $('editTitle').textContent = draft.isNew ? 'Nouvelle dépense' : 'Modifier la dépense';
  $('bDelete').hidden = draft.isNew; $('editNote').hidden = true; $('amountErr').hidden = true;
  $('amount').value = s.amountCents ? toInput(s.amountCents) : '';
  $('date').value = s.date; $('merchant').value = s.merchant; $('note').value = s.note;
  chips('cats', 'cat', cats.includes(s.category) ? cats : [...cats, s.category], s.category);
  chips('pays', 'pay', PAYMENTS, s.payment);
  showReceipt(); open('dEdit'); $('dEdit').scrollTop = 0;
};
const newId = () => { let n = Date.now(); while (expenses.some(e => e.id === String(n))) n++; return String(n); };

const save = async () => {
  const cents = parseEuros($('amount').value);
  $('amountErr').hidden = !!cents;
  if (!cents) { $('amount').focus(); return; }
  const d = draft, date = validDate($('date').value) ? $('date').value : today(), id = d.id || newId();
  const e = { id, amountCents: cents, date, category: picked('cats') || cats[0], payment: picked('pays') || 'Carte', merchant: $('merchant').value.trim(), note: $('note').value.trim(),
    receipt: d.blob ? { id: 'r' + crypto.randomUUID(), type: d.blob.type } : d.receipt };
  $('bSave').disabled = true;
  try {
    await putExpense(e, d.blob, d.old && d.old.receipt);
    month = date.slice(0, 7); draft = null; close('dEdit'); render(); toast('Dépense enregistrée');
  } catch (err) { toast("La dépense n'est pas enregistrée. " + reason(err)); }
  $('bSave').disabled = false;
};
const remove = async () => {
  const d = draft; close('dConfirm');
  try {
    await dropExpense(d.old); draft = null; close('dEdit'); render(); toast('Dépense supprimée');
  } catch (e) { toast("La dépense n'est pas supprimée. " + reason(e)); }
};
const view = async () => {
  open('dView'); $('pages').replaceChildren(el('p', { textContent: 'Ouverture du reçu…' }));
  try {
    const blob = draft.blob || await receiptBlob(draft.receipt), pages = await pagesOf(blob, 20);
    $('pages').replaceChildren(...pages.map((p, n) => el('img', { alt: 'Page ' + (n + 1) + ' du reçu', src: URL.createObjectURL(p), onload() { URL.revokeObjectURL(this.src); } })));
    $('bSaveReceipt').onclick = () => share([fileOf('recu_' + ($('date').value || today()) + (blob.type === 'application/pdf' ? '.pdf' : '.jpg'), blob)], 'Reçu');
  } catch { $('pages').replaceChildren(el('p', { textContent: "Ce reçu ne s'ouvre pas pour le moment." })); $('bSaveReceipt').onclick = null; }
};

/* ---------- Exports ---------- */
const TYPES = { pdf: 'application/pdf', csv: 'text/csv', zip: 'application/zip', jpg: 'image/jpeg' };
const fileOf = (name, data) => new File([data], name, { type: TYPES[name.split('.').pop()] });
/* Feuille de partage de l'iPhone (Mail, Gmail, Fichiers, Imprimer…), ou téléchargement sur ordinateur */
const share = async (files, title) => {
  if (navigator.canShare?.({ files })) {
    try { await navigator.share({ files, title }); return true; }
    catch (e) { if (e.name !== 'AbortError') toast("L'envoi n'a pas pu s'ouvrir. Réessaie."); return false; }
  }
  for (const f of files) { const a = el('a', { href: URL.createObjectURL(f), download: f.name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
  return true;
};
/* L'iPhone n'ouvre le partage que juste après un toucher : on prépare, puis on propose le bouton */
const ready = (title, text, files, done) => {
  $('readyTitle').textContent = title; $('readyText').textContent = text;
  $('bShare').onclick = async () => { if (await share(files, title)) { close('dReady'); done?.(); } };
  open('dReady');
};
/* Mêmes colonnes que l'app Android : Jarvis sait déjà les lire */
const csv = items => {
  const q = s => '"' + String(s).replace(/"/g, '""') + '"';
  return '\ufeffDate;Montant;Catégorie;Magasin;Note;Reçu;Paiement;Id\n' + [...items].reverse().map(e =>
    [frDate(e.date), toInput(e.amountCents), q(e.category), q(e.merchant), q(e.note), e.receipt ? 'oui' : 'non', e.payment, e.id].join(';') + '\n').join('');
};
const current = () => { const l = inMonth(month).filter(e => !filter || e.category === filter); if (!l.length) toast('Aucune dépense ce mois-ci'); return l; };
const fileBase = () => 'depenses_' + month + (filter ? '_' + filter.replace(/[^\p{L}\p{N}]+/gu, '_') : '');
const plain = s => s.replace(/[\u202f\u00a0]/g, ' ').replace(/[’]/g, "'").replace(/[^\x20-\x7e\u00a1-\u00ff€œŒ–—]/g, '?');

const monthPdf = async withCsv => {
  const items = current().reverse(); if (!items.length) return;
  busy('Préparation du PDF…');
  let missing = 0, out;
  try {
    await loadScript('vendor/jspdf.umd.min.js');
    const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' }), W = 595, H = 842;
    const text = (s, x, y, o) => doc.text(plain(s), x, y, o), bold = b => doc.setFont('helvetica', b ? 'bold' : 'normal');
    let y = 50;
    bold(1); doc.setFontSize(18); text('Dépenses ' + monthLabel(month) + (filter ? ' – ' + filter : ''), 40, y); y += 26;
    doc.setFontSize(11); text('Total : ' + euros(sum(items)) + ' (' + items.length + ' dépense' + (items.length > 1 ? 's' : '') + ')', 40, y); y += 28;
    const head = () => { bold(1); text('Date', 40, y); text('Magasin / note', 110, y); text('Catégorie', 370, y); text('Montant', 555, y, { align: 'right' }); doc.setDrawColor(190); doc.line(40, y + 6, 555, y + 6); y += 22; bold(0); };
    head();
    for (const e of items) {
      if (y > H - 50) { doc.addPage(); y = 50; head(); }
      text(frDate(e.date), 40, y);
      let label = plain([e.merchant, e.note].filter(Boolean).join(' – '));
      while (doc.getTextWidth(label) > 245) label = label.slice(0, -2);
      text(label, 110, y); text(e.category.slice(0, 20), 370, y); text(euros(e.amountCents), 555, y, { align: 'right' }); y += 18;
    }
    for (const e of items) {
      if (!e.receipt) continue;
      try {
        for (const p of await pagesOf(await receiptBlob(e.receipt), 10)) {
          const url = URL.createObjectURL(p), img = el('img', { src: url }); await img.decode(); URL.revokeObjectURL(url);
          const s = Math.min((W - 60) / img.naturalWidth, (H - 80) / img.naturalHeight), w = img.naturalWidth * s, h = img.naturalHeight * s;
          const [c, x] = canvasOf(img.naturalWidth, img.naturalHeight); x.drawImage(img, 0, 0);
          const data = c.toDataURL('image/jpeg', .8); c.width = c.height = 0;
          doc.addPage(); bold(1); text(frDate(e.date) + '  –  ' + (e.merchant || e.category) + '  –  ' + euros(e.amountCents), 30, 32); bold(0);
          doc.addImage(data, 'JPEG', (W - w) / 2, 50, w, h);
        }
      } catch { missing++; }
    }
    out = doc.output('blob');
  } catch { idle(); toast("Le PDF n'a pas pu être créé. Réessaie."); return; }
  idle();
  const files = [fileOf(fileBase() + '.pdf', out)]; if (withCsv) files.push(fileOf(fileBase() + '.csv', csv(current())));
  ready('Dépenses ' + monthLabel(month), (withCsv ? 'Le PDF avec les tickets et le tableau sont prêts. Choisis Mail ou Gmail, puis ton adresse.' : 'Le PDF est prêt. Choisis « Imprimer » dans la liste.') + (missing ? ' Attention : ' + missing + " reçu(s) illisible(s) n'y sont pas." : ''), files);
};

/* Sauvegarde : même format que celle de l'app Android (depenses.json + recus/) */
const backup = async () => {
  if (!loaded || !expenses.length) { toast('Aucune dépense à sauvegarder'); return; }
  let halt = false, blob, missing = 0;
  busy('Préparation de la sauvegarde…', () => halt = true);
  try {
    await loadScript('vendor/jszip.min.js');
    const zip = new window.JSZip(), list = [];
    for (const [n, e] of expenses.entries()) {
      if (halt) { idle(); return; }
      $('busyText').textContent = 'Sauvegarde : ' + (n + 1) + ' sur ' + expenses.length;
      let receiptFile = null;
      if (e.receipt) try { const b = await receiptBlob(e.receipt); receiptFile = 'recu_' + e.id + (b.type === 'application/pdf' ? '.pdf' : '.jpg'); zip.file('recus/' + receiptFile, b); } catch { missing++; }
      const { receipt, updated: _, ...rest } = e; list.push({ ...rest, id: /^\d+$/.test(e.id) ? Number(e.id) : e.id, receiptFile });
    }
    zip.file('depenses.json', JSON.stringify({ expenses: list, categories: cats, budgetCents: budget }));
    blob = await zip.generateAsync({ type: 'blob' });
  } catch { idle(); toast("La sauvegarde n'a pas pu être créée. Réessaie."); return; }
  idle();
  ready('Sauvegarde prête', 'Une copie de toutes tes dépenses et de tes tickets, à garder où tu veux.' + (missing ? ' Attention : ' + missing + " reçu(s) illisible(s) n'y sont pas." : ''), [fileOf('sauvegarde_' + today() + '.zip', blob)]);
};

const importZip = async file => {
  if (!file) return;
  close('dMenu');
  if (!loaded) { toast('Attends la fin du chargement, puis réessaie.'); return; }
  let halt = false, zip, data;
  busy('Ouverture de la sauvegarde…', () => halt = true, 'Arrêter');
  try {
    await loadScript('vendor/jszip.min.js');
    zip = await window.JSZip.loadAsync(file); data = JSON.parse(await zip.file('depenses.json').async('string'));
    if (!Array.isArray(data.expenses)) throw 0;
  } catch { idle(); toast("Ce fichier n'est pas une sauvegarde de l'app."); return; }
  let added = 0, known = 0, bad = 0, noReceipt = 0, failed = null;
  for (const [n, o] of data.expenses.entries()) {
    if (halt) break;
    $('busyText').textContent = 'Reprise : ' + (n + 1) + ' sur ' + data.expenses.length;
    const id = String(o && o.id);
    if (!/^[\w-]{1,60}$/.test(id) || !Number.isInteger(o.amountCents) || o.amountCents <= 0 || !validDate(o.date)) { bad++; continue; }
    if (expenses.some(e => e.id === id)) { known++; continue; }
    const body = { id, amountCents: o.amountCents, date: o.date, category: String(o.category || 'Autre'), payment: PAYMENTS.includes(o.payment) ? o.payment : 'Carte', merchant: String(o.merchant || ''), note: String(o.note || ''), receipt: null };
    let blob = null;
    try {
      if (o.receiptFile) {
        const f = zip.file('recus/' + o.receiptFile);
        if (f) {
          const type = /\.pdf$/i.test(o.receiptFile) ? 'application/pdf' : 'image/jpeg';
          blob = new Blob([await f.async('arraybuffer')], { type }); body.receipt = { id: 'r' + id, type };
        } else noReceipt++;
      }
      await putExpense(body, blob);
      added++;
    } catch (e) { failed = e; break; }
  }
  try {
    const extra = (Array.isArray(data.categories) ? data.categories : []).filter(c => typeof c === 'string' && c && !cats.includes(c));
    if (extra.length && !failed) { await shareSetting('categories', [...cats, ...extra]); cats = [...cats, ...extra]; }
    if (!budget && Number.isInteger(data.budgetCents) && data.budgetCents > 0 && !failed) { await shareSetting('budget', data.budgetCents); budget = data.budgetCents; }
  } catch (e) { failed = e; }
  idle();
  let msg = added + ' dépense(s) reprise(s)';
  if (known) msg += ', ' + known + ' déjà présente(s)';
  if (bad) msg += ', ' + bad + ' illisible(s)';
  if (noReceipt) msg += ', ' + noReceipt + ' reçu(s) introuvable(s)';
  msg += '.';
  if (added) msg += " Garde l'app ouverte jusqu'à « Enregistré en ligne », en haut.";
  if (failed || halt) msg += ' La reprise est incomplète' + (failed ? ' : ' + reason(failed) : '.') + ' Relance-la avec le même fichier, elle continuera où elle en était.';
  if (added && !inMonth(month).length) month = expenses[0].date.slice(0, 7);
  render(); status(msg); scrollTo(0, 0);
};

/* ---------- Réglages ---------- */
const setBudget = async cents => {
  try { await shareSetting('budget', cents); budget = cents; close('dBudget'); render(); } catch (e) { toast("Le budget n'est pas enregistré. " + reason(e)); }
};
const askBudget = () => { $('budget').value = budget ? toInput(budget) : ''; $('budgetErr').hidden = true; $('bNoBudget').hidden = !budget; open('dBudget'); };
const setCats = async list => {
  try { await shareSetting('categories', list); cats = list; drawCats(); return true; } catch (e) { toast("Les catégories ne sont pas enregistrées. " + reason(e)); return false; }
};
const drawCats = () => $('catList').replaceChildren(...cats.map(c => {
  const b = el('button', { type: 'button', className: 'ib', disabled: cats.length < 2, onclick: () => setCats(cats.filter(x => x !== c)) }, icon('x'));
  b.setAttribute('aria-label', 'Retirer ' + c);
  return el('div', { className: 'catrow' }, el('span', { textContent: c }), b);
}));

/* ---------- Boutons ---------- */
const on = (id, fn, type = 'click') => $(id).addEventListener(type, fn);
const onFile = (id, fn) => on(id, ev => { const f = ev.target.files[0]; ev.target.value = ''; fn(f); }, 'change');
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
on('dEdit', () => { draft = null; }, 'close');
on('dBusy', ev => ev.preventDefault(), 'cancel');
on('bStop', () => stop && stop());
on('bPrev', () => { month = shift(month, -1); render(); });
on('bNext', () => { month = shift(month, 1); render(); });
on('bAdd', () => edit(null)); on('ticket', askBudget); on('bMenu', () => open('dMenu'));
on('bFind', () => { $('searchBox').hidden = false; $('search').focus(); });
on('bFindX', () => { $('search').value = ''; $('searchBox').hidden = true; render(); });
on('search', render, 'input');
on('bCam', openCam); on('bShoot', shoot); on('dCam', stopCam, 'close'); onFile('inCam', f => { close('dCam'); takeFile(f); }); onFile('inFile', f => takeFile(f)); onFile('inReceipt', f => takeFile(f, true)); onFile('inZip', importZip);
on('form', ev => { ev.preventDefault(); save(); }, 'submit');
on('bDelete', () => open('dConfirm')); on('bReally', remove);
on('thumb', view); on('bNoReceipt', () => { draft.blob = draft.receipt = null; showReceipt(); });
const menu = (id, fn) => on(id, () => { close('dMenu'); fn(); });
menu('mMail', () => monthPdf(true)); menu('mPdf', () => monthPdf(false)); menu('mBackup', backup); menu('mOut', signOut); menu('mBudget', askBudget); menu('mCats', () => { drawCats(); open('dCats'); });
menu('mCsv', () => { const l = current(); if (l.length) share([fileOf(fileBase() + '.csv', csv(l))], 'Dépenses ' + monthLabel(month)); });
menu('mCsvAll', () => expenses.length ? share([fileOf('depenses_tout.csv', csv(expenses))], 'Toutes mes dépenses') : toast('Aucune dépense'));
menu('mJarvis', () => {
  const l = inMonth(month); if (!l.length) { toast('Aucune dépense ce mois-ci'); return; }
  $('jInfo').textContent = monthLabel(month) + ' : ' + l.length + ' dépense(s), ' + euros(sum(l)) + '.';
  $('jSubject').textContent = '[Jarvis] Dépenses ' + month; open('dJarvis');
});
on('loginForm', ev => { ev.preventDefault(); signIn(); }, 'submit'); on('dLogin', ev => ev.preventDefault(), 'cancel'); on('sync', sync);
on('jSave', () => share([fileOf('jarvis_depenses_' + month + '.csv', csv(inMonth(month)))], $('jSubject').textContent));
on('jCopy', async () => { try { await navigator.clipboard.writeText($('jSubject').textContent); $('jCopy').textContent = 'Objet copié'; setTimeout(() => $('jCopy').textContent = "Copier l'objet", 2500); } catch { toast("Copie impossible : sélectionne l'objet à la main."); } });
on('budgetForm', ev => { ev.preventDefault(); const c = parseEuros($('budget').value); $('budgetErr').hidden = !!c; if (c) setBudget(c); }, 'submit');
on('bNoBudget', () => setBudget(0));
on('catForm', async ev => { ev.preventDefault(); const n = $('newCat').value.trim(); if (!n) return; if (cats.includes(n)) { toast('Cette catégorie existe déjà'); return; } if (await setCats([...cats, n])) $('newCat').value = ''; }, 'submit');
document.addEventListener('visibilitychange', () => { if (document.hidden) close('dCam'); else { render(); if (signedIn) sync(); } });
addEventListener('online', () => { if (signedIn) sync(); });
setInterval(() => { if (signedIn && !document.hidden) sync(); }, 60000);

/* ---------- Démarrage ---------- */
const start = async () => {
  /* Nouvelle version : on recharge, sauf si une fenêtre est ouverte (elle s'appliquera au prochain lancement) */
  const older = navigator.serviceWorker?.controller;
  navigator.serviceWorker?.addEventListener('controllerchange', () => { if (older && !document.querySelector('dialog[open]')) location.reload(); });
  navigator.serviceWorker?.register('sw.js').catch(() => {});
  render();
  try {
    signedIn = !!await getSetting('logged');
    if (signedIn) { await load(); render(); sync(); } else askLogin();
  } catch (e) { console.error(e); status("L'app ne peut pas enregistrer dans cet appareil. Vérifie que tu n'es pas en navigation privée, puis recharge la page."); }
};
start();
}
