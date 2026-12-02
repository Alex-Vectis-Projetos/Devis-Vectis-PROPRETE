'use strict';

// GOOGLE ADS — OAuth (Étape A), exécuté SANS Fastify : le VRAI module google-ads-oauth.js, le vrai AuthService (limites, journal), le vrai chiffrement
// et une vraie base SQLite ; seul le serveur HTTP est remplacé par un petit routeur de test. Google est simulé (aucun réseau).
// La garde administrateur (requireAdmin : session + CSRF + Origin) est celle de app.js, déjà couverte par la suite existante ; ici on vérifie qu’elle est
// bien posée sur chaque route d’administration et absente du callback (autorisé par le state).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { setup, testConfig, ADMIN } = require('./helpers');
const sec = require('../src/security');
const { AuthService } = require('../src/auth');
const { registerGoogleAdsOAuthRoutes, GOOGLE_ADS_KV_KEY, GOOGLE_ADS_SCOPE, GOOGLE_ADS_CALLBACK_PATH, GOOGLE_ADS_TIMEOUT_MS } = require('../src/google-ads-oauth');

const ORIGIN = 'https://devis.test';
const RT = 'refresh-token-SECRET-1/abcdef';
const ADS_SECRET = 'ads-client-secret-VALUE';
const GMAIL_SENTINEL = 'gmail-sentinel-ciphertext';
const requireAdmin = async (req, reply) => {   // forme de requireAdmin : 401 sans session ; 403 sans CSRF pour les méthodes qui écrivent
  if (req.headers.cookie !== 'ok') return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (req.method === 'POST' && req.headers['x-csrf-token'] !== 'tok') return reply.code(403).send({ ok: false, error: 'csrf' });
  req.admin = { email: ADMIN };
};

function boot({ cfg = {}, google = {}, timeoutMs } = {}) {
  const calls = [];
  const reply = { token: { ok: true, body: { access_token: 'at-1', refresh_token: RT, scope: GOOGLE_ADS_SCOPE } }, revoke: { ok: true, body: {} }, ...google };
  const fetch = async (url, init) => {
    if (reply.network) throw new Error('network');
    calls.push({ url: String(url), signal: init && init.signal, hung: !!reply.hang });
    if (reply.hang) {   // Google ne répond jamais : seule l'annulation (signal) termine l'appel, avec une erreur qui contient la requête (secrets)
      return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted ' + String(init.body)), { name: 'AbortError' }))));
    }
    const body = init && init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
    Object.assign(calls[calls.length - 1], { body, method: init && init.method });
    const r = String(url).includes('/revoke') ? reply.revoke : reply.token;
    return { ok: r.ok, status: r.ok ? 200 : 400, json: async () => r.body };
  };
  const clock = { t: Date.now() };
  const now = () => clock.t;
  const s = setup({ config: testConfig({ googleAdsClientId: 'ads-client-id.apps.test', googleAdsClientSecret: ADS_SECRET, ...cfg }) });
  s.db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)').run('google_gmail_tokens', GMAIL_SENTINEL, 1);
  const auth = new AuthService({ db: s.db, config: s.cfg, keys: s.keys, mailer: s.mailer, now, log: () => {} });
  const routes = {};
  const app = {
    get: (u, o, fn) => { routes['GET ' + u] = { opts: typeof o === 'function' ? {} : o, fn: fn || o }; },
    post: (u, o, fn) => { routes['POST ' + u] = { opts: typeof o === 'function' ? {} : o, fn: fn || o }; },
  };
  const api = registerGoogleAdsOAuthRoutes(app, { config: s.cfg, db: s.db, requireAdmin, auth, now, fetch, ...(timeoutMs ? { timeoutMs } : {}) });
  /** Runs a route like the server would: preHandler first (if any), then the handler. */
  async function call(method, url, { query = {}, cookie, csrf, body } = {}) {
    const route = routes[method + ' ' + url];
    assert.ok(route, 'route ' + method + ' ' + url + ' exists');
    const out = { status: 200, headers: {}, body: undefined, location: null, done: false };
    const rep = {
      header(k, v) { out.headers[k.toLowerCase()] = v; return rep; },
      code(c) { out.status = c; return rep; },
      send(b) { out.body = b; out.done = true; return rep; },
      redirect(l) { out.status = 302; out.location = l; out.done = true; return rep; },
    };
    const req = { method, url, query, body, ip: '203.0.113.9', headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) }, log: { error() {}, warn() {} } };
    if (route.opts.preHandler) { await route.opts.preHandler(req, rep); if (out.done) return out; }
    const r = await route.fn(req, rep);
    if (r !== rep && r !== undefined) out.body = r;
    return out;
  }
  const admin = { cookie: 'ok', csrf: 'tok' };
  const start = async () => (await call('POST', '/api/admin/marketing/google/connect/start', { ...admin, body: {} })).body;
  const row = (k) => s.db.prepare('SELECT value FROM kv WHERE key = ?').get(k);
  const events = () => JSON.stringify(s.db.prepare('SELECT * FROM auth_events').all());
  return { s, auth, api, call, calls, clock, routes, admin, start, row, events, reply };
}
const CB = GOOGLE_ADS_CALLBACK_PATH;
const params = (u) => Object.fromEntries(new URL(u).searchParams);

test('routes : les trois routes d’administration exigent requireAdmin, le callback n’en a pas (le state l’autorise)', () => {
  const b = boot();
  assert.equal(CB, '/api/marketing/google/oauth/callback');
  for (const k of ['GET /api/admin/marketing/google/status', 'POST /api/admin/marketing/google/connect/start', 'POST /api/admin/marketing/google/disconnect']) {
    assert.equal(b.routes[k].opts.preHandler, requireAdmin, k);
  }
  assert.equal(b.routes['GET ' + CB].opts.preHandler, undefined);
  assert.deepEqual(Object.keys(b.routes).sort(), ['GET /api/admin/marketing/google/status', 'GET ' + CB, 'POST /api/admin/marketing/google/connect/start', 'POST /api/admin/marketing/google/disconnect']);
});

test('accès administrateur : sans session → 401, sans CSRF → 403 ; aucun appel vers Google, aucune écriture', async () => {
  const b = boot();
  for (const [m, u] of [['GET', '/api/admin/marketing/google/status'], ['POST', '/api/admin/marketing/google/connect/start'], ['POST', '/api/admin/marketing/google/disconnect']]) {
    assert.equal((await b.call(m, u, {})).status, 401, u);
    assert.equal((await b.call(m, u, { cookie: 'forged', csrf: 'tok' })).status, 401, u + ' falsifié');
    if (m === 'POST') assert.equal((await b.call(m, u, { cookie: 'ok' })).status, 403, u + ' sans CSRF');
  }
  assert.equal(b.calls.length, 0);
  assert.equal(b.row(GOOGLE_ADS_KV_KEY), undefined);
  const st = await b.call('GET', '/api/admin/marketing/google/status', b.admin);
  assert.equal(st.status, 200);
  assert.equal(st.headers['cache-control'], 'no-store');
});

test('démarrage : client Google Ads, URI exacte, portée adwords seule, hors ligne, PKCE S256, state 256 bits, aucun secret', async () => {
  const b = boot();
  const j = await b.start();
  assert.equal(j.ok, true);
  const u = new URL(j.authorizationUrl);
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const p = params(j.authorizationUrl);
  assert.equal(p.client_id, 'ads-client-id.apps.test');
  assert.equal(p.redirect_uri, ORIGIN + '/api/marketing/google/oauth/callback');
  assert.equal(p.response_type, 'code');
  assert.equal(p.scope, 'https://www.googleapis.com/auth/adwords');
  assert.equal(p.access_type, 'offline');
  assert.equal(p.prompt, 'consent');
  assert.equal(p.code_challenge_method, 'S256');
  assert.match(p.code_challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.match(p.state, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!j.authorizationUrl.includes(ADS_SECRET));
  assert.equal(b.calls.length, 0, 'démarrer n’appelle pas Google');
  const p2 = params((await b.start()).authorizationUrl);
  assert.notEqual(p2.state, p.state);
  assert.notEqual(p2.code_challenge, p.code_challenge);
});

test('non configuré, ou même client que Gmail : 503 sans aucun appel réseau, état « non configuré »', async () => {
  for (const [cfg, err] of [[{ googleAdsClientId: '', googleAdsClientSecret: '' }, 'ads_not_configured'], [{ googleAdsClientSecret: '' }, 'ads_not_configured'], [{ googleAdsClientId: 'client-id' }, 'ads_client_same_as_gmail']]) {
    const b = boot({ cfg });
    const r = await b.call('POST', '/api/admin/marketing/google/connect/start', { ...b.admin, body: {} });
    assert.equal(r.status, 503);
    assert.equal(r.body.error, err);
    const st = (await b.call('GET', '/api/admin/marketing/google/status', b.admin)).body;
    assert.equal(st.configured, false);
    assert.equal(st.connected, false);
    assert.equal(b.calls.length, 0);
  }
});

test('callback : state absent, falsifié, trop long, expiré ou réutilisé → 400 ; aucun échange de code, aucune écriture', async () => {
  const b = boot();
  assert.equal((await b.call('GET', CB, { query: { code: 'abc' } })).status, 400, 'state absent');
  assert.equal((await b.call('GET', CB, { query: { code: 'abc', state: 'forged' } })).status, 400, 'state inventé');
  assert.equal((await b.call('GET', CB, { query: { code: 'abc', state: ['a', 'b'] } })).status, 400, 'state non textuel');
  assert.equal((await b.call('GET', CB, { query: { code: 'abc', state: 'x'.repeat(300) } })).status, 400, 'state trop long');
  const old = params((await b.start()).authorizationUrl).state;
  b.clock.t += 10 * 60 * 1000 + 1;
  assert.equal((await b.call('GET', CB, { query: { code: 'abc', state: old } })).status, 400, 'state expiré');
  const denied = params((await b.start()).authorizationUrl).state;
  assert.equal((await b.call('GET', CB, { query: { state: denied, error: 'access_denied' } })).location, '/?ads=error');
  assert.equal((await b.call('GET', CB, { query: { code: 'abc', state: denied } })).status, 400, 'state réutilisé après un refus');
  const ok = params((await b.start()).authorizationUrl).state;
  assert.equal((await b.call('GET', CB, { query: { code: 'good', state: ok } })).location, '/?ads=connected');
  const again = await b.call('GET', CB, { query: { code: 'good', state: ok } });
  assert.equal(again.status, 400, 'state réutilisé après un succès');
  assert.equal(again.body.error, 'invalid_or_expired_oauth_state');
  assert.equal(b.calls.filter((c) => c.url.endsWith('/token')).length, 1, 'un seul échange de code');
});

test('callback : le state seul autorise (pas de cookie) ; code manquant → 400 ; refus de l’utilisateur → ?ads=error sans rien enregistrer', async () => {
  const b = boot();
  const s1 = params((await b.start()).authorizationUrl).state;
  const r = await b.call('GET', CB, { query: { error: 'access_denied', state: s1 } });   // aucun cookie : le retour de Google est inter-sites
  assert.equal(r.location, '/?ads=error');
  assert.equal(b.row(GOOGLE_ADS_KV_KEY), undefined);
  assert.equal(b.calls.length, 0);
  const s2 = params((await b.start()).authorizationUrl).state;
  const m = await b.call('GET', CB, { query: { state: s2 } });
  assert.equal(m.status, 400);
  assert.equal(m.body.error, 'missing_oauth_code');
});

test('succès : code + code_verifier PKCE (⇔ challenge S256) + secret du client Ads ; jeton chiffré, clé propre ; Gmail intact', async () => {
  const b = boot();
  const p = params((await b.start()).authorizationUrl);
  const r = await b.call('GET', CB, { query: { code: 'the-code', scope: 'ignored', state: p.state } });
  assert.equal(r.location, '/?ads=connected');
  assert.equal(r.headers['cache-control'], 'no-store');
  const ex = b.calls.find((c) => c.url === 'https://oauth2.googleapis.com/token');
  assert.ok(ex);
  assert.equal(ex.method, 'POST');
  assert.equal(ex.body.grant_type, 'authorization_code');
  assert.equal(ex.body.code, 'the-code');
  assert.equal(ex.body.client_id, 'ads-client-id.apps.test');
  assert.equal(ex.body.client_secret, ADS_SECRET);
  assert.equal(ex.body.redirect_uri, ORIGIN + CB);
  assert.equal(crypto.createHash('sha256').update(ex.body.code_verifier).digest('base64url'), p.code_challenge);
  const stored = b.row(GOOGLE_ADS_KV_KEY);
  assert.ok(stored);
  assert.ok(!stored.value.includes(RT) && !Buffer.from(stored.value, 'base64').toString('latin1').includes(RT), 'jamais en clair');
  const own = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(b.s.cfg.sessionSecret), Buffer.alloc(0), Buffer.from('devis-vectis:google-ads-token-store'), 32));
  const t = sec.decryptJson(own, stored.value);
  assert.deepEqual(Object.keys(t).sort(), ['connectedAt', 'connectedBy', 'refreshToken', 'scope']);
  assert.equal(t.refreshToken, RT);
  assert.equal(t.scope, GOOGLE_ADS_SCOPE);
  assert.equal(t.connectedBy, ADMIN);
  assert.throws(() => sec.decryptJson(b.s.keys.tokenKey, stored.value), 'la clé de Gmail ne lit pas ce jeton');
  assert.throws(() => sec.decryptJson(b.s.keys.csrfKey, stored.value));
  assert.equal(b.row('google_gmail_tokens').value, GMAIL_SENTINEL, 'enregistrement Gmail inchangé');
  assert.equal(b.s.db.prepare("SELECT COUNT(*) AS n FROM kv WHERE key NOT IN ('google_gmail_tokens', ?)").get(GOOGLE_ADS_KV_KEY).n, 0, 'aucune autre écriture dans kv');
  const raw = JSON.stringify((await b.call('GET', '/api/admin/marketing/google/status', b.admin)).body);
  const st = JSON.parse(raw);
  assert.equal(st.connected, true);
  assert.equal(st.configured, true);
  assert.equal(st.scope, GOOGLE_ADS_SCOPE);
  assert.equal(st.redirectUri, ORIGIN + CB);
  for (const secret of [RT, ADS_SECRET, 'at-1', p.state, ex.body.code_verifier, 'the-code']) assert.ok(!raw.includes(secret), 'le statut ne contient aucun secret');
  for (const secret of [RT, ADS_SECRET, 'at-1', 'the-code', ex.body.code_verifier]) assert.ok(!b.events().includes(secret), 'le journal ne contient aucun secret');
  assert.match(b.events(), /ads_connect_started/);
  assert.match(b.events(), /ads_connected/);
});

test('reconnexion : remplace uniquement l’enregistrement Google Ads', async () => {
  const b = boot();
  await b.call('GET', CB, { query: { code: 'c1', state: params((await b.start()).authorizationUrl).state } });
  const first = b.row(GOOGLE_ADS_KV_KEY).value;
  b.clock.t += 1000;
  await b.call('GET', CB, { query: { code: 'c2', state: params((await b.start()).authorizationUrl).state } });
  assert.notEqual(b.row(GOOGLE_ADS_KV_KEY).value, first);
  assert.equal(b.s.db.prepare('SELECT COUNT(*) AS n FROM kv WHERE key = ?').get(GOOGLE_ADS_KV_KEY).n, 1);
  assert.equal(b.row('google_gmail_tokens').value, GMAIL_SENTINEL);
});

test('réponses de Google inacceptables → ?ads=error, rien d’enregistré, aucun secret journalisé', async () => {
  const cases = {
    'sans refresh_token': { ok: true, body: { access_token: 'a', scope: GOOGLE_ADS_SCOPE } },
    'refresh_token vide': { ok: true, body: { access_token: 'a', refresh_token: '', scope: GOOGLE_ADS_SCOPE } },
    'sans portée adwords': { ok: true, body: { access_token: 'a', refresh_token: RT, scope: 'openid email' } },
    'portée Gmail seule': { ok: true, body: { access_token: 'a', refresh_token: RT, scope: 'https://www.googleapis.com/auth/gmail.send' } },
    'sans jeton d’accès': { ok: true, body: { refresh_token: RT, scope: GOOGLE_ADS_SCOPE } },
    'échange refusé': { ok: false, body: { error: 'invalid_grant' } },
  };
  for (const [name, token] of Object.entries(cases)) {
    const b = boot({ google: { token } });
    const r = await b.call('GET', CB, { query: { code: 'c', state: params((await b.start()).authorizationUrl).state } });
    assert.equal(r.location, '/?ads=error', name);
    assert.equal(b.row(GOOGLE_ADS_KV_KEY), undefined, name);
    assert.equal(b.row('google_gmail_tokens').value, GMAIL_SENTINEL, name);
    assert.ok(!b.events().includes(RT), name);
    assert.match(b.events(), /ads_connect_failed/, name);
  }
  const net = boot({ google: { network: true } });
  const r = await net.call('GET', CB, { query: { code: 'c', state: params((await net.start()).authorizationUrl).state } });
  assert.equal(r.location, '/?ads=error', 'réseau indisponible');
  assert.equal(net.row(GOOGLE_ADS_KV_KEY), undefined);
});

test('déconnexion : révoque chez Google puis supprime UNIQUEMENT la clé Google Ads ; Gmail intact ; réseau en panne n’empêche pas la suppression', async () => {
  const b = boot();
  await b.call('GET', CB, { query: { code: 'c', state: params((await b.start()).authorizationUrl).state } });
  const r = await b.call('POST', '/api/admin/marketing/google/disconnect', { ...b.admin, body: {} });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, connected: false, revoked: true });
  assert.ok(b.calls.some((c) => c.url === 'https://oauth2.googleapis.com/revoke' && c.body.token === RT));
  assert.equal(b.row(GOOGLE_ADS_KV_KEY), undefined);
  assert.equal(b.row('google_gmail_tokens').value, GMAIL_SENTINEL);
  assert.equal((await b.call('GET', '/api/admin/marketing/google/status', b.admin)).body.connected, false);
  // sans connexion : sans effet
  const none = await b.call('POST', '/api/admin/marketing/google/disconnect', { ...b.admin, body: {} });
  assert.equal(none.status, 200);
  assert.equal(b.row('google_gmail_tokens').value, GMAIL_SENTINEL);
  // révocation impossible (réseau en panne) : la suppression locale a lieu quand même
  const n = boot();
  await n.call('GET', CB, { query: { code: 'c', state: params((await n.start()).authorizationUrl).state } });
  assert.ok(n.row(GOOGLE_ADS_KV_KEY));
  n.reply.network = true;   // le simulateur de Google lit cet objet à chaque appel
  const rr = await n.call('POST', '/api/admin/marketing/google/disconnect', { ...n.admin, body: {} });
  assert.equal(rr.status, 200);
  assert.equal(rr.body.revoked, false);
  assert.equal(n.row(GOOGLE_ADS_KV_KEY), undefined);
  assert.equal(n.row('google_gmail_tokens').value, GMAIL_SENTINEL);
});

test('limitation : au-delà de 6 démarrages par heure et par IP → 429 avec Retry-After', async () => {
  const b = boot();
  for (let i = 0; i < 6; i++) assert.equal((await b.call('POST', '/api/admin/marketing/google/connect/start', { ...b.admin, body: {} })).status, 200);
  const r = await b.call('POST', '/api/admin/marketing/google/connect/start', { ...b.admin, body: {} });
  assert.equal(r.status, 429);
  assert.ok(r.headers['retry-after']);
  assert.equal(b.row(GOOGLE_ADS_KV_KEY), undefined);
});

test('limitation du callback : 20 retours par heure et par IP ; le 21e → 429 sans échange de code (le state est tout de même consommé)', async () => {
  const b = boot();
  const key = 'adsoauthcb:ip:' + b.auth.ipHash('203.0.113.9');
  for (let i = 0; i < 20; i++) assert.equal(b.auth.hit(key, { limit: 20, windowMs: 3600000 }).allowed, true);
  const st = params((await b.start()).authorizationUrl).state;
  const r = await b.call('GET', CB, { query: { code: 'c', state: st } });
  assert.equal(r.status, 429);
  assert.equal(b.calls.length, 0);
  assert.equal(b.row(GOOGLE_ADS_KV_KEY), undefined);
  assert.equal((await b.call('GET', CB, { query: { code: 'c', state: st } })).status, 400, 'state consommé');
});

test('plafond : au-delà de 50 autorisations en attente → 429 « oauth_busy » ; les expirées libèrent la place', async () => {
  const s = setup({ config: testConfig({ googleAdsClientId: 'ads-client-id.apps.test', googleAdsClientSecret: ADS_SECRET }) });
  const routes = {};
  const clock = { t: 1e12 };
  const permissive = { hit: () => ({ allowed: true, retryAfterSec: 0 }), event() {}, ipHash: () => 'h' };   // limite par IP neutralisée pour isoler le plafond
  registerGoogleAdsOAuthRoutes({ get() {}, post: (u, o, fn) => { routes[u] = fn; } }, { config: s.cfg, db: s.db, requireAdmin, auth: permissive, now: () => clock.t, fetch: async () => ({}) });
  const run = async () => {
    let status = 200, body;
    const rep = { header() { return rep; }, code(c) { status = c; return rep; }, send(x) { body = x; return rep; } };
    const r = await routes['/api/admin/marketing/google/connect/start']({ method: 'POST', ip: '1.1.1.1', headers: {}, admin: { email: ADMIN }, log: {} }, rep);
    return { status: r === rep ? status : 200, body: r === rep ? body : r };
  };
  for (let i = 0; i < 50; i++) assert.equal((await run()).status, 200);
  const full = await run();
  assert.equal(full.status, 429);
  assert.equal(full.body.error, 'oauth_busy');
  clock.t += 10 * 60 * 1000 + 1;
  assert.equal((await run()).status, 200, 'les states expirés libèrent la place');
});

test('délai : 10 s par défaut ; chaque appel à Google transporte un signal d’annulation', async () => {
  assert.equal(GOOGLE_ADS_TIMEOUT_MS, 10000);
  const b = boot();
  await b.call('GET', CB, { query: { code: 'c', state: params((await b.start()).authorizationUrl).state } });
  await b.call('POST', '/api/admin/marketing/google/disconnect', { ...b.admin, body: {} });
  const outgoing = b.calls.filter((c) => c.url.startsWith('https://oauth2.googleapis.com/'));
  assert.equal(outgoing.length, 2, 'échange + révocation');
  for (const c of outgoing) assert.ok(c.signal && typeof c.signal.aborted === 'boolean', c.url + ' a un signal');
});

test('délai dépassé pendant l’échange du code → ?ads=error, rien d’enregistré, connexion précédente intacte, aucun secret dans le journal', async () => {
  const b = boot({ timeoutMs: 40 });
  await b.call('GET', CB, { query: { code: 'c0', state: params((await b.start()).authorizationUrl).state } });   // connexion existante
  const before = b.row(GOOGLE_ADS_KV_KEY).value;
  b.reply.hang = true;
  const st = params((await b.start()).authorizationUrl).state;
  const t0 = Date.now();
  const r = await b.call('GET', CB, { query: { code: 'SECRET-AUTH-CODE', state: st } });
  assert.ok(Date.now() - t0 < 2000, 'la requête est libérée après le délai');
  assert.equal(r.location, '/?ads=error');
  assert.equal(b.row(GOOGLE_ADS_KV_KEY).value, before, 'connexion précédente intacte');
  assert.equal(b.row('google_gmail_tokens').value, GMAIL_SENTINEL);
  assert.ok(b.calls.filter((c) => c.hung).every((c) => c.signal.aborted), 'l’appel est réellement annulé');
  const ev = b.events();
  assert.match(ev, /google_timeout/);
  for (const secret of ['SECRET-AUTH-CODE', ADS_SECRET, RT, 'code_verifier']) assert.ok(!ev.includes(secret), 'journal sans secret : ' + secret);
  assert.equal((await b.call('GET', CB, { query: { code: 'c', state: st } })).status, 400, 'state consommé');
});

test('délai dépassé pendant la révocation → la suppression locale a lieu, revoked:false, réponse rapide, Gmail intact', async () => {
  const b = boot({ timeoutMs: 40 });
  await b.call('GET', CB, { query: { code: 'c', state: params((await b.start()).authorizationUrl).state } });
  b.reply.hang = true;
  const t0 = Date.now();
  const r = await b.call('POST', '/api/admin/marketing/google/disconnect', { ...b.admin, body: {} });
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, connected: false, revoked: false });
  assert.equal(b.row(GOOGLE_ADS_KV_KEY), undefined);
  assert.equal(b.row('google_gmail_tokens').value, GMAIL_SENTINEL);
  assert.match(b.events(), /not_revoked/);
  assert.ok(!b.events().includes(RT));
});

test('délai : un appel rapide n’est pas annulé (le minuteur est nettoyé)', async () => {
  const b = boot({ timeoutMs: 40 });
  await b.call('GET', CB, { query: { code: 'c', state: params((await b.start()).authorizationUrl).state } });
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(b.row(GOOGLE_ADS_KV_KEY), 'connecté');
  assert.ok(b.calls.every((c) => !c.signal || !c.signal.aborted), 'aucun signal annulé après coup');
});

test('accessToken (étape B) : renouvelé depuis le jeton chiffré, gardé en mémoire seulement, jamais écrit ni renvoyé par une route', async () => {
  const b = boot();
  await assert.rejects(b.api.accessToken(), { code: 'not_connected' });
  assert.equal(b.api.isConnected(), false);
  await b.call('GET', CB, { query: { code: 'c', state: params((await b.start()).authorizationUrl).state } });
  assert.equal(b.api.isConnected(), true);
  b.reply.token = { ok: true, body: { access_token: 'AT-REFRESHED', expires_in: 3600 } };
  const n0 = b.calls.length;
  assert.equal(await b.api.accessToken(), 'AT-REFRESHED');
  const ex = b.calls[n0];
  assert.equal(ex.body.grant_type, 'refresh_token');
  assert.equal(ex.body.refresh_token, RT);
  assert.equal(ex.body.client_secret, ADS_SECRET);
  assert.ok(ex.signal, 'avec délai');
  assert.equal(await b.api.accessToken(), 'AT-REFRESHED');
  assert.equal(b.calls.length, n0 + 1, 'jeton d’accès en cache (mémoire)');
  assert.ok(!b.row(GOOGLE_ADS_KV_KEY).value.includes('AT-REFRESHED'), 'jamais stocké');
  assert.ok(!JSON.stringify((await b.call('GET', '/api/admin/marketing/google/status', b.admin)).body).includes('AT-REFRESHED'));
  b.clock.t += 3600 * 1000;   // expiré → renouvelé
  assert.equal(await b.api.accessToken(), 'AT-REFRESHED');
  assert.equal(b.calls.length, n0 + 2);
  await b.call('POST', '/api/admin/marketing/google/disconnect', { ...b.admin, body: {} });
  await assert.rejects(b.api.accessToken(), { code: 'not_connected' }, 'après déconnexion, plus de jeton');
});

test('accessToken : invalid_grant → auth_expired (reconnexion nécessaire) ; autre refus → auth_failed ; jeton conservé', async () => {
  for (const [body, code] of [[{ error: 'invalid_grant' }, 'auth_expired'], [{ error: 'server_error' }, 'auth_failed']]) {
    const b = boot();
    await b.call('GET', CB, { query: { code: 'c', state: params((await b.start()).authorizationUrl).state } });
    b.reply.token = { ok: false, body };
    await assert.rejects(b.api.accessToken(), { code });
    assert.ok(b.row(GOOGLE_ADS_KV_KEY), 'le jeton d’actualisation n’est pas supprimé automatiquement');
    assert.ok(!b.events().includes(RT));
  }
  const un = boot({ cfg: { googleAdsClientId: '', googleAdsClientSecret: '' } });
  await assert.rejects(un.api.accessToken(), { code: 'not_configured' });
});
