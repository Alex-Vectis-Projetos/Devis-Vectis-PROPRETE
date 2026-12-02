'use strict';
// META PIXEL dans Chromium (Playwright, hors `npm test` : `node --test test/browser/meta-pixel.js`).
// Le VRAI index.html, stats-consent.js, vectis-ads.js, vectis-meta.js et admin-stats.js tournent ; l'API est un serveur de test (la lecture admin utilise
// le vrai stats-report.js et les vraies routes marketing-admin.js / meta-admin.js). Les requêtes vers Meta et Google sont interceptées : aucune ne sort.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { setup, testConfig } = require('../helpers');
const { dayOf } = require('../../src/stats');
const { registerMarketingAdminRoutes } = require('../../src/marketing-admin');
const { registerMetaAdminRoutes } = require('../../src/meta-admin');
const { buildReport, resolveRange, BUILTIN_CATEGORIES } = require('../../src/stats-report');
const { ensureSeed } = require('../support/stats-demo-data');

const ROOT = path.join(__dirname, '..', '..', '..');
const OK = 'a'.repeat(32), FAIL = 'b'.repeat(32);
let srv, base, browser, s;
const handlers = {};

test.before(async () => {
  s = setup({ config: testConfig({ statsEnabled: true }) });
  ensureSeed(s.db, s.cfg, Date.now());
  const app = { get: (u, o, fn) => { handlers[u] = fn; } };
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
    if (u.pathname === '/api/quotes' && q.method === 'POST') return json({ ok: true, id: OK, token: 't', status: 'received' });
    if (u.pathname === '/api/quotes/' + OK + '/finalize') return json({ ok: true, status: 'sent', id: OK });
    if (u.pathname === '/api/quotes/' + FAIL + '/finalize') return json({ ok: false }, 503);
    const adminRoute = { '/api/admin/marketing/overview': 1, '/api/admin/marketing/meta': 1, '/api/admin/stats/overview': 1 }[u.pathname];
    if (adminRoute) {
      const today = dayOf(Date.now());
      const range = resolveRange({ range: u.searchParams.get('range'), from: u.searchParams.get('from'), to: u.searchParams.get('to') }, today);
      if (range.error) return json({ ok: false, message: range.error }, 400);
      if (u.pathname !== '/api/admin/stats/overview') {
        const rep = { headers: {}, header() { return this; }, code() { return this; }, send() { return this; } };
        return handlers[u.pathname]({ query: Object.fromEntries(u.searchParams) }, rep).then((b) => json(b));
      }
      return json({ ...buildReport(s.db, range, { today, labels: new Map(BUILTIN_CATEGORIES) }), mode: 'live', collectionEnabled: true });
    }
    r.writeHead(404, { 'Content-Type': 'application/json' }); r.end('{"ok":false}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + srv.address().port;
  browser = await chromium.launch();
});
test.after(async () => { await browser.close(); srv.close(); });

/** scope : portée écrite avec l'accord ; undefined = accord « ancien » (avant la mention de Meta). */
async function open({ ads, scope, hash = '', dnt = false, viewport = { width: 1280, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport });
  const meta = [], google = [];
  await ctx.route(/connect\.facebook\.net|facebook\.com/, (route) => { meta.push(route.request().url()); route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }); });
  await ctx.route(/googletagmanager\.com|google\.com|doubleclick\.net|googleadservices\.com/, (route) => { google.push(route.request().url()); route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }); });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  if (dnt) await p.addInitScript(() => { Object.defineProperty(navigator, 'doNotTrack', { value: '1' }); });
  if (ads) await p.addInitScript(([c, sc]) => { localStorage.setItem('vectis_ads_consent', JSON.stringify(sc ? { v: 1, c, t: Date.now(), p: sc } : { v: 1, c, t: Date.now() })); localStorage.setItem('vectis_stats_consent', JSON.stringify({ v: 1, c: 'denied', t: Date.now() })); }, [ads, scope]);
  await p.goto(base + '/' + hash); await p.waitForTimeout(500);
  return { ctx, p, meta, google, errors };
}
const finalize = (p, id) => p.evaluate((i) => qjson('/api/quotes/' + i + '/finalize', { token: 't' }).then((r) => r.status), id);
const queue = (p) => p.evaluate(() => (window.fbq && window.fbq.queue ? Array.from(window.fbq.queue, (a) => Array.from(a)) : []));
const count = async (p, ev) => (await queue(p)).filter((c) => c[0] === 'track' && c[1] === ev).length;

test('sans choix, après refus, avec DNT ou avec un ancien accord : aucune requête vers Meta (le formulaire fonctionne)', async () => {
  for (const o of [{}, { ads: 'denied', scope: undefined }, { ads: 'granted', scope: undefined }, { ads: 'granted', scope: ['google', 'meta'], dnt: true }]) {
    const { ctx, p, meta, errors } = await open({ ...o, hash: '#devis' });
    assert.equal(await p.evaluate(() => qjson('/api/quotes', { x: 1 }).then((r) => r.status)), 200);
    assert.equal(await finalize(p, OK), 200); await p.waitForTimeout(300);
    assert.deepEqual(meta, [], JSON.stringify(o));
    assert.equal(await p.evaluate(() => typeof window.fbq), 'undefined', JSON.stringify(o));
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('un ancien accord (Google seul) charge Google mais jamais Meta : Google Ads continue de fonctionner', async () => {
  const { ctx, google, meta, errors } = await open({ ads: 'granted', scope: undefined });
  assert.equal(google.filter((u) => /gtag\/js\?id=AW-18603243487/.test(u)).length, 1);
  assert.deepEqual(meta, []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Tout accepter : le Pixel est demandé une seule fois, PageView une fois, ViewContent à l’ouverture du devis, Lead après confirmation du serveur seulement', async () => {
  const { ctx, p, meta, google, errors } = await open();
  await p.waitForSelector('#vcBar');
  assert.match(await p.textContent('#vcBar .vc-tx'), /Meta/);
  assert.deepEqual(meta, [], 'rien avant le choix');
  await p.click('#vcYes'); await p.waitForTimeout(500);
  assert.deepEqual(await p.evaluate(() => JSON.parse(localStorage.getItem('vectis_ads_consent')).p), ['google', 'meta']);
  assert.equal(meta.filter((u) => /connect\.facebook\.net\/en_US\/fbevents\.js/.test(u)).length, 1, 'fbevents.js demandé une fois');
  assert.equal(google.filter((u) => /gtag\/js/.test(u)).length, 1, 'Google Ads se charge toujours');
  assert.equal(await p.evaluate(() => document.querySelectorAll('script[src*="fbevents"]').length), 1);
  assert.equal(await count(p, 'PageView'), 1);
  assert.equal(await count(p, 'ViewContent'), 0);
  await p.evaluate(() => { location.hash = '#devis'; }); await p.waitForTimeout(200);
  await p.evaluate(() => { location.hash = ''; }); await p.waitForTimeout(100);
  await p.evaluate(() => { location.hash = '#devis'; }); await p.waitForTimeout(200);
  assert.equal(await count(p, 'ViewContent'), 1, 'ViewContent une seule fois');
  assert.equal(await finalize(p, FAIL), 503); await p.waitForTimeout(200);
  assert.equal(await count(p, 'Lead'), 0, 'erreur serveur : aucun Lead');
  assert.equal(await finalize(p, OK), 200); await p.waitForTimeout(300);
  assert.equal(await finalize(p, OK), 200); await p.waitForTimeout(300);
  assert.equal(await count(p, 'Lead'), 1, 'un seul Lead malgré le renvoi');
  const lead = (await queue(p)).find((c) => c[1] === 'Lead');
  assert.deepEqual(lead.slice(2), [{ content_name: 'Demande de devis' }, { eventID: OK }]);
  assert.equal(await count(p, 'PageView'), 1);
  await p.reload(); await p.waitForTimeout(500);
  assert.equal(await finalize(p, OK), 200); await p.waitForTimeout(300);
  assert.equal(await count(p, 'Lead'), 0, 'après rechargement (même onglet) : pas de second Lead pour la même demande');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('retirer le consentement (Gestion des cookies) : plus aucun événement envoyé', async () => {
  const { ctx, p, errors } = await open({ ads: 'granted', scope: ['google', 'meta'] });
  assert.equal(await count(p, 'PageView'), 1);
  await p.evaluate(() => window.VectisConsent.ads.set('denied')); await p.waitForTimeout(200);
  assert.ok((await queue(p)).some((c) => c[0] === 'consent' && c[1] === 'revoke'));
  assert.equal(await finalize(p, OK), 200); await p.waitForTimeout(300);
  assert.equal(await count(p, 'Lead'), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

async function openAdmin(viewport) {
  const ctx = await browser.newContext({ viewport });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(base + '/'); await p.waitForTimeout(300);
  await p.addScriptTag({ url: '/admin-stats.js' });
  await p.evaluate(() => window.VectisStats.open({ csrf: () => 'x', toast() {}, unauthorized() {} }, { today: new Date().toISOString().slice(0, 10) }, 'marketing'));
  await p.waitForSelector('#vst .vst-kpi', { timeout: 8000 });
  await p.waitForFunction(() => /Identifiant du Pixel/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  return { ctx, p, errors };
}

test('panneau Marketing & Publicité : la section Meta Ads est indépendante, sépare VECTIS / Meta, rien d’estimé ; le panneau Google reste intact', async () => {
  const { ctx, p, errors } = await openAdmin({ width: 1280, height: 900 });
  const txt = await p.textContent('#vst .vst-body');
  assert.match(txt, /Étiquette Google Ads AW-18603243487/, 'panneau Google inchangé');
  assert.match(txt, /Meta Ads — Facebook & Instagram/);
  assert.match(txt, /Identifiant du Pixel1083072081415048/);
  assert.match(txt, /Code installé\s*Oui/);
  assert.match(txt, /Consentement \(ce navigateur\)\s*Aucun choix/);
  assert.match(txt, /Événements confirmés par MetaNon disponible/);
  for (const l of ['Pages vues (sessions VECTIS)', 'Visualisations du formulaire (sessions)', 'Leads confirmés (devis envoyés)', 'Dernier événement reçu par Meta', 'PageView confirmés par Meta', 'Leads confirmés par Meta', 'Clics sur les annonces', 'Impressions des annonces', 'Investissement publicitaire', 'Coût par clic (CPC)', 'Coût par conversion']) assert.ok(txt.includes(l), l);
  assert.equal(await p.$$eval('#vst .vst-kpi.na', (a) => a.length), 7 + 8, '7 indicateurs Google + 8 indicateurs Meta non disponibles : aucun chiffre inventé');
  assert.ok((await p.$$eval('#vst .vst-src.ok', (a) => a.filter((x) => /Données internes VECTIS/.test(x.textContent)).length)) >= 4);
  assert.ok(!/(confirmé|actif)s? par Meta\s*\d/i.test(txt));
  if (process.env.SHOTS_DIR) {
    await p.evaluate(() => { const bar = document.getElementById('vcBar'); if (bar) bar.style.display = 'none'; [...document.querySelectorAll('#vst .vst-sect')].find((e) => /^Meta Ads/.test(e.textContent)).scrollIntoView({ block: 'start' }); });
    await p.waitForTimeout(200); await p.screenshot({ path: path.join(process.env.SHOTS_DIR, 'panel-meta-desktop.png') });
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('section Meta sur mobile : pas de défilement horizontal ; consentement et script reflètent ce navigateur', async () => {
  const { ctx, p, errors } = await openAdmin({ width: 390, height: 800 });
  const w = await p.evaluate(() => { const c = document.querySelector('#vst .vst-card'); return [c.scrollWidth, c.clientWidth, document.documentElement.scrollWidth, document.documentElement.clientWidth]; });
  assert.ok(w[0] <= w[1] + 1 && w[2] <= w[3] + 1, JSON.stringify(w));
  if (process.env.SHOTS_DIR) {
    await p.evaluate(() => { const bar = document.getElementById('vcBar'); if (bar) bar.style.display = 'none'; [...document.querySelectorAll('#vst .vst-sect')].find((e) => /^Meta Ads/.test(e.textContent)).scrollIntoView({ block: 'start' }); });
    await p.waitForTimeout(200); await p.screenshot({ path: path.join(process.env.SHOTS_DIR, 'panel-meta-mobile.png') });
  }
  assert.deepEqual(errors, []);
  await ctx.close();

  // navigateur de l'administrateur avec accord Google + Meta : l'état le dit, sans prétendre que Meta a confirmé quoi que ce soit
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx2.route(/connect\.facebook\.net|facebook\.com|googletagmanager\.com|google\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  const p2 = await ctx2.newPage();
  await p2.addInitScript(() => { localStorage.setItem('vectis_ads_consent', JSON.stringify({ v: 1, c: 'granted', t: Date.now(), p: ['google', 'meta'] })); localStorage.setItem('vectis_stats_consent', JSON.stringify({ v: 1, c: 'denied', t: Date.now() })); });
  await p2.goto(base + '/'); await p2.waitForTimeout(400);
  await p2.addScriptTag({ url: '/admin-stats.js' });
  await p2.evaluate(() => window.VectisStats.open({ csrf: () => 'x', toast() {}, unauthorized() {} }, { today: new Date().toISOString().slice(0, 10) }, 'marketing'));
  await p2.waitForFunction(() => /Identifiant du Pixel/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  const t2 = await p2.textContent('#vst .vst-body');
  assert.match(t2, /Consentement \(ce navigateur\)\s*Accordé \(Google Ads et Meta\)/);
  assert.match(t2, /Événements déclenchés[^]*?PageView/);
  assert.match(t2, /Événements confirmés par MetaNon disponible/);
  await ctx2.close();
});

test('un seul panneau, deux sections : Google Ads puis Meta Ads apparaissent ensemble dans « Marketing & Publicité », une seule fois chacune', async () => {
  const { ctx, p, errors } = await openAdmin({ width: 1280, height: 900 });
  assert.equal(await p.$$eval('#vst', (a) => a.length), 1, 'un seul panneau');
  assert.equal(await p.textContent('#vst-t span'), 'Marketing & Publicité');
  assert.equal(await p.$$eval('#vst .vst-body', (a) => a.length), 1);
  const r = await p.evaluate(() => {
    const body = document.querySelector('#vst .vst-body');
    const google = [...body.querySelectorAll('.vst-off')].find((e) => /Étiquette Google Ads AW-18603243487/.test(e.textContent));
    const metaHead = [...body.querySelectorAll('.vst-sect')].filter((e) => /^Meta Ads — Facebook/.test(e.textContent));
    const googleKpi = [...body.querySelectorAll('.vst-kpi .l')].some((e) => e.textContent === 'Visiteurs du site');
    const metaKpi = [...body.querySelectorAll('.vst-kpi .l')].some((e) => e.textContent === 'Leads confirmés (devis envoyés)');
    const order = google && metaHead[0] ? !!(google.compareDocumentPosition(metaHead[0]) & Node.DOCUMENT_POSITION_FOLLOWING) : false;
    return { google: !!google, metaHeads: metaHead.length, metaText: metaHead[0] && metaHead[0].textContent, googleKpi, metaKpi, order, inBody: !!(metaHead[0] && body.contains(metaHead[0])) };
  });
  assert.equal(r.google, true, 'section Google Ads présente');
  assert.equal(r.metaHeads, 1, 'section Meta Ads présente, une seule fois');
  assert.equal(r.metaText, 'Meta Ads — Facebook & Instagram');
  assert.equal(r.googleKpi && r.metaKpi, true, 'indicateurs des deux sections');
  assert.equal(r.order && r.inBody, true, 'Meta vient après Google, dans le même panneau');
  // changer de période recharge les deux sections sans en perdre une
  await p.click('#vst .vst-chip:nth-child(2)');
  await p.waitForFunction(() => /Identifiant du Pixel/.test(document.querySelector('#vst .vst-body').textContent) && /Étiquette Google Ads/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  assert.equal(await p.$$eval('#vst .vst-sect', (a) => a.filter((e) => /^Meta Ads — Facebook/.test(e.textContent)).length), 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});
