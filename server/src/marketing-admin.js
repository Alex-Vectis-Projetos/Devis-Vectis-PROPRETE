'use strict';

/**
 * MARKETING & PUBLICITÉ — administrator read API. READ ONLY, independent of Gmail and of the quote code.
 *
 *   GET /api/admin/marketing/overview → ?range=today|7d|30d|90d|custom[&from=&to=]
 *
 * - Requires an administrator session (requireAdmin) and answers `Cache-Control: no-store`.
 * - Reuses the statistics report (visitors, sessions, daily series, quotes from the `quotes` table): no new table, no write.
 * - Every indicator carries its SOURCE and whether it is really available. Nothing is invented:
 *     vectis      → computed from data VECTIS already holds (visits, quotes recorded by the server);
 *     attribution → needs the visitor's consent to advertising + an additive table (not installed yet) ;
 *     ads_api     → exists only in Google Ads; needs the Google Ads API (credentials listed in `prerequisites`).
 * - The Google tag itself (gtag, AW-…) is loaded by the browser after consent; the server never sees its data.
 */

const { dayOf } = require('./stats');
const { buildReport, resolveRange } = require('./stats-report');
const { categoryLabels } = require('./stats-admin');

const GOOGLE_ADS_TAG = 'AW-18603243487';
const CONVERSION_LABEL = 'AW-18603243487/rBixCO7J-8EdEN_v26ZF';   // public identifiers (they are in the page source anyway)

const PREREQUISITES = [
  { key: 'developer_token', label: 'Jeton de développeur Google Ads', where: 'Compte administrateur (MCC) Google Ads → Centre API' },
  { key: 'oauth_client', label: 'Client OAuth 2.0 (lecture seule)', where: 'Google Cloud, projet devis-vectis, API Google Ads activée, scope https://www.googleapis.com/auth/adwords' },
  { key: 'refresh_token', label: 'Jeton d’actualisation du compte Google Ads', where: 'À obtenir une fois, avec le compte propriétaire du compte Google Ads ; stocké chiffré côté serveur, jamais dans le navigateur' },
  { key: 'customer_id', label: 'Identifiant client Google Ads (10 chiffres)', where: 'Affiché en haut à droite dans Google Ads' },
];

function metrics() {
  const att = 'Attribution non activée : elle demande le consentement publicitaire du visiteur et une table dédiée (étape suivante, non installée).';
  const api = 'Donnée disponible uniquement dans Google Ads : nécessite l’intégration Google Ads API (voir prérequis).';
  return [
    { key: 'visitors', label: 'Visiteurs du site', source: 'vectis', available: true },
    { key: 'sessions', label: 'Sessions', source: 'vectis', available: true },
    { key: 'quotes', label: 'Demandes de devis reçues', source: 'vectis', available: true },
    { key: 'conversion_rate', label: 'Taux de conversion (devis envoyés ÷ sessions)', source: 'vectis', available: true },
    { key: 'ads_visits', label: 'Visites provenant de Google Ads', source: 'attribution', available: false, reason: att },
    { key: 'ads_conversions', label: 'Conversions enregistrées par Google Ads', source: 'tag', available: false, reason: 'Comptées par Google à réception de l’étiquette ; consultables dans Google Ads. Non relayées ici sans l’API Google Ads.' },
    { key: 'ads_clicks', label: 'Clics sur les annonces', source: 'ads_api', available: false, reason: api },
    { key: 'ads_impressions', label: 'Impressions des annonces', source: 'ads_api', available: false, reason: api },
    { key: 'ads_spend', label: 'Investissement publicitaire', source: 'ads_api', available: false, reason: api },
    { key: 'ads_cpc', label: 'Coût par clic (CPC)', source: 'ads_api', available: false, reason: api },
    { key: 'ads_cpa', label: 'Coût par conversion', source: 'ads_api', available: false, reason: api },
  ];
}

function registerMarketingAdminRoutes(app, { config, db, requireAdmin, now = Date.now }) {
  app.get('/api/admin/marketing/overview', { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const q = req.query || {};
    const today = dayOf(now());
    const range = resolveRange({ range: String(q.range || '30d'), from: q.from, to: q.to }, today);
    if (range.error) return reply.code(400).send({ ok: false, error: 'bad_range', message: range.error });
    const report = buildReport(db, range, { today, labels: categoryLabels(db, now) });
    return {
      ...report,
      mode: 'live',
      collectionEnabled: config.statsEnabled === true,
      ads: {
        tag: { id: GOOGLE_ADS_TAG, conversion: CONVERSION_LABEL, currency: 'EUR', value: 1, loadedAfterConsent: true },
        conversionEvent: 'Déclenchée une seule fois par demande de devis, après la confirmation du serveur (finalisation réussie), et seulement avec le consentement publicitaire.',
        metrics: metrics(),
        prerequisites: PREREQUISITES,
      },
    };
  });
  return {};
}

module.exports = { registerMarketingAdminRoutes, GOOGLE_ADS_TAG, CONVERSION_LABEL };
