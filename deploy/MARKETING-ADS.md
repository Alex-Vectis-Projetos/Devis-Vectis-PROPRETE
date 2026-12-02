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

---

## Google Ads — connexion OAuth à l'API (Étape A)

Connexion OAuth du panneau **Marketing & Publicité** à l'API Google Ads. Elle est **indépendante de Gmail** : autre client OAuth, autre portée, autre stockage chiffré. Cette étape **ne lit aucune donnée publicitaire** ; elle obtient et conserve l'autorisation (jeton d'actualisation) pour les étapes suivantes.

## Variables d'environnement (VPS : `/etc/devis-vectis/api.env`, jamais dans Git ni dans le navigateur)

| Variable | Rôle |
|---|---|
| `GOOGLE_ADS_CLIENT_ID` | Identifiant du client OAuth **Google Ads** (différent de `GOOGLE_CLIENT_ID` de Gmail) |
| `GOOGLE_ADS_CLIENT_SECRET` | Secret de ce client |

Sans ces deux variables la fonction reste inactive : aucune route n'appelle Google. Si l'identifiant est identique à celui de Gmail, la connexion est refusée.
Après modification : `bash /opt/devis-vectis/deploy/post-deploy.sh` (recrée uniquement le conteneur `devis-vectis-api`).

## Google Cloud (client « Google Ads » distinct de « Devis VECTIS Gmail »)

1. Activer **Google Ads API** dans le projet.
2. Écran de consentement : ajouter la portée `https://www.googleapis.com/auth/adwords` et, en mode « Test », ajouter comme utilisateur de test le compte qui a accès au compte Google Ads. En mode « Test », le jeton expire après 7 jours : passer l'application en « Production » pour une connexion durable.
3. Identifiants → client OAuth « Application Web » :
   - Origines JavaScript autorisées : laisser vide.
   - **URI de redirection autorisé : `https://devis.mrprop.fr/api/marketing/google/oauth/callback`** (exactement).

## Routes

| Route | Accès |
|---|---|
| `POST /api/admin/marketing/google/connect/start` | administrateur + CSRF + Origin ; renvoie l'URL d'autorisation |
| `GET /api/marketing/google/oauth/callback` | autorisée par `state` à usage unique (10 min) + PKCE S256 |
| `GET /api/admin/marketing/google/status` | administrateur ; indicateurs seulement |
| `POST /api/admin/marketing/google/disconnect` | administrateur + CSRF ; supprime uniquement l'enregistrement Google Ads |

Le jeton d'actualisation est stocké chiffré (AES-256-GCM) dans la table `kv`, clé `google_ads_tokens`, avec une clé dérivée distincte. Aucun jeton d'accès n'est stocké, aucune migration n'est nécessaire.

## Connexion

1. Ouvrir Marketing & Publicité → « Connexion à l'API Google Ads » → **Connecter Google Ads**.
2. Choisir le compte Google ayant accès à Google Ads, accepter.
3. Retour sur le site ; rouvrir le panneau : état « Connectée ». Aucun secret n'est affiché.

## Retour arrière

Bouton **Déconnecter** (révoque le jeton chez Google puis supprime la clé `google_ads_tokens`), ou revert du PR. Gmail n'est jamais touché.

## Suite (non incluse)

Étape B : lecture des données (nécessite Developer Token Google Ads, Customer ID, et Login Customer ID si compte gestionnaire).

---

## Données réelles des plateformes (Google Ads API + API Marketing Meta)

Le panneau **Marketing & Publicité** lit, en lecture seule, les chiffres de campagne chez les plateformes : sections « Google Ads — données de la plateforme », « Meta Ads — données de la plateforme » et « Vue d'ensemble des plateformes ». Ces chiffres ne sont **jamais** mélangés aux données internes du site (visites, devis). Rien n'est estimé : un indicateur absent affiche « Non disponible », une plateforme en erreur n'affiche aucun chiffre.

### Variables d'environnement (`/etc/devis-vectis/api.env`, puis `bash /opt/devis-vectis/deploy/post-deploy.sh`)

| Variable | Obligatoire | Rôle |
|---|---|---|
| `GOOGLE_ADS_DEVELOPER_TOKEN` | oui (Google) | Jeton de développeur du compte gestionnaire (MCC) : niveau d'accès **Basic** requis pour un compte réel (le niveau « test » ne lit pas les vrais comptes) |
| `GOOGLE_ADS_CUSTOMER_ID` | oui (Google) | Identifiant du compte Google Ads à 10 chiffres (pas `AW-…`) |
| `GOOGLE_ADS_LOGIN_CUSTOMER_ID` | si accès via un MCC | Identifiant du compte gestionnaire (10 chiffres) |
| `GOOGLE_ADS_API_VERSION` | non | Défaut `v25` (version prise en charge jusqu'en août 2027) |
| `META_ADS_ACCESS_TOKEN` | oui (Meta) | Jeton d'**utilisateur système** avec la permission `ads_read` (jamais un jeton du Graph Explorer : il est temporaire) |
| `META_ADS_ACCOUNT_ID` | oui (Meta) | Identifiant du compte publicitaire (`act_123…` ou `123…`). S'il manque, le panneau liste les comptes accessibles avec le jeton |
| `META_GRAPH_VERSION` | non | Défaut `v25.0` |

Les valeurs ne sont jamais renvoyées par une route, ni écrites dans les journaux, ni présentes dans le navigateur. La connexion OAuth de Google Ads (section précédente) reste indépendante de Gmail.

### Jeton Meta de production
Meta Business → Paramètres → Utilisateurs → **Utilisateurs système** → créer un utilisateur système, lui attribuer le compte publicitaire (accès en lecture), puis « Générer un jeton » pour l'application avec la permission `ads_read`. Ce jeton ne dépend pas d'une session personnelle. Une erreur « jeton expiré ou invalide » dans le panneau signifie qu'il faut en générer un nouveau.

### Comportement
- Chaque appel aux plateformes est abandonné après 10 s ; réponses gardées 5 min en mémoire (bouton « Actualiser » possible après 20 s) pour ménager les quotas.
- Google : requêtes GAQL (`googleAds:search`) ; CPC, CPM, CTR et coût par conversion sont recalculés à partir des totaux. Meta : `act_<id>/insights` aux niveaux campagne, ensemble de publicités et publicité ; « Résultats » = actions `lead` enregistrées par Meta.
- Aucune table, aucune migration : rien n'est stocké.
