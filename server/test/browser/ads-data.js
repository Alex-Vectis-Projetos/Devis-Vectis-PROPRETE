'use strict';
// DONNÉES RÉELLES DES PLATEFORMES dans le panneau « Marketing & Publicité », dans Chromium (hors `npm test` : `node --test test/browser/ads-data.js`).
// Le VRAI index.html et admin-stats.js tournent ; l'API est un serveur de test qui exécute les VRAIES routes (ads-data.js, google-ads-oauth.js, marketing-admin.js, meta-admin.js).
// Google Ads et Meta sont simulés (réponses au format documenté de chaque API) : aucune requête réelle ne sort.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { setup, testConfig, ADMIN } = require('../helpers');
const { AuthService } = require('../../src/auth');
const { dayOf } = require('../../src/stats');
const { registerMarketingAdminRoutes } = require('../../src/marketing-admin');
const { registerMetaAdminRoutes } = require('../../src/meta-admin');
const { registerGoogleAdsOAuthRoutes } = require('../../src/google-ads-oauth');
const { registerAdsDataRoutes } = require('../../src/ads-data');
const { resolveRange } = require('../../src/stats-report');
const { ensureSeed } = require('../support/stats-demo-data');

const ROOT = path.join(__dirname, '..', '..', '..');
const DEV = 'DEVELOPER-TOKEN-SECRET', META = 'EAAMETA-TOKEN-SECRET';
let srv, base, browser, s, routes = {}, adsRoutes = {}, hits = [], scen;

const gres = (rows) => ({ status: 200, json: { results: rows } });
function platforms() {   // fetch simulé de Google Ads et de Meta, selon le scénario courant
  return async (url, init) => {
    const u = String(url);
    const wrap = (r) => ({ status: r.status, ok: r.status < 300, json: async () => r.json });
    if (u.includes('googleads.googleapis.com')) {
      if (scen.google === 'error') return wrap({ status: 403, json: { error: { details: [{ errors: [{ errorCode: { authorizationError: 'DEVELOPER_TOKEN_NOT_APPROVED' } }] }] } } });
      const q = JSON.parse(init.body).query;
      if (q.includes('FROM customer')) return wrap(gres([{ customer: { currencyCode: scen.gCur || 'EUR', descriptiveName: 'VECTIS Google', timeZone: 'Europe/Paris' } }]));
      if (q.includes("= 'ENABLED'")) return wrap(gres([{ campaign: { id: '1' } }]));
      return wrap(gres([{ campaign: { id: '1', name: 'Nettoyage Paris', status: 'ENABLED' }, metrics: { impressions: '2000', clicks: '100', costMicros: '50000000', conversions: 4 } }]));
    }
    const p = new URL(u);
    hits.push(p.pathname + '?' + p.searchParams.get('level') + '|' + p.searchParams.get('time_range'));
    if (scen.meta === 'expired') return wrap({ status: 400, json: { error: { code: 190, message: 'Error validating access token', fbtrace_id: 'X' } } });
    if (p.pathname.endsWith('/act_555666777')) return wrap({ status: 200, json: { name: 'VECTIS Meta', currency: scen.mCur || 'EUR', timezone_name: 'Europe/Paris', account_status: 1 } });
    if (p.pathname.endsWith('/campaigns')) return wrap({ status: 200, json: { data: [{ effective_status: 'ACTIVE' }] } });
    const lvl = p.searchParams.get('level');
    const row = { impressions: '5000', reach: '3000', clicks: '120', spend: '40.00', cpm: '8.00', cpc: '0.3333', ctr: '2.4', actions: [{ action_type: 'lead', value: '2' }, { action_type: 'link_click', value: '110' }] };
    if (lvl === 'account') return wrap({ status: 200, json: { data: [{ ...row, frequency: '1.5' }] } });
    const names = lvl === 'ad' ? { ad_name: 'Annonce 1', adset_name: 'Ensemble A', campaign_name: 'Meta Paris' } : lvl === 'adset' ? { adset_name: 'Ensemble A', campaign_name: 'Meta Paris' } : { campaign_name: 'Meta Paris' };
    return wrap({ status: 200, json: { data: [{ ...row, ...names }] } });
  };
}
function mount(over = {}) {
  scen = { google: 'ok', meta: 'ok', connected: true, ...over };
  const cfg = { ...s.cfg, publicOrigin: base, googleAdsClientId: scen.gClient === false ? '' : 'ads-client', googleAdsClientSecret: 'ads-secret', googleAdsDeveloperToken: scen.gDev === false ? '' : DEV, googleAdsCustomerId: '1234567890',
    metaAdsAccessToken: scen.mToken === false ? '' : META, metaAdsAccountId: '555666777' };
  adsRoutes = {};
  const app = { get: (u, o, fn) => { adsRoutes['GET ' + u] = { o, fn: fn || o }; }, post: (u, o, fn) => { adsRoutes['POST ' + u] = { o, fn: fn || o }; } };
  const auth = new AuthService({ db: s.db, config: cfg, keys: s.keys, mailer: s.mailer, now: Date.now, log: () => {} });
  const fetch = platforms();
  const oauth = registerGoogleAdsOAuthRoutes(app, { config: cfg, db: s.db, requireAdmin: async () => {}, auth, now: Date.now, fetch: async () => ({ ok: true, json: async () => ({ access_token: 'AT-SECRET' }) }) });
  const googleAds = { isConnected: () => scen.connected, accessToken: async () => 'AT-SECRET', oauth };
  registerAdsDataRoutes(app, { config: cfg, requireAdmin: async () => {}, googleAds, now: Date.now, fetch });
}

test.before(async () => {
  s = setup({ config: testConfig({ statsEnabled: true }) });
  ensureSeed(s.db, s.cfg, Date.now());
  const app = { get: (u, o, fn) => { routes[u] = fn; } };
  registerMarketingAdminRoutes(app, { config: s.cfg, db: s.db, requireAdmin() {}, now: Date.now });
  registerMetaAdminRoutes(app, { config: s.cfg, db: s.db, requireAdmin() {}, now: Date.now });
  srv = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x');
    const json = (o, st = 200) => { r.writeHead(st, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
    const file = (f, t) => { r.writeHead(200, { 'Content-Type': t }); r.end(fs.readFileSync(path.join(ROOT, f))); };
    if (u.pathname === '/') return file('index.html', 'text/html; charset=utf-8');
    if (['/stats-consent.js', '/stats-collect.js', '/vectis-ads.js', '/vectis-meta.js', '/admin-stats.js', '/admin-inline.js', '/admin-panel.js'].includes(u.pathname)) return file(u.pathname.slice(1), 'text/javascript');
    if (u.pathname === '/api/site/content') return json({ ok: true, stats: true, content: { categories: { items: [] }, places: { items: [], hideBuiltin: true } } });
    if (u.pathname === '/api/admin/auth/session') return json({ ok: true, authenticated: false });
    if (u.pathname === '/api/stats/e') { r.writeHead(204); return r.end(); }
    const ar = adsRoutes[q.method + ' ' + u.pathname];
    if (ar) {
      let status = 200, body;
      const rep = { header() { return rep; }, code(c) { status = c; return rep; }, send(b) { body = b; return rep; } };
      return Promise.resolve(ar.fn({ method: q.method, ip: '1.1.1.1', query: Object.fromEntries(u.searchParams), headers: q.headers, log: { warn() {}, error() {} } }, rep)).then((res) => json(res !== rep && res !== undefined ? res : body, status));
    }
    if (routes[u.pathname]) {
      const rep = { header() { return this; }, code() { return this; }, send() { return this; } };
      return routes[u.pathname]({ query: Object.fromEntries(u.searchParams) }, rep).then((b) => json(b));
    }
    r.writeHead(404, { 'Content-Type': 'application/json' }); r.end('{"ok":false}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + srv.address().port;
  browser = await chromium.launch();
});
test.after(async () => { await browser.close(); srv.close(); });

async function openPanel(over = {}, viewport = { width: 1280, height: 900 }) {
  mount(over); hits = [];
  const ctx = await browser.newContext({ viewport });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(base + '/'); await p.waitForTimeout(300);
  await p.addScriptTag({ url: '/admin-stats.js' });
  await p.evaluate(() => window.VectisStats.open({ csrf: () => 'x', toast() {}, unauthorized() {} }, { today: new Date().toISOString().slice(0, 10) }, 'marketing'));
  await p.waitForFunction(() => { const t = document.querySelector('#vst .vst-body').textContent; return /Vue d’ensemble des plateformes/.test(t) && !/Chargement (des données|de la vue)/.test(t) && /Identifiant du Pixel/.test(t); }, null, { timeout: 10000 });
  return { ctx, p, errors };
}
const section = (p, re) => p.evaluate((src) => { const h = [...document.querySelectorAll('#vst .vst-sect')].find((e) => new RegExp(src).test(e.textContent)); let t = ''; for (let n = h && h.nextElementSibling; n && !n.classList.contains('vst-sect'); n = n.nextElementSibling) t += n.textContent + '\n'; return t; }, re.source);

test('deux plateformes connectées : chiffres réels de chacune, origine indiquée, total Google + Meta, comparaison, dernière mise à jour ; aucun secret dans la page', async () => {
  const { ctx, p, errors } = await openPanel();
  const heads = await p.$$eval('#vst .vst-sect', (a) => a.map((e) => e.textContent));
  assert.deepEqual(heads, ['Connexion à l’API Google Ads', 'Google Ads — données de la plateforme', 'Meta Ads — Facebook & Instagram', 'Meta Ads — données de la plateforme', 'Vue d’ensemble des plateformes']);
  const g = await section(p, /Google Ads — données/);
  assert.match(g, /Source : API Google Ads/);
  assert.match(g, /Investissement\s*50,00\s*€/);
  assert.match(g, /Impressions\s*2\s?000/);
  assert.match(g, /Clics\s*100/);
  assert.match(g, /CPC moyen\s*0,50\s*€/);
  assert.match(g, /CPM\s*25,00\s*€/);
  assert.match(g, /Conversions\s*4/);
  assert.match(g, /Coût par conversion\s*12,50\s*€/);
  assert.match(g, /Nettoyage Paris/);
  const m = await section(p, /Meta Ads — données/);
  assert.match(m, /Source : API Marketing Meta \(pas le Pixel/);
  assert.match(m, /Investissement\s*40,00\s*€/);
  assert.match(m, /Portée\s*3\s?000/);
  assert.match(m, /CTR\s*2,4\s*%/);
  assert.match(m, /Résultats \(leads\)\s*2/);
  assert.match(m, /Meta Paris/);
  assert.match(m, /link_click/);
  const o = await section(p, /Vue d’ensemble/);
  assert.match(o, /Investissement total Google \+ Meta\s*90,00\s*€/);
  assert.match(o, /Dernière mise à jour des données/);
  assert.match(o, /ne sont jamais ajoutés à ceux-ci/);
  assert.match(o, /Portée\s*Non disponible\s*3\s?000/, 'la portée n’existe pas côté Google : non disponible');
  const html = await p.content();
  for (const secret of [DEV, META, 'AT-SECRET', 'ads-secret']) assert.ok(!html.includes(secret), 'aucun secret dans la page');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('non configuré : ce qui manque est listé, aucun chiffre, la vue d’ensemble le dit', async () => {
  const { ctx, p, errors } = await openPanel({ gDev: false, mToken: false });
  const g = await section(p, /Google Ads — données/);
  assert.match(g, /Configuration Google Ads incomplète/);
  assert.match(g, /GOOGLE_ADS_DEVELOPER_TOKEN/);
  assert.ok(!/Investissement|Impressions/.test(g), 'aucun indicateur chiffré');
  const m = await section(p, /Meta Ads — données/);
  assert.match(m, /Aucun jeton Meta configuré/);
  assert.match(m, /META_ADS_ACCESS_TOKEN/);
  assert.ok(!/Investissement/.test(m));
  assert.match(await section(p, /Vue d’ensemble/), /Aucune plateforme n’est connectée/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('erreurs des plateformes : message clair (jeton développeur, jeton Meta expiré), le reste du panneau fonctionne, la vue d’ensemble ne montre que la plateforme disponible', async () => {
  const a = await openPanel({ google: 'error' });
  assert.match(await section(a.p, /Google Ads — données/), /jeton de développeur Google Ads est refusé/);
  assert.equal(await a.p.$$eval('#vst [role=alert]', (x) => x.length), 1);
  const ov = await section(a.p, /Vue d’ensemble/);
  assert.match(ov, /Investissement total Google \+ Meta\s*40,00\s*€\s*\(Meta Ads seulement/);
  assert.match(ov, /Non disponible/);
  assert.equal(await a.p.$$eval('#vst .vst-kpi', (x) => x.length > 5), true, 'KPI internes toujours là');
  assert.deepEqual(a.errors, []);
  await a.ctx.close();
  const b = await openPanel({ meta: 'expired' });
  const m = await section(b.p, /Meta Ads — données/);
  assert.match(m, /jeton Meta est expiré ou invalide/);
  assert.ok(!/fbtrace|Error validating/.test(await b.p.content()), 'corps de l’erreur jamais affiché');
  assert.match(await section(b.p, /Vue d’ensemble/), /Google Ads seulement/);
  await b.ctx.close();
});

test('devises différentes : pas de total additionné', async () => {
  const { ctx, p } = await openPanel({ mCur: 'USD' });
  const o = await section(p, /Vue d’ensemble/);
  assert.match(o, /Devises différentes : pas de total/);
  assert.ok(!/90,00/.test(o));
  await ctx.close();
});

test('niveau Meta (ensembles / publicités) et période : nouvelle requête avec le bon niveau et la bonne période', async () => {
  const { ctx, p, errors } = await openPanel();
  hits.length = 0;
  await p.click('#vst button:text-is("Ensembles de publicités")');
  await p.waitForFunction(() => /Ensemble A/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  assert.ok(hits.some((h) => h.includes('?adset|')), 'niveau adset demandé');
  await p.click('#vst button:text-is("Publicités")');
  await p.waitForFunction(() => /Annonce 1/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  hits.length = 0;
  await p.click('#vst .vst-chip:nth-child(2)');   // 7 jours
  await p.waitForFunction(() => /du .* au /.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  await p.waitForTimeout(500);
  const today = dayOf(Date.now());
  const rng = resolveRange({ range: '7d' }, today);
  assert.ok(hits.some((h) => h.includes(JSON.stringify({ since: rng.from, until: rng.to }))), 'période de 7 jours transmise à Meta : ' + JSON.stringify(hits));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mobile (390 px) : pas de débordement horizontal de la page ; tableaux défilent dans leur conteneur ; captures facultatives (SHOTS_DIR)', async () => {
  const { ctx, p, errors } = await openPanel({}, { width: 390, height: 800 });
  const w = await p.evaluate(() => ({ sw: document.querySelector('#vst .vst-card').scrollWidth, cw: document.querySelector('#vst .vst-card').clientWidth }));
  assert.ok(w.sw <= w.cw + 1, JSON.stringify(w));
  if (process.env.SHOTS_DIR) {
    fs.mkdirSync(process.env.SHOTS_DIR, { recursive: true });
    for (const [name, re] of [['google', 'Google Ads — données'], ['overview', 'Vue d’ensemble']]) {
      await p.evaluate((src) => { const bar = document.getElementById('vcBar'); if (bar) bar.style.display = 'none'; [...document.querySelectorAll('#vst .vst-sect')].find((e) => new RegExp(src).test(e.textContent)).scrollIntoView({ block: 'start' }); }, re);
      await p.screenshot({ path: path.join(process.env.SHOTS_DIR, 'ads-data-' + name + '.png') });
    }
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});
