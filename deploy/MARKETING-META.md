# Meta Ads — Facebook & Instagram (Pixel 1083072081415048)

Section indépendante du panneau « Marketing & Publicité » (le panneau Google Ads n'est pas modifié).

## Ce qui est installé
| Élément | Fichier | Rôle |
|---|---|---|
| Pixel | `vectis-meta.js` (chargé par `index.html`) | Code officiel `fbevents.js`, chargé **uniquement** après l'accord publicitaire donné avec la mention Meta (`vectis_ads_consent` = `{c:'granted', p:['google','meta']}`) |
| Événements | idem | `PageView` (1×/page), `ViewContent` (ancre `#devis`, 1×/page), `Lead` (après `POST /api/quotes/<id>/finalize` → 200 `{ok:true,status:'sent'}`, `eventID` = id de la demande) |
| API admin | `server/src/meta-admin.js` | `GET /api/admin/marketing/meta` : lecture seule, derrière `requireAdmin`, aucune table, aucune migration |
| Panneau | `admin-stats.js` | Section « Meta Ads — Facebook & Instagram » ajoutée après le panneau Google |
| Consentement | `stats-consent.js` | L'accord publicitaire enregistre la portée `p:['google','meta']` ; un accord antérieur (sans `p`) ne vaut pas pour Meta |
| CSP | `deploy/nginx-devis-vectis-headers.conf` | + `connect.facebook.net` (script, connect), `www.facebook.com` (img, connect) |

Pas de `<noscript>` Meta (il chargerait une image de Meta sans consentement). `autoConfig=false` : pas de collecte automatique de clics ni de champs de formulaire. Aucune donnée personnelle, aucune valeur monétaire.

## CSP : étape manuelle sur la VPS (comme pour Google)
`setup-server.sh` n'écrase pas un en-tête déjà défini. Après le déploiement, remplacer la ligne `Content-Security-Policy` du fichier **propre à devis.mrprop.fr** (snippet `devis-vectis-headers.conf` ou vhost), avec sauvegarde de ce seul fichier, `sudo nginx -t`, puis `systemctl reload nginx` seulement si le test passe (sinon restaurer la sauvegarde). Sans cette étape le Pixel est simplement bloqué par la CSP (inoffensif) ; le panneau admin l'indique (« Bloqué »).

## Validation dans le Gestionnaire d'événements Meta
1. Ouvrir https://devis.mrprop.fr dans un navigateur sans bloqueur de publicités, choisir **Tout accepter**.
2. Gestionnaire d'événements → Pixel 1083072081415048 → **Tester les événements** → saisir l'URL du site : `PageView` doit apparaître ; ouvrir `#devis` : `ViewContent`.
3. `Lead` n'apparaît qu'après l'envoi réel d'une demande (l'e-mail doit partir). Ne pas utiliser de vraies données clients.
4. Vérifier que les paramètres reçus se limitent à `content_name` / `content_category`, et que `eventID` = identifiant de la demande.
5. L'onglet « Vue d'ensemble » confirme la réception (délai possible jusqu'à ~20 min). Ce panneau VECTIS ne confirme jamais lui-même la réception.

## Ce qui reste « Non disponible »
Dernier événement reçu / PageView et Lead confirmés par Meta, clics, impressions, investissement, CPC, coût par conversion : nécessitent le Gestionnaire d'événements, l'API Conversions ou l'API Marketing de Meta (jeton conservé côté serveur). Rien n'est estimé.
