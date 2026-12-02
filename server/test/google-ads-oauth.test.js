'use strict';

// GOOGLE ADS — OAuth (Étape A) : autorisation, callback, state invalide / réutilisé / expiré, PKCE, stockage chiffré indépendant, accès administrateur.
// Le vrai Fastify (buildApp) tourne ; Google est simulé en remplaçant globalThis.fetch : aucune requête réseau réelle.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setup, testConfig, ADMIN } = require('./helpers');
const sec = require('../src/security');

let fastifyAvailable = true;
try { require.resolve('fastify'); require.resolve('@fastify/cookie'); } catch (_) { fastifyAvailable = false; }
const opts = { skip: fastifyAvailable ? false : 'fastify not installed in this environment' };
const ORIGIN = 'https://devis.test';
const CB = '/api/marketing/google/oauth/callback';
const RT = 'refresh-token-SECRET-1/abcdef';
const ADS_SECRET = 'ads-client-secret-VALUE';
const GMAIL_SENTINEL = 'gmail-sentinel-ciphertext';

/** Boots the real app. `google` records every fetch call and answers the token/revoke endpoints. */
async function boot({ cfg = {}, google = {} } = {}) {
  const real = globalThis.fetch;
  const calls = [];
  const reply = { token: { ok: true, body: { access_token: 'at-1', refresh_token: RT, scope: 'https://www.googleapis.com/auth/adwords', expires_in: 3600 } }, revoke: { ok: true, body: {} }, ...google };
  globalThis.fetch = async (url, init) => {
    if (reply.network) throw new Error('network');
    const body = init && init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
    calls.push({ url: String(url), body, method: init && init.method });
    const r = String(url).includes('/revoke') ? reply.revoke : reply.token;
    return { ok: r.ok, status: r.ok ? 200 : 400, json: async () => r.body };
  };
  const clock = { t: Date.now() };
  const s = setup({ config: testConfig({ googleAdsClientId: 'ads-client-id.apps.test', googleAdsClientSecret: ADS_SECRET, ...cfg }) });
  s.db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)').run('google_gmail_tokens', GMAIL_SENTINEL, 1);
  const { buildApp } = require('../src/app');
  const { app, auth } = await buildApp({ config: s.cfg, db: s.db, mailer: s.mailer, keys: s.keys, now: () => clock.t, logger: false });
  await app.ready();
  const call = (method, url, payload, headers = {}) => app.inject({ method, url, payload, headers: { origin: ORIGIN, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}), ...headers } });
  const login = async () => {
    await call('POST', '/api/admin/auth/request', { email: ADMIN });
    await auth.idle();
    const code = s.mailer.sent[s.mailer.sent.length - 1].code;
    const res = await call('POST', '/api/admin/auth/verify', { email: ADMIN, code });
    const ck = res.cookies.find((x) => /vectis_admin/.test(x.name));
    return { cookie: `${ck.name}=${ck.value}`, csrf: res.json().csrfToken };
  };
  const close = async () => { globalThis.fetch = real; await app.close(); };
  return { s, app, call, login, calls, clock, reply, close };
}
const startUrl = async (b, a) => (await b.call('POST', '/api/admin/marketing/google/connect/start', {}, { cookie: a.cookie, 'x-csrf-token': a.csrf })).json();
const paramsOf = (u) => Object.fromEntries(new URL(u).searchParams);
const row = (b, k) => b.s.db.prepare('SELECT value FROM kv WHERE key = ?').get(k);

test('accès administrateur : sans session, sans CSRF ou avec une mauvaise origine, rien n’est possible', opts, async () => {
  const b = await boot();
  try {
    for (const [m, u] of [['GET', '/api/admin/marketing/google/status'], ['POST', '/api/admin/marketing/google/connect/start'], ['POST', '/api/admin/marketing/google/disconnect']]) {
      assert.equal((await b.call(m, u, m === 'POST' ? {} : undefined)).statusCode, 401, u + ' sans session');
      assert.equal((await b.call(m, u, m === 'POST' ? {} : undefined, { cookie: 'vectis_admin=forged' })).statusCode, 401, u + ' cookie falsifié');
    }
    const a = await b.login();
    assert.equal((await b.call('POST', '/api/admin/marketing/google/connect/start', {}, { cookie: a.cookie })).statusCode, 403, 'sans CSRF');
    assert.equal((await b.call('POST', '/api/admin/marketing/google/connect/start', {}, { cookie: a.cookie, 'x-csrf-token': 'wrong' })).statusCode, 403, 'mauvais CSRF');
    assert.equal((await b.call('POST', '/api/admin/marketing/google/connect/start', {}, { cookie: a.cookie, 'x-csrf-token': a.csrf, origin: 'https://evil.test' })).statusCode, 403, 'mauvaise origine');
    assert.equal((await b.call('POST', '/api/admin/marketing/google/disconnect', {}, { cookie: a.cookie })).statusCode, 403, 'déconnexion sans CSRF');
    assert.equal(b.calls.length, 0, 'aucun appel vers Google');
    const st = await b.call('GET', '/api/admin/marketing/google/status', undefined, { cookie: a.cookie });
    assert.equal(st.statusCode, 200);
    assert.equal(st.headers['cache-control'], 'no-store');
  } finally { await b.close(); }
});

test('démarrage : URL d’autorisation avec client Google Ads, URI exacte, portée adwords seule, hors ligne, PKCE S256, state', opts, async () => {
  const b = await boot();
  try {
    const a = await b.login();
    const j = await startUrl(b, a);
    assert.equal(j.ok, true);
    const u = new URL(j.authorizationUrl);
    assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    const p = paramsOf(j.authorizationUrl);
    assert.equal(p.client_id, 'ads-client-id.apps.test');
    assert.equal(p.redirect_uri, ORIGIN + CB);
    assert.equal(p.response_type, 'code');
    assert.equal(p.scope, 'https://www.googleapis.com/auth/adwords', 'une seule portée, aucune portée Gmail');
    assert.equal(p.access_type, 'offline');
    assert.equal(p.prompt, 'consent');
    assert.equal(p.code_challenge_method, 'S256');
    assert.match(p.code_challenge, /^[A-Za-z0-9_-]{43}$/);
    assert.match(p.state, /^[A-Za-z0-9_-]{43}$/, '256 bits');
    assert.ok(!j.authorizationUrl.includes(ADS_SECRET) && !j.authorizationUrl.includes('client-secret'), 'aucun secret dans l’URL');
    assert.equal(b.calls.length, 0, 'démarrer n’appelle pas Google');
    const second = paramsOf((await startUrl(b, a)).authorizationUrl);
    assert.notEqual(second.state, p.state);
    assert.notEqual(second.code_challenge, p.code_challenge);
  } finally { await b.close(); }
});

test('non configuré, ou même client que Gmail : refus sans aucun appel réseau', opts, async () => {
  for (const [cfg, err] of [[{ googleAdsClientId: '', googleAdsClientSecret: '' }, 'ads_not_configured'], [{ googleAdsClientId: 'client-id' }, 'ads_client_same_as_gmail']]) {
    const b = await boot({ cfg });
    try {
      const a = await b.login();
      const r = await b.call('POST', '/api/admin/marketing/google/connect/start', {}, { cookie: a.cookie, 'x-csrf-token': a.csrf });
      assert.equal(r.statusCode, 503);
      assert.equal(r.json().error, err);
      const st = (await b.call('GET', '/api/admin/marketing/google/status', undefined, { cookie: a.cookie })).json();
      assert.equal(st.configured, false);
      assert.equal(st.connected, false);
      assert.equal(b.calls.length, 0);
    } finally { await b.close(); }
  }
});

test('callback : state absent, falsifié, expiré ou réutilisé → 400, sans échange de code ni écriture', opts, async () => {
  const b = await boot();
  try {
    const a = await b.login();
    assert.equal((await b.call('GET', CB + '?code=abc')).statusCode, 400, 'state absent');
    assert.equal((await b.call('GET', CB + '?code=abc&state=forged')).statusCode, 400, 'state inventé');
    assert.equal((await b.call('GET', CB + '?code=abc&state=' + 'x'.repeat(300))).statusCode, 400, 'state trop long');
    // expiré
    const old = paramsOf((await startUrl(b, a)).authorizationUrl).state;
    b.clock.t += 11 * 60 * 1000;
    assert.equal((await b.call('GET', CB + '?code=abc&state=' + old)).statusCode, 400, 'state expiré');
    // réutilisé : le premier usage consomme le state, même en cas d’échec
    const fresh = paramsOf((await startUrl(b, a)).authorizationUrl).state;
    assert.equal((await b.call('GET', CB + '?state=' + fresh + '&error=access_denied')).statusCode, 302);
    assert.equal((await b.call('GET', CB + '?code=abc&state=' + fresh)).statusCode, 400, 'state réutilisé après un refus');
    const ok = paramsOf((await startUrl(b, a)).authorizationUrl).state;
    assert.equal((await b.call('GET', CB + '?code=good&state=' + ok)).headers.location, '/?ads=connected');
    assert.equal((await b.call('GET', CB + '?code=good&state=' + ok)).statusCode, 400, 'state réutilisé après un succès');
    assert.equal(b.calls.filter((c) => c.url.endsWith('/token')).length, 1, 'un seul échange de code');
  } finally { await b.close(); }
});

test('callback sans session ni cookie : le state seul autorise ; le refus de l’utilisateur redirige vers ?ads=error sans rien enregistrer', opts, async () => {
  const b = await boot();
  try {
    const a = await b.login();
    const state = paramsOf((await startUrl(b, a)).authorizationUrl).state;
    const r = await b.call('GET', CB + '?error=access_denied&state=' + state);   // pas de cookie : le retour de Google est inter-sites
    assert.equal(r.statusCode, 302);
    assert.equal(r.headers.location, '/?ads=error');
    assert.equal(row(b, 'google_ads_tokens'), undefined);
    assert.equal(b.calls.length, 0);
    const state2 = paramsOf((await startUrl(b, a)).authorizationUrl).state;
    assert.equal((await b.call('GET', CB + '?state=' + state2)).statusCode, 400, 'code manquant');
  } finally { await b.close(); }
});

test('succès : code + code_verifier PKCE + secret du client Google Ads ; jeton chiffré avec une clé propre ; Gmail intact', opts, async () => {
  const b = await boot();
  try {
    const a = await b.login();
    const p = paramsOf((await startUrl(b, a)).authorizationUrl);
    const r = await b.call('GET', CB + '?code=the-code&scope=x&state=' + p.state);
    assert.equal(r.statusCode, 302);
    assert.equal(r.headers.location, '/?ads=connected');
    const ex = b.calls.find((c) => c.url === 'https://oauth2.googleapis.com/token');
    assert.ok(ex, 'échange du code');
    assert.equal(ex.method, 'POST');
    assert.equal(ex.body.grant_type, 'authorization_code');
    assert.equal(ex.body.code, 'the-code');
    assert.equal(ex.body.client_id, 'ads-client-id.apps.test');
    assert.equal(ex.body.client_secret, ADS_SECRET);
    assert.equal(ex.body.redirect_uri, ORIGIN + CB);
    assert.equal(crypto.createHash('sha256').update(ex.body.code_verifier).digest('base64url'), p.code_challenge, 'le verifier correspond au challenge S256');
    // stockage
    const stored = row(b, 'google_ads_tokens');
    assert.ok(stored, 'enregistrement Google Ads');
    assert.ok(!stored.value.includes(RT) && !Buffer.from(stored.value, 'base64').toString('latin1').includes(RT), 'jamais en clair');
    const own = crypto.hkdfSync('sha256', Buffer.from(b.s.cfg.sessionSecret), Buffer.alloc(0), Buffer.from('devis-vectis:google-ads-token-store'), 32);
    const t = sec.decryptJson(Buffer.from(own), stored.value);
    assert.equal(t.refreshToken, RT);
    assert.equal(t.scope, 'https://www.googleapis.com/auth/adwords');
    assert.ok(!('accessToken' in t) && !('access_token' in t), 'aucun jeton d’accès conservé');
    assert.throws(() => sec.decryptJson(b.s.keys.tokenKey, stored.value), 'la clé de Gmail ne lit pas ce jeton');
    assert.equal(row(b, 'google_gmail_tokens').value, GMAIL_SENTINEL, 'enregistrement Gmail inchangé');
    // statut : indicateurs seulement
    const raw = (await b.call('GET', '/api/admin/marketing/google/status', undefined, { cookie: a.cookie })).body;
    const st = JSON.parse(raw);
    assert.equal(st.connected, true);
    assert.equal(st.configured, true);
    assert.equal(typeof st.connectedAt, 'number');
    for (const secret of [RT, ADS_SECRET, 'at-1', p.state, ex.body.code_verifier]) assert.ok(!raw.includes(secret), 'le statut ne contient aucun secret');
    // journal d’audit : aucun secret
    const ev = JSON.stringify(b.s.db.prepare('SELECT * FROM auth_events').all());
    for (const secret of [RT, ADS_SECRET, 'at-1', 'the-code']) assert.ok(!ev.includes(secret), 'le journal ne contient aucun secret');
    assert.match(ev, /ads_connected/);
  } finally { await b.close(); }
});

test('réponses de Google inacceptables : pas de refresh_token, portée adwords absente ou échange refusé → ?ads=error et rien d’enregistré', opts, async () => {
  const cases = {
    'sans refresh_token': { ok: true, body: { access_token: 'a', scope: 'https://www.googleapis.com/auth/adwords' } },
    'sans portée adwords': { ok: true, body: { access_token: 'a', refresh_token: RT, scope: 'openid email' } },
    'portée Gmail seule': { ok: true, body: { access_token: 'a', refresh_token: RT, scope: 'https://www.googleapis.com/auth/gmail.send' } },
    'échange refusé': { ok: false, body: { error: 'invalid_grant' } },
  };
  for (const [name, token] of Object.entries(cases)) {
    const b = await boot({ google: { token } });
    try {
      const a = await b.login();
      const state = paramsOf((await startUrl(b, a)).authorizationUrl).state;
      const r = await b.call('GET', CB + '?code=c&state=' + state);
      assert.equal(r.headers.location, '/?ads=error', name);
      assert.equal(row(b, 'google_ads_tokens'), undefined, name + ' : rien enregistré');
      assert.equal(row(b, 'google_gmail_tokens').value, GMAIL_SENTINEL, name);
      assert.ok(!JSON.stringify(b.s.db.prepare('SELECT * FROM auth_events').all()).includes(RT), name + ' : aucun secret journalisé');
    } finally { await b.close(); }
  }
});

test('déconnexion : révoque chez Google, supprime uniquement la clé Google Ads, Gmail intact', opts, async () => {
  const b = await boot();
  try {
    const a = await b.login();
    const state = paramsOf((await startUrl(b, a)).authorizationUrl).state;
    await b.call('GET', CB + '?code=c&state=' + state);
    assert.ok(row(b, 'google_ads_tokens'));
    const r = await b.call('POST', '/api/admin/marketing/google/disconnect', {}, { cookie: a.cookie, 'x-csrf-token': a.csrf });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().connected, false);
    assert.ok(b.calls.some((c) => c.url === 'https://oauth2.googleapis.com/revoke' && c.body.token === RT), 'jeton révoqué chez Google');
    assert.equal(row(b, 'google_ads_tokens'), undefined);
    assert.equal(row(b, 'google_gmail_tokens').value, GMAIL_SENTINEL);
    assert.equal((await b.call('GET', '/api/admin/marketing/google/status', undefined, { cookie: a.cookie })).json().connected, false);
    // la révocation en échec n’empêche pas la suppression locale
    await b.call('GET', CB + '?code=c&state=' + paramsOf((await startUrl(b, a)).authorizationUrl).state);
    b.reply.network = true;   // le faux Google lit ce drapeau à chaque appel (le module a capturé fetch à l’enregistrement)
    const r2 = await b.call('POST', '/api/admin/marketing/google/disconnect', {}, { cookie: a.cookie, 'x-csrf-token': a.csrf });
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.json().revoked, false);
    assert.equal(row(b, 'google_ads_tokens'), undefined);
  } finally { await b.close(); }
});

test('limitation : au-delà de 6 démarrages par heure et par IP → 429', opts, async () => {
  const b = await boot();
  try {
    const a = await b.login();
    for (let i = 0; i < 6; i++) assert.equal((await b.call('POST', '/api/admin/marketing/google/connect/start', {}, { cookie: a.cookie, 'x-csrf-token': a.csrf })).statusCode, 200);
    const r = await b.call('POST', '/api/admin/marketing/google/connect/start', {}, { cookie: a.cookie, 'x-csrf-token': a.csrf });
    assert.equal(r.statusCode, 429);
    assert.ok(r.headers['retry-after']);
  } finally { await b.close(); }
});

test('isolation : le module n’utilise ni le mailer, ni la clé ni l’enregistrement de Gmail ; aucune migration', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'google-ads-oauth.js'), 'utf8');
  assert.ok(!/google_gmail_tokens|require\('\.\/mailer'\)|tokenKey|mail-token-store|GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|googleClientSecret/.test(src.replace(/\/\*[\s\S]*?\*\//, '')), 'aucune référence aux éléments de Gmail (hors comparaison d’identifiant client)');
  assert.ok(!/CREATE TABLE|ALTER TABLE|MIGRATIONS/.test(src));
  const cfg = require('../src/config').loadConfig({ ADMIN_EMAILS: ADMIN, SESSION_SECRET: 'x'.repeat(40), GOOGLE_ADS_CLIENT_ID: 'i', GOOGLE_ADS_CLIENT_SECRET: 's', GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 'gs' });
  assert.equal(cfg.googleAdsClientId, 'i');
  assert.equal(cfg.googleClientId, 'g');
  assert.equal(require('../src/config').loadConfig({ ADMIN_EMAILS: ADMIN, SESSION_SECRET: 'x'.repeat(40) }).googleAdsClientId, '', 'vide par défaut : fonction dormante');
});

test('panneau : aucun secret ni jeton dans admin-stats.js, l’URL de Google est contrôlée, un seul appel de rendu par section', () => {
  const t = fs.readFileSync(path.join(__dirname, '..', '..', 'admin-stats.js'), 'utf8');
  assert.ok(!/client_secret|refresh_token|access_token/.test(t));
  assert.match(t, /indexOf\('https:\/\/accounts\.google\.com\/'\) === 0/);
  assert.equal((t.match(/renderAdsConnection\(card, S\.gads, S\.gadsErr\);/g) || []).length, 1);
  assert.equal((t.match(/connect\/start/g) || []).length, 1);
  const idx = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  assert.equal((idx.match(/\/admin-stats\.js\?v=20261204/g) || []).length, 1);
});
