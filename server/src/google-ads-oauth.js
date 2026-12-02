'use strict';

/**
 * GOOGLE ADS — OAuth (Stage A). Independent of Gmail: own OAuth client, own scope, own encrypted storage.
 *
 *   POST /api/admin/marketing/google/connect/start   admin + CSRF + Origin → { ok, authorizationUrl }
 *   GET  /api/marketing/google/oauth/callback        authorized by the one-use `state` (+ PKCE); redirects to /?ads=connected|error
 *   GET  /api/admin/marketing/google/status          admin → booleans + connectedAt only (never a secret)
 *   POST /api/admin/marketing/google/disconnect      admin + CSRF → deletes ONLY the Google Ads record
 *
 * - Scope: only https://www.googleapis.com/auth/adwords (offline access). Never combined with Gmail scopes.
 * - `state`: 256 random bits, one use, 10 minutes, memory only. PKCE (S256): the verifier never leaves the server.
 * - Only the refresh token (+ scope, date, admin e-mail) is stored, AES-256-GCM encrypted in table `kv`, key `google_ads_tokens`,
 *   with a key derived under its own label (`google-ads-token-store`): the Gmail key cannot read it and vice versa. No access token is stored.
 * - Nothing here reads or writes `google_gmail_tokens`, the mailer, the quote flow or any table. No migration.
 * - Without GOOGLE_ADS_CLIENT_ID/SECRET the feature is dormant: no network call. The client must differ from the Gmail client.
 */

const crypto = require('node:crypto');
const sec = require('./security');

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';
const SCOPE = 'https://www.googleapis.com/auth/adwords';
const KV_KEY = 'google_ads_tokens';
const KEY_LABEL = 'google-ads-token-store';
const CALLBACK_PATH = '/api/marketing/google/oauth/callback';
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 50;
const GOOGLE_TIMEOUT_MS = 10 * 1000;   // every call to Google (code exchange, revocation) is abandoned after 10 s

const START_LIMIT = { limit: 6, windowMs: 60 * 60 * 1000 };
const CALLBACK_LIMIT = { limit: 20, windowMs: 60 * 60 * 1000 };

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function deriveAdsKey(secret) {
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret), Buffer.alloc(0), Buffer.from('devis-vectis:' + KEY_LABEL), 32));
}

function registerGoogleAdsOAuthRoutes(app, { config, db, requireAdmin, auth, now = Date.now, fetch: fetchImpl = globalThis.fetch, timeoutMs = GOOGLE_TIMEOUT_MS }) {
  const key = deriveAdsKey(config.sessionSecret);
  const pending = new Map();   // state -> { expiresAt, verifier }

  const clientId = () => String(config.googleAdsClientId || '');
  const clientSecret = () => String(config.googleAdsClientSecret || '');
  const configured = () => !!(clientId() && clientSecret());
  const sameAsGmail = () => !!config.googleClientId && clientId() === String(config.googleClientId);
  const redirectUri = () => config.publicOrigin + CALLBACK_PATH;

  function readStored() {
    try {
      const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(KV_KEY);
      if (!row) return null;
      const t = sec.decryptJson(key, row.value);
      return t && typeof t.refreshToken === 'string' && t.refreshToken ? t : null;
    } catch (_) { return null; }
  }
  function store(tokens) {
    db.prepare(
      'INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    ).run(KV_KEY, sec.encryptJson(key, tokens), now());
  }
  const remove = () => db.prepare('DELETE FROM kv WHERE key = ?').run(KV_KEY);

  async function form(url, params) {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
        signal: ctl.signal,
      });
      let json = {};
      try { json = await res.json(); } catch (_) { json = {}; }
      return { ok: res.ok, json };
    } catch (err) {
      // Only a code is kept: the original error can carry the request (code, secret, token), so it is never logged or rethrown.
      throw Object.assign(new Error('google_call_failed'), { code: timedOut ? 'google_timeout' : 'google_unreachable' });
    } finally {
      clearTimeout(timer);
    }
  }

  // Access token for the Google Ads API (Stage B). Memory only: never stored, never returned by a route. Renewed from the encrypted refresh token.
  let access = null;           // { token, expiresAt }
  let refreshing = null;
  async function accessToken() {
    if (access && access.expiresAt - now() > 60 * 1000) return access.token;
    if (!configured() || sameAsGmail()) throw Object.assign(new Error('not_configured'), { code: 'not_configured' });
    const t = readStored();
    if (!t) throw Object.assign(new Error('not_connected'), { code: 'not_connected' });
    if (!refreshing) {
      refreshing = (async () => {
        const r = await form(GOOGLE_TOKEN, { client_id: clientId(), client_secret: clientSecret(), refresh_token: t.refreshToken, grant_type: 'refresh_token' });
        if (!r.ok || !r.json || !r.json.access_token) {
          const expired = r.json && r.json.error === 'invalid_grant';
          throw Object.assign(new Error(expired ? 'auth_expired' : 'auth_failed'), { code: expired ? 'auth_expired' : 'auth_failed' });
        }
        access = { token: r.json.access_token, expiresAt: now() + Number(r.json.expires_in || 3600) * 1000 };
        return access.token;
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  const ipOf = (req) => auth.ipHash(req.ip);
  const ev = (type, req, detail) => { try { auth.event(type, { ipHash: ipOf(req), detail: detail || null }); } catch (_) { /* audit must never break the flow */ } };

  // ---------- status ----------
  app.get('/api/admin/marketing/google/status', { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const t = readStored();
    return {
      ok: true,
      configured: configured() && !sameAsGmail(),
      sameClientAsGmail: sameAsGmail(),
      connected: !!t,
      scope: t ? t.scope || SCOPE : null,
      connectedAt: t ? t.connectedAt || null : null,
      redirectUri: redirectUri(),
    };
  });

  // ---------- start ----------
  app.post('/api/admin/marketing/google/connect/start', { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!configured()) return reply.code(503).send({ ok: false, error: 'ads_not_configured', message: 'Client OAuth Google Ads non configuré sur le serveur.' });
    if (sameAsGmail()) return reply.code(503).send({ ok: false, error: 'ads_client_same_as_gmail', message: 'Le client OAuth Google Ads doit être différent de celui de Gmail.' });
    const limited = auth.hit('adsconnect:ip:' + ipOf(req), START_LIMIT);
    if (!limited.allowed) {
      reply.header('Retry-After', String(limited.retryAfterSec));
      return reply.code(429).send({ ok: false, error: 'rate_limited', message: 'Trop de demandes. Réessayez dans quelques minutes.' });
    }
    const ts = now();
    for (const [k, v] of pending) if (v.expiresAt <= ts) pending.delete(k);
    if (pending.size >= MAX_PENDING) return reply.code(429).send({ ok: false, error: 'oauth_busy', message: 'Trop de demandes. Réessayez dans quelques minutes.' });

    const state = b64url(crypto.randomBytes(32));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    pending.set(state, { expiresAt: ts + STATE_TTL_MS, verifier, admin: req.admin && req.admin.email ? req.admin.email : null });

    const params = new URLSearchParams({
      client_id: clientId(),
      redirect_uri: redirectUri(),
      response_type: 'code',
      scope: SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'false',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    });
    ev('ads_connect_started', req);
    return { ok: true, authorizationUrl: GOOGLE_AUTH + '?' + params.toString() };
  });

  // ---------- callback (Google redirects here; the state authorizes it, not a cookie) ----------
  app.get(CALLBACK_PATH, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const q = req.query || {};
    const state = q.state;
    if (typeof state !== 'string' || !state || state.length > 256) return reply.code(400).send({ ok: false, error: 'invalid_oauth_state' });
    const entry = pending.get(state);
    pending.delete(state);                       // one use, whatever happens next
    if (!entry || entry.expiresAt <= now()) {
      ev('ads_connect_failed', req, 'invalid_or_expired_state');
      return reply.code(400).send({ ok: false, error: 'invalid_or_expired_oauth_state' });
    }
    const limited = auth.hit('adsoauthcb:ip:' + ipOf(req), CALLBACK_LIMIT);
    if (!limited.allowed) {
      reply.header('Retry-After', String(limited.retryAfterSec));
      return reply.code(429).send({ ok: false, error: 'rate_limited' });
    }
    if (typeof q.error === 'string') {
      ev('ads_connect_failed', req, 'google_authorization_denied');
      return reply.redirect('/?ads=error');
    }
    if (typeof q.code !== 'string' || !q.code || q.code.length > 2048) return reply.code(400).send({ ok: false, error: 'missing_oauth_code' });
    if (!configured() || sameAsGmail()) {
      ev('ads_connect_failed', req, 'not_configured');
      return reply.redirect('/?ads=error');
    }
    try {
      const r = await form(GOOGLE_TOKEN, {
        code: q.code,
        client_id: clientId(),
        client_secret: clientSecret(),
        redirect_uri: redirectUri(),
        grant_type: 'authorization_code',
        code_verifier: entry.verifier,
      });
      if (!r.ok || !r.json || !r.json.access_token) throw Object.assign(new Error('exchange'), { code: 'exchange_failed' });
      const scopes = String(r.json.scope || '').split(/\s+/);
      if (!scopes.includes(SCOPE)) throw Object.assign(new Error('scope'), { code: 'adwords_scope_missing' });
      if (typeof r.json.refresh_token !== 'string' || !r.json.refresh_token) throw Object.assign(new Error('rt'), { code: 'no_refresh_token' });
      access = null;
      store({ refreshToken: r.json.refresh_token, scope: SCOPE, connectedAt: now(), connectedBy: entry.admin });
      ev('ads_connected', req);
      return reply.redirect('/?ads=connected');
    } catch (err) {
      ev('ads_connect_failed', req, (err && err.code) || 'callback_failed');
      req.log.error({ code: (err && err.code) || 'callback_failed' }, 'Google Ads OAuth callback failed');
      return reply.redirect('/?ads=error');
    }
  });

  // ---------- disconnect ----------
  app.post('/api/admin/marketing/google/disconnect', { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const t = readStored();
    let revoked = false;
    if (t && configured()) {
      try { revoked = (await form(GOOGLE_REVOKE, { token: t.refreshToken })).ok; } catch (_) { revoked = false; }
    }
    remove();                                    // only the Google Ads record
    access = null;
    ev('ads_disconnected', req, revoked ? 'revoked' : 'not_revoked');
    return { ok: true, connected: false, revoked };
  });

  return { configured, KV_KEY, accessToken, isConnected: () => !!readStored() };
}

module.exports = { registerGoogleAdsOAuthRoutes, GOOGLE_ADS_KV_KEY: KV_KEY, GOOGLE_ADS_TIMEOUT_MS: GOOGLE_TIMEOUT_MS, GOOGLE_ADS_SCOPE: SCOPE, GOOGLE_ADS_CALLBACK_PATH: CALLBACK_PATH };
