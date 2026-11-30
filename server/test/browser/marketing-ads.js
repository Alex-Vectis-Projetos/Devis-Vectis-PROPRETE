'use strict';
// MARKETING & PUBLICITÉ dans Chromium (Playwright, hors `npm test` : `node --test test/browser/marketing-ads.js`).
// Le VRAI index.html, stats-consent.js, vectis-ads.js et admin-stats.js tournent ; l'API est un serveur de test (la lecture admin utilise le vrai
// stats-report.js et la vraie route marketing-admin.js). Les requêtes vers Google sont interceptées : aucune ne sort vraiment.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { setup, testConfig } = require('../helpers');
const { dayOf } = require('../../src/stats');
const { registerMarketingAdminRoutes } = require('../../src/marketing-admin');
const { buildReport, resolveRange, BUILTIN_CATEGORIES } = require('../../src/stats-report');
const { ensureSeed } = require('../support/stats-demo-data');

const ROOT = path.join(__dirname, '..', '..', '..');
const OK = 'a'.repeat(32), FAIL = 'b'.repeat(32);
let srv, base, browser, s, marketing;

test.before(async () => {
  s = setup({ config: testConfig({ statsEnabled: true }) });
  ensureSeed(s.db, s.cfg, Date.now());
  const routes = {};
  registerMarketingAdminRoutes({ get: (u, o, fn) => { routes[u] = fn; } }, { config: s.cfg, db: s.db, requireAdmin() {}, now: Date.now });
  marketing = routes['/api/admin/marketing/overview'];
  srv = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x');
    const json = (o, st = 200) => { r.writeHead(st, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
    const file = (f, t) => { r.writeHead(200, { 'Content-Type': t }); r.end(fs.readFileSync(path.join(ROOT, f))); };
    if (u.pathname === '/') return file('index.html', 'text/html; charset=utf-8');
    if (['/stats-consent.js', '/stats-collect.js', '/vectis-ads.js', '/admin-stats.js', '/admin-inline.js', '/admin-panel.js'].includes(u.pathname)) return file(u.pathname.slice(1), 'text/javascript');
    if (u.pathname === '/api/site/content') return json({ ok: true, stats: true, content: { categories: { items: [] }, places: { items: [], hideBuiltin: true } } });
    if (u.pathname === '/api/admin/auth/session') return json({ ok: true, authenticated: false });
    if (u.pathname === '/api/stats/e') { r.writeHead(204); return r.end(); }
    if (u.pathname === '/api/quotes' && q.method === 'POST') return json({ ok: true, id: OK, token: 't', status: 'received' });
    if (u.pathname === '/api/quotes/' + OK + '/finalize') return json({ ok: true, status: 'sent', id: OK });
    if (u.pathname === '/api/quotes/' + FAIL + '/finalize') return json({ ok: false }, 503);
    if (u.pathname === '/api/admin/stats/overview' || u.pathname === '/api/admin/marketing/overview') {
      const today = dayOf(Date.now());
      const range = resolveRange({ range: u.searchParams.get('range'), from: u.searchParams.get('from'), to: u.searchParams.get('to') }, today);
      if (range.error) return json({ ok: false, message: range.error }, 400);
      if (u.pathname.includes('marketing')) {
        const rep = { headers: {}, header() { return this; }, code() { return this; }, send() { return this; } };
        return marketing({ query: Object.fromEntries(u.searchParams) }, rep).then((b) => json(b));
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

async function open({ ads, viewport = { width: 1280, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport });
  const google = [];
  await ctx.route(/googletagmanager\.com|google\.com|doubleclick\.net|googleadservices\.com/, (route) => { google.push(route.request().url()); route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }); });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  if (ads) await p.addInitScript((c) => { localStorage.setItem('vectis_ads_consent', JSON.stringify({ v: 1, c, t: Date.now() })); localStorage.setItem('vectis_stats_consent', JSON.stringify({ v: 1, c: 'denied', t: Date.now() })); }, ads);
  await p.goto(base + '/'); await p.waitForTimeout(500);
  return { ctx, p, google, errors };
}
// Reproduit les appels exacts du formulaire (qjson : POST /api/quotes puis POST /api/quotes/:id/finalize) avec le VRAI fetch de la page.
const finalize = (p, id) => p.evaluate((i) => qjson('/api/quotes/' + i + '/finalize', { token: 't' }).then((r) => r.status), id);
const conversions = (p) => p.evaluate(() => (window.dataLayer || []).map((a) => Array.from(a)).filter((e) => e[0] === 'event' && e[1] === 'conversion'));

test('sans choix ni consentement : aucune requête vers Google, aucune conversion, le formulaire fonctionne', async () => {
  const { ctx, p, google, errors } = await open();
  assert.equal(await p.evaluate(() => qjson('/api/quotes', { x: 1 }).then((r) => r.status)), 200);
  assert.equal(await finalize(p, OK), 200);
  await p.waitForTimeout(300);
  assert.deepEqual(google, []);
  assert.deepEqual(await conversions(p), []);
  assert.equal(await p.evaluate(() => !!document.getElementById('vectis-gtag')), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('consentement publicitaire accordé : une étiquette, une conversion après la confirmation du serveur, aucun doublon, aucune sur erreur', async () => {
  const { ctx, p, google, errors } = await open({ ads: 'granted' });
  assert.equal(google.filter((u) => /gtag\/js\?id=AW-18603243487/.test(u)).length, 1, 'gtag.js demandé une fois');
  assert.equal(await finalize(p, FAIL), 503); await p.waitForTimeout(200);
  assert.deepEqual(await conversions(p), [], 'erreur serveur : aucune conversion');
  assert.equal(await finalize(p, OK), 200); await p.waitForTimeout(300);
  let c = await conversions(p);
  assert.equal(c.length, 1);
  assert.deepEqual(c[0][2], { send_to: 'AW-18603243487/rBixCO7J-8EdEN_v26ZF', value: 1, currency: 'EUR', transaction_id: OK });
  assert.equal(await finalize(p, OK), 200); await p.waitForTimeout(300);
  assert.equal((await conversions(p)).length, 1, 'renvoi de la requête : pas de doublon');
  await p.reload(); await p.waitForTimeout(500);
  assert.equal(await finalize(p, OK), 200); await p.waitForTimeout(300);
  assert.deepEqual(await conversions(p), [], 'après rechargement (même onglet) : pas de seconde conversion pour la même demande');
  assert.equal(await p.evaluate(() => document.querySelectorAll('script[src*="googletagmanager"]').length), 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('consentement refusé : Google n’est jamais contacté même après un envoi réussi', async () => {
  const { ctx, p, google } = await open({ ads: 'denied' });
  assert.equal(await finalize(p, OK), 200); await p.waitForTimeout(300);
  assert.deepEqual(google, []);
  assert.deepEqual(await conversions(p), []);
  await ctx.close();
});

test('panneau de choix : Tout refuser refuse audience ET publicité ; Tout accepter les accepte et charge l’étiquette ; DNT bloque tout', async () => {
  let { ctx, p, google } = await open();
  await p.waitForSelector('#vcBar');
  assert.match(await p.textContent('#vcBar .vc-tx'), /Google Ads/);
  await p.click('#vcNo'); await p.waitForTimeout(300);
  assert.deepEqual(await p.evaluate(() => ['vectis_stats_consent', 'vectis_ads_consent'].map((k) => JSON.parse(localStorage.getItem(k)).c)), ['denied', 'denied']);
  assert.deepEqual(google, []);
  await ctx.close();
  ({ ctx, p, google } = await open());
  await p.waitForSelector('#vcBar'); await p.click('#vcYes'); await p.waitForTimeout(500);
  assert.deepEqual(await p.evaluate(() => ['vectis_stats_consent', 'vectis_ads_consent'].map((k) => JSON.parse(localStorage.getItem(k)).c)), ['granted', 'granted']);
  assert.equal(google.filter((u) => /gtag\/js/.test(u)).length, 1, 'étiquette chargée seulement après le clic');
  await ctx.close();
  ({ ctx, p, google } = await open());
  await p.evaluate(() => window.VectisConsent.ads.set('granted'));   // choix 'accordé' puis DNT : le signal l'emporte
  await ctx.close();
  const dntCtx = await browser.newContext({ extraHTTPHeaders: { DNT: '1' } });
  const dp = await dntCtx.newPage();
  await dp.addInitScript(() => { Object.defineProperty(navigator, 'doNotTrack', { value: '1' }); localStorage.setItem('vectis_ads_consent', JSON.stringify({ v: 1, c: 'granted', t: Date.now() })); });
  const seen = []; await dntCtx.route(/googletagmanager/, (r) => { seen.push(1); r.abort(); });
  await dp.goto(base + '/'); await dp.waitForTimeout(500);
  assert.deepEqual(seen, [], 'DNT : aucune requête vers Google, même avec un ancien consentement');
  assert.equal(await dp.$('#vcBar'), null, 'aucun bandeau avec DNT');
  await dntCtx.close();
});

async function openAdmin(viewport) {
  const ctx = await browser.newContext({ viewport });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(base + '/'); await p.waitForTimeout(300);
  await p.addScriptTag({ url: '/admin-stats.js' });
  await p.evaluate(() => window.VectisStats.open({ csrf: () => 'x', toast() {}, unauthorized() {} }, { today: new Date().toISOString().slice(0, 10) }));
  await p.waitForSelector('#vst .vst-kpi', { timeout: 8000 });
  return { ctx, p, errors };
}

test('tableau de bord : onglets Statistiques / Marketing & Publicité, indicateurs classés par source, rien d’inventé, vue Statistiques intacte', async () => {
  const { ctx, p, errors } = await openAdmin({ width: 1280, height: 900 });
  const tabs = await p.$$eval('#vst .vst-tab', (a) => a.map((b) => [b.textContent, b.getAttribute('aria-selected')]));
  assert.deepEqual(tabs, [['Statistiques', 'true'], ['Marketing & Publicité', 'false']]);
  const before = await p.textContent('#vst .vst-body');
  assert.match(before, /Visiteurs \(visiteurs-jours\)/);
  await p.click('#vst .vst-tab:nth-child(2)');
  await p.waitForFunction(() => /Étiquette Google Ads AW-18603243487/.test(document.querySelector('#vst .vst-body').textContent));
  assert.equal(await p.textContent('#vst-t span'), 'Marketing & Publicité');
  const txt = await p.textContent('#vst .vst-body');
  for (const l of ['Visites provenant de Google Ads', 'Visiteurs du site', 'Sessions', 'Clics sur les annonces', 'Impressions des annonces', 'Demandes de devis reçues', 'Conversions enregistrées par Google Ads', 'Taux de conversion', 'Investissement publicitaire', 'Coût par clic (CPC)', 'Coût par conversion', 'Données VECTIS', 'Google Ads API à connecter', 'Attribution à activer']) assert.ok(txt.includes(l), l);
  const na = await p.$$eval('#vst .vst-kpi.na', (a) => a.length);
  assert.equal(na, 7, 'sept indicateurs non disponibles, aucun chiffre inventé');
  assert.ok(await p.$('#vst .vst-box svg'), 'graphiques présents');
  await p.click('#vst .vst-chip:nth-child(2)');   // 7 jours : mêmes filtres que Statistiques
  await p.waitForTimeout(500);
  assert.match(await p.textContent('#vst .vst-body'), /Étiquette Google Ads/);
  await p.click('#vst .vst-tab:nth-child(1)');
  await p.waitForFunction(() => /Visiteurs \(visiteurs-jours\)/.test(document.querySelector('#vst .vst-body').textContent));
  assert.equal(await p.textContent('#vst-t span'), 'Statistiques');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('tableau de bord Marketing : sur mobile, pas de défilement horizontal', async () => {
  const { ctx, p, errors } = await openAdmin({ width: 390, height: 800 });
  await p.click('#vst .vst-tab:nth-child(2)');
  await p.waitForFunction(() => /Étiquette Google Ads/.test(document.querySelector('#vst .vst-body').textContent));
  const w = await p.evaluate(() => { const c = document.querySelector('#vst .vst-card'); return [c.scrollWidth, c.clientWidth, document.documentElement.scrollWidth, document.documentElement.clientWidth]; });
  assert.ok(w[0] <= w[1] + 1 && w[2] <= w[3] + 1, JSON.stringify(w));
  if (process.env.SHOTS_DIR) await p.screenshot({ path: path.join(process.env.SHOTS_DIR, 'marketing-mobile.png'), fullPage: false });
  assert.deepEqual(errors, []);
  await ctx.close();
});
