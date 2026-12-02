/* VECTIS — tableau de bord STATISTIQUES (administration).
   Chargé uniquement après une connexion administrateur réussie ET si l'API répond à /api/admin/stats/status.
   Toute donnée affichée est insérée avec textContent : jamais innerHTML. Graphiques en SVG, sans bibliothèque externe. */
(function () {
  'use strict';

  var SVGNS = 'http://www.w3.org/2000/svg';
  var NF = new Intl.NumberFormat('fr-FR');
  var NF1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
  var DEVICE_LABEL = { mobile: 'Mobile', desktop: 'Ordinateur', tablet: 'Tablette' };
  var RANGES = [['today', 'Aujourd’hui'], ['7d', '7 jours'], ['30d', '30 jours'], ['90d', '90 jours'], ['custom', 'Personnalisé']];

  var CSS = [
    '.vst{position:fixed;inset:0;z-index:88;background:rgba(0,0,0,.86);overflow:auto;-webkit-overflow-scrolling:touch}',
    '.vst[hidden]{display:none}',
    '.vst-card{position:relative;max-width:1180px;margin:0 auto;min-height:100%;background:linear-gradient(180deg,#14130f,#070706);border-left:1px solid var(--line-soft);border-right:1px solid var(--line-soft);padding:0 max(16px,env(safe-area-inset-right,0px)) calc(28px + env(safe-area-inset-bottom,0px)) max(16px,env(safe-area-inset-left,0px));color:var(--text)}',
    '.vst-head{position:sticky;top:0;z-index:3;display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;padding:calc(14px + env(safe-area-inset-top,0px)) 0 12px;background:linear-gradient(180deg,#14130f 78%,rgba(20,19,15,0));border-bottom:1px solid var(--line-soft)}',
    '.vst-head h2{margin:0;font-size:20px;display:flex;align-items:center;gap:9px}',
    '.vst-head h2 svg{width:22px;height:22px;color:var(--gold-hi)}',
    '.vst-close{margin-left:auto;width:36px;height:36px;border-radius:50%;border:1px solid var(--line);background:transparent;color:var(--text);font:inherit;font-size:18px;cursor:pointer;display:grid;place-items:center}',
    '.vst-close:hover,.vst-close:focus-visible{border-color:var(--gold-hi);color:var(--gold-hi)}',
    '.vst-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:14px 0 4px}',
    '.vst-chip{min-height:34px;padding:5px 13px;border-radius:99px;border:1px solid var(--line);background:transparent;color:var(--text);font:inherit;font-size:13px;cursor:pointer}',
    '.vst-chip:hover,.vst-chip:focus-visible{border-color:var(--gold-hi);color:var(--gold-hi)}',
    '.vst-chip[aria-pressed="true"]{background:var(--gold);border-color:var(--gold);color:#16120a;font-weight:700}',
    '.vst-custom{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:13px;color:var(--muted)}',
    '.vst-custom[hidden]{display:none}',
    '.vst-custom input{min-height:34px;border-radius:9px;border:1px solid var(--line);background:#0b0a08;color:var(--text);font:inherit;padding:3px 8px;color-scheme:dark}',
    '.vst-cmp{display:inline-flex;align-items:center;gap:7px;margin-left:auto;font-size:13px;color:var(--muted);cursor:pointer}',
    '.vst-cmp input{accent-color:var(--gold)}',
    '.vst-sub{margin:4px 0 0;font-size:12.5px;color:var(--muted)}',
    '.vst-grid{display:grid;gap:14px;margin-top:16px}',
    '.vst-kpis{grid-template-columns:repeat(auto-fit,minmax(168px,1fr))}',
    '.vst-two{grid-template-columns:minmax(0,1.6fr) minmax(0,1fr)}',
    '.vst-even{grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr))}',
    '@media(max-width:820px){.vst-two{grid-template-columns:minmax(0,1fr)}}',
    '.vst-box{border:1px solid var(--line-soft);border-radius:14px;background:rgba(255,255,255,.02);padding:14px 14px 12px;min-width:0}',
    '.vst-box h3{margin:0 0 2px;font-size:14px;color:var(--gold-hi);letter-spacing:.02em}',
    '.vst-box .vst-note{margin:0 0 8px;font-size:12px;color:var(--muted)}',
    '.vst-kpi .v{font-size:28px;font-weight:700;line-height:1.15;margin-top:6px;font-variant-numeric:tabular-nums}',
    '.vst-kpi .l{font-size:12.5px;color:var(--muted)}',
    '.vst-kpi .d{display:inline-block;margin-top:4px;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}',
    '.vst-up{color:#59d36a}.vst-down{color:#ff8a7a}.vst-flat{color:var(--muted)}',
    '.vst svg{display:block;width:100%;height:auto;overflow:visible}',
    '.vst .ax{stroke:rgba(247,243,234,.12);stroke-width:1}',
    '.vst .tx{fill:var(--muted);font-size:11px}',
    '.vst-leg{display:flex;flex-wrap:wrap;gap:6px 14px;margin:2px 0 6px;font-size:12.5px;color:var(--muted)}',
    '.vst-leg button{display:inline-flex;align-items:center;gap:6px;border:0;background:none;color:inherit;font:inherit;cursor:pointer;padding:2px 0}',
    '.vst-leg button[aria-pressed="false"]{opacity:.45;text-decoration:line-through}',
    '.vst-sw{width:18px;height:0;border-top:3px solid currentColor;display:inline-block}',
    '.vst-sw.dash{border-top-style:dashed}',
    '.vst-sq{width:11px;height:11px;border-radius:3px;display:inline-block}',
    '.vst-tip{position:absolute;z-index:5;pointer-events:none;background:#0b0a08;border:1px solid var(--gold);border-radius:9px;padding:7px 10px;font-size:12px;line-height:1.45;box-shadow:0 6px 20px rgba(0,0,0,.6);white-space:nowrap}',
    '.vst-wrap{position:relative}',
    '.vst-donut{display:flex;flex-wrap:wrap;align-items:center;gap:14px}.vst-donut svg{width:150px;flex:0 0 150px}',
    '.vst-dl{flex:1;min-width:150px;display:grid;gap:7px;font-size:13px}',
    '.vst-dl div{display:flex;align-items:center;gap:8px}.vst-dl b{margin-left:auto;font-variant-numeric:tabular-nums}',
    '.vst-rows{display:grid;gap:9px;margin-top:6px}',
    '.vst-row{display:grid;grid-template-columns:minmax(96px,34%) 1fr auto;align-items:center;gap:9px;font-size:13px}',
    '.vst-row .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.vst-track{height:12px;border-radius:7px;background:rgba(247,243,234,.07);overflow:hidden}',
    '.vst-fill{height:100%;border-radius:7px;background:var(--gold-grad,linear-gradient(90deg,#e0aa27,#f6d36a))}',
    '.vst-fill.g{background:linear-gradient(90deg,#3a9d4d,#59d36a)}',
    '.vst-row .n{font-variant-numeric:tabular-nums;font-weight:600;text-align:right;min-width:42px}',
    '.vst-row small{color:var(--muted);font-weight:400;margin-left:6px}',
    '.vst-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-top:6px}',
    '.vst-tile{border:1px solid var(--line-soft);border-radius:12px;padding:10px 12px}',
    '.vst-tile .v{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums}.vst-tile .l{font-size:12px;color:var(--muted)}',
    '.vst-fun{display:grid;gap:10px;margin-top:6px}',
    '.vst-fun .r{display:grid;grid-template-columns:28px minmax(0,1fr);gap:10px;align-items:center}',
    '.vst-fun .i{width:28px;height:28px;border-radius:50%;border:1px solid var(--line);display:grid;place-items:center;font-size:12px;color:var(--gold-hi)}',
    '.vst-fun .t{display:flex;flex-wrap:wrap;gap:2px 10px;justify-content:space-between;font-size:13px;margin-bottom:4px}',
    '.vst-fun .t b{font-variant-numeric:tabular-nums}.vst-fun .t span{color:var(--muted);font-size:12px}',
    '.vst-nm{margin:6px 0 0;padding:0;list-style:none;display:grid;gap:8px;font-size:12.5px;color:var(--muted)}',
    '.vst-nm b{color:var(--text);display:block;font-weight:600}',
    '.vst-btn{min-height:36px;padding:5px 15px;border-radius:99px;border:1px solid var(--gold);background:var(--gold);color:#16120a;font:inherit;font-weight:700;cursor:pointer}',
    '.vst-btn.sec{background:transparent;color:var(--text);border-color:var(--line);font-weight:500}',
    '.vst-btn:disabled{opacity:.55;cursor:default}',
    '.vst-msg{margin:12px 0 0;padding:10px 12px;border-radius:10px;border:1px solid var(--line);font-size:13px}',
    '.vst-msg.err{border-color:#ff8a7a;color:#ffb3a8}',
    '.vst-foot{margin:18px 0 0;font-size:12px;color:var(--muted)}',
    '.vst-off{margin:0 0 14px;padding:10px 14px;border:1px solid var(--gold);border-radius:10px;color:var(--gold-hi);font-size:13px;line-height:1.5}',
    '.vst-empty{padding:18px 4px;color:var(--muted);font-size:13px}',
    '.vst-sect{margin:30px 0 0;padding-top:18px;border-top:1px solid var(--line);font-size:17px;font-weight:700;color:var(--gold-hi)}',
    'p.vst-note{margin:6px 0 10px;font-size:12px;color:var(--muted)}',
    '.vst-scroll{overflow-x:auto;margin-top:8px}.vst-ptbl{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums}.vst-ptbl th,.vst-ptbl td{padding:6px 8px;border-bottom:1px solid var(--line-soft);text-align:right;white-space:nowrap}.vst-ptbl th:first-child,.vst-ptbl td:first-child{text-align:left;white-space:normal;min-width:130px}.vst-ptbl th{color:var(--muted);font-weight:600}.vst-ptbl td.na{color:var(--muted)}',
    '.vst-src{display:inline-block;margin-top:6px;padding:2px 9px;border-radius:99px;border:1px solid var(--line);font-size:11px;color:var(--muted)}',
    '.vst-src.ok{border-color:#3a9d4d;color:#7fdc8e}',
    '.vst-kpi.na .v{color:var(--muted);font-size:16px;font-weight:600}',
    '@media(max-width:520px){.vst-head{padding-right:46px}.vst-close{position:absolute;right:0;top:calc(12px + env(safe-area-inset-top,0px))}.vst-row{grid-template-columns:minmax(80px,38%) 1fr auto}.vst-kpi .v{font-size:24px}.vst-cmp{margin-left:0}}'
  ].join('\n');

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function sv(tag, attrs) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    return e;
  }
  function fmtDay(d, long) {
    var dt = new Date(d + 'T00:00:00Z');
    return dt.toLocaleDateString('fr-FR', long ? { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' } : { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  }
  function niceMax(v) {
    if (v <= 4) return 4;
    var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
    var n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }

  /* ----- state ----- */
  var S = { view: 'stats', ctx: null, root: null, range: '30d', from: '', to: '', compare: true, series: { visitors: true, sessions: true }, data: null, busy: false, tip: null, opener: null };

  function ensureStyle() {
    if (document.getElementById('vstStyle')) return;
    var st = document.createElement('style');
    st.id = 'vstStyle';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  function request(method, url, body) {
    var h = { Accept: 'application/json' };
    if (method !== 'GET') { h['Content-Type'] = 'application/json'; h['X-CSRF-Token'] = S.ctx.csrf() || ''; }
    return fetch(url, { method: method, credentials: 'same-origin', headers: h, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j.status_code = r.status; return j; }); });
  }

  /* ----- charts ----- */
  function showTip(wrap, x, y, lines) {
    hideTip();
    var t = el('div', 'vst-tip');
    lines.forEach(function (l, i) { var d = el('div', null, l); if (i === 0) d.style.fontWeight = '700'; t.appendChild(d); });
    wrap.appendChild(t);
    var w = wrap.clientWidth;
    var left = Math.min(Math.max(4, x + 12), Math.max(4, w - t.offsetWidth - 4));
    t.style.left = left + 'px';
    t.style.top = Math.max(0, y - t.offsetHeight - 10) + 'px';
    S.tip = t;
  }
  function hideTip() { if (S.tip && S.tip.parentNode) S.tip.parentNode.removeChild(S.tip); S.tip = null; }

  function frame(W, H, pad, maxV, days) {
    var g = sv('g', {});
    var x0 = pad.l, x1 = W - pad.r, y0 = H - pad.b, y1 = pad.t;
    for (var i = 0; i <= 4; i++) {
      var y = y0 - ((y0 - y1) * i) / 4;
      g.appendChild(sv('line', { x1: x0, x2: x1, y1: y, y2: y, class: 'ax' }));
      var t = sv('text', { x: x0 - 6, y: y + 4, 'text-anchor': 'end', class: 'tx' });
      t.textContent = NF.format(Math.round((maxV * i) / 4));
      g.appendChild(t);
    }
    var n = days.length, ticks = Math.min(6, n);
    for (var k = 0; k < ticks; k++) {
      var idx = ticks === 1 ? 0 : Math.round((k * (n - 1)) / (ticks - 1));
      var x = n === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * idx) / (n - 1);
      var tx = sv('text', { x: x, y: H - 6, 'text-anchor': k === 0 ? 'start' : k === ticks - 1 ? 'end' : 'middle', class: 'tx' });
      tx.textContent = fmtDay(days[idx]);
      g.appendChild(tx);
    }
    return g;
  }

  function lineChart(box, d) {
    var W = 640, H = 250, pad = { l: 40, r: 10, t: 10, b: 24 };
    var days = d.daily.map(function (x) { return x.day; });
    var defs = [
      { key: 'visitors', label: 'Visiteurs', color: '#f6d36a', dash: false },
      { key: 'sessions', label: 'Sessions', color: '#a8a396', dash: false }
    ];
    var maxV = 1;
    defs.forEach(function (s) {
      if (!S.series[s.key]) return;
      d.daily.forEach(function (x) { if (x[s.key] > maxV) maxV = x[s.key]; });
      if (S.compare) d.previousDaily.forEach(function (x) { if (x[s.key] > maxV) maxV = x[s.key]; });
    });
    maxV = niceMax(maxV);
    var wrap = el('div', 'vst-wrap');
    var leg = el('div', 'vst-leg');
    defs.forEach(function (s) {
      var b = el('button'); b.type = 'button'; b.setAttribute('aria-pressed', S.series[s.key] ? 'true' : 'false'); b.style.color = s.color;
      var sw = el('span', 'vst-sw'); b.appendChild(sw);
      var tx = el('span', null, s.label); tx.style.color = 'var(--text)'; b.appendChild(tx);
      b.onclick = function () { S.series[s.key] = !S.series[s.key]; if (!S.series.visitors && !S.series.sessions) S.series[s.key] = true; render(); };
      leg.appendChild(b);
    });
    if (S.compare) {
      var c = el('span'); c.style.display = 'inline-flex'; c.style.alignItems = 'center'; c.style.gap = '6px';
      var sw2 = el('span', 'vst-sw dash'); sw2.style.color = '#a8a396'; c.appendChild(sw2); c.appendChild(el('span', null, 'Période précédente'));
      leg.appendChild(c);
    }
    box.appendChild(leg);
    var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Évolution quotidienne des visiteurs et des sessions sur ' + days.length + ' jours' });
    svg.appendChild(frame(W, H, pad, maxV, days));
    var x0 = pad.l, x1 = W - pad.r, y0 = H - pad.b, y1 = pad.t, n = days.length;
    var X = function (i) { return n === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * i) / (n - 1); };
    var Y = function (v) { return y0 - ((y0 - y1) * v) / maxV; };
    function path(vals) { return vals.map(function (v, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); }).join(' '); }
    defs.forEach(function (s) {
      if (!S.series[s.key]) return;
      if (S.compare) {
        var pv = d.previousDaily.map(function (x) { return x[s.key]; });
        svg.appendChild(sv('path', { d: path(pv), fill: 'none', stroke: s.color, 'stroke-width': 1.6, 'stroke-dasharray': '4 4', opacity: .55 }));
      }
      var vals = d.daily.map(function (x) { return x[s.key]; });
      if (s.key === 'visitors') {
        svg.appendChild(sv('path', { d: path(vals) + ' L' + X(n - 1).toFixed(1) + ' ' + y0 + ' L' + X(0).toFixed(1) + ' ' + y0 + ' Z', fill: s.color, opacity: .1 }));
      }
      svg.appendChild(sv('path', { d: path(vals), fill: 'none', stroke: s.color, 'stroke-width': 2.4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      if (n <= 31) vals.forEach(function (v, i) { svg.appendChild(sv('circle', { cx: X(i), cy: Y(v), r: 2.8, fill: s.color })); });
    });
    var guide = sv('line', { y1: y1, y2: y0, stroke: '#f6d36a', 'stroke-width': 1, opacity: 0 });
    svg.appendChild(guide);
    var hit = sv('rect', { x: x0, y: y1, width: x1 - x0, height: y0 - y1, fill: 'transparent' });
    svg.appendChild(hit);
    function move(ev) {
      var r = svg.getBoundingClientRect();
      var px = ((ev.clientX - r.left) / r.width) * W;
      var i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((px - x0) / (x1 - x0)) * (n - 1))));
      guide.setAttribute('x1', X(i)); guide.setAttribute('x2', X(i)); guide.setAttribute('opacity', .5);
      var row = d.daily[i];
      var lines = [fmtDay(row.day, true), 'Visiteurs : ' + NF.format(row.visitors), 'Sessions : ' + NF.format(row.sessions)];
      if (S.compare && d.previousDaily[i]) lines.push('Précédent : ' + NF.format(d.previousDaily[i].visitors) + ' visiteurs, ' + NF.format(d.previousDaily[i].sessions) + ' sessions');
      var wr = wrap.getBoundingClientRect();
      showTip(wrap, ev.clientX - wr.left, ev.clientY - wr.top, lines);
    }
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerdown', move);
    hit.addEventListener('pointerleave', function () { hideTip(); guide.setAttribute('opacity', 0); });
    wrap.appendChild(svg);
    box.appendChild(wrap);
  }

  function quotesChart(box, d) {
    var W = 640, H = 210, pad = { l: 40, r: 10, t: 10, b: 24 };
    var days = d.daily.map(function (x) { return x.day; }), n = days.length;
    var maxV = 1;
    d.daily.forEach(function (x) { if (x.quotes > maxV) maxV = x.quotes; });
    if (S.compare) d.previousDaily.forEach(function (x) { if (x.quotes > maxV) maxV = x.quotes; });
    maxV = niceMax(maxV);
    var leg = el('div', 'vst-leg');
    [['#d9a521', 'Demandes reçues'], ['#59d36a', 'Envoyées par e-mail']].forEach(function (a) {
      var s = el('span'); s.style.display = 'inline-flex'; s.style.alignItems = 'center'; s.style.gap = '6px';
      var q = el('span', 'vst-sq'); q.style.background = a[0]; s.appendChild(q); s.appendChild(el('span', null, a[1])); leg.appendChild(s);
    });
    box.appendChild(leg);
    var wrap = el('div', 'vst-wrap');
    var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Demandes de devis par jour : ' + NF.format(d.quotes.created) + ' reçues, ' + NF.format(d.quotes.sent) + ' envoyées' });
    svg.appendChild(frame(W, H, pad, maxV, days));
    var x0 = pad.l, x1 = W - pad.r, y0 = H - pad.b, y1 = pad.t;
    var slot = (x1 - x0) / n, bw = Math.max(1.2, Math.min(9, slot * 0.36));   // two bars side by side: received, then sent
    d.daily.forEach(function (x, i) {
      var cx = x0 + slot * (i + 0.5);
      var h1 = ((y0 - y1) * x.quotes) / maxV, h2 = ((y0 - y1) * x.quotesSent) / maxV;
      var r1 = sv('rect', { x: cx - bw - 0.5, y: y0 - h1, width: bw, height: Math.max(0, h1), fill: '#d9a521', rx: 1.5 });
      var r2 = sv('rect', { x: cx + 0.5, y: y0 - h2, width: bw, height: Math.max(0, h2), fill: '#59d36a', rx: 1.5 });
      svg.appendChild(r1); svg.appendChild(r2);
      var hit = sv('rect', { x: cx - slot / 2, y: y1, width: slot, height: y0 - y1, fill: 'transparent' });
      hit.addEventListener('pointermove', function (ev) {
        var wr = wrap.getBoundingClientRect();
        var lines = [fmtDay(x.day, true), 'Reçues : ' + NF.format(x.quotes), 'Envoyées : ' + NF.format(x.quotesSent)];
        if (S.compare && d.previousDaily[i]) lines.push('Période précédente : ' + NF.format(d.previousDaily[i].quotes) + ' reçues');
        showTip(wrap, ev.clientX - wr.left, ev.clientY - wr.top, lines);
      });
      hit.addEventListener('pointerleave', hideTip);
      svg.appendChild(hit);
    });
    wrap.appendChild(svg);
    box.appendChild(wrap);
  }

  function donut(box, d) {
    var total = d.devices.reduce(function (s, x) { return s + x.visitors; }, 0);
    var colors = { mobile: '#f6d36a', desktop: '#d9a521', tablet: '#8a6a1d' };
    var row = el('div', 'vst-donut');
    var svg = sv('svg', { viewBox: '0 0 120 120', role: 'img', 'aria-label': 'Répartition des visiteurs par appareil' });
    var R = 46, C = 2 * Math.PI * R, off = 0;
    svg.appendChild(sv('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: 'rgba(247,243,234,.07)', 'stroke-width': 18 }));
    if (total > 0) d.devices.forEach(function (x) {
      var len = (C * x.visitors) / total;
      if (len <= 0) return;
      svg.appendChild(sv('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: colors[x.device], 'stroke-width': 18, 'stroke-dasharray': len.toFixed(2) + ' ' + (C - len).toFixed(2), 'stroke-dashoffset': (-off).toFixed(2), transform: 'rotate(-90 60 60)' }));
      off += len;
    });
    var t = sv('text', { x: 60, y: 58, 'text-anchor': 'middle', fill: '#f7f3ea', 'font-size': 17, 'font-weight': 700 }); t.textContent = NF.format(total); svg.appendChild(t);
    var t2 = sv('text', { x: 60, y: 73, 'text-anchor': 'middle', class: 'tx' }); t2.textContent = 'visiteurs'; svg.appendChild(t2);
    row.appendChild(svg);
    var dl = el('div', 'vst-dl');
    d.devices.forEach(function (x) {
      var r = el('div');
      var q = el('span', 'vst-sq'); q.style.background = colors[x.device]; r.appendChild(q);
      r.appendChild(el('span', null, DEVICE_LABEL[x.device]));
      r.appendChild(el('b', null, (x.sharePct == null ? '—' : NF1.format(x.sharePct) + ' %')));
      dl.appendChild(r);
      var s = el('div'); s.style.cssText = 'margin:-4px 0 0 19px;font-size:12px;color:var(--muted)'; s.appendChild(el('span', null, NF.format(x.visitors) + ' visiteurs · ' + NF.format(x.sessions) + ' sessions'));
      dl.appendChild(s);
    });
    row.appendChild(dl);
    box.appendChild(row);
  }

  function bars(box, rows, max, cls) {
    var wrap = el('div', 'vst-rows');
    rows.forEach(function (r) {
      var line = el('div', 'vst-row');
      var nm = el('span', 'nm', r.label); nm.title = r.label; line.appendChild(nm);
      var tr = el('div', 'vst-track'); var f = el('div', 'vst-fill' + (cls ? ' ' + cls : '')); f.style.width = (max ? Math.max(2, (r.value / max) * 100) : 0) + '%'; tr.appendChild(f); line.appendChild(tr);
      var n = el('span', 'n', NF.format(r.value)); if (r.extra) n.appendChild(el('small', null, r.extra)); line.appendChild(n);
      wrap.appendChild(line);
    });
    box.appendChild(wrap);
  }

  function box(title, note) {
    var b = el('section', 'vst-box');
    b.appendChild(el('h3', null, title));
    if (note) b.appendChild(el('p', 'vst-note', note));
    return b;
  }

  function kpi(label, value, deltaPct, hint) {
    var b = el('div', 'vst-box vst-kpi');
    b.appendChild(el('div', 'l', label));
    b.appendChild(el('div', 'v', value));
    var d = el('span', 'd');
    if (deltaPct === undefined) { d.textContent = hint || ''; d.className = 'd vst-flat'; }
    else if (deltaPct === null) { d.textContent = '— vs période précédente'; d.className = 'd vst-flat'; d.title = 'La période précédente ne contient pas de données.'; }
    else { d.textContent = (deltaPct > 0 ? '▲ +' : deltaPct < 0 ? '▼ ' : '= ') + NF1.format(deltaPct) + ' % vs période précédente'; d.className = 'd ' + (deltaPct > 0 ? 'vst-up' : deltaPct < 0 ? 'vst-down' : 'vst-flat'); }
    b.appendChild(d);
    return b;
  }

  /* ----- page ----- */
  function render() {
    hideTip();
    var card = S.root.querySelector('.vst-body');
    card.textContent = '';
    var d = S.data;
    if (!d) return;
    if (S.view === 'marketing') { renderMarketing(card, d); renderAdsConnection(card, S.gads, S.gadsErr); renderGoogleAdsData(card, S.gdata, S.gdErr); renderMeta(card, S.meta, S.metaErr); renderMetaAdsData(card, S.mdata, S.mdErr); renderPlatforms(card); return; }
    var r = d.range;

    var sub = el('p', 'vst-sub', 'Du ' + fmtDay(r.from, true) + ' au ' + fmtDay(r.to, true) + ' (' + r.days + ' jour' + (r.days > 1 ? 's' : '') + ') · comparé au ' + fmtDay(d.previous.from) + ' – ' + fmtDay(d.previous.to) + ' · fuseau Europe/Paris');
    card.appendChild(sub);
    if (d.collectionEnabled === false) {
      var off = el('p', 'vst-off', 'La collecte des visites est désactivée : aucun visiteur n’est mesuré pour le moment. Seuls les devis (table des demandes) apparaissent ci-dessous.');
      off.setAttribute('role', 'status');
      card.appendChild(off);
    }

    var k = el('div', 'vst-grid vst-kpis');
    k.appendChild(kpi('Visiteurs (visiteurs-jours)', NF.format(d.totals.visitors), d.deltas.visitors));
    k.appendChild(kpi('Sessions (visites)', NF.format(d.totals.sessions), d.deltas.sessions));
    k.appendChild(kpi('Événements mesurés', NF.format(d.totals.events), d.deltas.events));
    k.appendChild(kpi('Sessions par visiteur', d.totals.sessionsPerVisitor == null ? '—' : NF1.format(d.totals.sessionsPerVisitor), undefined, 'moyenne de la période'));
    k.appendChild(kpi('Demandes de devis reçues', NF.format(d.quotes.created), d.deltas.quotes));
    k.appendChild(kpi('Taux de conversion', d.conversion.rate == null ? '—' : NF1.format(d.conversion.rate) + ' %', undefined, d.conversion.definition + ' (' + NF.format(d.conversion.numerator) + ' ÷ ' + NF.format(d.conversion.denominator) + ')'));
    card.appendChild(k);

    var g1 = el('div', 'vst-grid vst-two');
    var b1 = box('Visiteurs et sessions par jour', 'Visiteurs = visiteurs-jours : un même visiteur n’est pas reconnu d’un jour à l’autre.');
    lineChart(b1, d);
    g1.appendChild(b1);
    var b2 = box('Appareils', 'Part des visiteurs par type d’appareil.');
    donut(b2, d);
    g1.appendChild(b2);
    card.appendChild(g1);

    var g2 = el('div', 'vst-grid vst-two');
    var b3 = box('Évolution des demandes de devis', 'Source : demandes enregistrées par l’API (serveur), pas de simples clics.');
    quotesChart(b3, d);
    g2.appendChild(b3);
    var b4 = box('Interactions importantes', 'Sessions ayant réalisé l’action (une fois par session).');
    var tiles = el('div', 'vst-tiles');
    [['Galerie ouverte', d.interactions.galleryOpens], ['Formulaire ouvert', d.interactions.formOpens], ['Remplissage commencé', d.interactions.formStarts], ['Clics téléphone', d.interactions.phoneClicks], ['Clics e-mail', d.interactions.emailClicks]].forEach(function (a) {
      var t = el('div', 'vst-tile'); t.appendChild(el('div', 'v', NF.format(a[1]))); t.appendChild(el('div', 'l', a[0])); tiles.appendChild(t);
    });
    b4.appendChild(tiles);
    g2.appendChild(b4);
    card.appendChild(g2);

    var g3 = el('div', 'vst-grid vst-even');
    var b5 = box('Catégories les plus consultées', 'Sessions ayant consulté la catégorie, avec ouvertures de galerie.');
    if (!d.categories.length) b5.appendChild(el('p', 'vst-empty', 'Aucune consultation de catégorie sur cette période.'));
    else {
      var max = d.categories.reduce(function (m, c) { return Math.max(m, c.views); }, 1);
      bars(b5, d.categories.slice(0, 10).map(function (c) { return { label: c.label, value: c.views, extra: c.galleryOpens ? c.galleryOpens + ' gal.' : '' }; }), max);
      if (d.categoriesOthersViews) b5.appendChild(el('p', 'vst-note', 'Autres (catégories inconnues ou supprimées) : ' + NF.format(d.categoriesOthersViews)));
    }
    g3.appendChild(b5);
    var b6 = box('Entonnoir de conversion', 'Étapes distinctes : un clic n’est pas un devis. Les unités changent selon l’étape.');
    var fun = el('div', 'vst-fun');
    var top = d.funnel[0].value || 1;
    d.funnel.forEach(function (s, i) {
      var row = el('div', 'r');
      row.appendChild(el('div', 'i', String(i + 1)));
      var c = el('div');
      var t = el('div', 't');
      t.appendChild(el('span', null, s.label));
      var right = el('span'); var b = el('b', null, NF.format(s.value)); right.appendChild(b);
      right.appendChild(el('span', null, ' ' + s.unit + (s.pctOfPrevious == null ? '' : ' · ' + NF1.format(s.pctOfPrevious) + ' % de l’étape précédente')));
      t.appendChild(right);
      c.appendChild(t);
      var tr = el('div', 'vst-track'); var f = el('div', 'vst-fill' + (i === d.funnel.length - 1 ? ' g' : '')); f.style.width = Math.max(1.5, (Math.min(s.value, top) / top) * 100) + '%'; tr.appendChild(f); c.appendChild(tr);
      row.appendChild(c); fun.appendChild(row);
    });
    b6.appendChild(fun);
    g3.appendChild(b6);
    card.appendChild(g3);

    var g4 = el('div', 'vst-grid vst-even');
    var b7 = box('Non mesuré, volontairement', 'Aucun indicateur n’est inventé quand la donnée n’existe pas.');
    var ul = el('ul', 'vst-nm');
    d.notMeasured.forEach(function (n) { var li = el('li'); li.appendChild(el('b', null, n.label)); li.appendChild(el('span', null, n.reason)); ul.appendChild(li); });
    b7.appendChild(ul);
    g4.appendChild(b7);
    card.appendChild(g4);

    var foot = el('p', 'vst-foot', 'Couverture : ' + d.coverage.daysWithData + ' jour(s) avec données sur ' + d.coverage.daysInRange + '.');
    card.appendChild(foot);
  }


  /* ----- Marketing & Publicité : même cadre, mêmes graphiques ; chaque indicateur indique sa source, aucun chiffre n'est inventé ----- */
  var SRC_LABEL = { vectis: 'Données VECTIS', tag: 'Étiquette Google (visible dans Google Ads)', attribution: 'Attribution à activer', ads_api: 'Google Ads API à connecter' };
  function renderMarketing(card, d) {
    var r = d.range;
    card.appendChild(el('p', 'vst-sub', 'Du ' + fmtDay(r.from, true) + ' au ' + fmtDay(r.to, true) + ' (' + r.days + ' jour' + (r.days > 1 ? 's' : '') + ') · comparé au ' + fmtDay(d.previous.from) + ' – ' + fmtDay(d.previous.to)));
    var tagMsg = el('p', 'vst-off', 'Étiquette Google Ads ' + d.ads.tag.id + ' : chargée uniquement après le consentement du visiteur à la mesure de la publicité. ' + d.ads.conversionEvent + ' Les indicateurs ci-dessous sont classés par source : seuls ceux marqués « Données VECTIS » sont des chiffres réels de ce site.');
    tagMsg.setAttribute('role', 'status');
    card.appendChild(tagMsg);

    var val = {
      visitors: [NF.format(d.totals.visitors), d.deltas.visitors],
      sessions: [NF.format(d.totals.sessions), d.deltas.sessions],
      quotes: [NF.format(d.quotes.created), d.deltas.quotes],
      conversion_rate: [d.conversion.rate == null ? '—' : NF1.format(d.conversion.rate) + ' %', undefined, d.conversion.definition + ' (' + NF.format(d.conversion.numerator) + ' ÷ ' + NF.format(d.conversion.denominator) + ')']
    };
    var k = el('div', 'vst-grid vst-kpis');
    d.ads.metrics.forEach(function (m) {
      var b;
      if (m.available && val[m.key]) b = kpi(m.label, val[m.key][0], val[m.key][1], val[m.key][2]);
      else { b = kpi(m.label, 'Non disponible', undefined, m.reason); b.className += ' na'; }
      b.appendChild(el('span', 'vst-src' + (m.available ? ' ok' : ''), SRC_LABEL[m.source] || m.source));
      k.appendChild(b);
    });
    card.appendChild(k);

    var g1 = el('div', 'vst-grid vst-two');
    var b1 = box('Évolution quotidienne des visiteurs', 'Source : mesure d’audience VECTIS (avec consentement du visiteur). Visiteurs = visiteurs-jours.');
    lineChart(b1, d);
    g1.appendChild(b1);
    var b2 = box('Demandes de devis et conversions serveur', 'Reçues = enregistrées par l’API ; envoyées = e-mails partis après confirmation du serveur. C’est sur ce second signal que la conversion Google Ads est déclenchée.');
    quotesChart(b2, d);
    g1.appendChild(b2);
    card.appendChild(g1);

    var g2 = el('div', 'vst-grid vst-two');
    var b3 = box('Visites et conversions', 'Comparaison sur la période : une conversion = un devis envoyé.');
    var mx = Math.max(d.totals.sessions, d.quotes.sent, 1);
    bars(b3, [
      { label: 'Sessions', value: d.totals.sessions },
      { label: 'Devis reçus', value: d.quotes.created },
      { label: 'Devis envoyés (conversions)', value: d.quotes.sent, extra: d.conversion.rate == null ? '' : NF1.format(d.conversion.rate) + ' % des sessions' }
    ], mx, 'g');
    g2.appendChild(b3);
    var b4 = box('Investissement et résultats des campagnes', 'Indisponible tant que l’API Google Ads n’est pas connectée : aucun montant n’est affiché ni estimé.');
    b4.appendChild(el('p', 'vst-empty', 'Clics, impressions, coût, CPC et coût par conversion apparaîtront ici après la connexion de l’API Google Ads.'));
    g2.appendChild(b4);
    card.appendChild(g2);

    var g3 = el('div', 'vst-grid vst-even');
    var b5 = box('Prérequis de l’intégration Google Ads API', 'Lecture seule. Les identifiants ne sont jamais placés dans le navigateur : ils restent côté serveur.');
    var ul = el('ul', 'vst-nm');
    d.ads.prerequisites.forEach(function (p) { var li = el('li'); li.appendChild(el('b', null, p.label)); li.appendChild(el('span', null, p.where)); ul.appendChild(li); });
    b5.appendChild(ul);
    g3.appendChild(b5);
    card.appendChild(g3);
    card.appendChild(el('p', 'vst-foot', 'Couverture : ' + d.coverage.daysWithData + ' jour(s) avec données sur ' + d.coverage.daysInRange + '.'));
  }

  /* ----- Meta Ads — Facebook & Instagram : section indépendante du panneau Google ; trois faits jamais mélangés :
         code installé / événement déclenché (ce navigateur) / événement confirmé par Meta (non disponible) ----- */
  var META_SRC = { vectis: 'Données internes VECTIS', browser: 'Ce navigateur (diagnostic)', meta: 'Confirmation Meta : Gestionnaire d’événements', meta_api: 'API Marketing de Meta à connecter' };
  var META_CONSENT = {
    granted: 'Accordé (Google Ads et Meta) : le Pixel peut se charger',
    granted_without_meta: 'Accordé avant la mention de Meta : le Pixel reste éteint tant que le choix n’est pas refait',
    denied: 'Refusé : aucun appel à Meta',
    none: 'Aucun choix : le Pixel n’est pas chargé',
    blocked: 'Signal DNT/GPC du navigateur : le Pixel n’est pas chargé',
    unavailable: 'Module de consentement absent : le Pixel n’est pas chargé'
  };
  var META_SCRIPT = { none: 'Non chargé (en attente du consentement)', pending: 'Demandé, en attente de réponse', loaded: 'Chargé depuis Meta', error: 'Bloqué (règle CSP du serveur ou bloqueur de publicités)' };
  function metaRow(ul, label, text) { var li = el('li'); li.appendChild(el('b', null, label)); li.appendChild(el('span', null, text)); ul.appendChild(li); }
  function renderMeta(card, m, err) {
    card.appendChild(el('h2', 'vst-sect', 'Meta Ads — Facebook & Instagram'));
    if (!m) {
      card.appendChild(el('p', 'vst-off', err ? 'Impossible de charger la section Meta Ads pour le moment. Le panneau Google Ads ci-dessus n’est pas affecté.' : 'Chargement de Meta Ads…'));
      return;
    }
    var vm = window.VectisMeta, st = vm && vm.state ? vm.state() : null;
    var msg = el('p', 'vst-off', 'Pixel Meta ' + m.pixel.id + ' : chargé uniquement après le consentement du visiteur à la mesure de la publicité, avec la mention Meta. Trois choses sont distinguées : le code installé dans la page, les événements déclenchés dans un navigateur et les événements confirmés par Meta. Seul Meta peut confirmer la réception : rien n’est présenté comme confirmé ici.');
    msg.setAttribute('role', 'status');
    card.appendChild(msg);

    var g1 = el('div', 'vst-grid vst-even');
    var b1 = box('Installation du Pixel', 'Lecture du navigateur actuel : ce n’est pas une confirmation de Meta.');
    var ul = el('ul', 'vst-nm');
    metaRow(ul, 'Identifiant du Pixel', m.pixel.id);
    metaRow(ul, 'Code installé', st ? 'Oui : le script vectis-meta.js est présent dans cette page (il ne charge Meta qu’après consentement).' : 'Non : vectis-meta.js n’est pas présent dans cette page.');
    metaRow(ul, 'Consentement (ce navigateur)', st ? (META_CONSENT[st.consent] || st.consent) : 'Inconnu');
    metaRow(ul, 'Script de Meta (ce navigateur)', st ? (META_SCRIPT[st.script] || st.script) : '—');
    var names = st && st.events.length ? st.events.map(function (e) { return e.event; }).join(', ') : '';
    metaRow(ul, 'Événements déclenchés (ce navigateur, depuis l’ouverture de cette page)', names || 'Aucun');
    metaRow(ul, 'Événements confirmés par Meta', 'Non disponible : à vérifier dans le Gestionnaire d’événements Meta (« Tester les événements »).');
    b1.appendChild(ul);
    g1.appendChild(b1);
    var b2 = box('Événements du Pixel', 'Aucune donnée personnelle n’est transmise à Meta ; la configuration automatique du Pixel est désactivée.');
    var ul2 = el('ul', 'vst-nm');
    m.pixel.events.forEach(function (e) { metaRow(ul2, e.name, e.when); });
    b2.appendChild(ul2);
    g1.appendChild(b2);
    card.appendChild(g1);

    var i = m.internal;
    var k = el('div', 'vst-grid vst-kpis');
    var kp = [
      [ 'Pages vues (sessions VECTIS)', NF.format(i.sessions), i.deltas.sessions, undefined ],
      [ 'Visualisations du formulaire (sessions)', NF.format(i.formOpens), undefined, 'Ouverture de la demande de devis' ],
      [ 'Leads confirmés (devis envoyés)', NF.format(i.leads), i.deltas.quotes, 'Confirmés par le serveur VECTIS' ],
      [ 'Taux de conversion', i.conversion.rate == null ? '—' : NF1.format(i.conversion.rate) + ' %', undefined, i.conversion.definition + ' (' + NF.format(i.conversion.numerator) + ' ÷ ' + NF.format(i.conversion.denominator) + ')' ]
    ];
    kp.forEach(function (x) { var b = kpi(x[0], x[1], x[2], x[3]); b.appendChild(el('span', 'vst-src ok', META_SRC.vectis)); k.appendChild(b); });
    m.notAvailable.forEach(function (x) { var b = kpi(x.label, 'Non disponible', undefined, x.reason); b.className += ' na'; b.appendChild(el('span', 'vst-src', META_SRC[x.source] || x.source)); k.appendChild(b); });
    card.appendChild(k);
    card.appendChild(el('p', 'vst-note', 'Les chiffres « VECTIS » viennent de la mesure d’audience interne et du serveur de devis : ils ne sont pas ce que Meta a reçu (Meta ne compte que les visiteurs ayant accepté la publicité avec la mention Meta). Aucune donnée estimée n’est affichée.'));

    var g3 = el('div', 'vst-grid vst-even');
    var b5 = box('Pour confirmer et aller plus loin', 'Lecture seule. Les identifiants restent côté serveur, jamais dans le navigateur.');
    var ul3 = el('ul', 'vst-nm');
    m.prerequisites.forEach(function (p) { metaRow(ul3, p.label, p.where); });
    b5.appendChild(ul3);
    g3.appendChild(b5);
    card.appendChild(g3);
  }

  function message(text, isErr, retry) {
    var card = S.root.querySelector('.vst-body');
    card.textContent = '';
    var m = el('div', 'vst-msg' + (isErr ? ' err' : ''), text);
    if (retry) { var b = el('button', 'vst-btn sec', 'Réessayer'); b.type = 'button'; b.style.marginLeft = '12px'; b.onclick = retry; m.appendChild(b); }
    card.appendChild(m);
  }

  /* ----- Google Ads : connexion OAuth (Étape A) — indépendante de Gmail ; aucun secret ni jeton n'arrive jamais dans le navigateur ----- */
  function adsNotice() {
    var n = null;
    try {
      var u = new URL(window.location.href), v = u.searchParams.get('ads');
      if (v === 'connected' || v === 'error') {
        n = v;
        u.searchParams.delete('ads');
        window.history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
      }
    } catch (e) { /* ignoré */ }
    return n;
  }
  function renderAdsConnection(card, g, err) {
    card.appendChild(el('h2', 'vst-sect', 'Connexion à l’API Google Ads'));
    var info = el('p', 'vst-off', 'Autorisation OAuth distincte de celle de Gmail : client, jeton et stockage chiffré indépendants. Cette étape ne lit encore aucune donnée publicitaire (impressions, clics, coûts : étape suivante).');
    card.appendChild(info);
    if (S.adsNotice) {
      var ok = S.adsNotice === 'connected';
      var nt = el('p', 'vst-off', ok ? 'Connexion Google Ads autorisée avec succès.' : 'La connexion Google Ads n’a pas abouti. Aucun jeton n’a été enregistré ; vous pouvez réessayer.');
      nt.setAttribute('role', 'status');
      card.appendChild(nt);
    }
    if (!g) { card.appendChild(el('p', 'vst-off', err ? 'Impossible de charger l’état de la connexion Google Ads. Le reste du panneau n’est pas affecté.' : 'Chargement de la connexion Google Ads…')); return; }
    var b = box('État de la connexion', 'Lecture du serveur : seuls des indicateurs sont affichés, jamais un identifiant secret ni un jeton.');
    var ul = el('ul', 'vst-nm');
    var conf = g.sameClientAsGmail ? 'Non : le client OAuth Google Ads doit être différent de celui de Gmail.' : g.configured ? 'Oui : client OAuth Google Ads présent sur le serveur.' : 'Non : GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET absents du serveur.';
    metaRow(ul, 'Client OAuth configuré', conf);
    metaRow(ul, 'Connexion', g.connected ? 'Connectée' + (g.connectedAt ? ' le ' + new Date(g.connectedAt).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }) : '') : 'API non connectée');
    metaRow(ul, 'Autorisation demandée', 'Google Ads (lecture et gestion des comptes publicitaires), uniquement.');
    metaRow(ul, 'URI de redirection à déclarer dans Google Cloud', g.redirectUri);
    b.appendChild(ul);
    var row = el('div', 'vst-custom');
    var busy = false;
    var main = el('button', 'vst-chip', g.connected ? 'Reconnecter' : 'Connecter Google Ads'); main.type = 'button';
    main.disabled = !g.configured;
    main.onclick = function () {
      if (busy) return; busy = true; main.disabled = true;
      request('POST', '/api/admin/marketing/google/connect/start', {}).then(function (j) {
        if (j.status_code === 401) { S.ctx.unauthorized(); close(); return; }
        if (j.ok && typeof j.authorizationUrl === 'string' && j.authorizationUrl.indexOf('https://accounts.google.com/') === 0) { window.location.assign(j.authorizationUrl); return; }
        busy = false; main.disabled = false;
        S.ctx.toast(j.message || 'Connexion Google Ads indisponible.');
      }).catch(function () { busy = false; main.disabled = false; S.ctx.toast('Impossible de joindre le serveur.'); });
    };
    row.appendChild(main);
    if (g.connected) {
      var off = el('button', 'vst-chip', 'Déconnecter'); off.type = 'button';
      var armed = false;
      off.onclick = function () {
        if (!armed) { armed = true; off.textContent = 'Confirmer la déconnexion'; return; }
        off.disabled = true;
        request('POST', '/api/admin/marketing/google/disconnect', {}).then(function (j) {
          if (j.status_code === 401) { S.ctx.unauthorized(); close(); return; }
          S.adsNotice = null; S.gads = null; S.gadsErr = false; render(); loadAds();
        }).catch(function () { off.disabled = false; S.ctx.toast('Impossible de joindre le serveur.'); });
      };
      row.appendChild(off);
    }
    b.appendChild(row);
    card.appendChild(b);
  }
  function loadAds() {
    var view = S.view;
    request('GET', '/api/admin/marketing/google/status').then(function (g) {
      if (S.view !== view) return;
      if (g && g.ok) S.gads = g; else S.gadsErr = true;
      render();
    }).catch(function () { S.gadsErr = true; render(); });
  }

  /* ----- Données réelles des plateformes (Google Ads API / API Marketing Meta). Origine toujours indiquée ; rien n'est estimé ni mélangé aux chiffres internes du site ----- */
  var NA = 'Non disponible';
  function money(v, cur) {
    if (v === null || v === undefined) return NA;
    if (!cur) return NF1.format(v) + ' (devise inconnue)';
    try { return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: cur }).format(v); } catch (e) { return NF1.format(v) + ' ' + cur; }
  }
  function cnt(v, f) { return v === null || v === undefined ? NA : (f || NF).format(v); }
  function pct(v) { return v === null || v === undefined ? NA : NF1.format(v) + ' %'; }
  function pk(label, value, hint) { var b = kpi(label, value, undefined, hint); if (value === NA) b.className += ' na'; return b; }
  function stamp(ts) { try { return new Date(ts).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'medium' }); } catch (e) { return ''; } }
  function rangeQuery(refresh) {
    var q = 'range=' + encodeURIComponent(S.range);
    if (S.range === 'custom') q += '&from=' + encodeURIComponent(S.from) + '&to=' + encodeURIComponent(S.to);
    return refresh ? q + '&refresh=1' : q;
  }
  function platformHead(card, title, d, srcText) {
    card.appendChild(el('h2', 'vst-sect', title));
    var s = el('span', 'vst-src ok', srcText); card.appendChild(s);
  }
  // Retourne true si les chiffres peuvent être affichés ; sinon écrit l'état exact (jamais de chiffres inventés).
  function platformState(card, d, err, loadingText) {
    if (!d) { card.appendChild(el('p', 'vst-off', err ? 'Impossible de charger ces données pour le moment. Le reste du panneau n’est pas affecté.' : loadingText)); return false; }
    if (d.state === 'ok') return true;
    var p = el('p', 'vst-off', (d.state === 'error' ? 'Erreur : ' : 'État : ') + (d.message || 'Données indisponibles.') + ' Aucun chiffre n’est affiché tant que la plateforme ne répond pas.');
    p.setAttribute('role', d.state === 'error' ? 'alert' : 'status');
    card.appendChild(p);
    if (d.missing && d.missing.length) {
      var ul = el('ul', 'vst-nm');
      d.missing.forEach(function (m) { var li = el('li'); li.appendChild(el('b', null, 'Manquant')); li.appendChild(el('span', null, m)); ul.appendChild(li); });
      card.appendChild(ul);
    }
    return false;
  }
  function refreshBtn(card, fn) {
    var b = el('button', 'vst-chip', 'Actualiser'); b.type = 'button';
    b.onclick = function () { b.disabled = true; fn(true); };
    var row = el('div', 'vst-custom'); row.appendChild(b); card.appendChild(row);
  }
  function table(cols, rows) {
    var w = el('div', 'vst-scroll'); var t = el('table', 'vst-ptbl'); var h = el('tr');
    cols.forEach(function (c) { h.appendChild(el('th', null, c)); });
    var th = el('thead'); th.appendChild(h); t.appendChild(th);
    var tb = el('tbody');
    rows.forEach(function (r) { var tr = el('tr'); r.forEach(function (v) { var td = el('td', v === NA ? 'na' : null, v); tr.appendChild(td); }); tb.appendChild(tr); });
    t.appendChild(tb); w.appendChild(t); return w;
  }
  function renderGoogleAdsData(card, d, err) {
    platformHead(card, 'Google Ads — données de la plateforme', d, 'Source : API Google Ads (pas les statistiques internes du site)');
    if (!platformState(card, d, err, 'Chargement des données Google Ads…')) return;
    var cur = d.account.currency, t = d.totals;
    card.appendChild(el('p', 'vst-off', 'Compte ' + (d.account.name || d.account.id) + ' (' + d.account.id + ') · du ' + fmtDay(d.range.from, true) + ' au ' + fmtDay(d.range.to, true) + ' · mis à jour le ' + stamp(d.fetchedAt) + (d.cached ? ' (copie de moins de 5 minutes)' : '') + '.'));
    var k = el('div', 'vst-grid vst-kpis');
    [['Investissement', money(t.spend, cur)], ['Impressions', cnt(t.impressions)], ['Clics', cnt(t.clicks)], ['CPC moyen', money(t.cpc, cur)], ['CPM', money(t.cpm, cur)],
      ['CTR', t.ctr === null ? NA : pct(t.ctr * 100)], ['Conversions', cnt(t.conversions, NF1)], ['Coût par conversion', money(t.costPerConversion, cur)], ['Campagnes actives', cnt(d.activeCampaigns)]
    ].forEach(function (a) { k.appendChild(pk(a[0], a[1], 'API Google Ads')); });
    card.appendChild(k);
    var b = box('Campagnes', 'Triées par investissement. Les ratios sont recalculés à partir des totaux ; « Non disponible » quand le dénominateur est nul.');
    if (!d.campaigns.length) b.appendChild(el('p', 'vst-empty', 'Aucune campagne avec des données sur cette période.'));
    else b.appendChild(table(['Campagne', 'Statut', 'Invest.', 'Impr.', 'Clics', 'CPC', 'Conv.', 'Coût/conv.'], d.campaigns.map(function (c) {
      return [c.name, c.status, money(c.spend, cur), cnt(c.impressions), cnt(c.clicks), money(c.cpc, cur), cnt(c.conversions, NF1), money(c.costPerConversion, cur)];
    })));
    card.appendChild(b);
    refreshBtn(card, loadGoogleAds);
  }
  function renderMetaAdsData(card, d, err) {
    platformHead(card, 'Meta Ads — données de la plateforme', d, 'Source : API Marketing Meta (pas le Pixel, pas les statistiques internes)');
    if (!platformState(card, d, err, 'Chargement des données Meta Ads…')) {
      if (d && d.accounts && d.accounts.length) {
        var bx = box('Comptes publicitaires accessibles avec ce jeton', 'Reportez l’identifiant choisi dans META_ADS_ACCOUNT_ID (serveur).');
        bx.appendChild(table(['Compte', 'Identifiant', 'Devise', 'Statut'], d.accounts.map(function (a) { return [a.name || '—', a.id, a.currency || '—', a.status]; })));
        card.appendChild(bx);
      }
      return;
    }
    var cur = d.account.currency, t = d.totals;
    card.appendChild(el('p', 'vst-off', 'Compte ' + (d.account.name || d.account.id) + ' (act_' + d.account.id + ') · fuseau du compte ' + (d.account.timeZone || '—') + ' · du ' + fmtDay(d.range.from, true) + ' au ' + fmtDay(d.range.to, true) + ' · mis à jour le ' + stamp(d.fetchedAt) + (d.cached ? ' (copie de moins de 5 minutes)' : '') + '.'));
    var k = el('div', 'vst-grid vst-kpis');
    [['Investissement', money(t.spend, cur)], ['Impressions', cnt(t.impressions)], ['Portée', cnt(t.reach)], ['Clics', cnt(t.clicks)], ['CPC', money(t.cpc, cur)], ['CPM', money(t.cpm, cur)],
      ['CTR', pct(t.ctr)], ['Fréquence', cnt(t.frequency, NF1)], ['Résultats (leads)', cnt(t.results)], ['Campagnes actives', cnt(d.activeCampaigns)]
    ].forEach(function (a) { k.appendChild(pk(a[0], a[1], 'API Marketing Meta')); });
    card.appendChild(k);
    card.appendChild(el('p', 'vst-note', d.resultsDefinition));
    var lv = el('div', 'vst-custom'); lv.setAttribute('role', 'group'); lv.setAttribute('aria-label', 'Niveau');
    [['campaign', 'Campagnes'], ['adset', 'Ensembles de publicités'], ['ad', 'Publicités']].forEach(function (a) {
      var c = el('button', 'vst-chip', a[1]); c.type = 'button'; c.setAttribute('aria-pressed', a[0] === d.level ? 'true' : 'false');
      c.onclick = function () { S.mlevel = a[0]; S.mdata = null; render(); loadMetaAds(false); };
      lv.appendChild(c);
    });
    card.appendChild(lv);
    var b = box(d.level === 'campaign' ? 'Campagnes' : d.level === 'adset' ? 'Ensembles de publicités' : 'Publicités', 'Valeurs fournies par Meta pour la période.');
    if (!d.rows.length) b.appendChild(el('p', 'vst-empty', 'Aucune donnée sur cette période pour ce niveau.'));
    else b.appendChild(table([d.level === 'campaign' ? 'Campagne' : d.level === 'adset' ? 'Ensemble' : 'Publicité', 'Invest.', 'Impr.', 'Portée', 'Clics', 'CPC', 'CPM', 'CTR', 'Leads'], d.rows.map(function (r) {
      return [(r.name || '—') + (d.level !== 'campaign' && r.campaign ? ' · ' + r.campaign : ''), money(r.spend, cur), cnt(r.impressions), cnt(r.reach), cnt(r.clicks), money(r.cpc, cur), money(r.cpm, cur), pct(r.ctr), cnt(r.results)];
    })));
    card.appendChild(b);
    if (t.otherActions && t.otherActions.length) {
      var oa = box('Autres actions enregistrées par Meta', 'Fournies telles quelles ; ce ne sont pas des devis envoyés.');
      oa.appendChild(table(['Type d’action', 'Nombre'], t.otherActions.map(function (a) { return [a.type, cnt(a.value)]; })));
      card.appendChild(oa);
    }
    refreshBtn(card, function (r) { loadMetaAds(r); });
  }
  function renderPlatforms(card) {
    card.appendChild(el('h2', 'vst-sect', 'Vue d’ensemble des plateformes'));
    card.appendChild(el('span', 'vst-src ok', 'Source : API Google Ads + API Marketing Meta uniquement'));
    card.appendChild(el('p', 'vst-note', 'Ces chiffres viennent des plateformes. Les visites et devis du site (données VECTIS) restent dans les sections ci-dessus et ne sont jamais ajoutés à ceux-ci.'));
    var g = S.gdata, m = S.mdata;
    var gOk = !!(g && g.state === 'ok'), mOk = !!(m && m.state === 'ok');
    if (!g || !m) { card.appendChild(el('p', 'vst-off', (S.gdErr || S.mdErr) ? 'Une des plateformes n’a pas pu être chargée.' : 'Chargement de la vue d’ensemble…')); if (!g && !m) return; }
    if (!gOk && !mOk) { card.appendChild(el('p', 'vst-off', 'Aucune plateforme n’est connectée : aucune donnée à comparer. Google Ads : ' + (g ? g.message : '—') + ' Meta Ads : ' + (m ? m.message : '—'))); return; }
    var gc = gOk ? g.account.currency : null, mc = mOk ? m.account.currency : null;
    var gs = gOk ? g.totals.spend : null, ms = mOk ? m.totals.spend : null;
    var total;
    if (gOk && mOk) total = (gc && gc === mc) ? money(gs + ms, gc) : 'Devises différentes : pas de total (Google ' + money(gs, gc) + ' · Meta ' + money(ms, mc) + ')';
    else total = money(gOk ? gs : ms, gOk ? gc : mc) + ' (' + (gOk ? 'Google Ads' : 'Meta Ads') + ' seulement : l’autre plateforme n’est pas disponible)';
    var k = el('div', 'vst-grid vst-kpis');
    k.appendChild(pk('Investissement total Google + Meta', total, 'Somme des deux API'));
    var upd = Math.max(gOk ? g.fetchedAt : 0, mOk ? m.fetchedAt : 0);
    k.appendChild(pk('Dernière mise à jour des données', stamp(upd), 'Heure de Paris'));
    var r = (gOk ? g : m).range;
    k.appendChild(pk('Période', fmtDay(r.from) + ' – ' + fmtDay(r.to), r.days + ' jour' + (r.days > 1 ? 's' : '')));
    card.appendChild(k);
    var gt = gOk ? g.totals : null, mt = mOk ? m.totals : null;
    var mcpr = mt && mt.results > 0 ? mt.spend / mt.results : null;
    var rows = [
      ['Investissement', gt ? money(gt.spend, gc) : NA, mt ? money(mt.spend, mc) : NA],
      ['Impressions', gt ? cnt(gt.impressions) : NA, mt ? cnt(mt.impressions) : NA],
      ['Portée', NA, mt ? cnt(mt.reach) : NA],
      ['Clics', gt ? cnt(gt.clicks) : NA, mt ? cnt(mt.clicks) : NA],
      ['CPC', gt ? money(gt.cpc, gc) : NA, mt ? money(mt.cpc, mc) : NA],
      ['CPM', gt ? money(gt.cpm, gc) : NA, mt ? money(mt.cpm, mc) : NA],
      ['CTR', gt ? (gt.ctr === null ? NA : pct(gt.ctr * 100)) : NA, mt ? pct(mt.ctr) : NA],
      ['Conversions (Google) / Résultats leads (Meta)', gt ? cnt(gt.conversions, NF1) : NA, mt ? cnt(mt.results) : NA],
      ['Coût par conversion / par lead', gt ? money(gt.costPerConversion, gc) : NA, mt ? money(mcpr === null ? null : Math.round(mcpr * 100) / 100, mc) : NA],
      ['Campagnes actives', gt ? cnt(g.activeCampaigns) : NA, mt ? cnt(m.activeCampaigns) : NA]
    ];
    var b = box('Comparaison entre plateformes', 'Les définitions diffèrent : « conversions » Google = actions de conversion configurées dans Google Ads ; « résultats » Meta = leads enregistrés par Meta. La portée n’est pas fournie par Google Ads à ce niveau.');
    b.appendChild(table(['Indicateur', 'Google Ads', 'Meta Ads'], rows));
    card.appendChild(b);
  }
  function loadGoogleAds(refresh) {
    var view = S.view;
    return request('GET', '/api/admin/marketing/google/ads?' + rangeQuery(refresh)).then(function (j) {
      if (S.view !== view) return;
      if (j && j.ok) { S.gdata = j; S.gdErr = false; } else S.gdErr = true;
      render();
    }).catch(function () { S.gdErr = true; render(); });
  }
  function loadMetaAds(refresh) {
    var view = S.view;
    return request('GET', '/api/admin/marketing/meta/ads?' + rangeQuery(refresh) + '&level=' + encodeURIComponent(S.mlevel || 'campaign')).then(function (j) {
      if (S.view !== view) return;
      if (j && j.ok) { S.mdata = j; S.mdErr = false; } else S.mdErr = true;
      render();
    }).catch(function () { S.mdErr = true; render(); });
  }

  function load() {
    var q = 'range=' + encodeURIComponent(S.range);
    if (S.range === 'custom') q += '&from=' + encodeURIComponent(S.from) + '&to=' + encodeURIComponent(S.to);
    S.busy = true;
    if (!S.data) message(S.view === 'marketing' ? 'Chargement de Marketing & Publicité…' : 'Chargement des statistiques…');
    return request('GET', (S.view === 'marketing' ? '/api/admin/marketing/overview?' : '/api/admin/stats/overview?') + q).then(function (j) {
      S.busy = false;
      if (j.status_code === 401) { S.ctx.unauthorized(); close(); return; }
      if (!j.ok) { message(j.message || 'Statistiques indisponibles.', true, load); return; }
      S.data = j;
      S.meta = null; S.metaErr = false; S.gads = null; S.gadsErr = false; S.gdata = null; S.gdErr = false; S.mdata = null; S.mdErr = false;
      render();
      if (S.view === 'marketing') {
        var view = S.view;
        loadAds();
        loadGoogleAds(false);
        loadMetaAds(false);
        request('GET', '/api/admin/marketing/meta?' + q).then(function (m) {
          if (S.view !== view) return;
          if (m && m.ok) S.meta = m; else S.metaErr = true;
          render();
        }).catch(function () { S.metaErr = true; render(); });
      }
    }).catch(function () { S.busy = false; message('Impossible de joindre le serveur.', true, load); });
  }

  function build() {
    ensureStyle();
    var root = el('div', 'vst'); root.id = 'vst'; root.hidden = true;
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-labelledby', 'vst-t');
    var card = el('div', 'vst-card');
    var head = el('div', 'vst-head');
    var h = el('h2'); h.id = 'vst-t';
    var ic = sv('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    [['M4 20V12'], ['M10 20V7'], ['M16 20V14']].forEach(function (a) { ic.appendChild(sv('path', { d: a[0] })); });
    ic.appendChild(sv('path', { d: 'M3 9l5-4 4 3 7-6' })); ic.appendChild(sv('path', { d: 'M15 2h4v4' })); ic.appendChild(sv('path', { d: 'M2 21h20' }));
    h.appendChild(ic); h.appendChild(el('span', null, 'Statistiques'));
    head.appendChild(h);
    var x = el('button', 'vst-close', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Fermer les statistiques'); x.title = 'Fermer'; x.onclick = close;
    head.appendChild(x);
    card.appendChild(head);

    var bar = el('div', 'vst-bar'); bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Période');
    var chips = {};
    RANGES.forEach(function (a) {
      var c = el('button', 'vst-chip', a[1]); c.type = 'button'; c.setAttribute('aria-pressed', a[0] === S.range ? 'true' : 'false');
      c.onclick = function () {
        S.range = a[0];
        Object.keys(chips).forEach(function (k) { chips[k].setAttribute('aria-pressed', k === S.range ? 'true' : 'false'); });
        custom.hidden = S.range !== 'custom';
        if (S.range !== 'custom') load();
      };
      chips[a[0]] = c; bar.appendChild(c);
    });
    var custom = el('div', 'vst-custom'); custom.hidden = true;
    var f = el('input'); f.type = 'date'; f.setAttribute('aria-label', 'Date de début');
    var t = el('input'); t.type = 'date'; t.setAttribute('aria-label', 'Date de fin');
    var ok = el('button', 'vst-chip', 'Appliquer'); ok.type = 'button';
    ok.onclick = function () {
      if (!f.value || !t.value) { S.ctx.toast('Choisissez une date de début et une date de fin.'); return; }
      S.from = f.value; S.to = t.value; load();
    };
    custom.appendChild(el('span', null, 'Du')); custom.appendChild(f); custom.appendChild(el('span', null, 'au')); custom.appendChild(t); custom.appendChild(ok);
    bar.appendChild(custom);
    var cmp = el('label', 'vst-cmp'); var cb = el('input'); cb.type = 'checkbox'; cb.checked = S.compare;
    cb.onchange = function () { S.compare = cb.checked; render(); };
    cmp.appendChild(cb); cmp.appendChild(el('span', null, 'Comparer à la période précédente'));
    bar.appendChild(cmp);
    card.appendChild(bar);
    card.appendChild(el('div', 'vst-body'));
    root.appendChild(card);
    document.body.appendChild(root);
    root.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    S.root = root;
    S.chips = chips; S.f = f; S.t = t;
  }

  // view : 'stats' (défaut, panneau Statistiques inchangé) ou 'marketing' (panneau Marketing & Publicité, indépendant, ouvert par sa propre icône)
  function open(ctx, info, view) {
    var v = view === 'marketing' ? 'marketing' : 'stats';
    if (S.view !== v) { S.view = v; S.data = null; }
    S.ctx = ctx;
    S.opener = document.activeElement;
    if (v === 'marketing') S.adsNotice = adsNotice();
    if (!S.root) build();
    var today = info && info.today;
    if (today && !S.from) { S.to = today; S.from = today; S.t.value = today; S.f.value = today; S.t.max = today; S.f.max = today; }
    var ttl = S.root.querySelector('#vst-t span'); if (ttl) ttl.textContent = v === 'marketing' ? 'Marketing & Publicité' : 'Statistiques';
    S.root.setAttribute('data-view', v);
    S.root.hidden = false;
    document.body.style.overflow = 'hidden';
    S.root.querySelector('.vst-close').focus();
    load();
  }
  function close() {
    hideTip();
    if (!S.root) return;
    S.root.hidden = true;
    document.body.style.overflow = '';
    if (S.opener && S.opener.focus) { try { S.opener.focus(); } catch (e) { /* ignore */ } }
  }

  window.VectisStats = { open: open, close: close };
})();
