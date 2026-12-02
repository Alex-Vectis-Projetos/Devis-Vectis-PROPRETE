/* META PIXEL — VECTIS : Pixel Facebook / Instagram (1083072081415048), chargé UNIQUEMENT après le consentement du visiteur à la mesure de la publicité
   (stats-consent.js, VectisConsent.ads) donné avec la mention « Meta » (enregistrement { …, p: ['google','meta'] }). Un accord donné avant que Meta soit nommé
   ne vaut pas pour Meta (consentement spécifique) : le Pixel reste éteint tant que le visiteur n'a pas refait son choix.
   Sans consentement, avec DNT/GPC, après un refus ou un retrait : aucune requête vers Meta, aucun cookie, rien d'écrit.
   - Code de base officiel (fbevents.js), une seule instance : on ne réinstalle rien si window.fbq existe déjà ; fbq('init') et PageView ne sont appelés qu'une fois.
     La configuration automatique de Meta est coupée (autoConfig=false) : pas de collecte automatique de clics de boutons ni de champs de formulaire.
   - PageView : une fois par affichage de page, au moment où le Pixel est autorisé.
   - ViewContent : une fois par affichage, quand le visiteur ouvre la demande de devis (ancre #devis), sans aucun contenu du formulaire.
   - Lead : UNE fois par demande, quand le serveur a confirmé l'envoi (POST /api/quotes/<id>/finalize → 200 { ok:true, status:'sent' }), jamais sur un clic.
     Idempotence : mémoire de la page + sessionStorage + eventID = identifiant de la demande. Un échec d'envoi ne produit aucun événement.
   - Aucune donnée personnelle (nom, e-mail, téléphone, photos, contenu du formulaire) n'est transmise à Meta ; aucune valeur monétaire n'est inventée.
   - Retrait du consentement : fbq('consent','revoke') et plus aucun événement.
   Indépendant de vectis-ads.js (Google), du mailer et de l'API des devis. Toute erreur est avalée : jamais d'impact sur le site ni sur le formulaire. */
(function () {
  'use strict';
  try {
    if (window.VectisMeta) return;
    var PIXEL = '1083072081415048';
    var SRC = 'https://connect.facebook.net/en_US/fbevents.js';
    var SS_KEY = 'vectis_meta_sent';
    var started = false;        // Pixel initialisé dans cette page
    var script = 'none';        // 'none' | 'pending' | 'loaded' | 'error' (état du script de Meta ; « error » = bloqué par la CSP ou un bloqueur)
    var paused = false;
    var pageViewDone = false, viewContentDone = false;
    var sent = {};
    var fired = [];             // événements déclenchés dans CETTE page (diagnostic administrateur ; ce n'est pas une confirmation de Meta)

    function ads() { var c = window.VectisConsent; return c && c.ads ? c.ads : null; }
    // Accord publicitaire valide pour Meta : accordé, non bloqué par DNT/GPC, et donné avec la mention Meta (p contient « meta »).
    function allowed() {
      try {
        var a = ads();
        if (!a || a.get() !== 'granted') return false;
        var o = JSON.parse(window.localStorage.getItem(a.key));
        return !!(o && o.c === 'granted' && Object.prototype.toString.call(o.p) === '[object Array]' && o.p.indexOf('meta') >= 0);
      } catch (e) { return false; }
    }
    function editing() { return !!(document.body && document.body.classList.contains('v-editing')); }   // administrateur en édition : jamais compté
    function note(name) { fired.push({ event: name, at: Date.now() }); if (fired.length > 20) fired.shift(); }

    function install() {
      if (window.fbq) { return; }   // déjà présent (autre installation) : on ne réinstalle pas, on s'en sert
      /* Code de base officiel du Pixel Meta (sans <noscript> : il chargerait une image de Meta sans consentement) */
      !function (f, b, e, v, n, t, s) {
        if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
        if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = '2.0'; n.queue = [];
        t = b.createElement(e); t.async = !0; t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
      }(window, document, 'script', SRC);
      script = 'pending';
      var el = document.querySelector('script[src="' + SRC + '"]');
      if (el) {
        el.addEventListener('load', function () { script = 'loaded'; });
        el.addEventListener('error', function () { script = 'error'; });
      }
    }

    function start() {
      if (started || !allowed()) return;
      started = true;
      install();
      if (typeof window.fbq !== 'function') { started = false; return; }
      window.fbq('set', 'autoConfig', false, PIXEL);   // pas de collecte automatique (boutons, champs) : uniquement les événements ci-dessous
      window.fbq('init', PIXEL);                        // sans correspondance avancée : aucune donnée personnelle
      track('PageView');
      formView();
    }

    function track(name, params, opts) {
      try {
        if (!started || paused || !allowed() || editing() || typeof window.fbq !== 'function') return false;
        if (name === 'PageView') { if (pageViewDone) return false; pageViewDone = true; }
        if (params || opts) window.fbq('track', name, params || {}, opts || {}); else window.fbq('track', name);
        note(name);
        return true;
      } catch (e) { return false; }
    }

    function formView() {
      try {
        if (viewContentDone || (window.location.hash || '') !== '#devis') return;
        if (track('ViewContent', { content_name: 'Demande de devis', content_category: 'formulaire' })) viewContentDone = true;
      } catch (e) { /* ignoré */ }
    }

    function seen(id) {
      if (sent[id]) return true;
      try { var l = JSON.parse(window.sessionStorage.getItem(SS_KEY) || '[]'); return l.indexOf(id) >= 0; } catch (e) { return false; }
    }
    function remember(id) {
      sent[id] = true;
      try {
        var l = JSON.parse(window.sessionStorage.getItem(SS_KEY) || '[]');
        if (l.indexOf(id) < 0) { l.push(id); window.sessionStorage.setItem(SS_KEY, JSON.stringify(l.slice(-20))); }
      } catch (e) { /* mémoire de la page seulement */ }
    }

    // id = identifiant de la demande renvoyé par l'API (32 caractères hexadécimaux). Retourne true si un Lead a été envoyé.
    function lead(id) {
      try {
        id = String(id || '');
        if (!/^[0-9a-f]{32}$/.test(id)) return false;
        if (!allowed() || editing() || seen(id)) return false;
        start();
        if (!started) return false;
        if (!track('Lead', { content_name: 'Demande de devis' }, { eventID: id })) return false;
        remember(id);
        return true;
      } catch (e) { return false; }
    }

    // Observation passive de la réponse du serveur : 200 + { ok: true, status: 'sent' } = demande enregistrée ET e-mails envoyés.
    var origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (input, init) {
        var p = origFetch.apply(this, arguments);
        try {
          var url = typeof input === 'string' ? input : (input && input.url) || '';
          var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
          var m = method === 'POST' ? /\/api\/quotes\/([0-9a-f]{32})\/finalize(?:[?#]|$)/.exec(url) : null;
          if (m) {
            p.then(function (r) {
              if (!r || r.status !== 200) return;
              r.clone().json().then(function (j) { if (j && j.ok === true && j.status === 'sent') lead(m[1]); }).catch(function () { /* ignoré */ });
            }, function () { /* l'échec réseau est traité par le site */ });
          }
        } catch (e) { /* ignoré */ }
        return p;
      };
    }

    // État lisible par le panneau administrateur : ce navigateur seulement ; ce n'est PAS une confirmation de Meta.
    function state() {
      var a = ads(), c = a ? a.get() : null, scoped = false;
      try { var o = JSON.parse(window.localStorage.getItem(a.key)); scoped = !!(o && Object.prototype.toString.call(o.p) === '[object Array]' && o.p.indexOf('meta') >= 0); } catch (e) { /* ignoré */ }
      var consent = !a ? 'unavailable' : (window.VectisConsent.blocked && window.VectisConsent.blocked()) ? 'blocked' : c === 'granted' ? (scoped ? 'granted' : 'granted_without_meta') : c === 'denied' ? 'denied' : 'none';
      return { pixel: PIXEL, installed: true, consent: consent, started: started, script: script, events: fired.slice() };
    }

    window.VectisMeta = { lead: lead, state: state, pixel: PIXEL };

    window.addEventListener('hashchange', formView);
    var a = ads();
    if (a) {
      start();
      a.onChange(function (c) {
        if (c === 'granted' && allowed()) {
          if (started && paused) { paused = false; try { window.fbq('consent', 'grant'); } catch (e) { /* ignoré */ } }
          start();
        } else if (started) {
          paused = true;
          try { window.fbq('consent', 'revoke'); } catch (e) { /* ignoré */ }
        }
      });
    }
  } catch (e) { /* jamais d'impact sur le site */ }
})();
