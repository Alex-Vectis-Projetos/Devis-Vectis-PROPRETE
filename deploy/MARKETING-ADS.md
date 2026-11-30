# Marketing & Publicité — Google Ads (étiquette AW-18603243487)

## Ce qui est livré
- `vectis-ads.js` : charge l'étiquette Google **seulement après le consentement du visiteur à la mesure de la publicité** ; envoie la conversion
  (`AW-18603243487/rBixCO7J-8EdEN_v26ZF`, 1,00 EUR) **une seule fois par demande**, quand le serveur répond 200 `{ok:true,status:"sent"}` à
  `POST /api/quotes/:id/finalize` (observation passive de `fetch` : `sendQuote()` n'est pas modifié). `transaction_id` = identifiant de la demande.
- `stats-consent.js` / `legal/consent-panel.js` / `gestion-des-cookies.html` : nouvelle catégorie « Mesure de la publicité (Google Ads) » (clé locale
  `vectis_ads_consent`, désactivée par défaut, DNT/GPC l'emportent, 6 mois). « Tout refuser » refuse les deux catégories.
- `server/src/marketing-admin.js` : `GET /api/admin/marketing/overview` (admin, lecture seule, sans cache). Aucune table ni migration.
- `index.html` + `admin-stats.js` : deux panneaux indépendants, chacun ouvert par sa propre icône du dock admin (Statistiques, puis Marketing & Publicité juste à côté) ; même fenêtre et mêmes filtres, aucun onglet dans Statistiques.
- Aucun changement : `mailer.js`, OAuth Gmail, `auth.js`, `quotes.js`, base SQLite, Docker, formulaire.

## À faire sur le serveur AVANT que l'étiquette fonctionne (hors dépôt, autorisation requise)
La CSP actuelle de Nginx bloque `googletagmanager.com`. Tant qu'elle n'est pas élargie, **rien n'est envoyé à Google** (aucun effet, aucune erreur visible).
`deploy/nginx-devis-vectis-headers.conf` contient la nouvelle CSP, mais `setup-server.sh` n'écrase pas un en-tête déjà défini dans le vhost :
remplacer à la main la ligne `Content-Security-Policy` du vhost `devis.mrprop.fr` par celle du fichier, puis `sudo nginx -t && sudo systemctl reload nginx`.
Sauvegarde préalable du vhost (`/var/backups/devis-vectis/`). Retour arrière : remettre l'ancienne ligne, `nginx -t`, `reload`.

## Indicateurs
| Indicateur | Source | État |
|---|---|---|
| Visiteurs, sessions, demandes de devis, taux de conversion | VECTIS (mesure d'audience + table `quotes`) | réel |
| Visites provenant de Google Ads | attribution (consentement + table dédiée) | **non installé** |
| Conversions Google Ads | Google (étiquette) | visibles dans Google Ads, non relayées ici |
| Clics, impressions, coût, CPC, coût/conversion | Google Ads API | **non connecté** |

## Étapes suivantes (non faites)
1. Attribution : table additive (jour, appareil, canal, campagne issue des `utm_*`, indicateur « clic Google Ads » sans stocker le GCLID), alimentée
   seulement avec le consentement publicitaire ; rattachement à la demande par `quote_id`.
2. API Google Ads : jeton de développeur, client OAuth (scope `adwords`, lecture seule), jeton d'actualisation chiffré côté serveur, identifiant client.
3. Le panneau de consentement est affiché par `stats-collect.js` (collecte d'audience en service, `STATS_ENABLED=true`) ; les visiteurs ayant déjà
   choisi avant cette version n'ont pas de choix « publicité » (= refus) tant qu'ils ne le donnent pas sur la page Gestion des cookies.

## Tests
`cd server && npm test` ; navigateur : `node --test test/browser/marketing-ads.js test/browser/stats-collect.js test/browser/stats-dashboard.js`.
Vérification en production : Tag Assistant / onglet Réseau (aucune requête Google sans consentement ; une conversion après un devis de test), puis Google Ads → Conversions.
