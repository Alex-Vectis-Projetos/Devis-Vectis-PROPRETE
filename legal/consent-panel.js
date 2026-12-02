/* Page « Gestion des cookies » : état de la mesure d'audience et de la publicité, Tout refuser / Tout accepter, et personnalisation (interrupteurs « Mesure d'audience » et « Mesure de la publicité »
   + Confirmer mes choix). Même module de choix que le panneau du site (stats-consent.js). Une seule lecture de /api/site/content (déjà publique)
   pour savoir si la mesure est en service. Aucune écriture, hors le choix du visiteur. Toute erreur est avalée. */
(function () {
  'use strict';
  var C = window.VectisConsent;
  var $ = function (id) { return document.getElementById(id); };
  var st = $('cstate'), bt = $('cbtns'), no = $('cNo'), yes = $('cYes'), aud = $('cAud'), cf = $('cConfirm'), adsSw = $('cAds');
  if (!st || !bt || !no || !yes || !aud || !cf) return;
  var active = null;   // true / false / null (inconnu)

  function render() {
    try {
      if (!C) { st.textContent = 'Aucune mesure d’audience ni de publicité n’est effectuée.'; bt.hidden = true; return; }
      if (C.blocked()) { st.textContent = 'Votre navigateur envoie le signal « Ne pas me suivre » (DNT) ou GPC : la mesure d’audience et la mesure de la publicité sont désactivées, aucun événement n’est envoyé et les étiquettes Google et Meta ne sont pas chargées.'; bt.hidden = true; return; }
      var c = C.get(), a = C.ads ? C.ads.get() : null;
      var one = function (v, nom) { return v === 'granted' ? 'Vous avez accepté ' + nom + '.' : v === 'denied' ? 'Vous avez refusé ' + nom + '.' : 'Vous n’avez pas encore fait de choix pour ' + nom + ' : rien n’est mesuré tant que vous n’avez pas accepté.'; };
      st.textContent = (active === true ? one(c, 'la mesure d’audience') + ' ' : 'La mesure d’audience n’est pas en service. ') + one(a, 'la mesure de la publicité (Google Ads, Meta)') + ' Vous pouvez modifier ces choix à tout moment.';
      bt.hidden = false;
      aud.checked = c === 'granted';
      if (adsSw) adsSw.checked = a === 'granted';
      no.setAttribute('aria-pressed', c === 'denied' ? 'true' : 'false');
      yes.setAttribute('aria-pressed', c === 'granted' ? 'true' : 'false');
    } catch (e) { /* ignoré */ }
  }
  function setAll(v) { if (!C) return; if (C.ads) C.ads.set(v); C.set(v); render(); }
  no.addEventListener('click', function () { setAll('denied'); });
  yes.addEventListener('click', function () { setAll('granted'); });
  cf.addEventListener('click', function () {
    if (!C) return;
    var wantAud = aud.checked ? 'granted' : 'denied', wantAds = adsSw && adsSw.checked ? 'granted' : 'denied';   // lus AVANT toute écriture : l'écriture rafraîchit les interrupteurs
    if (C.ads) C.ads.set(wantAds);
    C.set(wantAud); render();
  });
  if (C) { C.onChange(render); if (C.ads) C.ads.onChange(render); }

  try {
    window.fetch('/api/site/content', { cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { active = !!(j && j.ok === true && j.stats === true); render(); },
            function () { active = false; render(); });
  } catch (e) { active = false; render(); }
})();
