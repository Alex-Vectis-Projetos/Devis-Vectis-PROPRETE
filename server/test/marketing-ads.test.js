'use strict';

// MARKETING & PUBLICITÉ : étiquette Google Ads après consentement, conversion unique après confirmation du serveur, API admin en lecture seule.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setup, testConfig } = require('./helpers');
const { dayOf } = require('../src/stats');
const { registerMarketingAdminRoutes } = require('../src/marketing-admin');

const ROOT = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ID = 'a'.repeat(32);
const ID2 = 'b'.repeat(32);

/** Runs a browser script in a sandbox with the pieces it touches. */
function browser({ ads = null, stats = null, dnt = false, fetchImpl } = {}) {
  const store = new Map();
  const session = new Map();
  if (ads) store.set('vectis_ads_consent', JSON.stringify({ v: 1, c: ads, t: Date.now() }));
  if (stats) store.set('vectis_stats_consent', JSON.stringify({ v: 1, c: stats, t: Date.now() }));
  const appended = [];
  const listeners = {};
  const doc = {
    body: { appendChild() {} },
    head: { appendChild(n) { appended.push(n); } },
    getElementById: (id) => appended.find((n) => n.id === id) || null,
    createElement: () => ({}),
  };
  const win = {
    navigator: { doNotTrack: dnt ? '1' : null },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
    sessionStorage: { getItem: (k) => (session.has(k) ? session.get(k) : null), setItem: (k, v) => session.set(k, v) },
    addEventListener: (n, f) => { listeners[n] = f; },
    fetch: fetchImpl,
    document: doc,
  };
  win.window = win;
  const ctx = vm.createContext({ window: win, document: doc, navigator: win.navigator, Date, JSON, Math, String, Promise, console });
  const run = (f) => vm.runInContext(read(f), ctx, { filename: f });
  return { win, store, session, appended, run, events: () => (win.dataLayer || []).map((a) => Array.from(a)) };
}

test('sans choix, après refus ou avec DNT : l’étiquette Google n’est jamais chargée et aucune conversion n’est envoyée', () => {
  for (const o of [{}, { ads: 'denied' }, { ads: 'granted', dnt: true }, { stats: 'granted' }]) {
    const b = browser(o);
    b.run('stats-consent.js'); b.run('vectis-ads.js');
    assert.equal(b.win.VectisAds.convert(ID), false, JSON.stringify(o));
    assert.equal(b.appended.length, 0, 'aucun script ajouté : ' + JSON.stringify(o));
    assert.equal((b.win.dataLayer || []).length, 0);
    assert.equal(b.win.VectisAds.loaded(), false);
  }
});

test('avec consentement : une seule étiquette (gtag/config une fois), une seule conversion par demande, id aléatoire comme transaction_id', () => {
  const b = browser({ ads: 'granted' });
  b.run('stats-consent.js'); b.run('vectis-ads.js');
  assert.equal(b.appended.length, 1);
  assert.equal(b.appended[0].src, 'https://www.googletagmanager.com/gtag/js?id=AW-18603243487');
  assert.equal(b.win.VectisAds.convert('pas-un-id'), false, 'id invalide refusé');
  assert.equal(b.win.VectisAds.convert(ID), true);
  assert.equal(b.win.VectisAds.convert(ID), false, 'clic répété / réexécution : pas de doublon');
  assert.equal(b.win.VectisAds.convert(ID2), true, 'une autre demande est une autre conversion');
  assert.equal(b.appended.length, 1, 'jamais deux instances de gtag.js');
  const ev = b.events();
  assert.equal(ev.filter((e) => e[0] === 'config').length, 1);
  const conv = ev.filter((e) => e[0] === 'event');
  assert.equal(conv.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(conv[0][2])), { send_to: 'AW-18603243487/rBixCO7J-8EdEN_v26ZF', value: 1, currency: 'EUR', transaction_id: ID });
  // rechargement de la page (nouveau contexte, même sessionStorage) : toujours pas de doublon
  const b2 = browser({ ads: 'granted' });
  b2.session.set('vectis_ads_sent', b.session.get('vectis_ads_sent'));
  b2.run('stats-consent.js'); b2.run('vectis-ads.js');
  assert.equal(b2.win.VectisAds.convert(ID), false);
});

test('la conversion part seulement après la réponse 200 { ok:true, status:"sent" } de /finalize ; jamais sur une erreur ni sur les autres routes', async () => {
  const reply = (status, json) => Promise.resolve({ status, clone() { return { json: () => Promise.resolve(json) }; } });
  const table = {
    ['/api/quotes/' + ID + '/finalize']: () => reply(200, { ok: true, status: 'sent', id: ID }),
    ['/api/quotes/' + ID2 + '/finalize']: () => reply(503, { ok: false }),
    ['/api/quotes/' + 'c'.repeat(32) + '/finalize']: () => reply(200, { ok: false }),
    '/api/quotes': () => reply(200, { ok: true, id: ID, status: 'received' }),
    ['/api/quotes/' + ID + '/photos']: () => reply(200, { ok: true }),
  };
  const b = browser({ ads: 'granted', fetchImpl: (u) => table[u]() });
  b.run('stats-consent.js'); b.run('vectis-ads.js');
  const settle = () => new Promise((r) => setTimeout(r, 10));
  const post = (u) => b.win.fetch(u, { method: 'POST' });
  await post('/api/quotes'); await post('/api/quotes/' + ID + '/photos'); await settle();
  assert.equal(b.events().filter((e) => e[0] === 'event').length, 0, 'ni ouverture ni envoi de photos ni création ne comptent');
  await post('/api/quotes/' + ID2 + '/finalize'); await post('/api/quotes/' + 'c'.repeat(32) + '/finalize'); await settle();
  assert.equal(b.events().filter((e) => e[0] === 'event').length, 0, 'erreur serveur ou refus : aucune conversion');
  await b.win.fetch('/api/quotes/' + ID + '/finalize', { method: 'GET' }); await settle();
  assert.equal(b.events().filter((e) => e[0] === 'event').length, 0);
  await post('/api/quotes/' + ID + '/finalize'); await settle();
  await post('/api/quotes/' + ID + '/finalize'); await settle();   // renvoi de la requête
  assert.equal(b.events().filter((e) => e[0] === 'event').length, 1, 'une seule conversion, malgré le renvoi');
});

test('sans consentement, la réponse de /finalize ne déclenche rien et fetch rend la promesse d’origine', async () => {
  const p0 = Promise.resolve({ status: 200, clone() { return { json: () => Promise.resolve({ ok: true, status: 'sent' }) }; } });
  const b = browser({ fetchImpl: () => p0 });
  b.run('stats-consent.js'); b.run('vectis-ads.js');
  const p = b.win.fetch('/api/quotes/' + ID + '/finalize', { method: 'POST' });
  assert.equal(p, p0, 'la promesse du site est exactement celle de fetch');
  await p; await new Promise((r) => setTimeout(r, 10));
  assert.equal((b.win.dataLayer || []).length, 0);
});

test('module de consentement : la publicité est une catégorie distincte, désactivée par défaut ; « Tout refuser » refuse les deux', () => {
  const b = browser();
  b.run('stats-consent.js');
  const C = b.win.VectisConsent;
  assert.equal(C.get(), null); assert.equal(C.ads.get(), null);
  C.set('granted');
  assert.equal(C.ads.get(), null, 'accepter l’audience n’accepte pas la publicité');
  C.ads.set('granted');
  assert.equal(JSON.parse(b.store.get('vectis_ads_consent')).c, 'granted');
  const t = read('stats-consent.js');
  assert.match(t, /sw3\.checked = false/, 'interrupteur publicité décoché par défaut');
  assert.match(t, /no\.addEventListener\('click', function \(\) \{ adsSet\('denied'\); set\('denied'\); \}\)/);
  assert.match(t, /ok\.addEventListener\('click', function \(\) \{ adsSet\('granted'\); set\('granted'\); \}\)/);
  assert.ok(!/fetch\(|XMLHttpRequest|sendBeacon/.test(t.replace(/\/\*[\s\S]*?\*\//g, '')));
});

test('index.html : une seule référence à vectis-ads.js, aucune étiquette Google en dur, le code du formulaire n’est pas touché', () => {
  const h = read('index.html');
  assert.equal((h.match(/<script[^>]+src="\/vectis-ads\.js\?v=\d+"[^>]*defer/g) || []).length, 1);
  assert.ok(h.indexOf('/stats-consent.js') < h.indexOf('/vectis-ads.js'), 'le module de consentement est chargé avant');
  assert.ok(!/googletagmanager|gtag\(|AW-\d/.test(h), 'rien n’est chargé ni appelé sans passer par vectis-ads.js (après consentement)');
  const ads = read('vectis-ads.js');
  assert.equal((ads.match(/AW-18603243487/g) || []).length >= 1, true);
  assert.ok(!/localStorage\.setItem|document\.cookie/.test(ads.replace(/\/\*[\s\S]*?\*\//g, '')), 'aucun cookie ni écriture locale (seulement sessionStorage pour les doublons)');
});

test('la CSP du dépôt autorise l’étiquette Google Ads sans ouvrir plus que nécessaire', () => {
  const c = read('deploy/nginx-devis-vectis-headers.conf');
  const csp = c.match(/Content-Security-Policy "([^"]+)"/)[1];
  assert.match(csp, /script-src 'self' 'unsafe-inline' https:\/\/www\.googletagmanager\.com/);
  assert.match(csp, /connect-src 'self' https:\/\/www\.googletagmanager\.com/);
  assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /object-src 'none'/);
  assert.ok(!/\*/.test(csp.replace(/\*\//g, '')), 'aucun joker');
});

function fakeApp() {
  const routes = {};
  return { routes, get: (url, opt, fn) => { routes['GET ' + url] = { opt, fn }; } };
}
const reply = () => ({ headers: {}, header(k, v) { this.headers[k] = v; return this; }, code(c) { this.statusCode = c; return this; }, send(b) { this.body = b; return this; } });

test('API admin marketing : une seule route GET, derrière requireAdmin, sans cache, sans écriture', async () => {
  const NOW = Date.UTC(2026, 10, 21, 10, 0, 0);
  const s = setup({ config: testConfig() });
  const app = fakeApp();
  const guard = () => {};
  registerMarketingAdminRoutes(app, { config: s.cfg, db: s.db, requireAdmin: guard, now: () => NOW });
  assert.deepEqual(Object.keys(app.routes), ['GET /api/admin/marketing/overview']);
  const r = app.routes['GET /api/admin/marketing/overview'];
  assert.equal(r.opt.preHandler, guard);
  const snap = () => ['quotes', 'stats_daily', 'stats_events', 'kv'].map((t) => s.db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n);
  const before = snap();
  const rep = reply();
  const body = await r.fn({ query: { range: '7d' } }, rep);
  assert.equal(rep.headers['Cache-Control'], 'no-store');
  assert.equal(body.ok, true);
  assert.equal(body.range.to, dayOf(NOW));
  const m = Object.fromEntries(body.ads.metrics.map((x) => [x.key, x]));
  for (const k of ['visitors', 'sessions', 'quotes', 'conversion_rate']) assert.equal(m[k].available, true, k);
  for (const k of ['ads_visits', 'ads_conversions', 'ads_clicks', 'ads_impressions', 'ads_spend', 'ads_cpc', 'ads_cpa']) {
    assert.equal(m[k].available, false, k + ' n’est pas inventé');
    assert.ok(m[k].reason && m[k].reason.length > 20);
  }
  assert.equal(m.ads_clicks.source, 'ads_api'); assert.equal(m.ads_visits.source, 'attribution');
  assert.equal(body.ads.tag.id, 'AW-18603243487');
  assert.ok(body.ads.prerequisites.length >= 4);
  const dump = JSON.stringify(body);
  for (const v of [s.cfg.googleClientSecret, s.cfg.mailSetupToken, s.cfg.googleClientId].filter(Boolean)) assert.ok(!dump.includes(v), 'aucun identifiant secret exposé');
  const bad = reply();
  await r.fn({ query: { range: 'custom', from: '2026-12-01', to: '2026-01-01' } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(snap(), before, 'lecture seule');
});

test('deux panneaux indépendants : icône Statistiques inchangée + nouvelle icône Marketing & Publicité à côté, même fenêtre admin, textContent uniquement', () => {
  const t = read('admin-stats.js');
  assert.match(t, /function open\(ctx, info, view\)/);
  assert.match(t, /view === 'marketing' \? 'marketing' : 'stats'/);
  assert.match(t, /\/api\/admin\/marketing\/overview/);
  assert.match(t, /\/api\/admin\/stats\/overview/);
  assert.ok(!/vst-tab/.test(t), 'aucun onglet dans le panneau Statistiques');
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(/.test(t.replace(/\/\*[\s\S]*?\*\//g, '')));
  const h = read('index.html');
  assert.ok(h.indexOf('id="vStats"') > 0 && h.indexOf('id="vMkt"') > h.indexOf('id="vStats"'));
  assert.match(h, /id="vMkt" hidden aria-label="Marketing &amp; Publicité"/);
  assert.match(h, /\$\('#vStats'\)\.addEventListener\('click',function\(\)\{statsOpen\('stats'\)\}\)/);
  assert.match(h, /\$\('#vMkt'\)\.addEventListener\('click',function\(\)\{statsOpen\('marketing'\)\}\)/);
});

test('le mailer, le flux OAuth Gmail et les routes d’e-mail ne sont pas touchés par cette fonctionnalité', () => {
  const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const m = strip(read('server/src/marketing-admin.js'));
  assert.deepEqual([...m.matchAll(/require\('([^']+)'\)/g)].map((x) => x[1]).sort(), ['./stats', './stats-admin', './stats-report']);
  assert.ok(!/mailer|google_gmail_tokens|MAIL_SETUP|GOOGLE_CLIENT/.test(m + strip(read('vectis-ads.js'))));
  // Les fichiers protégés ne doivent pas figurer dans le diff par rapport à main (vérifié quand la référence existe ; absente dans un checkout CI superficiel).
  let git = null;
  try { git = require('node:child_process').execFileSync('git', ['diff', '--name-only', 'origin/main'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch (e) { git = null; }
  if (git !== null) for (const f of ['server/src/mailer.js', 'server/src/auth.js', 'server/src/quotes.js', 'server/src/security.js', 'docker-compose.yml']) assert.ok(!git.split('\n').includes(f), f + ' inchangé');
});
