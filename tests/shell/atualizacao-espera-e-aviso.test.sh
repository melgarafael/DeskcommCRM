#!/usr/bin/env bash
# A atualização espera tempo sem uso e avisa quando a janela passa (#5562).
#
# Mede duas coisas:
#   1. a função pura do `_common.sh` REAL combina a janela com o motivo que o
#      app mediu (`fora_da_janela` tem precedência);
#   2. o `agent.sh` REAL roda numa VPS descartável: fora da janela ou com
#      atividade recente ele NÃO chama o updater, registra o motivo e manda
#      `run_scheduled`; janela aberta + sem uso continua executando; quando a
#      janela passou sem iniciar, manda `update_window_missed` UMA vez por run.
set -uo pipefail
unset $(git rev-parse --local-env-vars)
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t.t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t.t

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FALHAS=0

ok() { printf '  ✓ %s\n' "$1"; }
falha() { printf '  ✗ %s\n' "$1"; FALHAS=$((FALHAS + 1)); }
check() { local nome="$1"; shift; if "$@"; then ok "$nome"; else falha "$nome"; fi; }
igual() {
  [ "$1" = "$2" ] && return 0
  printf '     esperava: %s\n     veio:     %s\n' "$2" "$1" >&2
  return 1
}

# ── Parte 1: a regra pura no _common.sh REAL ──────────────────────────────
cat > "$WORK/consulta.sh" <<'ROTEIRO'
set -euo pipefail
psql_run() { return 0; }
step() { :; }
source "$RAIZ/hostgator-setup-kit/_common.sh" >/dev/null 2>&1
motivo_de_espera_atualizacao "$1" "$2"
ROTEIRO
export RAIZ
regra() { bash "$WORK/consulta.sh" "${1-}" "${2-}" 2>/dev/null || true; }

printf 'Regra pura (motivo_de_espera_atualizacao):\n'
check "janela fechada vence o motivo do app" \
  igual "$(regra 1 atividade_recente)" "fora_da_janela"
check "janela aberta com atividade recente espera com o motivo" \
  igual "$(regra 0 atividade_recente)" "atividade_recente"
check "janela aberta com atendimento em andamento espera" \
  igual "$(regra 0 atendimento_em_andamento)" "atendimento_em_andamento"
check "janela aberta sem motivo do app pode executar" \
  igual "$(regra 0 null)" ""
check "janela inválida (rc=2) sem atividade pode executar" \
  igual "$(regra 2 '')" ""

# ── Parte 2: o agent.sh REAL em sandbox ────────────────────────────────────
cat > "$WORK/fake_common.sh" <<'COMMON'
set -e -o pipefail
PROJECT_DIR="$ESPERA_TEST_PROJECT"
MARCA_SEGREDO_DO_CRON_NOME=.senha-trocada
REFUSED_RC=42
SYSTEM_UPDATE_WINDOW_TZ_PADRAO=America/Sao_Paulo
enter_project() { cd "$PROJECT_DIR"; }
recusar_projeto_de_outra_arvore() { return 0; }
ultima_release_estavel() { printf 'v1.90.0'; }
is_already_in_head() { return 1; }
veredito_da_imagem_do_app() { printf 'presente'; }
veredito_das_imagens_da_release() { printf 'completa'; }
completar_pin_ausente() { :; }
pin_incompleto() { :; }
vigia_ler() { :; }
ler_rodada_do_banco() { :; }
flock() { return 0; }
dc() { printf 'imagem-sintetica\n'; }
janela_aberta() {
  case "${ESPERA_TEST_JANELA_ESTADO:-fechada}" in
    aberta) return 0 ;;
    invalida) return 2 ;;
    *) return 1 ;;
  esac
}
janela_proxima_abertura() {
  if [ -n "${ESPERA_TEST_PROXIMA:-}" ]; then printf '%s\n' "$ESPERA_TEST_PROXIMA"; else printf '%s\n' "$(( $(date +%s) + 3600 ))"; fi
}
motivo_de_espera_atualizacao() {
  printf '%s|%s\n' "${1-}" "${2-}" >> "${ESPERA_TEST_CHAMADAS:?}"
  local janela_rc="${1-}" motivo="${2-}"
  case "$motivo" in '' | null | nenhum) motivo='' ;; esac
  if [ "$janela_rc" = "1" ]; then printf 'fora_da_janela\n'; return 0; fi
  if [ -n "$motivo" ]; then printf '%s\n' "$motivo"; fi
  return 0
}
git() {
  case "${1:-}" in
    fetch) return 0 ;;
    describe) printf 'v1.89.0\n' ;;
    rev-parse) printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n' ;;
    merge-base) return 1 ;;
    show) printf '## [1.90.0]\n\nFixture\n' ;;
    *) return 1 ;;
  esac
}
curl() {
  local corpo=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "-d" ]; then shift; corpo="$1"; break; fi
    shift
  done
  printf '%s\n' "$corpo" >> "${ESPERA_TEST_POSTS:?}"
  case "$corpo" in
    *'"kind":"heartbeat"'*) printf '%s\n200' "${ESPERA_TEST_RESP:?}" ;;
    *) printf '{"data":{"ok":true}}\n200' ;;
  esac
}
COMMON

rodar() {  # rodar <caso> <estado_janela> <resposta_heartbeat> [estado_espera_inicial]
  local caso="$1" janela="$2" resposta="$3" estado="${4:-}" dir="$WORK/$1"
  mkdir -p "$dir/hostgator-setup-kit" "$dir/tmp"
  cp "$RAIZ/hostgator-setup-kit/agent.sh" "$dir/hostgator-setup-kit/agent.sh"
  cp "$WORK/fake_common.sh" "$dir/hostgator-setup-kit/_common.sh"
  printf 'WORKER_IMAGE=fixture/worker:1.89.0\nSCHEDULER_IMAGE=fixture/scheduler:1.89.0\n' > "$dir/.env"
  : > "$dir/.senha-trocada"
  : > "$dir/posts.jsonl"
  : > "$dir/chamadas.log"
  [ -z "$estado" ] || printf '%s\n' "$estado" > "$dir/.update-janela-espera"
  cat > "$dir/hostgator-setup-kit/update.sh" <<'UPDATER'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${ESPERA_TEST_UPDATER:?}"
printf 'updater dublê\n'
UPDATER
  local proxima="${ESPERA_TEST_PROXIMA:-}"
  env -i PATH="$PATH" HOME="$WORK" TMPDIR="$dir/tmp" \
    INTERNAL_SECRET=segredo-sintetico NEXT_PUBLIC_APP_URL=https://fixture.invalid \
    SYSTEM_UPDATE_WINDOW="*/5 2-5 * * *" \
    ESPERA_TEST_PROJECT="$dir" ESPERA_TEST_JANELA_ESTADO="$janela" \
    ESPERA_TEST_PROXIMA="$proxima" ESPERA_TEST_RESP="$resposta" \
    ESPERA_TEST_POSTS="$dir/posts.jsonl" ESPERA_TEST_CHAMADAS="$dir/chamadas.log" \
    ESPERA_TEST_UPDATER="$dir/updater.log" \
    bash "$dir/hostgator-setup-kit/agent.sh" > "$dir/saida.log" 2>&1 || true
}

RESPOSTA_PEDIDO='{"data":{"update_requested":true,"run_id":"00000000-0000-4000-8000-000000000753","to_version":"v1.90.0","force_requested":false,"update_wait_reason":null}}'
RESPOSTA_OCUPADO='{"data":{"update_requested":true,"run_id":"00000000-0000-4000-8000-000000000753","to_version":"v1.90.0","force_requested":false,"update_wait_reason":"atividade_recente"}}'
RUN="00000000-0000-4000-8000-000000000753"

printf '\nAgente real — espera e aviso:\n'

# (a) fora da janela: espera, registra motivo e agenda
rodar fora fechada "$RESPOSTA_PEDIDO" ""
DIR="$WORK/fora"
check "(a) fora da janela NÃO executa o updater" [ ! -s "$DIR/updater.log" ]
check "(a) registra o motivo no log do agente" \
  grep -qF 'motivo=fora_da_janela' "$DIR/.update-agent.log"
check "(a) manda run_scheduled com o motivo" \
  grep -Eq '"kind":"run_scheduled".*"motivo":"fora_da_janela"' "$DIR/posts.jsonl"
check "(a) grava o estado da espera com o run" \
  grep -qF "${RUN}|fora_da_janela|0|" "$DIR/.update-janela-espera"

# (b) janela aberta, mas o app mediu atividade recente: espera
rodar ocupado aberta "$RESPOSTA_OCUPADO" ""
DIR="$WORK/ocupado"
check "(b) com atividade recente NÃO executa" [ ! -s "$DIR/updater.log" ]
check "(b) o agente combinou janela aberta + motivo do app" \
  grep -qF '0|atividade_recente' "$DIR/chamadas.log"
check "(b) registra atividade_recente no log" \
  grep -qF 'motivo=atividade_recente' "$DIR/.update-agent.log"
check "(b) manda run_scheduled com o motivo agregado" \
  grep -Eq '"kind":"run_scheduled".*"motivo":"atividade_recente"' "$DIR/posts.jsonl"
check "(b) marca vista_aberta=1 no estado (a janela estava aberta)" \
  grep -qF "${RUN}|atividade_recente|1|" "$DIR/.update-janela-espera"

# (c) janela aberta e sem uso: comportamento de hoje, executa e limpa a espera
rodar livre aberta "$RESPOSTA_PEDIDO" "${RUN}|atividade_recente|1|$(($(date +%s) - 60))|0|v1.90.0"
DIR="$WORK/livre"
check "(c) janela aberta e sem uso EXECUTA" \
  grep -qF -- '--to v1.90.0' "$DIR/updater.log"
check "(c) e não manda run_scheduled" \
  bash -c '! grep -qF "\"kind\":\"run_scheduled\"" "$1"' _ "$DIR/posts.jsonl"
check "(c) e apaga o estado de espera" [ ! -f "$DIR/.update-janela-espera" ]

# (d) janela passou com atividade bloqueando o início: avisa UMA vez
ESTADO_PERDIDO="${RUN}|atividade_recente|1|$(($(date +%s) - 600))|0|v1.90.0"
rodar perdido fechada "$RESPOSTA_PEDIDO" "$ESTADO_PERDIDO"
DIR="$WORK/perdido"
check "(d) avisa a janela perdida com o motivo real" \
  grep -Fq "\"kind\":\"update_window_missed\",\"run_id\":\"${RUN}\",\"motivo\":\"atividade_recente\"" "$DIR/posts.jsonl"
check "(d) o aviso leva a versão pendente" \
  grep -Fq '"to_version":"v1.90.0"' "$DIR/posts.jsonl"
check "(d) registra no log que a janela passou sem iniciar" \
  grep -qF 'passou sem iniciar a atualização' "$DIR/.update-agent.log"
check "(d) NÃO executa o updater" [ ! -s "$DIR/updater.log" ]
check "(d) marca avisado=1 no estado" \
  awk -F'|' -v r="$RUN" '$1==r && $5=="1" { ok=1 } END { exit !ok }' "$DIR/.update-janela-espera"
# Segunda passada com o mesmo estado: não manda o aviso de novo.
AVISOS_ANTES="$(grep -cF 'update_window_missed' "$DIR/posts.jsonl" || true)"
env -i PATH="$PATH" HOME="$WORK" TMPDIR="$DIR/tmp" \
  INTERNAL_SECRET=segredo-sintetico NEXT_PUBLIC_APP_URL=https://fixture.invalid \
  SYSTEM_UPDATE_WINDOW="*/5 2-5 * * *" \
  ESPERA_TEST_PROJECT="$DIR" ESPERA_TEST_JANELA_ESTADO=fechada \
  ESPERA_TEST_PROXIMA="" ESPERA_TEST_RESP="$RESPOSTA_PEDIDO" \
  ESPERA_TEST_POSTS="$DIR/posts.jsonl" ESPERA_TEST_CHAMADAS="$DIR/chamadas.log" \
  ESPERA_TEST_UPDATER="$DIR/updater.log" \
  bash "$DIR/hostgator-setup-kit/agent.sh" > "$DIR/saida2.log" 2>&1 || true
AVISOS_DEPOIS="$(grep -cF 'update_window_missed' "$DIR/posts.jsonl" || true)"
check "(d) segunda passada não repete o aviso (uma vez por run)" \
  igual "$AVISOS_DEPOIS" "$AVISOS_ANTES"

# (e) só esperou fora da janela e nunca abriu: motivo agregado do aviso
ESTADO_FORA="${RUN}|fora_da_janela|0|$(($(date +%s) - 600))|0|v1.90.0"
rodar perdido-fora fechada "$RESPOSTA_PEDIDO" "$ESTADO_FORA"
DIR="$WORK/perdido-fora"
check "(e) sem motivo de atividade, o aviso usa janela_perdida_sem_inicio" \
  grep -Fq '"motivo":"janela_perdida_sem_inicio"' "$DIR/posts.jsonl"

if [ "$FALHAS" -ne 0 ]; then
  printf '\n%d falha(s)\n' "$FALHAS"
  exit 1
fi
printf '\ntudo verde\n'
