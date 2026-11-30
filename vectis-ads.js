/* GOOGLE ADS — VECTIS : étiquette de mesure des annonces et conversion « demande de devis envoyée ».
   - L'étiquette Google (gtag.js) n'est chargée QU'APRÈS le consentement du visiteur à la mesure de la publicité (stats-consent.js, VectisConsent.ads).
     Sans consentement, avec DNT/GPC, ou après un refus : aucune requête vers Google, aucun cookie, rien d'écrit.
   - Une seule instance : un identifiant de script unique et un drapeau ; gtag('config') n'est appelé qu'une fois.
   - La conversion est envoyée UNE fois par demande de devis, au moment où le serveur a confirmé l'envoi (VectisAds.convert(id), appelé par le site
     après la réponse « finalisation réussie » de l'API). Doublons évités : mémoire de la page + sessionStorage (rechargement, retour arrière,
     nouvelle soumission de la même demande) + transaction_id (Google ignore une même transaction).
   - Si le consentement est retiré, la conversion n'est plus envoyée ; l'état « refusé » est transmis à Google (consent update).
   Ne dépend ni du mailer, ni de l'API des devis, ni de GTM. Toute erreur est avalée : jamais d'impact sur le site ni sur le formulaire. */
(function () {
  'use strict';
  try {
    if (window.VectisAds) return;
    var TAG = 'AW-18603243487';
    var SEND_TO = 'AW-18603243487/rBixCO7J-8EdEN_v26ZF';
    var SS_KEY = 'vectis_ads_sent';
    var loaded = false;
    var sent = {};

    function ads() { var c = window.VectisConsent; return c && c.ads ? c.ads : null; }
    function granted() { var a = ads(); return !!a && a.get() === 'granted'; }

    function gtag() { (window.dataLayer = window.dataLayer || []).push(arguments); }

    function load() {
      if (loaded || !granted() || document.getElementById('vectis-gtag')) return;
      loaded = true;
      window.dataLayer = window.dataLayer || [];
      gtag('consent', 'default', { ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'denied' });
      gtag('js', new Date());
      gtag('config', TAG);
      var s = document.createElement('script');
      s.id = 'vectis-gtag'; s.async = true;
      s.src = 'https://www.googletagmanager.com/gtag/js?id=' + TAG;
      document.head.appendChild(s);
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

    // id = identifiant de la demande, renvoyé par l'API (32 caractères hexadécimaux). Retourne true si une conversion a été envoyée.
    function convert(id) {
      try {
        id = String(id || '');
        if (!/^[0-9a-f]{32}$/.test(id)) return false;
        if (!granted()) return false;
        if (seen(id)) return false;
        load();
        remember(id);
        gtag('event', 'conversion', { send_to: SEND_TO, value: 1.0, currency: 'EUR', transaction_id: id });
        return true;
      } catch (e) { return false; }
    }

    // Observation passive de la réponse du serveur à POST /api/quotes/<id>/finalize : 200 + { ok: true, status: 'sent' } = demande enregistrée ET e-mails envoyés.
    // Le formulaire (sendQuote) n'est pas modifié ; la promesse rendue au site est exactement celle de fetch.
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
              r.clone().json().then(function (j) { if (j && j.ok === true && j.status === 'sent') convert(m[1]); }).catch(function () { /* ignoré */ });
            }, function () { /* l'échec réseau est traité par le site */ });
          }
        } catch (e) { /* ignoré */ }
        return p;
      };
    }

    window.VectisAds = { convert: convert, loaded: function () { return loaded; }, tag: TAG };

    var a = ads();
    if (a) {
      load();
      a.onChange(function (c) {
        if (c === 'granted') load();
        else if (loaded) gtag('consent', 'update', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
      });
    }
  } catch (e) { /* jamais d'impact sur le site */ }
})();
