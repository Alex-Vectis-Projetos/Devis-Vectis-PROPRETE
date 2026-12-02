'use strict';

/**
 * META ADS — FACEBOOK & INSTAGRAM — administrator read API. READ ONLY, independent of Gmail, of the quote code and of the Google Ads panel.
 *
 *   GET /api/admin/marketing/meta → ?range=today|7d|30d|90d|custom[&from=&to=]
 *
 * - Requires an administrator session (requireAdmin) and answers `Cache-Control: no-store`. No table, no write, no migration.
 * - The VECTIS figures reuse the statistics report (sessions, "formulaire ouvert", quotes whose e-mail was really sent: `quotes.status = 'sent'`).
 *   They are INTERNAL data: they are not what Meta received. Meta only knows the events that a consenting browser sent to it, and the server
 *   never sees them. Everything that exists only at Meta is reported as "not available" with the reason: nothing is estimated.
 * - Three different facts are never mixed: code installed (page level) / event fired in a browser (page level, diagnostic) / event confirmed by Meta
 *   (needs Events Manager or the Conversions API : not connected).
 */

const { dayOf } = require('./stats');
const { buildReport, resolveRange } = require('./stats-report');
const { categoryLabels } = require('./stats-admin');

const META_PIXEL = '1083072081415048';

const EVENTS = [
  { name: 'PageView', when: 'Une fois par affichage de page, dès que le Pixel est autorisé.' },
  { name: 'ViewContent', when: 'Une fois par affichage, quand le visiteur ouvre la demande de devis (ancre #devis).' },
  { name: 'Lead', when: 'Une seule fois par demande, après la confirmation du serveur (devis envoyé) ; identifiant d’événement = identifiant de la demande.' },
];

const NOT_AVAILABLE = (() => {
  const api = 'Donnée disponible uniquement chez Meta : nécessite une intégration légitime avec l’API Marketing de Meta (non connectée).';
  const ev = 'Seul Meta peut confirmer la réception : à vérifier dans le Gestionnaire d’événements (onglet « Tester les événements »). Aucune API de confirmation n’est connectée.';
  return [
    { key: 'meta_last_event', label: 'Dernier événement reçu par Meta', source: 'meta', reason: ev },
    { key: 'meta_pageviews', label: 'PageView confirmés par Meta', source: 'meta', reason: ev },
    { key: 'meta_leads', label: 'Leads confirmés par Meta', source: 'meta', reason: ev },
    { key: 'ads_clicks', label: 'Clics sur les annonces', source: 'meta_api', reason: api },
    { key: 'ads_impressions', label: 'Impressions des annonces', source: 'meta_api', reason: api },
    { key: 'ads_spend', label: 'Investissement publicitaire', source: 'meta_api', reason: api },
    { key: 'ads_cpc', label: 'Coût par clic (CPC)', source: 'meta_api', reason: api },
    { key: 'ads_cpa', label: 'Coût par conversion', source: 'meta_api', reason: api },
  ];
})();

const PREREQUISITES = [
  { key: 'events_manager', label: 'Gestionnaire d’événements Meta (Pixel 1083072081415048)', where: 'Pour vérifier la réception des événements : « Tester les événements » puis l’onglet « Vue d’ensemble »' },
  { key: 'marketing_api', label: 'Accès à l’API Marketing de Meta (lecture seule)', where: 'Application Meta + utilisateur système avec la permission ads_read et l’identifiant du compte publicitaire ; jeton conservé chiffré côté serveur, jamais dans le navigateur' },
  { key: 'conversions_api', label: 'API Conversions (optionnelle)', where: 'Jeton d’accès du Pixel ; permettrait de confirmer côté serveur les Lead déjà déduplicables par identifiant d’événement' },
];

function registerMetaAdminRoutes(app, { config, db, requireAdmin, now = Date.now }) {
  app.get('/api/admin/marketing/meta', { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const q = req.query || {};
    const today = dayOf(now());
    const range = resolveRange({ range: String(q.range || '30d'), from: q.from, to: q.to }, today);
    if (range.error) return reply.code(400).send({ ok: false, error: 'bad_range', message: range.error });
    const r = buildReport(db, range, { today, labels: categoryLabels(db, now) });
    return {
      ok: true,
      range: r.range,
      previous: r.previous,
      collectionEnabled: config.statsEnabled === true,
      pixel: { id: META_PIXEL, loadedAfterConsent: true, events: EVENTS },
      internal: {
        sessions: r.totals.sessions,
        formOpens: r.interactions.formOpens,
        leads: r.quotes.sent,
        quotesReceived: r.quotes.created,
        conversion: r.conversion,
        deltas: { sessions: r.deltas.sessions, quotes: r.deltas.quotes },
      },
      notAvailable: NOT_AVAILABLE,
      prerequisites: PREREQUISITES,
    };
  });
  return {};
}

module.exports = { registerMetaAdminRoutes, META_PIXEL };
