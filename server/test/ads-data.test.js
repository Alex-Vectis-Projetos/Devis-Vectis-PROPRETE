'use strict';

// ADS DATA — données réelles Google Ads (GAQL) et Meta (insights) : formes de requêtes, calculs, états, erreurs, délais, cache, secrets.
// Le VRAI module ads-data.js ; les plateformes sont simulées (réponses au format documenté de chaque API) : aucune requête réelle.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { testConfig } = require('./helpers');
const { registerAdsDataRoutes, ADS_DATA_TIMEOUT_MS } = require('../src/ads-data');

const DEV = 'DEVELOPER-TOKEN-SECRET', AT = 'ya29.ACCESS-TOKEN-SECRET', META = 'EAAMETA-TOKEN-SECRET';
const requireAdmin = async (req, reply) => { if (req.headers.cookie !== 'ok') return reply.code(401).send({ ok: false }); };
const GURL = 'https://googleads.googleapis.com/v25/customers/1234567890/googleAds:search';

function boot({ cfg = {}, connected = true, tokenError = null, timeoutMs } = {}) {
  const calls = [];
  const state = { router: () => ({ status: 200, json: {} }), hang: false };
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (state.hang) return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted ' + init.headers.Authorization), { name: 'AbortError' }))));
    const r = state.router(String(url), init);
    return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.json };
  };
  const clock = { t: Date.parse('2026-12-02T12:00:00Z') };
  const config = testConfig({ googleAdsClientId: 'ads-client', googleAdsClientSecret: 'ads-secret', googleAdsDeveloperToken: DEV, googleAdsCustomerId: '1234567890', googleAdsLoginCustomerId: '9876543210', googleAdsApiVersion: 'v25',
    metaAdsAccessToken: META, metaAdsAccountId: '555666777', metaGraphVersion: 'v25.0', ...cfg });
  const googleAds = { isConnected: () => connected, accessToken: async () => { if (tokenError) throw Object.assign(new Error(tokenError), { code: tokenError }); return AT; } };
  const routes = {};
  registerAdsDataRoutes({ get: (u, o, fn) => { routes[u] = { o, fn }; } }, { config, requireAdmin, googleAds, now: () => clock.t, fetch, ...(timeoutMs ? { timeoutMs } : {}) });
  const logs = [];
  async function get(url, query = {}, cookie = 'ok') {
    const route = routes[url];
    const out = { status: 200, body: undefined, done: false };
    const rep = { header() { return rep; }, code(c) { out.status = c; return rep; }, send(b) { out.body = b; out.done = true; return rep; } };
    const req = { method: 'GET', query, headers: { cookie }, log: { warn: (o) => logs.push(JSON.stringify(o)) } };
    await route.o.preHandler(req, rep);
    if (out.done) return out;
    const r = await route.fn(req, rep);
    if (r !== rep && r !== undefined) out.body = r;
    return out;
  }
  return { routes, calls, state, clock, get, logs, config };
}
const sub = (body, needle) => String(body.query).includes(needle);
const gres = (rows, next) => ({ status: 200, json: { results: rows, ...(next ? { nextPageToken: next } : {}) } });

function googleRouter() {
  return (url, init) => {
    const body = JSON.parse(init.body);
    if (sub(body, 'FROM customer')) return gres([{ customer: { currencyCode: 'EUR', descriptiveName: 'VECTIS', timeZone: 'Europe/Paris' } }]);
    if (sub(body, "campaign.status = 'ENABLED'")) return gres([{ campaign: { id: '1' } }, { campaign: { id: '2' } }]);
    // page 1 then page 2 (pagination)
    if (!body.pageToken) return gres([{ campaign: { id: '1', name: 'Nettoyage Paris', status: 'ENABLED' }, metrics: { impressions: '1000', clicks: '50', costMicros: '25000000', conversions: 5 } }], 'P2');
    return gres([{ campaign: { id: '2', name: 'Bureaux', status: 'PAUSED' }, metrics: { impressions: '3000', clicks: '0', costMicros: '5000000', conversions: 0 } }]);
  };
}

test('routes : administrateur seulement (401 sans session), jamais de cache navigateur', async () => {
  const b = boot();
  for (const u of ['/api/admin/marketing/google/ads', '/api/admin/marketing/meta/ads']) {
    assert.equal(b.routes[u].o.preHandler, requireAdmin);
    assert.equal((await b.get(u, {}, 'forged')).status, 401);
  }
  assert.equal(b.calls.length, 0);
  assert.equal((await b.get('/api/admin/marketing/google/ads', { range: 'nope' })).status, 400);
  assert.equal((await b.get('/api/admin/marketing/meta/ads', { range: 'custom', from: '2026-12-05', to: '2026-12-01' })).status, 400);
  assert.equal(b.calls.length, 0);
  assert.equal(ADS_DATA_TIMEOUT_MS, 10000);
});

test('Google : configuration incomplète → liste exacte de ce qui manque, aucun appel', async () => {
  const b = boot({ cfg: { googleAdsDeveloperToken: '', googleAdsCustomerId: '' } });
  const r = (await b.get('/api/admin/marketing/google/ads', { range: '7d' })).body;
  assert.equal(r.state, 'not_configured');
  assert.equal(r.missing.length, 2);
  assert.match(r.missing.join(' '), /GOOGLE_ADS_DEVELOPER_TOKEN/);
  assert.match(r.missing.join(' '), /GOOGLE_ADS_CUSTOMER_ID/);
  assert.equal(r.totals, undefined, 'aucun chiffre');
  const none = boot({ cfg: { googleAdsClientId: '', googleAdsClientSecret: '' } });
  assert.equal((await none.get('/api/admin/marketing/google/ads')).body.state, 'not_configured');
  const same = boot({ cfg: { googleAdsClientId: 'client-id' } });   // même client que Gmail
  assert.equal((await same.get('/api/admin/marketing/google/ads')).body.state, 'not_configured');
  assert.equal(b.calls.length + none.calls.length + same.calls.length, 0);
});

test('Google : configuré mais non connecté → « not_connected », aucun appel', async () => {
  const b = boot({ connected: false });
  const r = (await b.get('/api/admin/marketing/google/ads')).body;
  assert.equal(r.state, 'not_connected');
  assert.equal(r.totals, undefined);
  assert.equal(b.calls.length, 0);
});

test('Google : requêtes GAQL, en-têtes, pagination, agrégation et ratios recalculés (jamais de moyenne de moyennes)', async () => {
  const b = boot();
  b.state.router = googleRouter();
  const out = (await b.get('/api/admin/marketing/google/ads', { range: 'custom', from: '2026-11-01', to: '2026-11-30' })).body;
  assert.equal(out.state, 'ok');
  assert.equal(b.calls.length, 4, 'client + campagnes (2 pages) + actives');
  for (const c of b.calls) {
    assert.equal(c.url, GURL);
    assert.equal(c.init.method, 'POST');
    assert.equal(c.init.headers.Authorization, 'Bearer ' + AT);
    assert.equal(c.init.headers['developer-token'], DEV);
    assert.equal(c.init.headers['login-customer-id'], '9876543210');
    assert.ok(c.init.signal, 'délai d’annulation');
  }
  const camp = b.calls.map((c) => JSON.parse(c.init.body)).filter((q) => sub(q, 'FROM campaign WHERE segments.date'));
  assert.equal(camp.length, 2);
  assert.match(camp[0].query, /BETWEEN '2026-11-01' AND '2026-11-30'/);
  assert.match(camp[0].query, /metrics\.cost_micros/);
  assert.equal(camp[1].pageToken, 'P2');
  assert.deepEqual(out.range, { from: '2026-11-01', to: '2026-11-30', days: 30 });
  assert.deepEqual(out.account, { id: '1234567890', name: 'VECTIS', currency: 'EUR', timeZone: 'Europe/Paris' });
  assert.deepEqual(out.totals, { spend: 30, impressions: 4000, clicks: 50, ctr: 0.0125, cpc: 0.6, cpm: 7.5, conversions: 5, costPerConversion: 6 });
  assert.equal(out.activeCampaigns, 2);
  assert.equal(out.campaigns[1].cpc, null, 'zéro clic : CPC non disponible, jamais 0 ni infini');
  assert.equal(out.campaigns[1].costPerConversion, null);
  assert.equal(out.campaigns[0].costPerConversion, 5);
  assert.equal(out.fetchedAt, b.clock.t);
  assert.equal(out.source, 'Google Ads API');
  const raw = JSON.stringify(out);
  for (const secret of [DEV, AT, 'ads-secret']) assert.ok(!raw.includes(secret), 'aucun secret dans la réponse');
});

test('Google : sans compte gestionnaire, pas d’en-tête login-customer-id', async () => {
  const b = boot({ cfg: { googleAdsLoginCustomerId: '' } });
  b.state.router = googleRouter();
  await b.get('/api/admin/marketing/google/ads');
  assert.ok(b.calls.every((c) => !('login-customer-id' in c.init.headers)));
});

test('Google : erreurs de l’API → code clair, message français, jamais le corps de la réponse, ni jeton, ni secret', async () => {
  const det = (code) => ({ error: { status: 'PERMISSION_DENIED', message: 'LEAKED-BODY ' + AT, details: [{ errors: [{ errorCode: code }] }] } });
  const cases = [
    [{ status: 401, json: { error: { status: 'UNAUTHENTICATED', message: 'LEAKED-BODY' } } }, 'auth'],
    [{ status: 403, json: det({ authorizationError: 'DEVELOPER_TOKEN_NOT_APPROVED' }) }, 'developer_token'],
    [{ status: 403, json: det({ authorizationError: 'USER_PERMISSION_DENIED' }) }, 'permission'],
    [{ status: 400, json: det({ requestError: 'INVALID_CUSTOMER_ID' }) }, 'customer'],
    [{ status: 429, json: { error: {} } }, 'rate_limited'],
    [{ status: 503, json: {} }, 'unavailable'],
    [{ status: 400, json: { error: { message: 'LEAKED-BODY' } } }, 'api_error'],
  ];
  for (const [resp, code] of cases) {
    const b = boot();
    b.state.router = () => resp;
    const r = (await b.get('/api/admin/marketing/google/ads')).body;
    assert.equal(r.state, 'error', code);
    assert.equal(r.code, code);
    assert.ok(r.message && /[a-zé]/.test(r.message));
    assert.equal(r.totals, undefined, 'aucun chiffre en cas d’erreur');
    const all = JSON.stringify(r) + b.logs.join('');
    for (const leak of ['LEAKED-BODY', AT, DEV, 'ads-secret']) assert.ok(!all.includes(leak), code + ' ne divulgue pas ' + leak);
  }
  for (const [err, code] of [['auth_expired', 'auth'], ['auth_failed', 'auth'], ['not_connected', 'not_connected']]) {
    const b = boot({ tokenError: err });
    assert.equal((await b.get('/api/admin/marketing/google/ads')).body.code, code, err);
  }
});

test('Google : API qui ne répond pas → annulée au délai, « unavailable », sans fuite', async () => {
  const b = boot({ timeoutMs: 40 });
  b.state.hang = true;
  const t0 = Date.now();
  const r = (await b.get('/api/admin/marketing/google/ads')).body;
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(r.state, 'error');
  assert.equal(r.code, 'unavailable');
  await new Promise((res) => setTimeout(res, 120));   // les appels parallèles échouent à quelques ms d'écart
  assert.ok(b.calls.every((c) => c.init.signal.aborted));
  assert.ok(!(JSON.stringify(r) + b.logs.join('')).includes(AT));
});

test('cache : 5 min en mémoire ; « actualiser » ne contourne le cache qu’après 20 s ; une erreur n’est pas mise en cache', async () => {
  const b = boot();
  b.state.router = googleRouter();
  const q = { range: '7d' };
  const first = (await b.get('/api/admin/marketing/google/ads', q)).body;
  const n = b.calls.length;
  const second = (await b.get('/api/admin/marketing/google/ads', q)).body;
  assert.equal(b.calls.length, n, 'servi depuis le cache');
  assert.equal(second.cached, true);
  assert.equal(second.fetchedAt, first.fetchedAt);
  await b.get('/api/admin/marketing/google/ads', { ...q, refresh: '1' });
  assert.equal(b.calls.length, n, 'actualiser trop tôt : cache');
  b.clock.t += 25 * 1000;
  await b.get('/api/admin/marketing/google/ads', { ...q, refresh: '1' });
  assert.equal(b.calls.length, 2 * n, 'actualiser après 20 s : nouvel appel');
  b.clock.t += 6 * 60 * 1000;
  await b.get('/api/admin/marketing/google/ads', q);
  assert.equal(b.calls.length, 3 * n, 'cache expiré');
  const e = boot();
  e.state.router = () => ({ status: 503, json: {} });
  await e.get('/api/admin/marketing/google/ads');
  const k = e.calls.length;
  e.state.router = googleRouter();
  assert.equal((await e.get('/api/admin/marketing/google/ads')).body.state, 'ok', 'l’erreur précédente n’est pas rejouée');
  assert.ok(e.calls.length > k);
});

// ---------------------------------------------------------------- Meta
const act = (o) => ({ impressions: '10000', reach: '6000', clicks: '200', spend: '80.50', cpm: '8.05', cpc: '0.4025', ctr: '2', actions: [{ action_type: 'link_click', value: '180' }, { action_type: 'lead', value: '4' }, { action_type: 'landing_page_view', value: '150' }], ...o });
function metaRouter(over = {}) {
  return (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/act_555666777') ) return { status: 200, json: { name: 'VECTIS Ads', currency: 'EUR', timezone_name: 'Europe/Paris', account_status: 1 } };
    if (u.pathname.endsWith('/campaigns')) return over.campaigns || { status: 200, json: { data: [{ effective_status: 'ACTIVE' }, { effective_status: 'PAUSED' }] } };
    if (u.pathname.endsWith('/insights')) {
      if (u.searchParams.get('level') === 'account') return { status: 200, json: { data: [act({ frequency: '1.67' })] } };
      if (!u.searchParams.get('after')) return { status: 200, json: { data: [act({ campaign_id: 'c1', campaign_name: 'Meta Paris' })], paging: { cursors: { after: 'CUR2' }, next: 'https://x' } } };
      return { status: 200, json: { data: [act({ campaign_id: 'c2', campaign_name: 'Meta Lyon', actions: undefined, spend: '0', cpc: undefined })] } };
    }
    if (u.pathname.endsWith('/me/adaccounts')) return { status: 200, json: { data: [{ account_id: '555666777', name: 'VECTIS Ads', account_status: 1, currency: 'EUR' }] } };
    return { status: 404, json: {} };
  };
}

test('Meta : sans jeton → « not_configured » avec ce qui manque ; jeton sans compte → liste des comptes accessibles', async () => {
  const none = boot({ cfg: { metaAdsAccessToken: '' } });
  const r = (await none.get('/api/admin/marketing/meta/ads')).body;
  assert.equal(r.state, 'not_configured');
  assert.match(r.missing.join(' '), /META_ADS_ACCESS_TOKEN/);
  assert.equal(none.calls.length, 0);
  const noAcct = boot({ cfg: { metaAdsAccountId: '' } });
  noAcct.state.router = metaRouter();
  const s = (await noAcct.get('/api/admin/marketing/meta/ads')).body;
  assert.equal(s.state, 'needs_account');
  assert.deepEqual(s.accounts, [{ id: '555666777', name: 'VECTIS Ads', currency: 'EUR', status: 'ACTIVE' }]);
  assert.equal(s.totals, undefined);
});

test('Meta : requêtes (version, compte, période, niveau, jeton en en-tête et jamais dans l’URL), pagination, résultats = leads, ratios de Meta', async () => {
  const b = boot();
  b.state.router = metaRouter();
  const out = (await b.get('/api/admin/marketing/meta/ads', { range: 'custom', from: '2026-11-01', to: '2026-11-30', level: 'adset' })).body;
  assert.equal(out.state, 'ok');
  assert.equal(out.level, 'adset');
  for (const c of b.calls) {
    assert.ok(c.url.startsWith('https://graph.facebook.com/v25.0/act_555666777'), c.url);
    assert.equal(c.init.headers.Authorization, 'Bearer ' + META);
    assert.ok(!c.url.includes(META) && !c.url.includes('access_token'), 'jamais le jeton dans l’URL');
    assert.ok(c.init.signal);
  }
  const ins = b.calls.map((c) => new URL(c.url)).filter((u) => u.pathname.endsWith('/insights'));
  assert.equal(ins.length, 3, 'compte + niveau (2 pages)');
  assert.deepEqual(JSON.parse(ins[0].searchParams.get('time_range')), { since: '2026-11-01', until: '2026-11-30' });
  assert.equal(ins.find((u) => u.searchParams.get('level') === 'account').searchParams.get('fields').includes('frequency'), true);
  const lvl = ins.filter((u) => u.searchParams.get('level') === 'adset');
  assert.match(lvl[0].searchParams.get('fields'), /adset_name/);
  assert.equal(lvl[1].searchParams.get('after'), 'CUR2');
  assert.deepEqual(out.account, { id: '555666777', name: 'VECTIS Ads', currency: 'EUR', timeZone: 'Europe/Paris', status: 'ACTIVE' });
  assert.equal(out.totals.spend, 80.5);
  assert.equal(out.totals.reach, 6000, 'portée du niveau compte (non additive)');
  assert.equal(out.totals.frequency, 1.67);
  assert.equal(out.totals.results, 4, 'leads seulement');
  assert.equal(out.totals.cpm, 8.05);
  assert.equal(out.totals.ctr, 2);
  assert.deepEqual(out.totals.otherActions.map((a) => a.type), ['link_click', 'landing_page_view'], 'autres actions séparées des résultats');
  assert.equal(out.activeCampaigns, 1);
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0].name, null, 'niveau ensemble : le nom vient du champ adset_name (absent ici), jamais de celui d’un autre niveau');
  assert.equal(out.rows[1].results, 0, 'aucune action lead : 0');
  assert.equal(out.rows[1].cpc, null, 'indicateur absent : non disponible');
  assert.match(out.resultsDefinition, /lead/);
  const raw = JSON.stringify(out);
  assert.ok(!raw.includes(META));
});

test('Meta : niveau inconnu → campagnes ; échec secondaire (liste des campagnes) ne cache pas les chiffres', async () => {
  const b = boot();
  b.state.router = metaRouter({ campaigns: { status: 500, json: {} } });
  const out = (await b.get('/api/admin/marketing/meta/ads', { level: 'zzz' })).body;
  assert.equal(out.level, 'campaign');
  assert.equal(out.state, 'ok');
  assert.equal(out.activeCampaigns, null, 'non disponible, pas 0');
  assert.equal(out.totals.spend, 80.5);
});

test('Meta : erreurs (jeton expiré, permission, quota, compte, indisponible) → code clair, sans corps ni jeton', async () => {
  const err = (code, sub2) => ({ status: code === 1 ? 500 : 400, json: { error: { message: 'LEAKED-BODY ' + META, type: 'OAuthException', code, error_subcode: sub2, fbtrace_id: 'TRACE' } } });
  const cases = [[err(190, 463), 'token_expired'], [err(200), 'permission'], [err(10), 'permission'], [err(17), 'rate_limited'], [err(4), 'rate_limited'], [err(100), 'bad_account'], [err(1), 'unavailable'], [{ status: 502, json: null }, 'unavailable'], [err(999), 'api_error']];
  for (const [resp, code] of cases) {
    const b = boot();
    b.state.router = () => resp;
    const r = (await b.get('/api/admin/marketing/meta/ads')).body;
    assert.equal(r.state, 'error', code);
    assert.equal(r.code, code);
    assert.equal(r.totals, undefined);
    const all = JSON.stringify(r) + b.logs.join('');
    for (const leak of ['LEAKED-BODY', META, 'TRACE']) assert.ok(!all.includes(leak), code + ' ne divulgue pas ' + leak);
  }
  const b = boot({ timeoutMs: 40 });
  b.state.hang = true;
  const r = (await b.get('/api/admin/marketing/meta/ads')).body;
  assert.equal(r.code, 'unavailable');
  assert.ok(!(JSON.stringify(r) + b.logs.join('')).includes(META));
});

test('Meta : cache par niveau et par période ; le jeton n’apparaît dans aucune réponse', async () => {
  const b = boot();
  b.state.router = metaRouter();
  await b.get('/api/admin/marketing/meta/ads', { range: '7d' });
  const n = b.calls.length;
  assert.equal((await b.get('/api/admin/marketing/meta/ads', { range: '7d' })).body.cached, true);
  assert.equal(b.calls.length, n);
  await b.get('/api/admin/marketing/meta/ads', { range: '7d', level: 'ad' });
  assert.ok(b.calls.length > n, 'autre niveau : autre requête');
});

test('isolation : le module ne touche ni le mailer, ni les devis, ni la base, ni les clés Gmail, et n’écrit nulle part', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'ads-data.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//, '');
  assert.ok(!/mailer|quotes|google_gmail_tokens|tokenKey|db\.|\.prepare|INSERT|UPDATE |DELETE |CREATE TABLE/.test(src));
  assert.ok(!/console\.|log\.(info|error)\(.*(token|secret)/i.test(src));
  const admin = fs.readFileSync(path.join(__dirname, '..', '..', 'admin-stats.js'), 'utf8');
  assert.ok(!/developer-token|Bearer |EAA[A-Za-z0-9]{20}|GOCSPX/.test(admin), 'aucun secret côté navigateur');
  assert.equal((admin.match(/renderPlatforms\(card\); return; \}/g) || []).length, 1);
});
