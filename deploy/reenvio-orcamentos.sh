#!/usr/bin/env bash
# REENVIO CONTROLADO DE ORCAMENTOS PENDENTES — VECTIS
#
#   bash deploy/reenvio-orcamentos.sh                    SIMULACAO (padrao): nao envia nada, nao escreve nada
#   bash deploy/reenvio-orcamentos.sh --enviar <REF>     reenvia UM orcamento (REF = 8 primeiros caracteres do id)
#
# Garantias:
#  * Nunca escreve no SQLite (banco aberto em modo somente leitura) e nunca altera fotos/arquivos.
#  * O unico efeito de um envio e UMA chamada HTTP local ao endpoint ja existente
#    POST /api/quotes/:id/finalize — o mesmo que o site usa. Quem grava status/mails_sent e a propria API.
#  * O token HMAC do pedido e recalculado dentro do container a partir de SESSION_SECRET; nenhum segredo e impresso.
#  * Imprime apenas referencias parciais, contagens, datas e codigos tecnicos conhecidos (sem dados pessoais).
#  * Um orcamento por execucao. Pedidos 'sent' nunca sao reenviados. O pedido 7553024A e excluido (fotos ausentes).
set -u
C=devis-vectis-api
MODE=simular; REF=""

case "${1-}" in
  "" | --simular) [ $# -le 1 ] || { echo "Uso: $0 [--simular] | --enviar <REF de 8 caracteres>"; exit 2; } ;;
  --enviar)
    [ $# -eq 2 ] || { echo "Uso: $0 --enviar <REF de 8 caracteres>  (um unico orcamento por execucao)"; exit 2; }
    REF="$(printf '%s' "$2" | tr 'a-f' 'A-F')"
    [[ "$REF" =~ ^[0-9A-F]{8}$ ]] || { echo "REF invalida: informe exatamente 8 caracteres hexadecimais (a referencia parcial listada na simulacao)."; exit 2; }
    [ "$REF" != "7553024A" ] || { echo "RECUSADO: o orcamento 7553024A esta excluido (fotografias ausentes, em investigacao)."; exit 3; }
    MODE=enviar ;;
  *) echo "Uso: $0 [--simular] | --enviar <REF de 8 caracteres>"; exit 2 ;;
esac

docker exec -i -w /app -e MODE="$MODE" -e REF="$REF" "$C" node - <<'JS'
'use strict';
const Database = require('better-sqlite3');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const env = process.env;
const MODE = env.MODE === 'enviar' ? 'enviar' : 'simular';
const REF = String(env.REF || '').toUpperCase();
const EXCLUDED = new Set(['7553024A']);
const SAFE_CODES = new Set(['mail_not_connected','mail_authorization_revoked','token_refresh_failed','mail_not_configured','photo_file_missing','send_error','mail_unavailable','mail_failed','photos_missing','busy','forbidden','not_found','rate_limited','invalid_grant','wrong_account','no_refresh_token','gmail_send_scope_missing','google_api_error']);
const okCode = (c) => SAFE_CODES.has(c) || /^gmail_send_failed_\d{3}$/.test(c);
const clsCode = (v) => (v == null || v === '' ? '-' : okCode(String(v)) ? String(v) : '[OUTRO_ERRO]');
const SAFE_STATUS = new Set(['received', 'mail_failed', 'sent']);
const clsStatus = (v) => (SAFE_STATUS.has(String(v)) ? String(v) : '[OUTRO_STATUS]');
const iso = (t) => (t ? new Date(Number(t)).toISOString().replace('T', ' ').slice(0, 19) + 'Z' : '-');
const out = (s = '') => console.log(s);
const ref8 = (id) => id.slice(0, 8).toUpperCase();
const stop = (code, msg) => { out('RECUSADO/ABORTADO: ' + msg); process.exit(code); };

const dbPath = env.DB_PATH || '/var/lib/devis-vectis/devis.db';
const uploads = path.join(env.UPLOAD_DIR || path.join(path.dirname(dbPath), 'uploads'), 'quotes');
const port = Number(env.PORT || 3100);
const base = 'http://127.0.0.1:' + port;
const secret = env.SESSION_SECRET || '';
if (secret.length < 32) stop(4, 'SESSION_SECRET ausente ou curta no ambiente do container (nada foi feito).');
const tokenFor = (id) => crypto.createHmac('sha256', secret).update('quote:' + id).digest('hex');   // mesma formula de quotes.js

const db = new Database(dbPath, { readonly: true, fileMustExist: true });   // SOMENTE LEITURA

/** Integridade das fotos: linhas == photo_count, indices 0..n-1, arquivo existe, e arquivo regular com o tamanho registrado. */
function photoCheck(q) {
  const rows = db.prepare('SELECT idx, bytes, file FROM quote_photos WHERE quote_id = ? ORDER BY idx').all(q.id);
  let present = 0; let sizeOk = 0;
  const idxs = new Set(rows.map((r) => r.idx));
  let contiguous = true;
  for (let i = 0; i < q.photo_count; i++) if (!idxs.has(i)) contiguous = false;
  for (const r of rows) {
    try {
      const st = fs.statSync(path.join(uploads, r.file));
      if (st.isFile()) { present++; if (st.size === Number(r.bytes)) sizeOk++; }
    } catch (_) { /* ausente */ }
  }
  const complete = rows.length === q.photo_count && contiguous && present === rows.length && sizeOk === rows.length;
  return { reg: rows.length, files: present, sizeOk, prevu: q.photo_count, complete };
}

/** Elegibilidade (retorna motivo de bloqueio ou null). */
function blocker(q, ph) {
  if (EXCLUDED.has(ref8(q.id))) return 'excluido (fotografias ausentes, em investigacao)';
  if (db.prepare('SELECT COUNT(*) AS n FROM quotes WHERE upper(substr(id, 1, 8)) = ?').get(ref8(q.id)).n > 1) return 'referencia ambigua (outro pedido com os mesmos 8 caracteres): exige analise manual';
  if (q.status === 'sent') return 'ja enviado: nunca reenviar';
  if (q.status !== 'mail_failed') return 'status ' + clsStatus(q.status) + ' nao elegivel (so mail_failed)';
  if (q.mails_sent > 0) return 'mails_sent=' + q.mails_sent + ' (envio parcial): exige analise manual';
  if (!ph.complete) return 'fotografias incompletas ou inconsistentes';
  return null;
}

async function mailStatus() {
  try {
    const r = await fetch(base + '/api/mail/status', { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    return j && j.connected === true;
  } catch (_) { return null; }
}

(async () => {
  out('=== Reenvio controlado de orcamentos — modo: ' + (MODE === 'simular' ? 'SIMULACAO (nada sera enviado)' : 'ENVIO de 1 orcamento') + ' ===');
  const connected = await mailStatus();
  out('Gmail conectado (/api/mail/status): ' + (connected === true ? 'sim' : connected === false ? 'NAO' : 'indeterminado'));
  out('Destinatario interno QUOTE_RECIPIENT: ' + (env.QUOTE_RECIPIENT ? 'definido' : 'AUSENTE (usa o padrao da aplicacao)') + ' ; nenhum e-mail e enviado ao cliente');

  const all = db.prepare("SELECT id, status, photo_count, attempts, mails_sent, last_error, created_at FROM quotes WHERE status <> 'sent' ORDER BY created_at, id").all();
  const sentN = db.prepare("SELECT COUNT(*) AS n FROM quotes WHERE status = 'sent'").get().n;
  out('Pedidos ja enviados (intocaveis): ' + sentN + ' ; nao enviados: ' + all.length + '\n');
  out('  ' + ['ref'.padEnd(9), 'recebido (UTC)'.padEnd(21), 'status'.padEnd(12), 'fotos reg/arq/tam/prev'.padEnd(23), 'tent.', 'mails', 'ultimo erro'.padEnd(24), 'situacao'].join(' '));
  const eligible = [];
  for (const q of all) {
    const ph = photoCheck(q); const why = blocker(q, ph);
    if (!why) eligible.push(q);
    out('  ' + [ref8(q.id).padEnd(9), iso(q.created_at).padEnd(21), clsStatus(q.status).padEnd(12), (ph.reg + '/' + ph.files + '/' + ph.sizeOk + '/' + ph.prevu).padEnd(23), String(q.attempts).padEnd(5), String(q.mails_sent).padEnd(5), clsCode(q.last_error).padEnd(24), why ? 'BLOQUEADO: ' + why : 'ELEGIVEL'].join(' '));
  }
  out('\nElegiveis para reenvio: ' + eligible.length + ' (ordem sugerida: do mais antigo ao mais novo)');

  if (MODE === 'simular') {
    out('SIMULACAO concluida: nenhum e-mail enviado, nada escrito. Para enviar UM pedido: bash deploy/reenvio-orcamentos.sh --enviar <REF>');
    return;
  }

  // ---------- envio de UM orcamento ----------
  if (connected !== true) stop(5, 'Gmail nao esta conectado (ou nao foi possivel verificar). Nenhum envio feito.');
  const matches = db.prepare('SELECT id, status, photo_count, attempts, mails_sent, last_error, created_at FROM quotes WHERE upper(substr(id, 1, 8)) = ?').all(REF);
  if (matches.length === 0) stop(6, 'REF ' + REF + ' nao encontrada.');
  if (matches.length > 1) stop(6, 'REF ' + REF + ' ambigua (' + matches.length + ' pedidos). Nenhum envio feito.');
  const q = matches[0];
  const ph = photoCheck(q); const why = blocker(q, ph);
  if (why) stop(7, 'pedido ' + REF + ': ' + why + '. Nenhum envio feito.');
  out('\nPre-verificacoes OK para ' + REF + ' (status mail_failed, mails_sent=0, fotos ' + ph.reg + '/' + ph.prevu + ' integras). Enviando UMA chamada a /finalize ...');

  let httpStatus = null; let body = {}; let timedOut = false;
  try {
    const res = await fetch(base + '/api/quotes/' + q.id + '/finalize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: tokenFor(q.id) }), signal: AbortSignal.timeout(180000),
    });
    httpStatus = res.status;
    try { body = await res.json(); } catch (_) { body = {}; }
  } catch (e) { timedOut = true; }

  // O estado final e SEMPRE relido do banco (somente leitura), nunca presumido.
  const after = db.prepare('SELECT status, mails_sent, attempts, last_error, sent_at FROM quotes WHERE id = ?').get(q.id);
  out('\nResultado tecnico para ' + REF + ':');
  out('  HTTP: ' + (httpStatus == null ? (timedOut ? 'sem resposta (timeout/erro de rede)' : '-') : httpStatus));
  out('  resposta: ok=' + (body.ok === true) + ' status=' + clsStatus(body.status) + ' erro=' + clsCode(body.error));
  out('  banco apos envio: status=' + clsStatus(after.status) + ' mails_sent=' + after.mails_sent + ' tentativas=' + after.attempts + ' erro=' + clsCode(after.last_error) + ' enviado_em=' + iso(after.sent_at));
  if (after.status === 'sent') out('\nENVIADO. Confirme na caixa de entrada interna. Nao repita este pedido.');
  else if (timedOut) out('\nESTADO INCERTO: nao repita o envio. Rode a simulacao para reler o estado e confira a caixa de entrada antes de qualquer nova tentativa.');
  else out('\nNAO ENVIADO: o pedido permanece registrado (nada foi apagado). Investigue o erro tecnico acima antes de tentar de novo.');
  process.exitCode = after.status === 'sent' ? 0 : 1;
})();
JS
