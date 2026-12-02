'use strict';

/** Adresse officielle de VECTIS (boîte Gmail centralisée) : destinataire des demandes de devis, jamais déduite de MAIL_SENDER. */
const QUOTE_RECIPIENT_DEFAULT = 'vectis.adm@gmail.com';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

function parseBool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

/**
 * Reads and validates the runtime configuration.
 * Secrets come only from the environment (/etc/devis-vectis/api.env), never from the repository.
 */
function loadConfig(env = process.env) {
  const cookieSecure = parseBool(env.COOKIE_SECURE, true);
  const adminEmails = String(env.ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const config = {
    nodeEnv: env.NODE_ENV || 'development',
    containerized: env.CONTAINERIZED === 'true',
    host: env.HOST || (env.CONTAINERIZED === 'true' ? '0.0.0.0' : '127.0.0.1'),
    port: Number(env.PORT || 3100),
    publicOrigin: String(env.PUBLIC_ORIGIN || 'https://devis.mrprop.fr').replace(/\/+$/, ''),
    dbPath: env.DB_PATH || '/var/lib/devis-vectis/devis.db',
    // Files uploaded from the administration panel (inside the persistent volume, next to the database).
    uploadDir: env.UPLOAD_DIR || require('node:path').join(require('node:path').dirname(env.DB_PATH || '/var/lib/devis-vectis/devis.db'), 'uploads'),
    sessionSecret: env.SESSION_SECRET || '',
    adminEmails,
    mailSender: String(env.MAIL_SENDER || adminEmails[0] || '').toLowerCase(),
    // Destinataire des demandes de devis : adresse officielle VECTIS, explicite. QUOTE_RECIPIENT peut la remplacer (adresse valide
    // uniquement) ; MAIL_SENDER (boîte d'envoi Gmail) n'est jamais utilisée comme destinataire.
    quoteRecipient: /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/.test(String(env.QUOTE_RECIPIENT || '').trim())
      ? String(env.QUOTE_RECIPIENT).trim().toLowerCase()
      : QUOTE_RECIPIENT_DEFAULT,
    // Taille maximale de pièces jointes par e-mail (octets) : au-delà, les photos sont réparties sur plusieurs e-mails.
    // Limites par demande de devis : nombre total de photos et poids total stocké (après optimisation navigateur).
    quoteMaxPhotos: Number(env.QUOTE_MAX_PHOTOS || 40),
    quoteMaxBytes: Number(env.QUOTE_MAX_BYTES || 150 * 1024 * 1024),
    quoteMailBudget: Number(env.QUOTE_MAIL_BUDGET || 12 * 1024 * 1024),
    cookieSecure,
    cookieName: cookieSecure ? '__Host-vectis_admin' : 'vectis_admin',
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
    // Google Ads API (OAuth) — own client, independent of Gmail. Empty = feature dormant.
    googleAdsClientId: env.GOOGLE_ADS_CLIENT_ID || '',
    googleAdsClientSecret: env.GOOGLE_ADS_CLIENT_SECRET || '',
    // Google Ads API data (Stage B). All optional: without them the panel says exactly what is missing.
    googleAdsDeveloperToken: env.GOOGLE_ADS_DEVELOPER_TOKEN || '',
    googleAdsCustomerId: String(env.GOOGLE_ADS_CUSTOMER_ID || '').replace(/\D/g, ''),
    googleAdsLoginCustomerId: String(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || '').replace(/\D/g, ''),
    googleAdsApiVersion: /^v\d{1,2}$/.test(String(env.GOOGLE_ADS_API_VERSION || '')) ? String(env.GOOGLE_ADS_API_VERSION) : 'v25',
    // Meta Marketing API (Stage C, read only: ads_read). Token of a System User, never a Graph Explorer token.
    metaAdsAccessToken: env.META_ADS_ACCESS_TOKEN || '',
    metaAdsAccountId: String(env.META_ADS_ACCOUNT_ID || '').replace(/^act_/i, '').replace(/\D/g, ''),
    metaGraphVersion: /^v\d{1,2}\.\d$/.test(String(env.META_GRAPH_VERSION || '')) ? String(env.META_GRAPH_VERSION) : 'v25.0',
    // Required to authorize the sending mailbox while none is connected. Empty = bootstrap disabled.
    mailSetupToken: env.MAIL_SETUP_TOKEN || '',
    trustProxy: env.TRUST_PROXY || '127.0.0.1',
    // Statistics (STATISTIQUES). OFF unless explicitly enabled: when off, no route, no queue, no write.
    statsEnabled: /^(1|true|yes|on)$/i.test(String(env.STATS_ENABLED || '').trim()),
    statsFlushMs: 5000,
    // Authentication policy
    codeTtlMs: 10 * MIN,
    codeMaxAttempts: 5,
    codeResendCooldownMs: 60 * 1000,
    // Several e-mailed codes may be valid at once, so repeated requests can never invalidate a legitimate one.
    codeMaxActive: 3,
    sessionTtlMs: 8 * HOUR,
    limits: {
      requestPerIp: { limit: 10, windowMs: HOUR },
      requestPerEmail: { limit: 5, windowMs: 30 * MIN },
      requestPerEmailDaily: { limit: 12, windowMs: 24 * HOUR },
      // Wrong guesses against an existing administrator: after this many in 24h, code login is suspended
      // until the window ends (or an operator runs scripts/unlock-admin.js).
      failPerAdmin: { limit: 10, windowMs: 24 * HOUR },
      mailSetupFailPerIp: { limit: 5, windowMs: HOUR },
      verifyPerIp: { limit: 30, windowMs: 15 * MIN },
      verifyPerEmail: { limit: 15, windowMs: 15 * MIN },
      mailConnectPerIp: { limit: 6, windowMs: HOUR },
      uploadPerAdmin: { limit: 300, windowMs: HOUR },   // POST /api/admin/site/assets, par administrateur (≈ 30 établissements de 10 photos par heure) ; indépendant de quotePhotoPerIp
      quotePerIp: { limit: 20, windowMs: HOUR },
      quotePhotoPerIp: { limit: 300, windowMs: HOUR },
      estimatePerIp: { limit: 600, windowMs: HOUR },
      // Statistics ingestion: counted in memory only (no SQLite write per event).
      statsPerVisitor: { limit: 100, windowMs: HOUR },
      statsGlobal: { limit: 20000, windowMs: HOUR },
    },
  };
  return config;
}

/** Throws if the configuration is unsafe to run with. Used at startup, not by unit tests. */
function assertRunnable(config) {
  const problems = [];
  if (config.sessionSecret.length < 32) problems.push('SESSION_SECRET must be at least 32 characters');
  if (config.adminEmails.length === 0) problems.push('ADMIN_EMAILS must list at least one address');
  if (!/^https?:\/\//.test(config.publicOrigin)) problems.push('PUBLIC_ORIGIN must be an http(s) origin');
  if (config.cookieSecure && !config.publicOrigin.startsWith('https://')) {
    problems.push('COOKIE_SECURE requires an https PUBLIC_ORIGIN');
  }
  if (config.mailSetupToken && config.mailSetupToken.length < 24) problems.push('MAIL_SETUP_TOKEN must be at least 24 characters');
  if (config.host !== '127.0.0.1' && config.host !== '::1' && !(config.containerized === true && config.host === '0.0.0.0')) {
    problems.push('HOST must be loopback: the API is reachable only through Nginx');
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) problems.push('PORT is invalid');
  if (problems.length) {
    const err = new Error('Invalid configuration: ' + problems.join('; '));
    err.problems = problems;
    throw err;
  }
}

module.exports = { loadConfig, assertRunnable, MIN, HOUR, QUOTE_RECIPIENT_DEFAULT };
