#!/usr/bin/env bash
# DIAGNOSTICO VECTIS — LEITURA SOMENTE (nao altera nada: nem banco, nem arquivos, nem container).
# Nao imprime tokens, segredos, nomes, e-mails, telefones nem conteudo de pedidos de clientes:
# apenas contagens, datas, codigos de erro, "definido/ausente" e o comprimento das variaveis.
# Uso na VPS:  bash diagnostico-email.sh 2>&1 | tee /tmp/diagnostico-vectis.txt
set -u
C=devis-vectis-api

echo "=== 1. Container ==="
docker ps -a --filter "name=^${C}$" --format 'nome={{.Names}}  estado={{.Status}}  criado={{.CreatedAt}}'
docker inspect -f 'iniciado_em={{.State.StartedAt}}  reinicios={{.RestartCount}}  saude={{if .State.Health}}{{.State.Health.Status}}{{else}}n/a{{end}}' "$C" 2>&1

echo
echo "=== 2. Arquivo de ambiente (so datas e nomes de arquivo, nunca o conteudo) ==="
sudo ls -l --time-style=long-iso /etc/devis-vectis/ 2>&1 | sed 's/^/  /'

echo
echo "=== 3. Logs do container: eventos de e-mail (somente evento/codigo/contagem/datas) ==="
docker logs --timestamps "$C" 2>&1 | python3 -I -c '
import sys, json, re, collections
SAFE_CODES = {"invalid_grant","mail_authorization_revoked","token_refresh_failed","mail_not_connected","mail_not_configured","google_oauth_exchange_failed","google_profile_unavailable","invalid_oauth_code","invalid_oauth_state","wrong_account","no_refresh_token","gmail_send_scope_missing","invalid_client","unauthorized_client","disabled_client","access_denied","photo_file_missing","send_error","oauth_callback_failed"}
SAFE_EVENTS = {"quote_mail_failed","quote_sent","quote_received"}
SAFE_RE = re.compile(r"^gmail_send_failed_\d{3}$")
def safe_code(c):
    c = str(c) if c is not None else "-"
    if c == "-": return "-"
    return c if (c in SAFE_CODES or SAFE_RE.match(c)) else "[REDACTED]"
kw = re.compile(r"invalid_grant|mail_authorization_revoked|token_refresh_failed|mail_not_connected|gmail_send_failed_\d{3}|google_oauth_exchange_failed|wrong_account|invalid_client|unauthorized_client|disabled_client|access_denied|no_refresh_token|mail_setup|mail_connect")
first, last, cnt = {}, {}, collections.Counter()
earliest = None; restarts = []; lines = 0
for line in sys.stdin:
    lines += 1
    ts, _, rest = line.partition(" ")
    if earliest is None and re.match(r"\d{4}-\d\d-\d\d", ts): earliest = ts[:19]
    rest = rest.strip(); ev = code = None
    if rest.startswith("{"):
        try: j = json.loads(rest)
        except Exception: j = None
        if isinstance(j, dict):
            ev = j.get("event"); code = j.get("code")
            if re.search(r"listening", str(j.get("msg") or ""), re.I): restarts.append(ts[:19])
            if not ev:
                m = kw.search(rest)
                if m: ev = "log:" + m.group(0)
    else:
        m = kw.search(rest)
        if m: ev = "log:" + m.group(0)
    if ev in SAFE_EVENTS or (ev and ev.startswith("log:")):
        if ev.startswith("log:") and not (ev[4:] in SAFE_CODES or SAFE_RE.match(ev[4:]) or ev[4:] in ("mail_setup","mail_connect")): ev = "log:[REDACTED]"
        k = (ev, safe_code(code)); cnt[k] += 1; first.setdefault(k, ts[:19]); last[k] = ts[:19]
print("  linhas de log lidas: %d ; primeira linha disponivel: %s" % (lines, earliest))
print("  inicializacoes do servidor (data UTC): %s" % (", ".join(restarts[-15:]) or "nenhuma encontrada"))
print("  %-6s %-22s %-28s %-20s %s" % ("qtd", "evento", "codigo", "primeira", "ultima"))
for k in sorted(cnt, key=lambda x: first[x]):
    print("  %-6d %-22s %-28s %-20s %s" % (cnt[k], k[0], k[1], first[k], last[k]))
'

echo
echo "=== 4. Banco, variaveis e tokens (consulta SOMENTE LEITURA dentro do container) ==="
docker exec -i -w /app "$C" node - <<'JS'
const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');
const { deriveKeys, decryptJson } = require('/app/src/security');
const env = process.env;
const dbPath = env.DB_PATH || '/var/lib/devis-vectis/devis.db';
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const SAFE_CODES = new Set(['invalid_grant','mail_authorization_revoked','token_refresh_failed','mail_not_connected','mail_not_configured','google_oauth_exchange_failed','google_profile_unavailable','invalid_oauth_code','invalid_oauth_state','wrong_account','no_refresh_token','gmail_send_scope_missing','invalid_client','unauthorized_client','disabled_client','access_denied','photo_file_missing','send_error','oauth_callback_failed']);
const SAFE_REASONS = new Set(['google_api_error','rateLimitExceeded','userRateLimitExceeded','dailyLimitExceeded','authError','invalidArgument','failedPrecondition','forbidden','insufficientPermissions','backendError','PERMISSION_DENIED','UNAUTHENTICATED','INVALID_ARGUMENT','FAILED_PRECONDITION','RESOURCE_EXHAUSTED','UNAVAILABLE','INTERNAL']);
const SAFE_DETAIL_ONLY = new Set(['invalid_or_expired_state','google_authorization_denied','bad_setup_token']);
const SAFE_STATUS = new Set(['received','mail_failed','sent']);
const SAFE_EVTYPES = new Set(['mail_connect_started','mail_connect_denied','mail_connect_failed','mail_connected']);
const okCode = (c) => SAFE_CODES.has(c) || /^gmail_send_failed_\d{3}$/.test(c);
// last_error -> somente codigos conhecidos; qualquer outro valor vira [OUTRO_ERRO]
const clsErr = (v) => (v == null || v === '' ? '-' : okCode(String(v)) ? String(v) : '[OUTRO_ERRO]');
// auth_events.detail -> somente categorias autorizadas ("codigo" ou "codigo:motivo"); o resto vira [OUTRA_CATEGORIA]
const clsDetail = (v) => {
  if (v == null || v === '' || v === '-') return '-';
  const d = String(v);
  if (SAFE_DETAIL_ONLY.has(d) || okCode(d)) return d;
  const m = d.match(/^([^:]+):(.+)$/);
  if (m && okCode(m[1])) return m[1] + ':' + (SAFE_REASONS.has(m[2]) ? m[2] : '[REDACTED]');
  return '[OUTRA_CATEGORIA]';
};
const clsStatus = (v) => (SAFE_STATUS.has(String(v)) ? String(v) : '[OUTRO_STATUS]');
const iso = (t) => (t ? new Date(Number(t)).toISOString().replace('T', ' ').slice(0, 19) + 'Z' : '-');
const out = (s = '') => console.log(s);
const st = (k) => (env[k] ? 'definido (' + String(env[k]).length + ' car.)' : 'AUSENTE/VAZIO');

out('A. Variaveis vistas pelo container (nunca os valores)');
for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET', 'MAIL_SENDER', 'QUOTE_RECIPIENT', 'ADMIN_EMAILS', 'MAIL_SETUP_TOKEN', 'GOOGLE_ADS_CLIENT_ID', 'GOOGLE_ADS_CLIENT_SECRET']) out('   ' + k.padEnd(24) + st(k));
out('   Cliente OAuth do Gmail != cliente do Ads : ' + (env.GOOGLE_ADS_CLIENT_ID ? (env.GOOGLE_ADS_CLIENT_ID !== env.GOOGLE_CLIENT_ID ? 'sim' : 'NAO (identicos!)') : '(Ads nao configurado)'));
out('   Banco: ' + dbPath + '  (' + Math.round(fs.statSync(dbPath).size / 1024) + ' Kio)');

out('\nB. Token Gmail guardado (tabela kv)');
const row = db.prepare("SELECT value, updated_at FROM kv WHERE key = 'google_gmail_tokens'").get();
if (!row) out('   registro google_gmail_tokens: AUSENTE  -> o servidor o apagou (resposta invalid_grant do Google) ou nunca existiu');
else {
  out('   registro google_gmail_tokens: presente, atualizado em ' + iso(row.updated_at));
  try {
    const t = decryptJson(deriveKeys(env.SESSION_SECRET).tokenKey, row.value);
    out('   decifravel com a SESSION_SECRET atual: SIM ; contem refresh token: ' + (t && t.refreshToken ? 'sim' : 'NAO') + ' ; conta = MAIL_SENDER: ' + (t && t.account && t.account === String(env.MAIL_SENDER || '').toLowerCase() ? 'sim' : 'NAO/indeterminado'));
  } catch (e) { out('   decifravel com a SESSION_SECRET atual: NAO  -> a SESSION_SECRET mudou, ou o registro esta corrompido'); }
}
const ads = db.prepare("SELECT updated_at FROM kv WHERE key = 'google_ads_tokens'").get();
out('   registro google_ads_tokens (Ads, independente): ' + (ads ? 'presente, ' + iso(ads.updated_at) : 'ausente'));

out('\nC. Pedidos de orcamento (sem nomes, e-mails, telefones nem conteudo)');
const by = db.prepare('SELECT status, COUNT(*) AS n, MIN(created_at) AS a, MAX(created_at) AS b FROM quotes GROUP BY status ORDER BY status').all();
const total = db.prepare('SELECT COUNT(*) AS n FROM quotes').get().n;
out('   total registrado: ' + total);
for (const r of by) out('   status=' + clsStatus(r.status).padEnd(12) + ' quantidade=' + String(r.n).padEnd(5) + ' de ' + iso(r.a) + ' a ' + iso(r.b));
const lastSent = db.prepare("SELECT MAX(sent_at) AS t FROM quotes WHERE status = 'sent'").get().t;
const firstFail = db.prepare("SELECT MIN(created_at) AS t FROM quotes WHERE status <> 'sent'").get().t;
out('   ultimo e-mail de orcamento enviado com sucesso : ' + iso(lastSent));
out('   primeiro pedido que NAO esta como enviado      : ' + iso(firstFail));
const uploads = path.join(env.UPLOAD_DIR || path.join(path.dirname(dbPath), 'uploads'), 'quotes');
const pend = db.prepare("SELECT id, status, photo_count, attempts, mails_sent, last_error, created_at FROM quotes WHERE status <> 'sent' ORDER BY created_at").all();
out('\n   Pedidos NAO enviados (' + pend.length + '): ref = 8 primeiros caracteres do id');
out('   ' + ['ref'.padEnd(9), 'recebido (UTC)'.padEnd(21), 'status'.padEnd(12), 'fotos(reg/arq/prev)', 'tentativas', 'mails', 'ultimo erro'].join(' '));
for (const q of pend) {
  const ph = db.prepare('SELECT file FROM quote_photos WHERE quote_id = ?').all(q.id);
  const files = ph.filter((p) => fs.existsSync(path.join(uploads, p.file))).length;
  out('   ' + [q.id.slice(0, 8).toUpperCase().padEnd(9), iso(q.created_at).padEnd(21), clsStatus(q.status).padEnd(12), (ph.length + '/' + files + '/' + q.photo_count).padEnd(19), String(q.attempts).padEnd(10), String(q.mails_sent).padEnd(5), clsErr(q.last_error)].join(' '));
}
const ok = pend.filter((q) => { const ph = db.prepare('SELECT file FROM quote_photos WHERE quote_id = ?').all(q.id); return ph.length === q.photo_count && ph.every((p) => fs.existsSync(path.join(uploads, p.file))); }).length;
out('   -> pedidos nao enviados com TODAS as fotos presentes (prontos para reenvio): ' + ok + ' de ' + pend.length);

out('\nD. Envio de codigos de login (eventos de auditoria, ultimos 21 dias; sem e-mails)');
const ev = db.prepare("SELECT date(at/1000,'unixepoch') AS d, type, COALESCE(detail,'-') AS detail, COUNT(*) AS n FROM auth_events WHERE type IN ('code_sent','code_send_failed') AND at > ? GROUP BY d, type, detail ORDER BY d, type").all(Date.now() - 21 * 86400000);
for (const e of ev) out('   ' + e.d + '  ' + e.type.padEnd(17) + clsDetail(e.detail).padEnd(34) + e.n);
const lc = db.prepare("SELECT MAX(at) AS t FROM auth_events WHERE type = 'code_sent'").get().t;
const lf = db.prepare("SELECT MIN(at) AS a, MAX(at) AS b FROM auth_events WHERE type = 'code_send_failed' AND at > ?").get(Date.now() - 21 * 86400000);
out('   ultimo codigo de login enviado com sucesso: ' + iso(lc) + ' ; primeira/ultima falha recente: ' + iso(lf.a) + ' / ' + iso(lf.b));
const mc = db.prepare("SELECT type, COUNT(*) AS n, MIN(at) AS a, MAX(at) AS b FROM auth_events WHERE type LIKE 'mail_%' GROUP BY type").all();
for (const e of mc) out('   evento ' + (SAFE_EVTYPES.has(e.type) ? e.type : '[OUTRO_EVENTO]') + ': ' + e.n + ' (' + iso(e.a) + ' ... ' + iso(e.b) + ')');
JS
echo
echo "=== Fim. Envie o texto acima (ele nao contem segredos nem dados de clientes). ==="
