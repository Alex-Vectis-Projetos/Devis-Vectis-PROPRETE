'use strict';

/**
 * ADS DATA — real campaign data of the platforms, READ ONLY, for the "Marketing & Publicité" admin panel.
 *
 *   GET /api/admin/marketing/google/ads  → ?range=today|7d|30d|90d|custom[&from=&to=][&refresh=1]
 *   GET /api/admin/marketing/meta/ads    → same + &level=campaign|adset|ad
 *
 * - Administrator only (requireAdmin), `Cache-Control: no-store`. No table, no write, no migration. Nothing from the VECTIS statistics is mixed in:
 *   every figure here comes from the platform's own API (`source` says which).
 * - Google Ads: REST `googleAds:search` (GAQL) with the access token renewed by google-ads-oauth.js (own OAuth client, never Gmail's), the developer token
 *   and the customer id from the environment. Meta: Graph API `act_<id>/insights` with the System User token from the environment (header, never in the URL).
 * - Nothing is estimated: ratios (CPC, CPM, CTR, cost per conversion) are recomputed from summed raw counters, null when the denominator is 0;
 *   an unavailable indicator is `null`. A failing platform returns `state: 'error'` with a code and a French message — never a body, a header, a token.
 * - Every call to a platform is abandoned after 10 s. Answers are cached 5 min in memory (quota protection); `refresh=1` bypasses it after 20 s.
 */

const { dayOf } = require('./stats');
const { resolveRange } = require('./stats-report');

const TIMEOUT_MS = 10 * 1000;
const CACHE_MS = 5 * 60 * 1000;
const REFRESH_AFTER_MS = 20 * 1000;
const MAX_PAGES = 10;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const GOOGLE_MSG = {
  not_configured: 'Configuration Google Ads incomplète côté serveur.',
  not_connected: 'Google Ads n’est pas connecté : lancez la connexion ci-dessus.',
  auth: 'L’autorisation Google Ads est expirée ou révoquée : reconnectez Google Ads.',
  developer_token: 'Le jeton de développeur Google Ads est refusé (non approuvé, niveau test ou invalide). Un niveau d’accès « Basic » est requis pour lire un compte réel.',
  permission: 'Le compte Google connecté n’a pas accès à ce compte Google Ads (ou il faut l’identifiant du compte gestionnaire).',
  customer: 'Identifiant client Google Ads introuvable ou invalide.',
  rate_limited: 'Quota de l’API Google Ads atteint : réessayez dans quelques minutes.',
  unavailable: 'L’API Google Ads est momentanément indisponible.',
  api_error: 'L’API Google Ads a refusé la requête.',
};
const META_MSG = {
  not_configured: 'Aucun jeton Meta configuré côté serveur.',
  needs_account: 'Identifiant du compte publicitaire non configuré : choisissez-le dans la liste ci-dessous.',
  token_expired: 'Le jeton Meta est expiré ou invalide : générez un nouveau jeton d’utilisateur système.',
  permission: 'Le jeton Meta n’a pas la permission ads_read sur ce compte publicitaire.',
  bad_account: 'Compte publicitaire introuvable ou inaccessible avec ce jeton.',
  rate_limited: 'Quota de l’API Marketing Meta atteint : réessayez dans quelques minutes.',
  unavailable: 'L’API Marketing Meta est momentanément indisponible.',
  api_error: 'L’API Marketing Meta a refusé la requête.',
};

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const div = (a, b) => (b > 0 ? a / b : null);
const round = (v, d = 2) => (v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d);

/** One HTTP call, abandoned after TIMEOUT_MS. Never throws the original error (it can carry the request): only a code. */
async function http(fetchImpl, url, init, timeoutMs) {
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctl.signal });
    let json = null;
    try { json = await res.json(); } catch (_) { json = null; }
    return { status: res.status, ok: res.ok, json };
  } catch (_) {
    throw Object.assign(new Error('unavailable'), { code: timedOut ? 'timeout' : 'unreachable' });
  } finally { clearTimeout(timer); }
}

// ---------------------------------------------------------------- Google Ads
function googleErrorCode(res) {
  if (res.status === 401) return 'auth';
  if (res.status === 429) return 'rate_limited';
  if (res.status >= 500) return 'unavailable';
  const codes = [];
  const walk = (o, d) => { if (!o || d > 6) return; if (typeof o === 'string') { codes.push(o); return; } if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; } if (typeof o === 'object') Object.values(o).forEach((x) => walk(x, d + 1)); };
  walk(res.json && res.json.error && res.json.error.details && res.json.error.details.map((d) => (d.errors || []).map((e) => e.errorCode)), 0);
  const all = codes.join(' ').toUpperCase();
  if (/DEVELOPER_TOKEN/.test(all)) return 'developer_token';
  if (/CUSTOMER_NOT_FOUND|INVALID_CUSTOMER_ID|CUSTOMER_NOT_ENABLED/.test(all)) return 'customer';
  if (/USER_PERMISSION_DENIED|PERMISSION|NOT_ADS_USER/.test(all)) return 'permission';
  if (/AUTHENTICATION|OAUTH|UNAUTHENTICATED/.test(all) || (res.json && res.json.error && res.json.error.status === 'UNAUTHENTICATED')) return 'auth';
  if (res.status === 403) return 'permission';
  if (res.status === 404) return 'customer';
  if (/RESOURCE_EXHAUSTED/.test(all)) return 'rate_limited';
  return 'api_error';
}

function googleTotals(rows) {
  const t = { impressions: 0, clicks: 0, costMicros: 0, conversions: 0 };
  for (const r of rows) { t.impressions += r.impressions; t.clicks += r.clicks; t.costMicros += r.costMicros; t.conversions += r.conversions; }
  return t;
}
function googleMetrics(t) {
  const cost = t.costMicros / 1e6;
  return {
    spend: round(cost), impressions: t.impressions, clicks: t.clicks,
    ctr: round(div(t.clicks, t.impressions), 4), cpc: round(div(cost, t.clicks)), cpm: round(div(cost * 1000, t.impressions)),
    conversions: round(t.conversions, 2), costPerConversion: round(div(cost, t.conversions)),
  };
}

// ---------------------------------------------------------------- Meta
function metaErrorCode(res) {
  const e = res.json && res.json.error;
  if (!e) return res.status >= 500 ? 'unavailable' : 'api_error';
  if (e.code === 190) return 'token_expired';
  if ([4, 17, 32, 613, 80000, 80003, 80004, 80006].includes(e.code)) return 'rate_limited';
  if ([10, 200, 294, 299].includes(e.code) || (e.code >= 200 && e.code < 300)) return 'permission';
  if (e.code === 100 || e.code === 803) return 'bad_account';
  if (e.code === 1 || e.code === 2 || res.status >= 500) return 'unavailable';
  return 'api_error';
}
const LEAD = 'lead';
function metaRow(r, level) {
  const actions = Array.isArray(r.actions) ? r.actions : [];
  const lead = actions.find((a) => a.action_type === LEAD);
  return {
    id: (level === 'ad' ? r.ad_id : level === 'adset' ? r.adset_id : r.campaign_id) || null,
    name: (level === 'ad' ? r.ad_name : level === 'adset' ? r.adset_name : r.campaign_name) || null,
    campaign: r.campaign_name || null,
    adset: r.adset_name || null,
    spend: round(num(r.spend)), impressions: num(r.impressions), reach: num(r.reach), clicks: num(r.clicks),
    cpm: r.cpm === undefined ? null : round(num(r.cpm)), cpc: r.cpc === undefined ? null : round(num(r.cpc)), ctr: r.ctr === undefined ? null : round(num(r.ctr), 3),
    results: lead ? num(lead.value) : 0,
    actions: actions.filter((a) => a.action_type !== LEAD).map((a) => ({ type: String(a.action_type), value: num(a.value) })).sort((x, y) => y.value - x.value).slice(0, 5),
  };
}

function registerAdsDataRoutes(app, { config, requireAdmin, googleAds, now = Date.now, fetch: fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS }) {
  const cache = new Map();   // key -> { at, body }
  const call = (url, init) => http(fetchImpl, url, init, timeoutMs);

  function rangeOf(req, reply) {
    const q = req.query || {};
    const today = dayOf(now());
    const range = resolveRange({ range: String(q.range || '30d'), from: q.from, to: q.to }, today);
    if (range.error) { reply.code(400).send({ ok: false, error: 'bad_range', message: range.error }); return null; }
    if (!DAY_RE.test(range.from) || !DAY_RE.test(range.to)) { reply.code(400).send({ ok: false, error: 'bad_range' }); return null; }
    return { range, refresh: String(q.refresh || '') === '1', q };
  }
  function cached(key, refresh) {
    const hit = cache.get(key);
    if (!hit) return null;
    const age = now() - hit.at;
    if (age > CACHE_MS || (refresh && age > REFRESH_AFTER_MS)) return null;
    return { ...hit.body, cached: true };
  }
  const keep = (key, body) => { cache.set(key, { at: now(), body }); if (cache.size > 60) cache.delete(cache.keys().next().value); return body; };

  // ---------------------------------------------------------------- Google
  const gConfigured = () => ({
    oauth: !!(config.googleAdsClientId && config.googleAdsClientSecret) && config.googleAdsClientId !== config.googleClientId,
    developerToken: !!config.googleAdsDeveloperToken,
    customerId: /^\d{10}$/.test(config.googleAdsCustomerId || ''),
  });

  async function googleSearch(token, gaql) {
    const base = `https://googleads.googleapis.com/${config.googleAdsApiVersion}/customers/${config.googleAdsCustomerId}/googleAds:search`;
    const headers = { Authorization: 'Bearer ' + token, 'developer-token': config.googleAdsDeveloperToken, 'Content-Type': 'application/json' };
    if (/^\d{10}$/.test(config.googleAdsLoginCustomerId || '')) headers['login-customer-id'] = config.googleAdsLoginCustomerId;
    const out = [];
    let pageToken;
    for (let i = 0; i < MAX_PAGES; i++) {
      const res = await call(base, { method: 'POST', headers, body: JSON.stringify(pageToken ? { query: gaql, pageToken } : { query: gaql }) });
      if (!res.ok) throw Object.assign(new Error('google_api'), { code: googleErrorCode(res) });
      const j = res.json || {};
      if (Array.isArray(j.results)) out.push(...j.results);
      if (!j.nextPageToken) break;
      pageToken = j.nextPageToken;
    }
    return out;
  }

  app.get('/api/admin/marketing/google/ads', { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const r = rangeOf(req, reply);
    if (!r) return reply;
    const { range, refresh } = r;
    const base = { ok: true, platform: 'google', source: 'Google Ads API', range: { from: range.from, to: range.to, days: range.days } };
    const cfg = gConfigured();
    const missing = [];
    if (!cfg.oauth) missing.push('Client OAuth Google Ads (GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET)');
    if (!cfg.developerToken) missing.push('Jeton de développeur (GOOGLE_ADS_DEVELOPER_TOKEN)');
    if (!cfg.customerId) missing.push('Identifiant client à 10 chiffres (GOOGLE_ADS_CUSTOMER_ID)');
    if (missing.length) return { ...base, state: 'not_configured', code: 'not_configured', message: GOOGLE_MSG.not_configured, missing };
    if (!googleAds.isConnected()) return { ...base, state: 'not_connected', code: 'not_connected', message: GOOGLE_MSG.not_connected, missing: [] };

    const key = `g:${range.from}:${range.to}`;
    const hit = cached(key, refresh);
    if (hit) return hit;
    try {
      const token = await googleAds.accessToken();
      const [custRows, campRows, activeRows] = await Promise.all([
        googleSearch(token, 'SELECT customer.currency_code, customer.descriptive_name, customer.time_zone FROM customer'),
        googleSearch(token, `SELECT campaign.id, campaign.name, campaign.status, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM campaign WHERE segments.date BETWEEN '${range.from}' AND '${range.to}' AND campaign.status != 'REMOVED' ORDER BY metrics.cost_micros DESC`),
        googleSearch(token, "SELECT campaign.id FROM campaign WHERE campaign.status = 'ENABLED'"),
      ]);
      const cust = (custRows[0] && custRows[0].customer) || {};
      const byCampaign = new Map();
      for (const row of campRows) {   // one row per campaign (no segment other than the date filter); merged defensively
        const c = row.campaign || {}, m = row.metrics || {};
        const cur = byCampaign.get(c.id) || { id: String(c.id), name: String(c.name || ''), status: String(c.status || ''), impressions: 0, clicks: 0, costMicros: 0, conversions: 0 };
        cur.impressions += num(m.impressions); cur.clicks += num(m.clicks); cur.costMicros += num(m.costMicros); cur.conversions += num(m.conversions);
        byCampaign.set(c.id, cur);
      }
      const rows = [...byCampaign.values()];
      return keep(key, {
        ...base, state: 'ok', fetchedAt: now(), cached: false,
        account: { id: config.googleAdsCustomerId, name: cust.descriptiveName || null, currency: cust.currencyCode || null, timeZone: cust.timeZone || null },
        totals: googleMetrics(googleTotals(rows)),
        activeCampaigns: activeRows.length,
        campaigns: rows.map((c) => ({ id: c.id, name: c.name, status: c.status, ...googleMetrics(googleTotals([c])) })),
      });
    } catch (err) {
      let code = err && err.code;
      if (code === 'auth_expired' || code === 'auth_failed') code = 'auth';
      else if (code === 'timeout' || code === 'unreachable') code = 'unavailable';
      else if (code === 'not_connected' || code === 'not_configured') { /* as is */ } else if (!GOOGLE_MSG[code]) code = 'api_error';
      req.log.warn({ event: 'google_ads_data_error', code });
      return { ...base, state: 'error', code, message: GOOGLE_MSG[code], missing: [] };
    }
  });

  // ---------------------------------------------------------------- Meta
  async function graph(pathAndQuery) {
    const res = await call(`https://graph.facebook.com/${config.metaGraphVersion}/${pathAndQuery}`, { method: 'GET', headers: { Authorization: 'Bearer ' + config.metaAdsAccessToken, Accept: 'application/json' } });
    if (!res.ok || (res.json && res.json.error)) throw Object.assign(new Error('meta_api'), { code: metaErrorCode(res) });
    return res.json || {};
  }
  async function graphAll(pathAndQuery) {
    let data = [];
    let next = null;
    let j = await graph(pathAndQuery);
    for (let i = 0; i < MAX_PAGES; i++) {
      data = data.concat(Array.isArray(j.data) ? j.data : []);
      next = j.paging && j.paging.cursors && j.paging.next ? j.paging.cursors.after : null;
      if (!next) break;
      j = await graph(pathAndQuery + '&after=' + encodeURIComponent(next));
    }
    return data;
  }

  app.get('/api/admin/marketing/meta/ads', { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const r = rangeOf(req, reply);
    if (!r) return reply;
    const { range, refresh, q } = r;
    const level = ['campaign', 'adset', 'ad'].includes(String(q.level)) ? String(q.level) : 'campaign';
    const base = { ok: true, platform: 'meta', source: 'API Marketing Meta', level, range: { from: range.from, to: range.to, days: range.days } };
    if (!config.metaAdsAccessToken) {
      return { ...base, state: 'not_configured', code: 'not_configured', message: META_MSG.not_configured, missing: ['Jeton d’utilisateur système Meta, permission ads_read (META_ADS_ACCESS_TOKEN)', 'Identifiant du compte publicitaire (META_ADS_ACCOUNT_ID)'] };
    }
    const fail = (err) => {
      let code = err && err.code;
      if (code === 'timeout' || code === 'unreachable') code = 'unavailable';
      else if (!META_MSG[code]) code = 'api_error';
      req.log.warn({ event: 'meta_ads_data_error', code });
      return { ...base, state: 'error', code, message: META_MSG[code], missing: [] };
    };
    try {
      if (!/^\d{5,20}$/.test(config.metaAdsAccountId || '')) {
        const accts = await graph('me/adaccounts?fields=account_id,name,account_status,currency&limit=25');
        return { ...base, state: 'needs_account', code: 'needs_account', message: META_MSG.needs_account, missing: ['Identifiant du compte publicitaire (META_ADS_ACCOUNT_ID)'],
          accounts: (Array.isArray(accts.data) ? accts.data : []).map((a) => ({ id: String(a.account_id || ''), name: a.name || null, currency: a.currency || null, status: a.account_status === 1 ? 'ACTIVE' : String(a.account_status) })) };
      }
      const key = `m:${level}:${range.from}:${range.to}`;
      const hit = cached(key, refresh);
      if (hit) return hit;
      const acct = 'act_' + config.metaAdsAccountId;
      const tr = encodeURIComponent(JSON.stringify({ since: range.from, until: range.to }));
      const common = 'impressions,reach,clicks,spend,cpm,cpc,ctr,actions';
      const lvlFields = { campaign: 'campaign_id,campaign_name', adset: 'adset_id,adset_name,campaign_name', ad: 'ad_id,ad_name,adset_name,campaign_name' }[level];
      const [info, total, rows, camps] = await Promise.all([
        graph(`${acct}?fields=name,currency,timezone_name,account_status`),
        graph(`${acct}/insights?level=account&fields=${common},frequency&time_range=${tr}`),
        graphAll(`${acct}/insights?level=${level}&fields=${lvlFields},${common}&time_range=${tr}&limit=100`),
        graph(`${acct}/campaigns?fields=effective_status&limit=100`).catch(() => null),   // secondary: its failure never hides the figures
      ]);
      const t = Array.isArray(total.data) && total.data[0] ? metaRow(total.data[0]) : metaRow({});
      const active = camps && Array.isArray(camps.data) ? camps.data.filter((c) => c.effective_status === 'ACTIVE').length : null;
      return keep(key, {
        ...base, state: 'ok', fetchedAt: now(), cached: false,
        account: { id: config.metaAdsAccountId, name: info.name || null, currency: info.currency || null, timeZone: info.timezone_name || null, status: info.account_status === 1 ? 'ACTIVE' : String(info.account_status) },
        totals: { spend: t.spend, impressions: t.impressions, reach: t.reach, frequency: total.data && total.data[0] && total.data[0].frequency !== undefined ? round(num(total.data[0].frequency)) : null,
          clicks: t.clicks, cpc: t.cpc, cpm: t.cpm, ctr: t.ctr, results: t.results, otherActions: t.actions },
        activeCampaigns: active,
        rows: rows.map((r) => metaRow(r, level)),
        resultsDefinition: 'Résultats = actions « lead » enregistrées par Meta (Pixel et formulaires Meta). Valeur 0 si Meta n’en a enregistré aucune sur la période.',
      });
    } catch (err) { return fail(err); }
  });

  return {};
}

module.exports = { registerAdsDataRoutes, googleMetrics, googleErrorCode, metaErrorCode, ADS_DATA_TIMEOUT_MS: TIMEOUT_MS };
