#!/usr/bin/env bash
# O agente NÃO reexecuta o run que ele mesmo já tentou e cujo desfecho não
# chegou ao app — o laço do Defeito 2 da #1897.
#
#   bash tests/shell/agent-nao-repete-o-run-tentado.test.sh
#
# ## O laço que isto guarda
#
# `app/api/v1/system/agent/route.ts` seleciona a linha `dispatched` de
# `system_update_runs` e devolve o MESMO run em todo heartbeat enquanto o
# status não mudar. Quando o `run_result` não chega — app fora do ar durante as
# 12 tentativas de 10 s do `agent.sh` —, o run continua `dispatched` e o cron
# de 5 minutos repetia a mesma atualização, indefinidamente, com o `update.sh`
# rodando de novo a cada volta.
#
# A marca `.update-run-tentado` é o que quebra o laço: o run_id é anotado ANTES
# de chamar o `update.sh` e, ao lado, o desfecho calculado (status + log_tail
# já escapado) para reenvio. Run com o MESMO id não reexecuta — só o recado é
# reenviado; run com id diferente segue o caminho normal e sobrescreve a marca.
#
# ## O que este arquivo mede (e com que contador)
#
#   (a) 1º ciclo com o run R: `update.sh` chamado UMA vez, run_result sem
#       resposta (app fora do ar), marca com R e status `failed` em disco;
#   (b) 2º ciclo com o MESMO R: `update.sh` NÃO é chamado (contador parado em
#       1) e o POST do run_result guardado é tentado; rc=0;
#   (c) 3º ciclo com o run R2: `update.sh` é chamado de novo (contador 2) — a
#       guarda é POR RUN, não um bloqueio permanente;
#   (d) 4º ciclo com R2 e o app de volta: o run_result guardado é entregue, a
#       marca é apagada e o `update.sh` continua com 2 chamadas;
#   (e) fora da janela de manutenção (#4334) NADA é marcado: sem `update.sh`,
#       sem marca, rc=0.
#
# Nada aqui sobe app, contêiner ou VPS: `curl`, `git`, `dc` (docker compose),
# `update.sh` e `sleep` são dublês; o repositório não é tocado.
set -uo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FALHAS=0
ok()  { printf '  ✓ %s\n' "$1"; }
falha() { printf '  ✗ %s\n' "$1"; FALHAS=$((FALHAS + 1)); }

CASO="$WORK/caso"
mkdir -p "$CASO/hostgator-setup-kit"
# O agente sob teste. A variável existe para a contraprova de origem: rodar este
# mesmo teste contra o agent.sh de origin/main (sem a marca) precisa ficar
# vermelho — se ficasse verde nos dois, o teste não estaria medindo a guarda.
cp "${AGENT_NAO_REPETE_SOURCE:-$RAIZ/hostgator-setup-kit/agent.sh}" "$CASO/hostgator-setup-kit/agent.sh"
: > "$CASO/.senha-trocada"
# Fixture criada aqui, sem credenciais nem leitura do .env real.
printf 'WORKER_IMAGE=fixture/worker:1.89.0\nSCHEDULER_IMAGE=fixture/scheduler:1.89.0\n' > "$CASO/.env"

# O mínimo de _common.sh que o agent.sh consome, com o mesmo `set -e -o
# pipefail` do arquivo de verdade. `sleep` é dublê: o laço de 12×10 s do
# run_result (e o laço curto do reenvio) não pode custar minutos no teste.
cat > "$CASO/hostgator-setup-kit/_common.sh" <<'COMMON'
set -e -o pipefail
PROJECT_DIR="$T_PROJECT"
MARCA_SEGREDO_DO_CRON_NOME=.senha-trocada
REFUSED_RC=42
enter_project() { cd "$PROJECT_DIR"; }
recusar_projeto_de_outra_arvore() { return 0; }
ultima_release_estavel() { printf 'v1.91.0'; }
is_already_in_head() { return 1; }
veredito_da_imagem_do_app() { printf presente; }
veredito_das_imagens_da_release() { printf completa; }
completar_pin_ausente() { :; }
pin_incompleto() { :; }
vigia_ler() { :; }
ler_rodada_do_banco() { :; }
trocar_segredo_do_cron_vazado() { return 1; }
setup_event_log_drain_cron() { :; }
janela_aberta() { return "${T_JANELA:-0}"; }
janela_proxima_abertura() { :; }
set_env_var() { :; }
flock() { return 0; }
sleep() { :; }
dc() {
  case "$*" in
    *' images -q '*) printf 'imagem-sintetica\n' ;;
    *' up '*) return 1 ;;
    *) return 0 ;;
  esac
}
git() {
  case "${1:-}" in
    fetch) return 0 ;;
    describe) printf 'v1.89.0\n' ;;
    rev-parse) printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n' ;;
    merge-base) return 1 ;;
    show) printf '## [1.91.0]\n\nFixture\n' ;;
    *) printf 'Git inesperado no harness: %s\n' "$*" >&2; return 1 ;;
  esac
}
curl() {
  local corpo=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = -d ]; then shift; corpo="$1"; break; fi
    shift
  done
  printf '%s\n' "$corpo" >> "$T_POSTS"
  case "$corpo" in
    *'"kind":"heartbeat"'*) printf '%s\n200' "$T_RESPONSE" ;;
    *'"kind":"run_result"'*)
      if [ "${T_RUN_RESULT_OK:-0}" = 1 ]; then
        printf '{"data":{"ok":true}}\n200'
      else
        # App fora do ar: nenhum 2xx, nenhum corpo — o mesmo que o post() lê.
        printf 'curl: (7) Failed to connect\n000'
      fi
      ;;
    *) printf '{"data":{"ok":true}}\n200' ;;
  esac
}
COMMON

# Dublê do updater: só registra a chamada (é o contador do teste) e falha como
# uma atualização que parou no meio — é o cenário do app fora do ar.
cat > "$CASO/hostgator-setup-kit/update.sh" <<'UPDATER'
#!/usr/bin/env bash
n="$(cat "$T_CALLS" 2>/dev/null || printf 0)"
printf '%s\n' "$((n + 1))" > "$T_CALLS"
printf 'chamada %s | args: %s\n' "$((n + 1))" "$*" >> "$T_UPDATER_LOG"
printf 'dublê: nada foi atualizado de verdade\n'
exit 1
UPDATER

ciclo() {  # <nome> <run_id> <run_result_responde: 0|1> [janela: 0|1]
  local nome="$1" run="$2" responde="$3" janela="${4:-0}" resposta
  resposta="$(node -e 'const id = process.argv[1];
    process.stdout.write(JSON.stringify({data:{update_requested:true,run_id:id,to_version:"v1.91.0"}}));' "$run")"
  env -i PATH="$PATH" \
    INTERNAL_SECRET=segredo-sintetico NEXT_PUBLIC_APP_URL=https://fixture.invalid \
    T_PROJECT="$CASO" T_POSTS="$CASO/posts-$nome.jsonl" \
    T_CALLS="$CASO/calls.txt" T_UPDATER_LOG="$CASO/updater.log" \
    T_RESPONSE="$resposta" T_RUN_RESULT_OK="$responde" T_JANELA="$janela" \
    bash "$CASO/hostgator-setup-kit/agent.sh" > "$CASO/saida-$nome.log" 2>&1
  printf '%s\n' "$?" > "$CASO/exit-$nome.txt"
}

rc_de()      { cat "$CASO/exit-$1.txt" 2>/dev/null || printf '?'; }
chamadas()   { cat "$CASO/calls.txt" 2>/dev/null || printf 0; }
marca_id()   { sed -n '1p' "$CASO/.update-run-tentado" 2>/dev/null || true; }
marca_status(){ sed -n '2p' "$CASO/.update-run-tentado" 2>/dev/null || true; }
marca_corpo() { sed -n '3p' "$CASO/.update-run-tentado" 2>/dev/null || true; }

tem_run_result() {  # <ciclo> <status_prefixo> [run_id]
  local arq="$CASO/posts-$1.jsonl"
  [ -f "$arq" ] || return 1
  grep -q '"kind":"run_result"' "$arq" || return 1
  grep -q "\"status\":\"$2" "$arq" || return 1
  [ -z "${3:-}" ] || grep -q "\"run_id\":\"$3\"" "$arq" || return 1
  return 0
}

printf '── O run já tentado não é reexecutado quando o desfecho não chega ao app\n'

R="11111111-1111-4111-8111-111111111111"
R2="22222222-2222-4222-8222-222222222222"
R3="33333333-3333-4333-8333-333333333333"

# ── (a) 1º ciclo: executa UMA vez e a marca nasce com R ─────────────────────
ciclo primeiro "$R" 0
contagem="$(chamadas)"
if [ "$(rc_de primeiro)" = 0 ]; then ok '1º ciclo termina em 0'; else falha "1º ciclo terminou rc=$(rc_de primeiro)"; fi
if [ "$contagem" = 1 ]; then ok '1º ciclo chama o update.sh 1 vez'; else falha "1º ciclo chamou o update.sh ${contagem} vezes (esperado 1)"; fi
if [ "$(marca_id)" = "$R" ]; then ok "marca em disco guarda o run R"; else falha "marca guardou '$(marca_id)' (esperado R)"; fi
if [ "$(marca_status)" = failed ]; then ok 'marca guarda o status calculado (failed)'; else falha "marca guardou status '$(marca_status)' (esperado failed)"; fi
case "$(marca_corpo)" in
  *'"kind":"run_result"'*'"run_id":"'"$R"'"'*) ok 'marca guarda o corpo do run_result para reenvio' ;;
  *) falha "marca não guardou o corpo do run_result: '$(marca_corpo)'" ;;
esac
if tem_run_result primeiro failed "$R"; then ok '1º ciclo tentou entregar o run_result failed'; else falha '1º ciclo não tentou o run_result failed'; fi

# ── (b) 2º ciclo com o MESMO run: NÃO reexecuta, só reenvia o recado ────────
antes="$contagem"
ciclo segundo "$R" 0
contagem="$(chamadas)"
if [ "$(rc_de segundo)" = 0 ]; then ok '2º ciclo termina em 0'; else falha "2º ciclo terminou rc=$(rc_de segundo)"; fi
if [ "$contagem" = "$antes" ]; then ok "2º ciclo NÃO chama o update.sh (contador segue $contagem)"; else falha "2º ciclo chamou o update.sh ($antes -> $contagem)"; fi
if tem_run_result segundo failed "$R"; then ok '2º ciclo reenvia o run_result failed guardado'; else falha '2º ciclo não tentou o run_result guardado'; fi
if [ "$(marca_id)" = "$R" ]; then ok 'marca FICA quando o recado não foi entregue'; else falha "marca sumiu/trocou com o recado pendente ('$(marca_id)')"; fi

# ── (c) 3º ciclo com run NOVO: a guarda é por run, não bloqueio permanente ──
antes="$contagem"
ciclo terceiro "$R2" 0
contagem="$(chamadas)"
if [ "$contagem" = "$((antes + 1))" ]; then ok "3º ciclo com run novo chama o update.sh (contador $contagem)"; else falha "3º ciclo não chamou o update.sh ($antes -> $contagem)"; fi
if [ "$(marca_id)" = "$R2" ]; then ok 'marca passa a apontar para o run R2'; else falha "marca ficou em '$(marca_id)' (esperado R2)"; fi

# ── (d) 4º ciclo com R2 e o app de volta: entrega, apaga a marca ────────────
antes="$contagem"
ciclo quarto "$R2" 1
contagem="$(chamadas)"
if [ "$(rc_de quarto)" = 0 ]; then ok '4º ciclo termina em 0'; else falha "4º ciclo terminou rc=$(rc_de quarto)"; fi
if [ "$contagem" = "$antes" ]; then ok "4º ciclo NÃO reexecuta (contador segue $contagem)"; else falha "4º ciclo reexecutou ($antes -> $contagem)"; fi
if [ ! -e "$CASO/.update-run-tentado" ]; then ok 'marca sai quando o desfecho é entregue'; else falha 'marca continuou em disco depois da entrega'; fi
if tem_run_result quarto failed "$R2"; then ok '4º ciclo entregou o run_result guardado'; else falha '4º ciclo não entregou o run_result guardado'; fi

# ── (e) fora da janela: anuncia e espera — NÃO marca, NÃO executa ───────────
antes="$contagem"
ciclo fora-da-janela "$R3" 0 1
contagem="$(chamadas)"
if [ "$(rc_de fora-da-janela)" = 0 ]; then ok 'fora da janela termina em 0'; else falha "fora da janela terminou rc=$(rc_de fora-da-janela)"; fi
if [ "$contagem" = "$antes" ]; then ok 'fora da janela não chama o update.sh'; else falha "fora da janela chamou o update.sh ($antes -> $contagem)"; fi
if [ ! -e "$CASO/.update-run-tentado" ]; then ok 'fora da janela NÃO grava a marca do run tentado'; else falha 'fora da janela gravou a marca do run tentado'; fi

if [ "$FALHAS" -ne 0 ]; then
  printf 'FALHOU: %s verificação(ões)\n' "$FALHAS"
  exit 1
fi
printf 'ok — run tentado não é reexecutado; só o recado é reenviado\n'
