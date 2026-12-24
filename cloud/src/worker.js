/* Connexion par mot de passe et synchronisation.
   D1 garde les fiches (table items), KV garde les fichiers joints. */
const DAY = 864e5, SESSION = 180 * DAY, COOKIE = '__Host-mdi';
const PAGE = 400, BATCH = 20, MAX_FILE = 24 * 1024 * 1024;
const enc = new TextEncoder();

const reply = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const hmac = async (password, text) => {
  const key = await crypto.subtle.importKey('raw', enc.encode('mdi:' + password), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
};
const same = (a, b) => { // durée indépendante du contenu
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
const sessionCookie = async password => {
  const end = String(Date.now() + SESSION);
  return `${COOKIE}=${end}.${await hmac(password, 'session:' + end)}; Path=/; Max-Age=${SESSION / 1000}; HttpOnly; Secure; SameSite=Strict`;
};
/* Fin de la session, ou 0 si elle n'est pas valable. Changer le mot de passe les annule toutes. */
const session = async (request, password) => {
  const m = (request.headers.get('cookie') || '').match(/(?:^|;\s*)__Host-mdi=(\d{13})\.([0-9a-f]{64})(?:;|$)/);
  if (!m || Number(m[1]) < Date.now()) return 0;
  return same(m[2], await hmac(password, 'session:' + m[1])) ? Number(m[1]) : 0;
};

let ready;
const prepare = db => ready ||= db.batch([
  db.prepare('CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, body TEXT, updated INTEGER NOT NULL, seq INTEGER NOT NULL)'),
  db.prepare('CREATE INDEX IF NOT EXISTS items_seq ON items (seq)'),
  db.prepare('CREATE TABLE IF NOT EXISTS tries (who TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)'),
]).catch(e => { ready = null; throw e; });

/* Compte l'essai avant de vérifier : 8 par adresse et 100 en tout par quart d'heure */
const tooMany = async (db, ip) => {
  const now = Date.now(), add = who => db.prepare(`INSERT INTO tries (who, n, until) VALUES (?1, 1, ?2)
    ON CONFLICT(who) DO UPDATE SET n = CASE WHEN until < ?3 THEN 1 ELSE n + 1 END, until = CASE WHEN until < ?3 THEN ?2 ELSE until END RETURNING n`).bind(who, now + 15 * 6e4, now);
  const [, one, all] = await db.batch([db.prepare('DELETE FROM tries WHERE until < ?1').bind(now - DAY), add(ip), add('*')]);
  return one.results[0].n > 8 || all.results[0].n > 100;
};
const login = async (request, env) => {
  const ip = request.headers.get('cf-connecting-ip') || '?';
  if (await tooMany(env.DB, ip)) return reply({ error: 'attente' }, 429);
  const { password } = await request.json().catch(() => ({}));
  const ok = typeof password === 'string' && password.length <= 500 && same(await hmac('compare', password), await hmac('compare', env.APP_PASSWORD));
  if (!ok) return reply({ error: 'refus' }, 401);
  await env.DB.prepare('DELETE FROM tries WHERE who = ?1').bind(ip).run();
  return reply({ ok: true }, 200, { 'set-cookie': await sessionCookie(env.APP_PASSWORD) });
};

const text = (v, max) => typeof v === 'string' && v.length <= max;
const FILE = /^r[\w-]{6,60}$/, TYPES = ['image/jpeg', 'application/pdf'];
const validBody = (id, b) => {
  if (b === null) return id.startsWith('e:');
  if (id === 's:budget') return Number.isInteger(b) && b >= 0;
  if (id === 's:categories') return Array.isArray(b) && b.length > 0 && b.length <= 200 && b.every(c => text(c, 100));
  return typeof b === 'object' && Number.isInteger(b.amountCents) && b.amountCents > 0 && /^\d{4}-\d{2}-\d{2}$/.test(b.date) && text(b.category, 100) && text(b.payment, 40) && text(b.merchant, 300) && text(b.note, 5000) &&
    (b.receipt === null || (typeof b.receipt === 'object' && FILE.test(b.receipt.id) && TYPES.includes(b.receipt.type)));
};
const validItem = i => i && typeof i.id === 'string' && /^(e:[\w-]{1,60}|s:budget|s:categories)$/.test(i.id) && Number.isSafeInteger(i.updated) && i.updated > 0 && validBody(i.id, i.body);

const pull = async (url, env) => {
  const since = Math.max(0, parseInt(url.searchParams.get('since'), 10) || 0);
  const { results } = await env.DB.prepare('SELECT id, body, updated, seq FROM items WHERE seq > ?1 ORDER BY seq LIMIT ?2').bind(since, PAGE).all();
  return { items: results.map(r => ({ id: r.id, updated: r.updated, body: r.body === null ? null : JSON.parse(r.body) })), seq: results.length ? results[results.length - 1].seq : since, more: results.length === PAGE };
};
/* La modification la plus récente gagne. Un fichier que plus aucune fiche n'utilise est supprimé. */
const push = async (request, env, ctx) => {
  const { items } = await request.json().catch(() => ({}));
  if (!Array.isArray(items) || !items.length || items.length > BATCH || !items.every(validItem) || new Set(items.map(i => i.id)).size !== items.length) return reply({ error: 'format' }, 400);
  const marks = items.map((_, n) => '?' + (n + 1)).join(',');
  const before = new Map((await env.DB.prepare(`SELECT id, body FROM items WHERE id IN (${marks})`).bind(...items.map(i => i.id)).all()).results.map(r => [r.id, r.body]));
  const done = await env.DB.batch(items.map(i => env.DB.prepare(`INSERT INTO items (id, body, updated, seq) VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(seq), 0) + 1 FROM items))
    ON CONFLICT(id) DO UPDATE SET body = excluded.body, updated = excluded.updated, seq = excluded.seq WHERE excluded.updated >= items.updated RETURNING id`).bind(i.id, i.body === null ? null : JSON.stringify(i.body), i.updated)));
  items.forEach((i, n) => {
    if (!done[n].results.length || !i.id.startsWith('e:') || !before.get(i.id)) return;
    const old = JSON.parse(before.get(i.id)).receipt;
    if (old && old.id !== i.body?.receipt?.id) ctx.waitUntil(env.FILES.delete(old.id));
  });
  return reply({ ok: true });
};
const file = async (request, env, id) => {
  if (!FILE.test(id)) return reply({ error: 'format' }, 400);
  if (request.method === 'PUT') {
    const type = request.headers.get('content-type'), size = Number(request.headers.get('content-length'));
    if (!TYPES.includes(type) || !size || size > MAX_FILE) return reply({ error: 'format' }, 400);
    await env.FILES.put(id, request.body, { metadata: { type } });
    return reply({ ok: true });
  }
  if (request.method !== 'GET') return reply({ error: 'méthode' }, 405);
  const { value, metadata } = await env.FILES.getWithMetadata(id, 'stream');
  if (!value) return reply({ error: 'absent' }, 404);
  return new Response(value, { headers: { 'content-type': TYPES.includes(metadata?.type) ? metadata.type : 'image/jpeg', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-disposition': 'attachment' } });
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), path = url.pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (typeof env.APP_PASSWORD !== 'string' || env.APP_PASSWORD.length < 12) return reply({ error: 'reglage' }, 503);
    const write = request.method !== 'GET';
    if (write && request.headers.get('origin') !== url.origin) return reply({ error: 'origine' }, 403);
    try {
      await prepare(env.DB);
      if (path === '/api/login' && request.method === 'POST') return await login(request, env);
      if (path === '/api/logout' && request.method === 'POST') return reply({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
      const end = await session(request, env.APP_PASSWORD);
      if (!end) return reply({ error: 'connexion' }, 401);
      if (path === '/api/sync') {
        if (request.method === 'POST') return await push(request, env, ctx);
        if (write) return reply({ error: 'méthode' }, 405);
        return reply(await pull(url, env), 200, end - Date.now() < SESSION - 7 * DAY ? { 'set-cookie': await sessionCookie(env.APP_PASSWORD) } : {});
      }
      if (path.startsWith('/api/files/')) return await file(request, env, path.slice(11));
      return reply({ error: 'absent' }, 404);
    } catch (e) {
      console.error(e);
      return reply({ error: 'panne' }, 500);
    }
  },
};
