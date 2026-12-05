#!/usr/bin/env bash
# ── O `up -d` que falha com a imagem do app JÁ no disco não vira construção ──
#
# O DEFEITO (medido numa VPS x86_64, 1.122.0 → 1.136.0, 05/12/2026): as imagens
# publicadas desceram, o Caddy não conseguiu a porta 443 (um `tailscale serve`
# a segurava), o `up -d` saiu com erro e o update.sh anunciou "as imagens não
# servem para esta VPS — arquitetura" e passou a construir as três imagens ali.
# O app quebrou no `pnpm build` e o CRM seguiu fora do ar: construção não
# libera porta.
#
# O QUE ESTE ARQUIVO PROVA: com a imagem do app no disco e a porta ocupada, o
# update.sh NÃO chama o overlay de build, sai com erro e diz qual porta e qual
# processo a ocupa; e, como contrapeso, sem a imagem no disco (arquitetura sem
# manifest) a recuperação por build local continua acontecendo.
#
# NÃO PROVA nada numa VPS de verdade: docker, ss, curl, crontab, psql e uname
# são dublês, e nenhum contêiner sobe.
#
#   bash tests/shell/update-porta-ocupada-nao-constroi.test.sh
set -uo pipefail
# Isolamento do git: um GIT_DIR herdado (suíte rodada de dentro de um hook ou
# de um `rebase --exec`) manda por cima de todo `cd`/`git init` dos repositórios
# descartáveis abaixo e escreve no repositório de quem roda. Zera o ambiente
# local do git e dá a identidade por ambiente: nenhum teste aqui mede o autor.
unset $(git rev-parse --local-env-vars)
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t.t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t.t

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
# O namespace das imagens publicado, lido da FONTE (_common.sh) em vez de
# repetido aqui: o que este arquivo mede independe de quem publica as imagens.
NS="$(sed -n 's/^IMG_NS="\(.*\)"$/\1/p' "$REPO_ROOT/hostgator-setup-kit/_common.sh" | head -1)"
[ -n "$NS" ] || { echo "não consegui ler IMG_NS de _common.sh"; exit 1; }
export NS

WORK="$(mktemp -d)"
# Guarda de raio de ação: com TMPDIR apontando para diretório inexistente o
# `mktemp` acima falha e WORK fica VAZIA — aí "$WORK/bin/docker" vira
# /bin/docker e os dublês abaixo sobrescrevem os binários da máquina de quem
# roda. Sem sandbox próprio não há prova honesta: para antes de plantar nada.
if [ -z "$WORK" ] || [ ! -d "$WORK" ] || [ "$WORK" = / ]; then
  echo "abortado: mktemp -d não devolveu um sandbox (WORK='$WORK') — TMPDIR inválido?" >&2
  exit 1
fi
trap '[ "${DK_KEEP:-0}" = 1 ] || rm -rf "$WORK"' EXIT

REAL_UNAME="$(command -v uname)"
FAILS=0
check() {  # check <descrição> <comando de verificação...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}
nao_contem() { ! grep -q -- "$1" "$2"; }  # nao_contem <texto> <arquivo>

# ── Dublês ───────────────────────────────────────────────────────────────────
mkdir -p "$WORK/bin"
# O `docker` é o teatro inteiro desta prova. Ele:
#   * registra CADA chamada em $DOCKER_LOG (é por isso que se prova que o
#     overlay de build local foi MESMO invocado, e não que a mensagem apareceu);
#   * FAZ FALHAR o `pull` e o `up -d` das IMAGENS PUBLICADAS quando a
#     arquitetura não tem manifest — é o "no matching manifest" que o #1143
#     existe para consertar, reproduzido pelo código de SAÍDA, nunca por texto
#     em inglês;
#   * faz o `build` e o `up -d` do OVERLAY (`-f docker-compose.build.yml`)
#     terem sucesso, porque é o que o `construir_aqui_e_subir` exige para seguir:
#     as imagens construídas aqui estão no disco e o overlay traz
#     `pull_policy: never`, então o segundo `up` sobe o que foi construído;
#   * responde 'healthy' ao probe do app, para o update.sh fechar com sucesso.
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case " $* " in
  *" imagetools inspect --raw "*) printf '%s' '{"schemaVersion":2,"manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"arm64"}}]}'; exit 0 ;;
  *" imagetools inspect --format "*) printf 'linux/amd64\nlinux/arm64\n'; exit 0 ;;
  *" -f docker-compose.build.yml "*) exit 0 ;;
  # A pergunta que o conserto faz ao DISCO: a imagem do app desta versão está aqui?
  *" image inspect "*) [ "${IMAGEM_NO_DISCO:-1}" = 1 ] && exit 0 || exit 1 ;;
esac
# Sem imagem publicada para a arquitetura desta VPS, o pull falha.
if [ "${IMAGEM_NO_DISCO:-1}" = 0 ]; then
  case " $* " in *" pull"*|*" up -d"*) exit 1 ;; esac
fi
# A porta 443 tomada por um processo de fora do Docker: o `up -d` do parque
# falha com o texto exato que o Docker 28 escreveu na VPS da issue.
if [ "${PORTA_OCUPADA:-0}" = 1 ]; then
  case " $* " in
    *" up -d"*)
      echo 'Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint deskcomm-caddy-1 (5eec37b1): failed to bind host port 0.0.0.0:443/tcp: address already in use' >&2
      exit 1 ;;
  esac
fi
case " $* " in
  *" exec "*) printf 'healthy\n{"data":{"status":"healthy","version":"0.9.0","checks":{"supabase":{"status":"ok","latency_ms":12}}}}\n' ;;
esac
exit 0
STUB
# `ss -ltnp` é como o kit descobre QUEM segura a porta.
cat > "$WORK/bin/ss" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' 'State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process'
printf '%s\n' 'LISTEN 0      4096   100.117.96.51%tailscale0:443 0.0.0.0:* users:(("tailscaled",pid=272549,fd=22))'
STUB
chmod +x "$WORK/bin/ss"
# `crontab` guarda a tabela num arquivo: o update.sh instala a linha do agente
# no fim, e escrever no crontab real de quem roda a suíte não é aceitável.
cat > "$WORK/bin/crontab" <<'STUB'
#!/usr/bin/env bash
[ "${1:-}" = "-l" ] && { [ -f "$FAKE_CRONTAB" ] && cat "$FAKE_CRONTAB"; exit 0; }
[ "${1:-}" = "-" ] && { cat > "$FAKE_CRONTAB"; exit 0; }
exit 0
STUB
# flock não existe no macOS e o kit depende dele; a exclusão mútua não está sob
# prova aqui, então este dublê só deixa passar.
cat > "$WORK/bin/flock" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
# curl: o update.sh pede a release mais recente ao GitHub. A resposta tem de ser
# a MESMA JSON que a API devolve, com a tag que o fixture tem — senão o
# `ultima_release_estavel` não encontra nada e o script morre por outro motivo.
cat > "$WORK/bin/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *ghcr.io/token*) printf '%s' '{"token":"teste"}' ;;
  *ghcr.io/v2/*) printf 200 ;;
  *) printf '{"tag_name":"v0.9.0"}' ;;
esac
STUB
# `uname -m` é a ARQUITETURA que o teste escolhe, e é o único uso dublado: o
# resto de `uname` vai para o binário real. A guarda do #1042 e o veredito
# novo (#1266) leem exatamente isto.
cat > "$WORK/bin/uname" <<STUB
#!/usr/bin/env bash
[ "\$*" = "-m" ] && { printf '%s\n' "\${FAKE_ARCH:-x86_64}"; exit 0; }
exec "$REAL_UNAME" "\$@"
STUB
# `docker compose` é o que o kit chama; e o `psql` nunca chega a rodar porque
# o baseline do fixture é um SELECT — mas o dublê existe para que, se um dia
# chegar, ele não vá ao banco de quem roda a suíte.
cat > "$WORK/bin/psql" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
chmod +x "$WORK/bin/docker" "$WORK/bin/crontab" "$WORK/bin/flock" "$WORK/bin/curl" "$WORK/bin/uname" "$WORK/bin/psql"
export DOCKER_LOG="$WORK/docker.log" FAKE_CRONTAB="$WORK/crontab.txt"
export PATH="$WORK/bin:$PATH"

# ── Fixture ──────────────────────────────────────────────────────────────────
# Uma instalação REAL do kit: o kit dentro do projeto, compose, `.env`, baseline
# e um repo git descartável com uma tag publicada. `com_env` = 1 é a instalação
# que JÁ EXISTE (o caso da issue); `com_env` = 0 é a instalação NOVA, em que o
# clone ainda não tem `.env` nenhum — que é como o install.sh chega ao
# `source _common.sh` na prática.
montar_instalacao() {  # montar_instalacao <raiz> <0|1 sem .env> [WAHA_IMAGE]
  local raiz="$1" sem_env="${2:-0}" waha="${3:-devlikeapro/waha:latest-2026.7.2}" proj="$1/deskcommcrm"
  mkdir -p "$proj"
  cp -RL "$REPO_ROOT/hostgator-setup-kit" "$proj/"
  mkdir -p "$proj/supabase"
  printf 'select 1;\n' > "$proj/supabase/baseline.sql"
  printf 'services:\n  app:\n    image: \${APP_IMAGE:-x}\n' > "$proj/docker-compose.prod.yml"
  if [ "$sem_env" = 0 ]; then
    cat > "$proj/.env" <<ENV
APP_IMAGE=${NS}/deskcommcrm:0.9.0
APP_PULL_POLICY=missing
WAHA_IMAGE=${waha}
SUPABASE_DB_URL=postgresql://x/y
NEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br
INTERNAL_SECRET=segredo
NUVEMSHOP_OAUTH_ENCRYPTION_KEY=chave
ENV
    chmod 600 "$proj/.env"
    # O marcador que o install.sh grava com a stack no ar (#1778). Esta fixture
    # representa uma instalação que JÁ PASSOU pelo instalador, então ela tem o
    # marcador — e, mesmo sem ele, teria o contêiner do projeto, que é o outro
    # sinal de instalação real. Sem esta linha o `docker ps -a -q` do dublê (que
    # devolve vazio) faria esta prova medir uma instalação NOVA, que não é o caso
    # que ela existe para provar.
    printf 'instalado_em=2026-09-27T00:00:00Z\nversao=0.9.0\n' > "$proj/.deskcomm-instalado"
    chmod 600 "$proj/.deskcomm-instalado"
  fi
  # O overlay do #1143 precisa EXISTIR no projeto: o `construir_aqui_e_subir`
  # passa `-f $COMPOSE_BUILD` para o compose, e um `-f` de arquivo inexistente
  # morre antes de qualquer construção.
  cp "$REPO_ROOT/docker-compose.build.yml" "$proj/"
  (
    cd "$proj" || exit 1
    git init --quiet
    git add -A
    git commit --quiet -m "v0.9.0"
    git tag v0.9.0
    echo topo > topo.txt
    git add -A
    git commit --quiet -m "topo da main"
  ) >/dev/null 2>&1
}

# rodar_update <raiz> <arch> <0|1 sem imagem publicada> <saída> → RC global
#
# A invocação é RELATIVA (`bash deskcommcrm/hostgator-setup-kit/update.sh`) de
# propósito: com o caminho absoluto o `cd` do `enter_project` não mudaria nada
# e a prova mediria menos. `--to v0.9.0 --force` fixa o alvo, para o teste não
# depender de nenhum tag novo. `< /dev/null` evita travar num `read -p`.
rodar_update() {
  local raiz="$1" arch="$2" sem_imagem="$3" saida="$4"
  : > "$DOCKER_LOG"
  RC=0
  ( cd "$raiz" && \
    env FAKE_ARCH="$arch" ARM_SEM_IMAGEM="$sem_imagem" \
        bash deskcommcrm/hostgator-setup-kit/update.sh --to v0.9.0 --force \
  ) > "$saida" 2>&1 < /dev/null || RC=$?
}

rodar_update() {  # rodar_update <raiz> <arch> <imagem no disco 0|1> <porta ocupada 0|1> <saída>
  local raiz="$1" arch="$2" disco="$3" porta="$4" saida="$5"
  : > "$DOCKER_LOG"
  RC=0
  ( cd "$raiz" && \
    env FAKE_ARCH="$arch" IMAGEM_NO_DISCO="$disco" PORTA_OCUPADA="$porta" \
        bash deskcommcrm/hostgator-setup-kit/update.sh --to v0.9.0 --force \
  ) > "$saida" 2>&1 < /dev/null || RC=$?
}

echo '── 1. Porta 443 ocupada, imagens no disco: NÃO constrói, e diz quem ocupa'
R1="$WORK/caso1"; mkdir -p "$R1"; montar_instalacao "$R1" 0
OUT1="$WORK/saida1.txt"
rodar_update "$R1" x86_64 1 1 "$OUT1"; RC1="$RC"
check "o update.sh sai com erro (rc=$RC1)" test "$RC1" -ne 0
check "NÃO chama a construção local (-f docker-compose.build.yml build)" \
  nao_contem '-f docker-compose.build.yml build' "$DOCKER_LOG"
check "NÃO anuncia problema de arquitetura" \
  nao_contem 'não servem para esta VPS' "$OUT1"
check "diz que as imagens chegaram e um serviço não subiu" \
  grep -q 'as imagens desta versão chegaram, mas um serviço não subiu' "$OUT1"
check "nomeia a porta ocupada (443)" grep -q 'A porta 443 já está ocupada' "$OUT1"
check "mostra o processo que segura a porta (tailscaled)" grep -q 'tailscaled' "$OUT1"
check "a saída do Docker continua na tela" grep -q 'address already in use' "$OUT1"

echo
echo '── 2. Contrapeso: sem a imagem no disco (arquitetura sem manifest) a recuperação continua'
R2="$WORK/caso2"; mkdir -p "$R2"; montar_instalacao "$R2" 0
OUT2="$WORK/saida2.txt"
rodar_update "$R2" riscv64 0 0 "$OUT2"; RC2="$RC"
check "a construção local é executada" \
  grep -q -- '-f docker-compose.build.yml build' "$DOCKER_LOG"
check "o update.sh termina com 0 (rc=$RC2)" test "$RC2" -eq 0
check "e não diz que a falha não é de imagem" \
  nao_contem 'um serviço não subiu' "$OUT2"

echo
echo '── 3. Caminho comum: imagens no disco e nada ocupado sobe sem construir'
R3="$WORK/caso3"; mkdir -p "$R3"; montar_instalacao "$R3" 0
OUT3="$WORK/saida3.txt"
rodar_update "$R3" x86_64 1 0 "$OUT3"; RC3="$RC"
check "sai com 0 (rc=$RC3)" test "$RC3" -eq 0
check "sem construção local" nao_contem '-f docker-compose.build.yml build' "$DOCKER_LOG"

if [ "$FAILS" -eq 0 ]; then
  echo "OK — porta ocupada não vira construção, e a recuperação de arquitetura segue de pé."
else
  echo "FALHOU — $FAILS prova(s)."
fi
exit $((FAILS > 0))
