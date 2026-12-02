'use strict';

// META PIXEL : chargé après consentement (avec la mention Meta), PageView / ViewContent / Lead sans doublon, Lead seulement après confirmation du serveur,
// section admin « Meta Ads » en lecture seule, Google Ads intact.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { setup, testConfig } = require('./helpers');
const { dayOf } = require('../src/stats');
const { registerMetaAdminRoutes } = require('../src/meta-admin');

const ROOT = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ID = 'a'.repeat(32);
const ID2 = 'b'.repeat(32);
const PIXEL = '1083072081415048';
const SRC = 'https://connect.facebook.net/en_US/fbevents.js';

/** Runs browser scripts in a sandbox (no network). `ads`: 'granted'|'denied'|null ; `scope`: portée écrite avec l'accord (défaut : celle du bandeau actuel). */
function browser({ ads = null, scope = ['google', 'meta'], dnt = false, hash = '', fetchImpl, editing = false } = {}) {
  const store = new Map();
  const session = new Map();
  if (ads) store.set('vectis_ads_consent', JSON.stringify(scope ? { v: 1, c: ads, t: Date.now(), p: scope } : { v: 1, c: ads, t: Date.now() }));
  const appended = [];
  const listeners = {};
  const doc = {
    body: { appendChild() {}, classList: { contains: (c) => editing && c === 'v-editing' } },
    head: { appendChild() {} },
    getElementById: () => null,
    getElementsByTagName: () => [{ parentNode: { insertBefore(n) { appended.push(n); } } }],
    querySelector: (sel) => appended.find((n) => sel === 'script[src="' + n.src + '"]') || null,
    createElement: () => { const n = { _l: {}, addEventListener(e, f) { this._l[e] = f; } }; return n; },
  };
  const win = {
    navigator: { doNotTrack: dnt ? '1' : null },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
    sessionStorage: { getItem: (k) => (session.has(k) ? session.get(k) : null), setItem: (k, v) => session.set(k, v) },
    addEventListener: (n, f) => { (listeners[n] = listeners[n] || []).push(f); },
    location: { hash },
    fetch: fetchImpl,
    document: doc,
  };
  win.window = win;
  const ctx = vm.createContext({ window: win, document: doc, navigator: win.navigator, Date, JSON, Math, String, Promise, Object, Array, console });
  const run = (f) => vm.runInContext(read(f), ctx, { filename: f });
  const calls = () => (win.fbq && win.fbq.queue ? JSON.parse(JSON.stringify(Array.from(win.fbq.queue, (a) => Array.from(a)))) : []);
  const tracks = (n) => calls().filter((c) => c[0] === 'track' && c[1] === n);
  const go = (h) => { win.location.hash = h; (listeners.hashchange || []).forEach((f) => f()); };
  return { win, store, session, appended, run, calls, tracks, go, listeners };
}
const boot = (o) => { const b = browser(o); b.run('stats-consent.js'); b.run('vectis-meta.js'); return b; };
const settle = () => new Promise((r) => setTimeout(r, 10));

test('1. sans consentement, après refus, avec DNT/GPC ou avec un ancien accord (sans la mention Meta) : aucune requête vers Meta', async () => {
  for (const o of [{}, { ads: 'denied' }, { ads: 'granted', dnt: true }, { ads: 'granted', scope: null }, { ads: 'granted', scope: ['google'] }]) {
    const b = boot({ ...o, hash: '#devis' });
    assert.equal(b.win.fbq, undefined, 'fbq absent : ' + JSON.stringify(o));
    assert.equal(b.appended.length, 0, 'aucun script de Meta : ' + JSON.stringify(o));
    assert.equal(b.win.VectisMeta.lead(ID), false);
    assert.equal(b.win.VectisMeta.state().started, false);
    b.go('#devis');
    assert.equal(b.appended.length, 0);
  }
  // l'accord « audience » seul ne vaut pas pour la publicité
  const b = browser(); b.run('stats-consent.js'); b.win.VectisConsent.set('granted'); b.run('vectis-meta.js');
  assert.equal(b.win.fbq, undefined);
});

test('2. avec consentement (mention Meta) : le code officiel est chargé une seule fois, autoConfig coupé, init puis PageView', () => {
  const b = boot({ ads: 'granted' });
  assert.equal(b.appended.length, 1);
  assert.equal(b.appended[0].src, SRC);
  assert.equal(b.appended[0].async, true);
  const c = b.calls();
  assert.deepEqual(c.slice(0, 3), [['set', 'autoConfig', false, PIXEL], ['init', PIXEL], ['track', 'PageView']]);
  assert.equal(c.length, 3, 'rien d’autre : pas de correspondance avancée, pas de donnée personnelle');
  assert.equal(b.win.VectisMeta.state().consent, 'granted');
  assert.equal(b.win.VectisMeta.state().script, 'pending');
  b.appended[0]._l.load(); assert.equal(b.win.VectisMeta.state().script, 'loaded');
});

test('2b. consentement donné plus tard dans la même page : le Pixel se charge à ce moment, pas avant', () => {
  const b = boot({});
  assert.equal(b.appended.length, 0);
  b.win.VectisConsent.ads.set('granted');   // le bandeau écrit la portée Google + Meta
  assert.deepEqual(JSON.parse(b.store.get('vectis_ads_consent')).p, ['google', 'meta']);
  assert.equal(b.appended.length, 1);
  assert.equal(b.tracks('PageView').length, 1);
});

test('2c. un refus n’écrit aucune portée ; si une autre installation du Pixel existe déjà, rien n’est réinstallé', () => {
  const b = boot({}); b.win.VectisConsent.ads.set('denied');
  assert.equal(JSON.parse(b.store.get('vectis_ads_consent')).p, undefined);
  const c = browser({ ads: 'granted' });
  c.win.fbq = function () {}; c.win.fbq.queue = [];
  c.run('stats-consent.js'); c.run('vectis-meta.js');
  assert.equal(c.appended.length, 0, 'window.fbq existe : pas de seconde installation');
});

test('3. PageView n’est pas dupliqué (hashchange, changements de consentement, relectures)', () => {
  const b = boot({ ads: 'granted' });
  b.go('#devis'); b.go(''); b.go('#devis');
  b.win.VectisConsent.ads.set('granted'); b.win.VectisConsent.ads.set('granted');
  assert.equal(b.tracks('PageView').length, 1);
  assert.equal(b.calls().filter((c) => c[0] === 'init').length, 1);
  assert.equal(b.appended.length, 1);
});

test('4. ViewContent : au moment où la demande de devis s’ouvre (au chargement sur #devis ou à l’ancre), une seule fois, sans contenu du formulaire', () => {
  const a = boot({ ads: 'granted', hash: '' });
  assert.equal(a.tracks('ViewContent').length, 0, 'pas sur la page d’accueil');
  a.go('#autre'); assert.equal(a.tracks('ViewContent').length, 0);
  a.go('#devis'); a.go(''); a.go('#devis');
  assert.equal(a.tracks('ViewContent').length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(a.tracks('ViewContent')[0][2])), { content_name: 'Demande de devis', content_category: 'formulaire' });
  const b = boot({ ads: 'granted', hash: '#devis' });
  assert.equal(b.tracks('ViewContent').length, 1, 'chargement direct sur #devis');
  const n = boot({ hash: '#devis' }); n.go('#devis');
  assert.equal(n.win.fbq, undefined, 'sans consentement : rien');
});

test('5-7. Lead : seulement après 200 { ok:true, status:"sent" } ; ni erreur, ni autre route, ni renvoi ; promesse de fetch intacte ; eventID = id de la demande', async () => {
  const rep = (status, json) => Promise.resolve({ status, clone() { return { json: () => Promise.resolve(json) }; } });
  const table = {
    ['/api/quotes/' + ID + '/finalize']: () => rep(200, { ok: true, status: 'sent', id: ID }),
    ['/api/quotes/' + ID2 + '/finalize']: () => rep(503, { ok: false }),
    ['/api/quotes/' + 'c'.repeat(32) + '/finalize']: () => rep(200, { ok: false }),
    ['/api/quotes/' + 'd'.repeat(32) + '/finalize']: () => Promise.reject(new Error('réseau')),
    '/api/quotes': () => rep(200, { ok: true, id: ID, status: 'received' }),
    ['/api/quotes/' + ID + '/photos']: () => rep(200, { ok: true }),
  };
  const b = boot({ ads: 'granted', fetchImpl: (u) => table[u]() });
  const post = (u) => b.win.fetch(u, { method: 'POST' });
  await post('/api/quotes'); await post('/api/quotes/' + ID + '/photos'); await settle();
  assert.equal(b.tracks('Lead').length, 0, 'ni création, ni photos');
  await post('/api/quotes/' + ID2 + '/finalize');
  await post('/api/quotes/' + 'c'.repeat(32) + '/finalize');
  await post('/api/quotes/' + 'd'.repeat(32) + '/finalize').catch(() => {});
  await b.win.fetch('/api/quotes/' + ID + '/finalize', { method: 'GET' }); await settle();
  assert.equal(b.tracks('Lead').length, 0, 'échec (5xx, refus, réseau) ou autre méthode : aucune conversion');
  await post('/api/quotes/' + ID + '/finalize'); await settle();
  await post('/api/quotes/' + ID + '/finalize'); await settle();   // renvoi de la requête
  const lead = b.tracks('Lead');
  assert.equal(lead.length, 1, 'une seule conversion malgré le renvoi');
  assert.deepEqual(JSON.parse(JSON.stringify(lead[0].slice(2))), [{ content_name: 'Demande de devis' }, { eventID: ID }]);
  assert.equal(b.win.VectisMeta.lead(ID), false, 'appel direct répété : pas de doublon');
  assert.equal(b.win.VectisMeta.lead('pas-un-id'), false);
  // rechargement de la page (même sessionStorage) : toujours pas de doublon
  const b2 = boot({ ads: 'granted', fetchImpl: (u) => table[u]() });
  b2.session.set('vectis_meta_sent', b.session.get('vectis_meta_sent'));
  assert.equal(b2.win.VectisMeta.lead(ID), false);
  // aucune donnée personnelle ni valeur inventée dans aucun appel
  const dump = JSON.stringify(b.calls());
  assert.ok(!/@|email|phone|tel|nom|name"?:\s*"[A-Z]|value|currency|photo/i.test(dump.replace(/content_name":"Demande de devis"/g, '')), dump);
});

test('5b. sans consentement, la réponse de /finalize ne déclenche rien et fetch rend la promesse d’origine', async () => {
  const p0 = Promise.resolve({ status: 200, clone() { return { json: () => Promise.resolve({ ok: true, status: 'sent' }) }; } });
  const b = boot({ fetchImpl: () => p0 });
  const p = b.win.fetch('/api/quotes/' + ID + '/finalize', { method: 'POST' });
  assert.equal(p, p0);
  await p; await settle();
  assert.equal(b.win.fbq, undefined);
});

test('retrait du consentement : fbq("consent","revoke") et plus aucun événement ; administrateur en édition : jamais compté', async () => {
  const b = boot({ ads: 'granted' });
  b.win.VectisConsent.ads.set('denied');
  assert.deepEqual(b.calls().filter((c) => c[0] === 'consent'), [['consent', 'revoke']]);
  assert.equal(b.win.VectisMeta.lead(ID), false);
  b.go('#devis'); assert.equal(b.tracks('ViewContent').length, 0);
  const e = boot({ ads: 'granted', editing: true });
  assert.equal(e.tracks('PageView').length, 0, 'mode édition : aucun PageView');
  assert.equal(e.win.VectisMeta.lead(ID), false);
});

test('Google Ads continue de fonctionner à côté : vectis-ads.js inchangé, les deux étiquettes coexistent sans se gêner', async () => {
  let diff = '';
  try { diff = execFileSync('git', ['diff', '--name-only', 'origin/main', '--', 'vectis-ads.js', 'server/src/marketing-admin.js', 'server/src/mailer.js', 'server/src/auth.js', 'server/src/quotes.js', 'server/src/db.js'], { cwd: ROOT, encoding: 'utf8' }); } catch (e) { diff = ''; }
  assert.equal(diff.trim(), '', 'fichiers Google / Gmail / auth / devis / base non modifiés');
  // coexistence : les deux wrappers de fetch s'empilent, chacun traite /finalize une seule fois
  const rep = Promise.resolve({ status: 200, clone() { return { json: () => Promise.resolve({ ok: true, status: 'sent' }) }; } });
  const b = browser({ ads: 'granted', fetchImpl: () => rep });
  b.run('stats-consent.js'); b.run('vectis-ads.js'); b.run('vectis-meta.js');
  await b.win.fetch('/api/quotes/' + ID + '/finalize', { method: 'POST' }); await settle();
  const g = (b.win.dataLayer || []).map((a) => Array.from(a)).filter((e) => e[0] === 'event');
  assert.equal(g.length, 1, 'une conversion Google');
  assert.equal(b.tracks('Lead').length, 1, 'un Lead Meta');
});

test('index.html : une seule référence à vectis-meta.js, chargée après le consentement ; aucun code Meta en dur ; le formulaire n’est pas touché', () => {
  const h = read('index.html');
  assert.equal((h.match(/<script[^>]+src="\/vectis-meta\.js\?v=\d+"[^>]*defer/g) || []).length, 1);
  assert.ok(h.indexOf('/stats-consent.js') < h.indexOf('/vectis-meta.js'));
  assert.ok(!/fbq\(|fbevents|connect\.facebook|facebook\.com\/tr|1083072081415048/.test(h), 'rien n’est chargé ni appelé sans passer par vectis-meta.js (après consentement)');
  assert.ok(!/<noscript>[^<]*facebook/i.test(h), 'pas de <noscript> Meta : il chargerait une image de Meta sans consentement');
  for (const f of ['gestion-des-cookies.html', 'politique-de-confidentialite.html', 'mentions-legales.html', 'qui-sommes-nous.html']) {
    assert.ok(!/fbq\(|fbevents|facebook\.com\/tr/.test(read(f)), f);
  }
  const t = read('vectis-meta.js').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/document\.cookie|localStorage\.setItem|innerHTML|sendBeacon/.test(t), 'aucun cookie ni écriture locale (sessionStorage seulement, pour les doublons)');
  assert.equal((t.match(/1083072081415048/g) || []).length, 1);
});

test('consentement et mentions légales : Meta est nommé (finalité, destinataire, cookie _fbp) ; l’accord publicitaire porte la portée Google + Meta', () => {
  assert.match(read('stats-consent.js'), /p: \['google', 'meta'\]/);
  for (const f of ['stats-consent.js', 'gestion-des-cookies.html', 'politique-de-confidentialite.html', 'mentions-legales.html']) assert.match(read(f), /Meta/, f);
  assert.match(read('politique-de-confidentialite.html'), /Meta Platforms Ireland Limited/);
  assert.match(read('gestion-des-cookies.html'), /_fbp/);
});

test('la CSP du dépôt autorise le Pixel Meta sans ouvrir plus que nécessaire et sans retirer Google', () => {
  const csp = read('deploy/nginx-devis-vectis-headers.conf').match(/Content-Security-Policy "([^"]+)"/)[1];
  const dir = (n) => csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(n + ' ')) || '';
  assert.match(dir('script-src'), /https:\/\/connect\.facebook\.net/);
  assert.match(dir('img-src'), /https:\/\/www\.facebook\.com/);
  assert.match(dir('connect-src'), /https:\/\/www\.facebook\.com/);
  assert.match(dir('connect-src'), /https:\/\/connect\.facebook\.net/);
  assert.ok(!/facebook/.test(dir('frame-src')) && !/facebook/.test(dir('default-src')) && !/facebook/.test(dir('style-src')));
  for (const g of ['https://www.googletagmanager.com', 'https://www.googleadservices.com', 'https://googleads.g.doubleclick.net', 'https://td.doubleclick.net']) assert.ok(csp.includes(g), g);
  for (const k of ["default-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"]) assert.ok(csp.includes(k), k);
  assert.ok(!/\*/.test(csp.replace(/\*\//g, '')), 'aucun joker');
});

function fakeApp() {
  const routes = {};
  return { routes, get: (url, opt, fn) => { routes['GET ' + url] = { opt, fn }; } };
}
const reply = () => ({ headers: {}, header(k, v) { this.headers[k] = v; return this; }, code(c) { this.statusCode = c; return this; }, send(b) { this.body = b; return this; } });

test('API admin Meta : une seule route GET derrière requireAdmin, sans cache, sans écriture ; rien d’inventé', async () => {
  const NOW = Date.UTC(2026, 11, 2, 10, 0, 0);
  const s = setup({ config: testConfig() });
  const app = fakeApp();
  const guard = () => {};
  registerMetaAdminRoutes(app, { config: s.cfg, db: s.db, requireAdmin: guard, now: () => NOW });
  assert.deepEqual(Object.keys(app.routes), ['GET /api/admin/marketing/meta']);
  const r = app.routes['GET /api/admin/marketing/meta'];
  assert.equal(r.opt.preHandler, guard);
  const snap = () => ['quotes', 'stats_daily', 'stats_events', 'kv'].map((t) => s.db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n);
  const before = snap();
  const rep = reply();
  const body = await r.fn({ query: { range: '7d' } }, rep);
  assert.equal(rep.headers['Cache-Control'], 'no-store');
  assert.equal(body.ok, true);
  assert.equal(body.range.to, dayOf(NOW));
  assert.equal(body.pixel.id, PIXEL);
  assert.deepEqual(body.pixel.events.map((e) => e.name), ['PageView', 'ViewContent', 'Lead']);
  for (const k of ['sessions', 'formOpens', 'leads']) assert.equal(typeof body.internal[k], 'number', k);
  assert.ok('rate' in body.internal.conversion);
  const na = Object.fromEntries(body.notAvailable.map((x) => [x.key, x]));
  for (const k of ['meta_last_event', 'meta_pageviews', 'meta_leads', 'ads_clicks', 'ads_impressions', 'ads_spend', 'ads_cpc', 'ads_cpa']) {
    assert.ok(na[k], k); assert.ok(na[k].reason.length > 20, k + ' : raison donnée'); assert.ok(!('value' in na[k]), k + ' : aucune valeur estimée');
  }
  assert.equal(na.ads_clicks.source, 'meta_api'); assert.equal(na.meta_leads.source, 'meta');
  const dump = JSON.stringify(body);
  for (const v of [s.cfg.googleClientSecret, s.cfg.mailSetupToken, s.cfg.googleClientId].filter(Boolean)) assert.ok(!dump.includes(v), 'aucun identifiant secret exposé');
  const bad = reply();
  await r.fn({ query: { range: 'custom', from: '2026-12-01', to: '2026-01-01' } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(snap(), before, 'lecture seule : aucune table ni migration');
});

test('panneau admin : la section Meta est ajoutée après le panneau Google (inchangé), demandée à part, textContent uniquement', () => {
  const t = read('admin-stats.js');
  assert.match(t, /renderMarketing\(card, d\); renderAdsConnection\(card, S\.gads, S\.gadsErr\); renderGoogleAdsData\(card, S\.gdata, S\.gdErr\); renderMeta\(card, S\.meta, S\.metaErr\); renderMetaAdsData\(card, S\.mdata, S\.mdErr\); renderPlatforms\(card\); return;/);
  assert.equal((t.match(/renderMarketing\(card, d\);/g) || []).length, 1, 'un seul appel à renderMarketing : aucun bloc antérieur ne peut court-circuiter renderMeta');
  assert.equal((t.match(/renderMeta\(card, S\.meta, S\.metaErr\);/g) || []).length, 1);
  assert.equal((t.match(/if \(S\.view === 'marketing'\) \{ renderMarketing/g) || []).length, 1);
  assert.match(t, /\/api\/admin\/marketing\/overview/);
  assert.match(t, /\/api\/admin\/marketing\/meta/);
  assert.match(t, /Meta Ads — Facebook & Instagram/);
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(/.test(t.replace(/\/\*[\s\S]*?\*\//g, '')));
  assert.match(t, /Non disponible/);
});
