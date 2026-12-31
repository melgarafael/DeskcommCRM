#!/bin/bash
# test-update-pull-policy.sh — a regra de download da atualização (issues
# #5116 e #5975), medida num sandbox descartável: docker/dc de mentira no PATH
# registrando a decisão de cada pull, e um git de fixture com duas tags.
#
# O cadeado da mesma issue NÃO é medido aqui: ele entrou pelo #5156, com as
# provas dele em tests/shell/update-guard.test.sh.
#
#   bash scripts/test-update-pull-policy.sh                 # prova completa (+ sabotagem)
#   KIT_DIR=/tmp/kit-da-main bash scripts/test-update-pull-policy.sh   # red-before
#   SABOTAGEM=0 bash scripts/test-update-pull-policy.sh     # só os casos de aceite
#
# ── O que está sob prova ─────────────────────────────────────────────────────
#
# A1. `APP_PULL_POLICY=never` no `.env` (o que o `load_env` exporta) e uma
#     atualização de verdade: o pull do APP tem de acontecer na versão alvo, e
#     o `.env` tem de ficar coerente com o que foi puxado. É a falha medida na
#     VPS: `dc pull` dizia `Skipped` no app, `up -d` morria em "No such image",
#     e o script culpava a arquitetura.
# A2. O MESMO `never`, sem atualização pedida (a tag instalada é a alvo): nada é
#     puxado e o `never` do operador continua no `.env`. Sem este caso, "puxar
#     sempre" passaria em A1 e ninguém notaria.
# A4. Sabotagem: tirar o `APP_PULL_POLICY=always` do download antecipado
#     (`baixar_imagens_da_versao`, #5580) devolve o `never` do `.env` ao pull
#     do app e derruba A1 (e só A1). Até a #5580 o pull vinha DEPOIS de
#     `gravar_imagens`, e quem o protegia era a releitura dos `*_PULL_POLICY`
#     (`reexportar_pull_policies`) — que segue valendo para o `up -d`.
#     O `diff` do fim prova que a cópia sabotada difere da original em UM
#     arquivo, e que o resto continua byte a byte igual.
# A5. O WAHA da versão ALVO (#5975): `.env` sem `WAHA_IMAGE` e o kit da ORIGEM
#     (o que roda o `enter_project` antes do checkout) com o pin velho
#     2026.7.2 exportado. O download antecipado e o `up -d` têm de usar o
#     padrão do kit alvo, sem gravar nada no `.env`.
# A5b. O mesmo com o próximo bump: a origem já traz este conserto e o padrão
#     dela não está em `waha_pin_antigo_do_kit` — quem decide é a marca
#     `WAHA_IMAGE_PADRAO_DO_KIT`.
# A6/A7. A escolha do operador fica: no `.env` (WAHA Plus) e exportada à mão.
# A8. Sabotagem: sem as chamadas de `reavaliar_waha_padrao_no_ambiente`, A5 e
#     A5b caem; A6 e A7 continuam verdes.
#
# ── Como o dublê mede (e por que ele mede o defeito de verdade) ──────────────
#
# O `dc` é uma FUNÇÃO do `_common.sh` que chama `docker compose` — então quem
# está no PATH é o `docker`. O dublê resolve o `pull_policy` de cada serviço com
# a MESMA precedência do Compose (o AMBIENTE vence o `.env`) e registra a
# decisão: `→ BAIXADA` ou `→ SKIPPED`. Um dublê que só contasse chamadas ficaria
# verde com o defeito no lugar, porque o `dc pull` É chamado nos dois mundos.
#
# Nada aqui toca a máquina de quem roda: nenhum contêiner sobe, nenhum crontab
# real é escrito e nenhum `git` de verdade é afetado (repositórios em mktemp).
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
KIT="${KIT_DIR:-$RAIZ/hostgator-setup-kit}"
SABOTAGEM="${SABOTAGEM:-1}"
[ -f "$KIT/update.sh" ] || { echo "FATAL: $KIT não parece o kit de atualização" >&2; exit 1; }

# Isolamento do git: um GIT_DIR herdado (suíte rodando de dentro de hook ou de
# `rebase --exec`) manda por cima de todo `cd`/`git init` daqui e escreveria no
# repositório de quem roda.
unset $(git rev-parse --local-env-vars) 2>/dev/null || true
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t.t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t.t

TMP="$(mktemp -d "${TMPDIR:-/tmp}/teste-5116.XXXXXX")"
if [ -z "$TMP" ] || [ ! -d "$TMP" ] || [ "$TMP" = / ]; then
  echo "abortado: mktemp -d não devolveu sandbox (TMP='$TMP')" >&2
  exit 1
fi
trap 'rm -rf "$TMP"' EXIT

PROVAS=0
FALHAS=0
ok()      { PROVAS=$((PROVAS + 1)); printf '  ✓ %s\n' "$1"; }
nao()     { PROVAS=$((PROVAS + 1)); FALHAS=$((FALHAS + 1)); printf '  ✗ %s\n' "$1"; [ -n "${2:-}" ] && printf '      → %s\n' "$2"; return 0; }
# afirmar <descrição> <comando...> — verde só se o comando sai 0.
afirmar() {
  local desc="$1"; shift
  if "$@"; then ok "$desc"; else nao "$desc"; fi
}
# negar <descrição> <comando...> — verde só se o comando sai ≠ 0.
negar() {
  local desc="$1"; shift
  if "$@"; then nao "$desc"; else ok "$desc"; fi
}
# contem <descrição> <texto> <arquivo>
contem() {
  local desc="$1" texto="$2" arq="$3"
  if grep -qF -- "$texto" "$arq" 2>/dev/null; then ok "$desc"; else nao "$desc" "não achei \"$texto\" em $(basename "$arq")"; fi
}
nao_contem() {
  local desc="$1" texto="$2" arq="$3"
  if grep -qF -- "$texto" "$arq" 2>/dev/null; then nao "$desc" "achei \"$texto\" em $(basename "$arq")"; else ok "$desc"; fi
}
# hash_de <arquivo> — sha256 curto, para comparar antes/depois.
hash_de() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }
mtime_de() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || echo 0; }
# igual <descrição> <valor esperado> <valor obtido>
igual() {
  local desc="$1" esperado="$2" obtido="$3"
  if [ "$esperado" = "$obtido" ]; then ok "$desc"; else nao "$desc" "esperado '$esperado', obtido '$obtido'"; fi
}

# ── Dublês ───────────────────────────────────────────────────────────────────
mkdir -p "$TMP/bin"
cat > "$TMP/bin/docker" <<'STUB'
#!/usr/bin/env bash
# Registra TODA chamada e, no `pull`, decide como o Compose decide: a variável
# do AMBIENTE vence a do `.env`. É essa precedência que produz o `Skipped` do
# app no defeito da #5116.
printf '%s\n' "$*" >> "$DOCKER_LOG"

do_env() {  # do_env <CHAVE> → ambiente, senão .env do diretório corrente
  local v="${!1:-}"
  [ -n "$v" ] || v="$(sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | tr -d "\"'")"
  printf '%s' "$v"
}

case " $* " in
  *" exec "*) printf 'healthy\n{"data":{"status":"healthy","version":"0.1.0","checks":{}}}\n'; exit 0 ;;
  *" imagetools inspect --raw "*) printf '%s' '{"schemaVersion":2,"manifests":[{"platform":{"os":"linux","architecture":"amd64"}}]}'; exit 0 ;;
  *" imagetools inspect --format "*) printf 'linux/amd64\n'; exit 0 ;;
  *" image inspect "*)
    # `image_desatualizada` compara o digest local com o remoto. Local presente e
    # remoto ausente (o `imagetools inspect` sem flag não imprime nada) = "não dá
    # para comparar", que é o que mantém A2 no caminho de "nada a atualizar".
    case " $* " in *RepoDigests*) printf '%s@sha256:0000000000000000\n' "$(do_env APP_IMAGE)" ;; esac
    exit 0 ;;
esac

if [ "${1:-}" = compose ]; then
  sub=""; achou=""; alvos=()
  for a in "$@"; do
    if [ -n "$achou" ]; then alvos+=("$a"); continue; fi
    case "$a" in pull|up|ps|images|build|logs|exec) sub="$a"; achou=1 ;; esac
  done
  if [ "$sub" = pull ]; then
    [ "${#alvos[@]}" -gt 0 ] || alvos=(app worker scheduler voice-agent waha)
    for svc in app worker scheduler voice-agent waha; do
      case " ${alvos[*]:-} " in *" $svc "*) ;; *) continue ;; esac
      case "$svc" in
        app)            img="$(do_env APP_IMAGE)";            pol="$(do_env APP_PULL_POLICY)" ;;
        worker)         img="$(do_env WORKER_IMAGE)";         pol="$(do_env WORKER_PULL_POLICY)" ;;
        scheduler)      img="$(do_env SCHEDULER_IMAGE)";      pol="$(do_env SCHEDULER_PULL_POLICY)" ;;
        voice-agent)    img="$(do_env VOICE_AGENT_IMAGE)";    pol="$(do_env VOICE_AGENT_PULL_POLICY)" ;;
        waha)           img="$(do_env WAHA_IMAGE)";           pol="$(do_env WAHA_PULL_POLICY)" ;;
      esac
      [ -n "$img" ] || continue
      case "$pol" in
        never)
          printf 'pull  %-12s %-50s policy=%-7s → SKIPPED\n' "$svc" "$img" "$pol" >> "$DOCKER_LOG" ;;
        missing)
          if grep -qxF "$img" "$FAKE_STORE" 2>/dev/null; then
            printf 'pull  %-12s %-50s policy=%-7s → SKIPPED (já no disco)\n' "$svc" "$img" "$pol" >> "$DOCKER_LOG"
          else
            printf 'pull  %-12s %-50s policy=%-7s → BAIXADA\n' "$svc" "$img" "$pol" >> "$DOCKER_LOG"
            printf '%s\n' "$img" >> "$FAKE_STORE"
          fi ;;
        *)
          printf 'pull  %-12s %-50s policy=%-7s → BAIXADA\n' "$svc" "$img" "$pol" >> "$DOCKER_LOG"
          printf '%s\n' "$img" >> "$FAKE_STORE" ;;
      esac
    done
  fi
  # O `up` registra a imagem com que o WAHA seria RECRIADO, pela mesma
  # precedência (ambiente antes do `.env`). É a linha que a #5975 mediu na VPS:
  # `Container deskcomm-waha-1 Recreated` na imagem antiga.
  if [ "$sub" = up ]; then
    servicos=""
    for a in "${alvos[@]}"; do case "$a" in -*) ;; *) servicos="$servicos $a" ;; esac; done
    case " $servicos " in
      "  "|*" waha "*) printf 'up    waha         %s\n' "$(do_env WAHA_IMAGE)" >> "$DOCKER_LOG" ;;
    esac
  fi
fi
exit 0
STUB
# `uname -m` fixo: o padrão do WAHA depende da arquitetura, e o caso da #5975
# é o x86_64 (no ARM o vazio já era coberto por `waha_amd64_conhecido_em_arm`).
cat > "$TMP/bin/uname" <<'STUB'
#!/usr/bin/env bash
case "${1:-}" in -m) printf 'x86_64\n' ;; *) printf 'Linux\n' ;; esac
STUB
# `crontab` guarda a tabela num arquivo: o kit instala a linha do agente, e o
# crontab de quem roda a suíte não é lugar para isso.
cat > "$TMP/bin/crontab" <<'STUB'
#!/usr/bin/env bash
[ "${1:-}" = "-l" ] && { [ -f "$FAKE_CRONTAB" ] && cat "$FAKE_CRONTAB"; exit 0; }
[ "${1:-}" = "-" ] && { cat > "$FAKE_CRONTAB"; exit 0; }
exit 0
STUB
# Nenhuma saída daqui toca a rede.
cat > "$TMP/bin/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *ghcr.io/token*) printf '%s' '{"token":"teste"}' ;;
  *ghcr.io/v2/*)   printf 200 ;;
  */api/v1/health*) printf '{"data":{}}' ;;
  *)               printf '{"data":{}}\n200' ;;
esac
STUB
chmod +x "$TMP/bin/docker" "$TMP/bin/crontab" "$TMP/bin/curl" "$TMP/bin/uname"
export PATH="$TMP/bin:$PATH"
unset DOCKER_LOG FAKE_STORE FAKE_CRONTAB WAHA_IMAGE WAHA_PULL_POLICY WAHA_IMAGE_PADRAO_DO_KIT 2>/dev/null || true

# ── Fixture ──────────────────────────────────────────────────────────────────
# montar_fixture <raiz> <kit> <versão instalada> <versão alvo> <pull_policy>
# Uma instalação de mentira: projeto com `.env`, compose, e um git descartável
# com a versão instalada (HEAD) e a alvo (tag à frente). O `.env` fica FORA do
# git (`.gitignore`) para o `checkout` do passo 3 não desfazer o que o passo 5
# acabou de gravar — o defeito medido é justamente entre esses dois.
#   [kit de origem] — o kit commitado na versão INSTALADA (o alvo recebe <kit>).
#   É o que reproduz a #5975: o update.sh roda o `enter_project` do kit de
#   ORIGEM antes do checkout. Sem ele, origem e alvo têm o mesmo kit.
#   [linha extra do .env] — ex.: `WAHA_IMAGE=…` de um operador.
montar_fixture() {
  local raiz="$1" kit="$2" atual="$3" alvo="$4" policy="$5"
  local kit_origem="${6:-$2}" linha_env="${7:-}"
  local proj="$raiz/inst" ns
  ns="$(sed -n 's/^IMG_NS="\(.*\)"$/\1/p' "$kit/_common.sh" | head -1)"
  [ -n "$ns" ] || { echo "FATAL: não li IMG_NS de $kit/_common.sh" >&2; exit 1; }
  mkdir -p "$proj/supabase"
  cp -RL "$kit_origem" "$proj/hostgator-setup-kit"
  printf 'services:\n  app:\n    image: ${APP_IMAGE:-x}\n' > "$proj/docker-compose.prod.yml"
  # Baseline de mentira: existe para o passo 4 do update.sh RODAR (o `docker
  # run ... psql -f /b.sql` do dublê aparece no log) — sem ele "não tocou no
  # baseline" seria verdade por vacuidade.
  printf 'select 1;\n' > "$proj/supabase/baseline.sql"
  cat > "$proj/.env" <<ENV
APP_IMAGE=$ns/deskcommcrm:$atual
APP_PULL_POLICY=$policy
WORKER_IMAGE=$ns/deskcomm-worker:$atual
WORKER_PULL_POLICY=$policy
SCHEDULER_IMAGE=$ns/deskcomm-scheduler:$atual
SCHEDULER_PULL_POLICY=$policy
VOICE_AGENT_IMAGE=$ns/deskcomm-voice-agent:$atual
VOICE_AGENT_PULL_POLICY=$policy
SUPABASE_DB_URL=postgresql://x/y
NEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br
INTERNAL_SECRET=segredo
NUVEMSHOP_OAUTH_ENCRYPTION_KEY=chave
VAPID_PUBLIC_KEY=pub
VAPID_PRIVATE_KEY=priv
ENV
  [ -z "$linha_env" ] || printf '%s\n' "$linha_env" >> "$proj/.env"
  chmod 600 "$proj/.env"
  printf '.env\n' > "$proj/.gitignore"
  (
    cd "$proj" || exit 1
    git init --quiet
    git add -A
    git commit --quiet -m "$atual"
    git tag "v$atual"
    printf 'topo\n' > topo.txt
    rm -rf hostgator-setup-kit
    cp -RL "$kit" hostgator-setup-kit
    git add -A
    git commit --quiet -m "topo"
    git tag "v$alvo"
    git checkout --quiet "v$atual"
  ) >/dev/null 2>&1
}

# rodar_kit <proj> <saida> <log do docker> <comando do kit> [args...]
# O `< /dev/null` não é decoração: sem terminal no stdin o `die` do kit fala em
# vez de abrir o `read -p` de quem digita "sim" — é assim que o CI roda.
rodar_kit() {
  local proj="$1" saida="$2" log="$3" script="$4"; shift 4
  RC=0
  ( cd "$proj" && DOCKER_LOG="$log" FAKE_STORE="$proj/../imagens.txt" FAKE_CRONTAB="$proj/../crontab.txt" \
      bash "$script" "$@" ) >"$saida" 2>&1 </dev/null || RC=$?
}

mostrar_decisoes() {  # a ordem de chamadas que o sandbox viu
  printf '      decisões de pull registradas:\n'
  grep -E '→ (BAIXADA|SKIPPED)' "$1" 2>/dev/null | sed 's/^/        /' || printf '        (nenhuma)\n'
}

# ── A1 ───────────────────────────────────────────────────────────────────────
# `never` no .env + atualização de verdade: o pull do APP tem de acontecer.
caso_a1() {  # caso_a1 <kit> <raiz> → as provas são contadas nos contadores globais
  local kit="$1" raiz="$2"
  local proj="$raiz/inst" log="$raiz/docker.log"
  local inicio="$PROVAS" inicio_falhas="$FALHAS"
  montar_fixture "$raiz" "$kit" 1.113.0 1.122.0 never
  rodar_kit "$proj" "$raiz/update.log" "$log" hostgator-setup-kit/update.sh --to v1.122.0 --force
  mostrar_decisoes "$log"
  printf '      rc do update.sh: %s\n' "$RC"

  igual "A1 · update.sh terminou com rc=0" 0 "$RC"
  contem "A1 · o pull do APP foi feito na versão alvo (1.122.0)" "app" "$log"
  # A política do pull é a do download antecipado (#5580), e não a do `.env`:
  # o que se mede é que ela NÃO é o `never` herdado.
  afirmar "A1 · o app foi BAIXADO na versão alvo (policy diferente de never)" \
    grep -qE 'pull  app +[^ ]*deskcommcrm:1\.122\.0 +policy=(missing|always) +→ BAIXADA' "$log"
  negar "A1 · o app NÃO foi pulado (Skipped)" \
    grep -qE 'pull  app .*→ SKIPPED' "$log"
  afirmar "A1 · o .env ficou coerente com o que foi puxado (APP_IMAGE=1.122.0)" \
    grep -qxE "APP_IMAGE=[^=]*deskcommcrm:1\.122\.0" "$proj/.env"
  afirmar "A1 · o .env ficou coerente com o pull (APP_PULL_POLICY=missing)" \
    grep -qx "APP_PULL_POLICY=missing" "$proj/.env"
  afirmar "A1 · worker e scheduler também vieram (o sandbox mede o todo)" \
    grep -qE 'pull  worker .*:1\.122\.0 +policy=(missing|always) +→ BAIXADA' "$log"
  afirmar "A1 · e o scheduler" \
    grep -qE 'pull  scheduler .*:1\.122\.0 +policy=(missing|always) +→ BAIXADA' "$log"
  # O .env que ficou no disco, para quem lê o log não precisar abrir o sandbox:
  # é ele que o Compose usaria na PRÓXIMA execução.
  printf '      .env depois da atualização:\n'
  grep -E '^(APP|WORKER|SCHEDULER|VOICE_AGENT)_(IMAGE|PULL_POLICY)=' "$proj/.env" | sed 's/^/        /'

  [ "$PROVAS" -gt "$inicio" ] && [ "$FALHAS" -eq "$inicio_falhas" ]
}

# ── A2 ───────────────────────────────────────────────────────────────────────
# `never` sem atualização pedida: nada é puxado e o never continua no .env.
caso_a2() {
  local kit="$1" raiz="$2"
  local proj="$raiz/inst" log="$raiz/docker.log"
  local inicio="$PROVAS" inicio_falhas="$FALHAS"
  montar_fixture "$raiz" "$kit" 1.122.0 1.122.0 never
  local policy_antes
  policy_antes="$(grep -c '^APP_PULL_POLICY=never$' "$proj/.env" || true)"
  igual "A2 · o operador começa com APP_PULL_POLICY=never" 1 "$policy_antes"

  # --to da versão instalada, SEM --force: é o "nada a atualizar" de verdade.
  rodar_kit "$proj" "$raiz/update.log" "$log" hostgator-setup-kit/update.sh --to v1.122.0
  mostrar_decisoes "$log"
  printf '      rc do update.sh: %s\n' "$RC"

  igual "A2 · update.sh terminou com rc=0" 0 "$RC"
  contem "A2 · a saída é a de 'nada a atualizar'" "já está na versão mais recente" "$raiz/update.log"
  negar "A2 · nenhum pull foi pedido" grep -qE '→ (BAIXADA|SKIPPED)' "$log"
  afirmar "A2 · o never do operador continua no .env" \
    grep -qx "APP_PULL_POLICY=never" "$proj/.env"
  afirmar "A2 · e a imagem do operador não foi trocada" \
    grep -qxE "APP_IMAGE=[^=]*deskcommcrm:1\.122\.0" "$proj/.env"

  [ "$PROVAS" -gt "$inicio" ] && [ "$FALHAS" -eq "$inicio_falhas" ]
}

# ── A5–A7 · o WAHA da versão ALVO (#5975) ────────────────────────────────────
# O `update.sh` roda o `enter_project` do kit de ORIGEM antes do checkout; com
# `WAHA_IMAGE` ausente do `.env`, ele exporta o padrão DAQUELE kit, e o Compose
# prefere o ambiente ao `.env`. Medido na VPS (v1.124.0 → v1.143.0, x86_64):
# `devlikeapro/waha:latest-2026.7.2 Skipped Image is already present locally`
# e o WAHA recriado na imagem velha.
#
# kit_de_origem <destino> <kit> <imagem padrão da origem> [sem-marca]
# Uma cópia do kit sob prova cujo padrão do WAHA é outro. `sem-marca` tira a
# marca que o `enter_project` deste conserto deixa — é o kit de uma versão
# anterior a ele, como a v1.124.0 da issue.
kit_de_origem() {
  local destino="$1" kit="$2" imagem="$3" marca="${4:-}" tag
  tag="${imagem##*:}"
  cp -RL "$kit" "$destino"
  sed -i "s#printf '%s' 'devlikeapro/waha:latest-[^']*'#printf '%s' '$imagem'#; s#printf '%s' 'devlikeapro/waha:noweb-arm-[^']*'#printf '%s' 'devlikeapro/waha:noweb-arm-${tag#latest-}'#" "$destino/_common.sh"
  if [ "$marca" = sem-marca ]; then
    # Só a ATRIBUIÇÃO e a exportação da marca saem; o `export WAHA_IMAGE` fica,
    # como no `enter_project` da v1.124.0.
    sed -i -e '/^ *WAHA_IMAGE_PADRAO_DO_KIT=/d' -e 's/^\( *export WAHA_IMAGE\) WAHA_IMAGE_PADRAO_DO_KIT$/\1/' "$destino/_common.sh"
    if grep -qE '^ *(export .*)?WAHA_IMAGE_PADRAO_DO_KIT(=|$)' "$destino/_common.sh"; then
      echo "FATAL: a marca continua sendo gravada na cópia de origem" >&2; exit 1
    fi
    grep -qE '^ *export WAHA_IMAGE$' "$destino/_common.sh" \
      || { echo "FATAL: a cópia de origem deixou de exportar WAHA_IMAGE" >&2; exit 1; }
  fi
  grep -qF "printf '%s' '$imagem'" "$destino/_common.sh" \
    || { echo "FATAL: o padrão do WAHA não mudou na cópia de origem" >&2; exit 1; }
}

waha_padrao_do_kit() {  # waha_padrao_do_kit <kit> → o padrão x86_64 do kit
  sed -n "s#.*printf '%s' '\(devlikeapro/waha:latest-[^']*\)'.*#\1#p" "$1/_common.sh" | head -1
}

ultimo_up_do_waha() { grep -E '^up    waha ' "$1" 2>/dev/null | tail -1 | awk '{print $3}'; }

# caso_waha <rótulo> <kit> <raiz> <padrão da origem> <marca|sem-marca> <linha .env> <export> <esperada>
caso_waha() {
  local rot="$1" kit="$2" raiz="$3" origem="$4" marca="$5" linha="$6" exportada="$7" esperada="$8"
  local proj="$raiz/inst" log="$raiz/docker.log"
  local inicio="$PROVAS" inicio_falhas="$FALHAS"
  mkdir -p "$raiz"
  kit_de_origem "$raiz/kit-origem" "$kit" "$origem" "$marca"
  montar_fixture "$raiz" "$kit" 1.124.0 1.143.0 missing "$raiz/kit-origem" "$linha"
  local env_antes; env_antes="$(grep -c '^WAHA_IMAGE=' "$proj/.env" || true)"
  if [ -n "$exportada" ]; then
    WAHA_IMAGE="$exportada" rodar_kit "$proj" "$raiz/update.log" "$log" hostgator-setup-kit/update.sh --to v1.143.0 --force
  else
    rodar_kit "$proj" "$raiz/update.log" "$log" hostgator-setup-kit/update.sh --to v1.143.0 --force
  fi
  printf '      decisões do WAHA registradas:\n'
  grep -E '^(pull  waha|up    waha) ' "$log" 2>/dev/null | sed 's/^/        /' || printf '        (nenhuma)\n'
  printf '      rc do update.sh: %s\n' "$RC"

  igual "$rot · update.sh terminou com rc=0" 0 "$RC"
  afirmar "$rot · o download antecipado pediu o WAHA $esperada" \
    grep -qE "^pull  waha +${esperada//./\\.} " "$log"
  igual "$rot · o WAHA foi recriado em $esperada" "$esperada" "$(ultimo_up_do_waha "$log")"
  if [ "$origem" != "$esperada" ]; then
    negar "$rot · nada pediu o padrão da ORIGEM ($origem)" grep -qE " ${origem//./\\.}( |\$)" "$log"
  fi
  igual "$rot · a linha WAHA_IMAGE do .env não mudou de quantidade" "$env_antes" \
    "$(grep -c '^WAHA_IMAGE=' "$proj/.env" || true)"
  if [ -n "$linha" ]; then
    afirmar "$rot · a escolha do operador continua no .env" grep -qxF "$linha" "$proj/.env"
  fi

  [ "$PROVAS" -gt "$inicio" ] && [ "$FALHAS" -eq "$inicio_falhas" ]
}

WAHA_NOVO="$(waha_padrao_do_kit "$KIT")"
[ -n "$WAHA_NOVO" ] || { echo "FATAL: não li o padrão do WAHA em $KIT/_common.sh" >&2; exit 1; }
WAHA_PIN_VELHO=devlikeapro/waha:latest-2026.7.2
# Uma tag que NÃO está em `waha_pin_antigo_do_kit`: é o próximo bump, em que a
# origem já tem este conserto e quem decide é a marca, não a lista.
WAHA_PROXIMO_BUMP=devlikeapro/waha:latest-2026.9.9
WAHA_DO_OPERADOR=devlikeapro/waha-plus:latest

caso_a5()  { caso_waha A5  "$1" "$2" "$WAHA_PIN_VELHO"    sem-marca "" "" "$WAHA_NOVO"; }
caso_a5b() { caso_waha A5b "$1" "$2" "$WAHA_PROXIMO_BUMP" marca     "" "" "$WAHA_NOVO"; }
caso_a6()  { caso_waha A6  "$1" "$2" "$WAHA_PIN_VELHO"    sem-marca "WAHA_IMAGE=$WAHA_DO_OPERADOR" "" "$WAHA_DO_OPERADOR"; }
caso_a7()  { caso_waha A7  "$1" "$2" "$WAHA_PIN_VELHO"    sem-marca "" "meu-registro/waha:proprio" "meu-registro/waha:proprio"; }

sabotar_waha() {  # sabotar_waha <kit novo> <original>: tira só as chamadas da reavaliação
  local novo="$1" original="$2"
  cp -RL "$original" "$novo"
  sed -i '/^ *reavaliar_waha_padrao_no_ambiente /d' "$novo/_common.sh"
  [ "$(diff -rq "$original" "$novo" | wc -l)" = 1 ] \
    || { echo "FATAL: a sabotagem do WAHA mexeu em mais de um arquivo" >&2; exit 1; }
  if grep -qE '^ *reavaliar_waha_padrao_no_ambiente ' "$novo/_common.sh"; then
    echo "FATAL: a sabotagem do WAHA não pegou" >&2; exit 1
  fi
}

# ── A4 · sabotagem ──────────────────────────────────────────────────────────
# A sabotagem é UMA linha, e a prova de que ela é a única diferença está no
# `diff -rq` logo depois. Sabotar a cópia (nunca a árvore de quem roda) é o que
# permite provar o vermelho sem risco de ficar com o defeito no checkout.
sabotar() {  # sabotar <kit novo> <original>
  local novo="$1" original="$2"
  cp -RL "$original" "$novo"
  sed -i 's/^\(    export APP_IMAGE="\${IMG_APP}:\${versao}"\) APP_PULL_POLICY=always$/\1/' "$novo/_common.sh"
  [ "$(diff -rq "$original" "$novo" | wc -l)" = 1 ] \
    || { echo "FATAL: a sabotagem mexeu em mais de um arquivo: $(diff -rq "$original" "$novo")" >&2; exit 1; }
  # A chamada TEM de ter saído — `sed` que não casa não muda nada, e o
  # "vermelho" seguinte seria o do kit consertado.
  if grep -qE '^    export APP_IMAGE=.* APP_PULL_POLICY=always$' "$novo/_common.sh"; then
    echo "FATAL: a sabotagem não pegou (o always do app continua em _common.sh)" >&2
    exit 1
  fi
  echo "  (_common.sh difere da original em exatamente 1 arquivo)"
}

# ── Execução ────────────────────────────────────────────────────────────────
echo "kit sob prova: $KIT"
echo

echo "── A1 · APP_PULL_POLICY=never no .env + atualização de verdade"
if caso_a1 "$KIT" "$TMP/a1"; then echo "   A1: OK"; else echo "   A1: FALHOU"; fi
echo
echo "── A2 · o mesmo never, sem atualização pedida"
if caso_a2 "$KIT" "$TMP/a2"; then echo "   A2: OK"; else echo "   A2: FALHOU"; fi
echo

echo "── A5 · #5975: .env sem WAHA_IMAGE, origem com o pin velho ($WAHA_PIN_VELHO)"
if caso_a5 "$KIT" "$TMP/a5"; then echo "   A5: OK"; else echo "   A5: FALHOU"; fi
echo
echo "── A5b · o próximo bump: origem já com este conserto e padrão fora da lista"
if caso_a5b "$KIT" "$TMP/a5b"; then echo "   A5b: OK"; else echo "   A5b: FALHOU"; fi
echo
echo "── A6 · a escolha do operador no .env continua valendo"
if caso_a6 "$KIT" "$TMP/a6"; then echo "   A6: OK"; else echo "   A6: FALHOU"; fi
echo
echo "── A7 · uma WAHA_IMAGE exportada pelo operador (fora da lista) continua valendo"
if caso_a7 "$KIT" "$TMP/a7"; then echo "   A7: OK"; else echo "   A7: FALHOU"; fi
echo

if [ "$SABOTAGEM" != "0" ]; then
  echo "── A8 · sabotagem do WAHA: sem a reavaliação, A5 e A5b caem; A6 e A7 não"
  sabotar_waha "$TMP/kit-sem-reavaliacao" "$KIT"
  for c in a5 a5b; do
    if ( "caso_$c" "$TMP/kit-sem-reavaliacao" "$TMP/s2$c" ); then
      nao "A8 · ${c^^} caiu sem a reavaliação" "${c^^} passou — a cerca não mede o conserto"
    else
      ok "A8 · ${c^^} caiu sem a reavaliação (o teste mede o conserto)"
    fi
  done
  for c in a6 a7; do
    if ( "caso_$c" "$TMP/kit-sem-reavaliacao" "$TMP/s2$c" ); then
      ok "A8 · ${c^^} continua passando sem a reavaliação"
    else
      nao "A8 · ${c^^} continua passando sem a reavaliação" "${c^^} caiu — a sabotagem derrubou mais que o conserto"
    fi
  done
  echo
  echo "── A4 · sabotagem numa cópia do kit"
  sabotar "$TMP/kit-sem-always" "$KIT"
  # Cada rodada de sabotagem vai num SUBSHELL: as provas dela aparecem na tela
  # (é o vermelho que se quer ver), mas o veredito da sabotagem é o dela — o
  # contador do arquivo conta só as provas do kit consertado.
  echo "   sem o always do app no download antecipado → A1 tem de cair, e só A1"
  if ( caso_a1 "$TMP/kit-sem-always" "$TMP/s1a1" ); then
    nao "A4 · A1 caiu sem o always" "A1 passou — a cerca de A1 não mede o conserto"
  else
    ok "A4 · A1 caiu sem o always (o teste mede o conserto)"
  fi
  if ( caso_a2 "$TMP/kit-sem-always" "$TMP/s1a2" ); then
    ok "A4 · A2 continua passando sem o always (a sabotagem não virou 'sempre puxa')"
  else
    nao "A4 · A2 continua passando sem o always" "A2 caiu também — a sabotagem derrubou mais que A1"
  fi
  echo
  echo "   restore: a cópia sabotada nunca foi a árvore de trabalho. Ela difere em:"
  printf '     '
  { diff -rq "$KIT" "$TMP/kit-sem-always" 2>/dev/null || true; } | awk '{print $2}' | tr '\n' ' '
  printf '\n'
  echo "   sha256 da árvore de trabalho (a que vai no PR):"
  ( cd "$KIT" && sha256sum update.sh _common.sh | sed 's/^/     /' )
  echo
fi

printf 'provas executadas: %s\n' "$PROVAS"
printf 'provas falhas:     %s\n' "$FALHAS"
if [ "$PROVAS" -eq 0 ]; then
  echo "FALHOU — zero provas executadas: nada aqui mediu nada."
  exit 1
fi
if [ "$FALHAS" -eq 0 ]; then
  echo "OK — todas as provas passaram."
  exit 0
fi
echo "FALHOU — $FALHAS prova(s) de $PROVAS."
exit 1