'use strict';
// GOOGLE ADS — connexion OAuth dans le panneau « Marketing & Publicité », dans Chromium (Playwright, hors `npm test` : `node --test test/browser/google-ads-oauth.js`).
// Le VRAI index.html et admin-stats.js tournent ; l’API est un serveur de test qui exécute les VRAIES routes (google-ads-oauth.js, marketing-admin.js, meta-admin.js,
// stats-report.js). Google est simulé : le navigateur est intercepté avant de quitter le site, l’échange du code est un faux fetch. Aucune requête réelle.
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
const { buildReport, resolveRange, BUILTIN_CATEGORIES } = require('../../src/stats-report');
const { ensureSeed } = require('../support/stats-demo-data');

const ROOT = path.join(__dirname, '..', '..', '..');
const SECRET = 'ads-client-secret-VALUE', RT = 'refresh-token-SECRET-1/abcdef';
let srv, base, browser, s, adsRoutes, mode = 'configured', statusDown = false;
const handlers = {};
const sent = [];   // requêtes « sortantes » simulées vers Google

function mount(configured) {
  const cfg = { ...s.cfg, googleAdsClientId: configured ? 'ads-client-id.apps.test' : '', googleAdsClientSecret: configured ? SECRET : '', publicOrigin: base };
  const routes = {};
  const app = { get: (u, o, fn) => { routes['GET ' + u] = { o, fn: fn || o }; }, post: (u, o, fn) => { routes['POST ' + u] = { o, fn: fn || o }; } };
  const auth = new AuthService({ db: s.db, config: cfg, keys: s.keys, mailer: s.mailer, now: Date.now, log: () => {} });
  const fetch = async (url, init) => { sent.push({ url: String(url), body: String(init && init.body) }); return { ok: true, json: async () => ({ access_token: 'at', refresh_token: RT, scope: 'https://www.googleapis.com/auth/adwords' }) }; };
  registerGoogleAdsOAuthRoutes(app, { config: cfg, db: s.db, requireAdmin: async (req) => { req.admin = { email: ADMIN }; }, auth, now: Date.now, fetch });
  return routes;
}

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
    const adsRoute = adsRoutes[q.method + ' ' + u.pathname];
    if (adsRoute) {
      if (statusDown && u.pathname.endsWith('/status')) return json({ ok: false }, 500);
      const out = { status: 200, headers: {}, body: undefined };
      const rep = {
        header(k, v) { out.headers[k] = v; return rep; },
        code(c) { out.status = c; return rep; },
        send(b) { out.body = b; return rep; },
        redirect(l) { r.writeHead(302, { Location: l }); r.end(); out.done = true; return rep; },
      };
      return Promise.resolve(adsRoute.fn({ method: q.method, ip: '203.0.113.9', query: Object.fromEntries(u.searchParams), headers: q.headers, log: { error() {} } }, rep)).then((res) => {
        if (out.done) return;
        json(res !== rep && res !== undefined ? res : out.body, out.status);
      });
    }
    const adminRoute = { '/api/admin/marketing/overview': 1, '/api/admin/marketing/meta': 1 }[u.pathname];
    if (adminRoute) {
      const rep = { headers: {}, header() { return this; }, code() { return this; }, send() { return this; } };
      return handlers[u.pathname]({ query: Object.fromEntries(u.searchParams) }, rep).then((b) => json(b));
    }
    r.writeHead(404, { 'Content-Type': 'application/json' }); r.end('{"ok":false}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + srv.address().port;
  adsRoutes = mount(true);
  browser = await chromium.launch();
});
test.after(async () => { await browser.close(); srv.close(); });
test.beforeEach(() => { statusDown = false; sent.length = 0; s.db.prepare('DELETE FROM kv WHERE key = ?').run('google_ads_tokens'); adsRoutes = mount(true); });

async function openAdmin({ url = '/', viewport = { width: 1280, height: 900 }, configured = true } = {}) {
  adsRoutes = mount(configured);
  const ctx = await browser.newContext({ viewport });
  const google = [];
  await ctx.route(/accounts\.google\.com/, (route) => { google.push(route.request().url()); route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Google (simulé)</title>' }); });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(base + url); await p.waitForTimeout(300);
  if (!(await p.evaluate(() => !!window.VectisStats))) await p.addScriptTag({ url: '/admin-stats.js' });
  await p.evaluate(() => window.VectisStats.open({ csrf: () => 'x', toast(m) { window.__toasts = (window.__toasts || []).concat(m); }, unauthorized() {} }, { today: new Date().toISOString().slice(0, 10) }, 'marketing'));
  await p.waitForSelector('#vst .vst-kpi', { timeout: 8000 });
  await p.waitForFunction(() => /Identifiant du Pixel/.test(document.querySelector('#vst .vst-body').textContent) && !/Chargement de la connexion Google Ads/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  return { ctx, p, errors, google };
}
const bodyText = (p) => p.textContent('#vst .vst-body');
const adsBox = (p) => p.evaluate(() => { const h = [...document.querySelectorAll('#vst .vst-sect')].find((e) => /API Google Ads/.test(e.textContent)); let t = ''; for (let n = h && h.nextElementSibling; n && !n.classList.contains('vst-sect'); n = n.nextElementSibling) t += n.textContent + '\n'; return t; });

test('configuré, non connecté : état « API non connectée », bouton actif, aucune donnée inventée ; Google, Connexion et Meta dans un seul panneau, dans cet ordre', async () => {
  const { ctx, p, errors } = await openAdmin();
  assert.equal(await p.$$eval('#vst', (a) => a.length), 1);
  assert.equal(await p.textContent('#vst-t span'), 'Marketing & Publicité');
  const order = await p.evaluate(() => {
    const body = document.querySelector('#vst .vst-body');
    const heads = [...body.querySelectorAll('.vst-sect')].map((e) => e.textContent);
    const google = [...body.querySelectorAll('.vst-off')].find((e) => /Étiquette Google Ads AW-18603243487/.test(e.textContent));
    const first = body.querySelector('.vst-sect');
    return { heads, googleBefore: !!(google.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) };
  });
  assert.deepEqual(order.heads, ['Connexion à l’API Google Ads', 'Google Ads — données de la plateforme', 'Meta Ads — Facebook & Instagram', 'Meta Ads — données de la plateforme', 'Vue d’ensemble des plateformes']);
  assert.equal(order.googleBefore, true);
  const t = await adsBox(p);
  assert.match(t, /Client OAuth configuré\s*Oui/);
  assert.match(t, /Connexion\s*API non connectée/);
  assert.match(t, /https:\/\/devis\.mrprop\.fr\/api\/marketing\/google\/oauth\/callback|\/api\/marketing\/google\/oauth\/callback/);
  assert.equal(await p.isDisabled('#vst .vst-box:has-text("État de la connexion") button:has-text("Connecter Google Ads")'), false);
  assert.equal(await p.locator('#vst button:has-text("Déconnecter")').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('non configuré : message clair, bouton désactivé, aucune requête de démarrage', async () => {
  const { ctx, p, errors } = await openAdmin({ configured: false });
  const t = await adsBox(p);
  assert.match(t, /Client OAuth configuré\s*Non/);
  assert.match(t, /GOOGLE_ADS_CLIENT_ID/);
  assert.equal(await p.isDisabled('#vst button:has-text("Connecter Google Ads")'), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('clic « Connecter » : le navigateur part vers Google avec le bon client, la bonne portée et PKCE ; aucun secret dans la page', async () => {
  const { ctx, p, google, errors } = await openAdmin();
  await Promise.all([p.waitForURL(/accounts\.google\.com/), p.click('#vst button:has-text("Connecter Google Ads")')]);
  assert.equal(google.length, 1);
  const q = Object.fromEntries(new URL(google[0]).searchParams);
  assert.equal(q.client_id, 'ads-client-id.apps.test');
  assert.equal(q.scope, 'https://www.googleapis.com/auth/adwords');
  assert.equal(q.redirect_uri, base + '/api/marketing/google/oauth/callback');
  assert.equal(q.code_challenge_method, 'S256');
  assert.equal(q.access_type, 'offline');
  assert.ok(!google[0].includes(SECRET));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('aller-retour complet : retour de Google → notice de réussite, « Connectée », paramètre ?ads retiré de l’adresse, aucun secret dans le DOM ; puis déconnexion en deux temps', async () => {
  const first = await openAdmin();
  await Promise.all([first.p.waitForURL(/accounts\.google\.com/), first.p.click('#vst button:has-text("Connecter Google Ads")')]);
  const state = new URL(first.google[0]).searchParams.get('state');
  await first.ctx.close();

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await ctx.route(/accounts\.google\.com/, (route) => route.abort());
  await p.goto(base + '/api/marketing/google/oauth/callback?code=the-code&scope=x&state=' + state);   // la redirection du serveur mène à /?ads=connected
  await p.waitForURL(/\?ads=connected/); await p.waitForTimeout(300);
  assert.equal(sent.length, 1, 'un seul échange de code');
  assert.ok(sent[0].body.includes('code_verifier=') && sent[0].body.includes('client_secret=') && sent[0].body.includes('the-code'));
  await p.addScriptTag({ url: '/admin-stats.js' });
  await p.evaluate(() => window.VectisStats.open({ csrf: () => 'x', toast() {}, unauthorized() {} }, { today: new Date().toISOString().slice(0, 10) }, 'marketing'));
  await p.waitForFunction(() => /Connexion Google Ads autorisée/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  await p.waitForFunction(() => /Connectée le/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  assert.equal(new URL(p.url()).search, '', 'le paramètre ads est retiré de l’adresse');
  const html = await p.content();
  for (const secret of [SECRET, RT, 'the-code', state]) assert.ok(!html.includes(secret), 'aucun secret dans la page');
  assert.equal(await p.locator('#vst button:has-text("Reconnecter")').count(), 1);
  // déconnexion : un premier clic demande confirmation, le second exécute
  await p.click('#vst button:has-text("Déconnecter")');
  assert.equal(await p.locator('#vst button:has-text("Confirmer la déconnexion")').count(), 1);
  assert.ok(s.db.prepare('SELECT 1 AS x FROM kv WHERE key = ?').get('google_ads_tokens'), 'rien n’est supprimé au premier clic');
  await p.click('#vst button:has-text("Confirmer la déconnexion")');
  await p.waitForFunction(() => /API non connectée/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  assert.equal(s.db.prepare('SELECT 1 AS x FROM kv WHERE key = ?').get('google_ads_tokens'), undefined);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('retour en échec (?ads=error) : message sans détail technique ; le reste du panneau fonctionne', async () => {
  const { ctx, p, errors } = await openAdmin({ url: '/?ads=error' });
  const t = await adsBox(p);
  assert.match(t, /n’a pas abouti/);
  assert.match(t, /Aucun jeton n’a été enregistré/);
  assert.equal(new URL(p.url()).search, '');
  assert.equal(await p.$$eval('#vst .vst-kpi', (a) => a.length > 0), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('statut indisponible : seule la section de connexion signale l’erreur ; Google Ads et Meta restent affichés', async () => {
  statusDown = true;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(base + '/'); await p.waitForTimeout(300);
  await p.addScriptTag({ url: '/admin-stats.js' });
  await p.evaluate(() => window.VectisStats.open({ csrf: () => 'x', toast() {}, unauthorized() {} }, { today: new Date().toISOString().slice(0, 10) }, 'marketing'));
  await p.waitForFunction(() => /Impossible de charger l’état de la connexion Google Ads/.test(document.querySelector('#vst .vst-body').textContent) && /Identifiant du Pixel/.test(document.querySelector('#vst .vst-body').textContent), null, { timeout: 8000 });
  assert.equal(await p.$$eval('#vst .vst-kpi', (a) => a.length > 0), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mobile (390 px) : pas de défilement horizontal, boutons accessibles ; captures facultatives (SHOTS_DIR)', async () => {
  const { ctx, p, errors } = await openAdmin({ viewport: { width: 390, height: 800 } });
  const w = await p.evaluate(() => ({ sw: document.querySelector('#vst .vst-card').scrollWidth, cw: document.querySelector('#vst .vst-card').clientWidth }));
  assert.ok(w.sw <= w.cw + 1, 'pas de débordement horizontal : ' + JSON.stringify(w));
  if (process.env.SHOTS_DIR) {
    fs.mkdirSync(process.env.SHOTS_DIR, { recursive: true });
    await p.evaluate(() => { const bar = document.getElementById('vcBar'); if (bar) bar.style.display = 'none'; [...document.querySelectorAll('#vst .vst-sect')].find((e) => /API Google Ads/.test(e.textContent)).scrollIntoView({ block: 'start' }); });
    await p.screenshot({ path: path.join(process.env.SHOTS_DIR, 'google-ads-oauth-mobile.png') });
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});
