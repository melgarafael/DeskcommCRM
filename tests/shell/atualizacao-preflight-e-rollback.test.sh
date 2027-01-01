#!/usr/bin/env bash
# Prova dos critérios da issue #1955: o `update.sh` não pode deixar a
# instalação offline quando o registro de imagens não responde.
#
#   bash tests/shell/atualizacao-preflight-e-rollback.test.sh
#
# ## O defeito (instalação real HostGator, reproduzido 2x)
#
# Ao atualizar pela tela, o resolver do Docker saturou (`[resolver] more than
# 1024 concurrent queries`, `dial udp 8.8.4.4:53: i/o timeout`), o `pull` e o
# `up -d` morreram, o script caiu no fallback de CONSTRUÇÃO LOCAL (OOM no
# `next-build`) e o app saiu sem voltar: serviços em `Created`/`Exited`, 502
# para todo mundo, até um restart manual do Docker.
#
# ## Os três casos sob prova
#
#   1. PREFLIGHT FALHO NÃO PARA NADA — sem resposta do registro/DNS lá na
#      frente, o update recusa (RC 3) antes do backup, do checkout e de
#      qualquer `docker stop`: a versão atual segue no ar intocada;
#   2. SEM REGISTRO NO MEIO DO UPDATE — o build local NÃO é disparado por
#      padrão, o run termina com diagnóstico persistido, e NENHUM serviço
#      encerra em `Created`/`Exited`. Desde a #5580 o download vem ANTES da
#      pausa, então a recusa acontece com o CRM no ar: nada é parado;
#   3. CONTROLE — com `DESKCOMM_BUILD_LOCAL=1` (quem quer de propósito) o
#      build acontece e a atualização fecha no ar. Sem este controle, um
#      código que nunca construísse passaria no caso 2 por acidente.
#   9. ORDEM (#5580) — com o registro de pé, as imagens descem ANTES de o CRM
#      parar: no log do Docker, o primeiro `pull` vem antes do primeiro
#      `stop`, e o `up -d` não constrói nada.
#
# Nada aqui toca a máquina de quem roda: `docker`, `crontab`, `flock`, `curl`
# e `uname` são dublês, nenhum contêiner sobe, nenhum crontab real é escrito, e
# o repositório git é descartável (mktemp).
set -uo pipefail
# Isolamento do git: um GIT_DIR herdado (suíte rodada de dentro de um hook ou
# de um `rebase --exec`) manda por cima de todo `cd`/`git init` dos
# repositórios descartáveis abaixo. Zera o ambiente local do git e dá a
# identidade por ambiente: nenhum teste aqui mede o autor.
unset $(git rev-parse --local-env-vars)
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t.t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t.t

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# O namespace das imagens, lido da FONTE (_common.sh) em vez de repetido aqui.
NS="$(sed -n 's/^IMG_NS="\(.*\)"$/\1/p' "$RAIZ/hostgator-setup-kit/_common.sh" | head -1)"
[ -n "$NS" ] || { echo "não consegui ler IMG_NS de _common.sh"; exit 1; }
export NS

falhas=0
ok()  { printf '  ✓ %s\n' "$1"; }
nao() { printf '  ✗ %s\n     esperava: %s\n     veio:     %s\n' "$1" "$2" "$3"; falhas=$((falhas + 1)); }
nao_contem() { ! grep -q -- "$1" "$2"; }

WORK="$(mktemp -d)"
# Guarda de raio de ação: com TMPDIR apontando para diretório inexistente o
# `mktemp` falha e WORK fica VAZIA — aí "$WORK/bin/docker" vira /bin/docker e os
# dublês sobrescrevem os binários da máquina de quem roda.
if [ -z "$WORK" ] || [ ! -d "$WORK" ] || [ "$WORK" = / ]; then
  echo "abortado: mktemp -d não devolveu um sandbox (WORK='$WORK')" >&2
  exit 1
fi
trap 'rm -rf "$WORK"' EXIT
REAL_UNAME="$(command -v uname)"

# ── Dublês ──────────────────────────────────────────────────────────────────
mkdir -p "$WORK/bin"
export DOCKER_LOG="$WORK/docker.log"
export FAKE_CRONTAB="$WORK/crontab.txt"
export DUB="$WORK/dub"
mkdir -p "$DUB"

# O `docker` é o teatro inteiro desta prova. Ele mantém um MODELO da
# instalação em `$DUB`:
#   registro        — o registro de imagens está alcançável (soma do apagão)
#   imagens-locais  — tags que existem no disco desta "VPS"
#   estado.txt      — "serviço estado" de cada contêiner (running/created/exited)
#
# E ele é fiel ao que aconteceu na VPS real: o `pull` morre E o registro some
# na mesma passada (é assim que um apagão de DNS se manifesta), o `up -d` com
# imagem que não está no disco deixa o serviço em `created` e sai 1, e o build
# do overlay publica a tag no disco.
cat > "$WORK/bin/docker" <<'DUBLE'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
ESTADO="$DUB/estado.txt"
# Caso 6: o daemon travado pelo resolver saturado — todo comando fica preso.
[ -f "$DUB/trava" ] && exec sleep 20

reg() {  # reg <serviço> <estado>
  local s="$1" e="$2" tmp="$ESTADO.tmp.$$"
  grep -v "^$s " "$ESTADO" 2>/dev/null > "$tmp" || true
  printf '%s %s\n' "$s" "$e" >> "$tmp"
  mv "$tmp" "$ESTADO"
}

# Caso 5: a versão NOVA sobe o app, mas o worker cai (`exited`) ou nem chega
# a existir no `ps` (`some`) — o critério 6 da issue. Vale para todo `up` da
# 0.9.0 (o do build e o do proxy); o da volta, na 0.8.0, sobe inteiro.
queda_da_versao_nova() {
  [ "${APP_IMAGE##*:}" = 0.9.0 ] || return 0
  if [ -f "$DUB/worker-exited" ]; then reg worker exited; fi
  if [ -f "$DUB/worker-some" ]; then
    grep -v '^worker ' "$ESTADO" > "$ESTADO.tmp.$$"; mv "$ESTADO.tmp.$$" "$ESTADO"
  fi
  return 0
}

case "${1:-}" in
  image)
    # Caso 9c: a imagem do WAHA feita na própria VPS está no disco e nunca veio
    # de registro — o `docker image inspect` real diz zero RepoDigests.
    case "$*" in *RepoDigests*waha-local*) printf '0\n' ;; esac
    exit 0 ;;
  info|ps|inspect|images|run|network|start|rm|volume|logs) exit 0 ;;
  buildx)
    # `docker buildx version`: o plugin existe, salvo no caso 7.
    if [ "${2:-}" = version ]; then [ -f "$DUB/sem-buildx" ] && exit 1; exit 0; fi
    # `docker buildx imagetools inspect` é a SONDA do registro: só responde
    # enquanto `$DUB/registro` existir — e, com ele de pé, uma tag JÁ PUBLICADA
    # responde sempre. A voz da versão ALVO (0.9.0) é a única que depende de a
    # publicação ter TERMINADO (`$DUB/voz-pronta`, o interruptor do caso 4).
    #
    # A distinção por TAG é o que a sonda de controle usa para separar "esta
    # imagem não foi publicada" de "o registro está fora": na VPS real a tag
    # INSTALADA (0.8.0) está no registro com certeza — é a que está rodando.
    # Um shim que negasse 0.8.0 junto com 0.9.0 transformaria imagem faltando
    # em apagão de rede e o caso 4 mediria outra coisa.
    [ -f "$DUB/registro" ] || exit 1
    case "$*" in
      *deskcomm-voice-agent*)
        case "$*" in *:0.9.0*) [ -f "$DUB/voz-pronta" ] || exit 1 ;; esac
        ;;
    esac
    exit 0 ;;
esac

if [ "${1:-}" = compose ]; then
  args="$*"
  case "$args" in
    *"docker-compose.build.yml"*)
      # O overlay de build local: o `build` publica a tag no disco e o `up`
      # sobe tudo, como numa VPS de verdade depois da construção.
      case "$args" in *" build"*) printf '0.9.0\n' >> "$DUB/imagens-locais" ;; esac
      for s in app worker scheduler caddy; do reg "$s" running; done
      queda_da_versao_nova
      exit 0 ;;
    *" exec "*)
      printf 'healthy\n{"data":{"status":"healthy","version":"0.9.0","checks":{"supabase":{"status":"ok","latency_ms":12}}}}\n'
      exit 0 ;;
    *" pull"*)
      # Caso 9: o registro de pé entrega a versão alvo — é o caminho comum. A
      # tag vem do AMBIENTE do pull (o `.env` ainda está na 0.8.0 nessa hora),
      # que é exatamente como o Compose a resolve.
      if [ -f "$DUB/pull-ok" ]; then
        # Casos 9b/9c: a política do WAHA que o Compose leria NESTE pull.
        printf '%s %s\n' "${WAHA_IMAGE:-}" "${WAHA_PULL_POLICY:-}" >> "$DUB/waha-pull"
        printf '%s\n' "${APP_IMAGE##*:}" >> "$DUB/imagens-locais"
        exit 0
      fi
      # O pull falha E o registro cai junto: o apagão que a issue descreve.
      rm -f "$DUB/registro"
      exit 1 ;;
    *" stop "*)
      for s in app worker scheduler; do reg "$s" exited; done
      exit 0 ;;
    *" up "*)
      # A imagem pedida está no disco? O `.env` exportado diz qual é — e é
      # por isso que o rollback só funciona se voltar TAMBÉM as variáveis do
      # ambiente: o compose (e este dublê) preferem o ambiente ao `.env`.
      tag="${APP_IMAGE##*:}"
      if [ -n "$tag" ] && grep -qx "$tag" "$DUB/imagens-locais" 2>/dev/null; then
        for s in app worker scheduler caddy; do reg "$s" running; done
        queda_da_versao_nova
        exit 0
      fi
      for s in app worker scheduler; do reg "$s" created; done
      exit 1 ;;
    *" ps "*)
      cat "$ESTADO" 2>/dev/null
      exit 0 ;;
  esac
fi
exit 0
DUBLE

# `crontab` guarda a tabela num arquivo: o update.sh instala a linha do agente.
cat > "$WORK/bin/crontab" <<'STUB'
#!/usr/bin/env bash
[ "${1:-}" = "-l" ] && { [ -f "$FAKE_CRONTAB" ] && cat "$FAKE_CRONTAB"; exit 0; }
[ "${1:-}" = "-" ] && { cat > "$FAKE_CRONTAB"; exit 0; }
exit 0
STUB
# flock não existe no macOS e o kit depende dele; não está sob prova aqui.
cat > "$WORK/bin/flock" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
# curl: nenhuma saída deste arquivo toca a rede.
cat > "$WORK/bin/curl" <<'STUB'
#!/usr/bin/env bash
printf '{"tag_name":"v0.9.0"}\n'
STUB
# `uname -m` responde x86_64: o _common.sh recusa update.sh fora de amd64/arm64,
# e o processador de quem roda a suíte não é o alvo de nenhuma destas provas.
cat > "$WORK/bin/uname" <<STUB
#!/usr/bin/env bash
[ "\$*" = "-m" ] && { printf 'x86_64\n'; exit 0; }
exec "$REAL_UNAME" "\$@"
STUB
chmod +x "$WORK/bin/docker" "$WORK/bin/crontab" "$WORK/bin/flock" "$WORK/bin/curl" "$WORK/bin/uname"
export PATH="$WORK/bin:$PATH"

# ── Fixture ─────────────────────────────────────────────────────────────────
# Uma VPS que JÁ ESTÁ no ar, na 0.8.0, com as quatro imagens pinadas no .env —
# é o estado de quem clica em "Atualizar" na tela.
montar_instalacao() {  # montar_instalacao <raiz>
  local raiz="$1" proj="$1/deskcommcrm"
  mkdir -p "$proj/supabase"
  cp -RL "$RAIZ/hostgator-setup-kit" "$proj/"
  # O dublê do backup grava a marca SÓ se for executado — é como o caso 1 prova
  # que o preflight abortou antes do backup.
  case "$proj/hostgator-setup-kit/backup.sh" in
    "$RAIZ"/*) echo "recuso plantar o dublê dentro do repo"; exit 1 ;;
  esac
  cat > "$proj/hostgator-setup-kit/backup.sh" <<STUB
#!/usr/bin/env bash
printf 'zero=%s\n' "\$0" > "$raiz/marca-backup"
STUB
  chmod +x "$proj/hostgator-setup-kit/backup.sh"
  printf 'select 1;\n' > "$proj/supabase/baseline.sql"
  printf 'services:\n  app:\n    image: \${APP_IMAGE:-x}\n' > "$proj/docker-compose.prod.yml"
  # O overlay de build precisa EXISTIR no projeto: sem ele o `-f` morre antes
  # de qualquer construção e o caso 3 (controle) mediria outra coisa.
  cp "$RAIZ/docker-compose.build.yml" "$proj/"
  cat > "$proj/.env" <<ENV
APP_IMAGE=${NS}/deskcommcrm:0.8.0
APP_PULL_POLICY=missing
WORKER_IMAGE=${NS}/deskcomm-worker:0.8.0
WORKER_PULL_POLICY=missing
SCHEDULER_IMAGE=${NS}/deskcomm-scheduler:0.8.0
SCHEDULER_PULL_POLICY=missing
VOICE_AGENT_IMAGE=${NS}/deskcomm-voice-agent:0.8.0
VOICE_AGENT_PULL_POLICY=missing
WAHA_IMAGE=devlikeapro/waha:latest-2026.7.2
SUPABASE_DB_URL=postgresql://x/y
NEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br
INTERNAL_SECRET=segredo
NUVEMSHOP_OAUTH_ENCRYPTION_KEY=chave
ENV
  chmod 600 "$proj/.env"
  (
    cd "$proj" || exit 1
    git init --quiet
    # Os casos 8* precisam de um arquivo que a versão alvo TROCA (versao.txt) e
    # de um que ela TRAZ e o topo não tem (so-na-versao.txt).
    printf 'alvo\n' > versao.txt
    printf 'nova\n' > so-na-versao.txt
    git add -A
    git commit --quiet -m "v0.9.0"
    git tag v0.9.0
    echo topo > topo.txt
    printf 'topo\n' > versao.txt
    git rm --quiet so-na-versao.txt
    git add -A
    git commit --quiet -m "topo da main"
  ) >/dev/null 2>&1
}

# O estado da "VPS" entre casos: registro alcançável, 0.8.0 no disco, tudo no ar.
preparar_vps() {
  : > "$DOCKER_LOG"
  : > "$DUB/estado.txt"
  local s
  for s in app worker scheduler caddy; do printf '%s running\n' "$s" >> "$DUB/estado.txt"; done
  printf '0.8.0\n' > "$DUB/imagens-locais"
  : > "$DUB/registro"                          # o registro está alcançável
  : > "$DUB/voz-pronta"                        # e as QUATRO imagens publicadas
  rm -f "$DUB/worker-exited" "$DUB/worker-some" "$DUB/trava" "$DUB/sem-buildx" "$DUB/pull-ok" "$DUB/waha-pull"
}

# rodar_update <raiz> <saída> [VAR=valor ...] → status em RC
# Invocação RELATIVA de propósito, e `< /dev/null` para não travar num `read -p`.
rodar_update() {
  local raiz="$1" saida="$2"; shift 2
  RC=0
  ( cd "$raiz" && env "$@" bash deskcommcrm/hostgator-setup-kit/update.sh \
      --to v0.9.0 --force ) > "$saida" 2>&1 < /dev/null || RC=$?
}

fora_do_ar() { grep -cE ' (created|exited)$' "$DUB/estado.txt" 2>/dev/null || true; }

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 1 — preflight falho: recusa ANTES de parar qualquer coisa"
preparar_vps
rm -f "$DUB/registro"                      # registro/DNS inacessível
R1="$WORK/caso1"; mkdir -p "$R1"; montar_instalacao "$R1"
OUT1="$WORK/saida1.txt"
rodar_update "$R1" "$OUT1"; RC1="$RC"
DIAG1="$R1/deskcommcrm/.deskcomm-update-diagnostico.log"

if [ "$RC1" -eq 3 ]; then
  ok "o update RECUSOU sem começar (RC 3 — o agente não tenta desfazer)"
else
  nao "recusa antes de tudo" "RC 3" "RC $RC1"
fi
if grep -qiE 'registro de imagens|DNS|preflight' "$OUT1"; then
  ok "e diz o MOTIVO (registro/DNS), não uma falha muda"
else
  nao "motivo da recusa" "frase citando registro/DNS" "$(tail -3 "$OUT1" | tr '\n' ' ')"
fi
if grep -qi 'tag ainda sem nenhuma imagem publicada' "$OUT1" && grep -qi 'alguns minutos' "$OUT1"; then
  ok "e nomeia também tag sem imagens publicadas, orientando tentar de novo em alguns minutos (#7493)"
else
  nao "motivo ambíguo (#7493)" "citar tag sem imagens publicadas e tentar em alguns minutos" "$(tail -3 "$OUT1" | tr '\n' ' ')"
fi
if [ ! -f "$R1/marca-backup" ]; then
  ok "o backup NUNCA rodou (a recusa veio antes dele)"
else
  nao "backup não iniciado" "marca-backup ausente" "marca-backup foi criada"
fi
if grep -qE ' stop | up -d| rm -f' "$DOCKER_LOG"; then
  nao "nenhum serviço foi parado/recriado" "sem stop/up/rm no log do docker" \
      "$(grep -E ' stop | up -d| rm -f' "$DOCKER_LOG" | head -2 | tr '\n' ';')"
else
  ok "nenhum serviço foi parado, recriado ou removido"
fi
if grep -q "^APP_IMAGE=$NS/deskcommcrm:0.8.0$" "$R1/deskcommcrm/.env"; then
  ok "o .env segue apontando para a versão de antes (0.8.0)"
else
  nao ".env intocado" "APP_IMAGE=:0.8.0" "$(grep '^APP_IMAGE=' "$R1/deskcommcrm/.env")"
fi
if [ -f "$DIAG1" ]; then
  ok "o run terminou com diagnóstico PERSISTIDO"
else
  nao "diagnóstico persistido" ".deskcomm-update-diagnostico.log existe" "arquivo ausente"
fi
if [ -f "$DIAG1" ] && grep -qiE 'registro|falha' "$DIAG1"; then
  ok "e o diagnóstico é legível (cita a causa e o status)"
else
  nao "diagnóstico legível" "cita registro/falha" "$(tail -3 "$DIAG1" 2>/dev/null | tr '\n' ' ')"
fi

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 2 — registro cai NO MEIO do update: sem build local e sem serviço morto"
preparar_vps
R2="$WORK/caso2"; mkdir -p "$R2"; montar_instalacao "$R2"
OUT2="$WORK/saida2.txt"
REF2_ANTES="$(git -C "$R2/deskcommcrm" symbolic-ref --quiet --short HEAD)"
rodar_update "$R2" "$OUT2"; RC2="$RC"
DIAG2="$R2/deskcommcrm/.deskcomm-update-diagnostico.log"

if [ "$RC2" -ne 0 ]; then
  ok "o update terminou como FALHA (RC $RC2), não como sucesso"
else
  nao "run com falha" "RC diferente de 0" "RC 0"
fi
# #5580: o download agora vem ANTES da pausa, e a decisão do portão também.
# Sem registro, recusa com o CRM no ar — RC 3, que o agent.sh lê como "nada a
# desfazer", e nenhum `stop` no log do Docker.
if [ "$RC2" -eq 3 ]; then
  ok "recusou ANTES de parar o CRM (RC 3 — o agente não tenta desfazer nada)"
else
  nao "recusa antes da pausa" "RC 3" "RC $RC2"
fi
if grep -qE ' stop ' "$DOCKER_LOG"; then
  nao "nenhum serviço parado" "sem 'stop' no log do docker" "$(grep -m1 ' stop ' "$DOCKER_LOG")"
else
  ok "app, worker e scheduler NÃO foram parados (o CRM seguiu atendendo)"
fi
if grep -q 'ANTES de parar o CRM' "$OUT2"; then
  ok "a saída diz que o CRM não foi parado"
else
  nao "mensagem da recusa" "'ANTES de parar o CRM'" "$(grep -m1 '✖' "$OUT2")"
fi
# Com o disco na versão nova e a imagem na velha, a próxima execução diria "já
# está na versão mais recente" e não sairia de lá: o código tem de voltar.
REF2_DEPOIS="$(git -C "$R2/deskcommcrm" symbolic-ref --quiet --short HEAD || echo "(destacado)")"
if [ "$REF2_DEPOIS" = "$REF2_ANTES" ] && [ -f "$R2/deskcommcrm/topo.txt" ]; then
  ok "o código voltou para onde estava ($REF2_ANTES), não ficou na v0.9.0"
else
  nao "código de volta" "HEAD em $REF2_ANTES" "HEAD em $REF2_DEPOIS"
fi
if grep -q 'docker-compose.build.yml' "$DOCKER_LOG"; then
  nao "NÃO dispara build local quando o registro não responde" \
      "sem '-f docker-compose.build.yml'" \
      "$(grep 'docker-compose.build.yml' "$DOCKER_LOG" | head -1)"
else
  ok "o build local NÃO foi disparado (o registro não respondia)"
fi
if grep -qE ' (created|exited)$' "$DUB/estado.txt"; then
  nao "nenhum serviço em Created/Exited" "tudo running" \
      "$(grep -E ' (created|exited)$' "$DUB/estado.txt" | tr '\n' ' ')"
else
  ok "NENHUM serviço saiu em Created/Exited — o rollback religou o que estava no ar"
fi
for chave in APP WORKER SCHEDULER VOICE_AGENT; do
  if grep -q "^${chave}_IMAGE=$NS/.*:0.8.0$" "$R2/deskcommcrm/.env"; then
    ok "o pin ${chave}_IMAGE voltou para a versão anterior (0.8.0)"
  else
    nao "rollback do pin ${chave}_IMAGE" "…:0.8.0" \
        "$(grep "^${chave}_IMAGE=" "$R2/deskcommcrm/.env" 2>/dev/null)"
  fi
done
if [ -f "$DIAG2" ] && grep -qiE 'falha|RC 1|saída: 1' "$DIAG2"; then
  ok "diagnóstico persistido e legível, com o desfecho da falha"
else
  nao "diagnóstico da falha" "arquivo com status de falha" \
      "$(tail -4 "$DIAG2" 2>/dev/null | tr '\n' ' ')"
fi
if grep -qiE 'registro|DESKCOMM_BUILD_LOCAL' "$OUT2"; then
  ok "a saída explica POR QUE não construiu e como construir de propósito"
else
  nao "explicação na saída" "menção ao registro ou a DESKCOMM_BUILD_LOCAL" \
      "$(tail -3 "$OUT2" | tr '\n' ' ')"
fi

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 3 — CONTROLE: com DESKCOMM_BUILD_LOCAL=1 o build ACONTECE"
# Sem este controle, um código que nunca construísse passaria no caso 2 por
# acidente (o log do docker estaria vazio de build por qualquer outro motivo).
preparar_vps
R3="$WORK/caso3"; mkdir -p "$R3"; montar_instalacao "$R3"
OUT3="$WORK/saida3.txt"
rodar_update "$R3" "$OUT3" DESKCOMM_BUILD_LOCAL=1; RC3="$RC"
DIAG3="$R3/deskcommcrm/.deskcomm-update-diagnostico.log"

if grep -q -- '-f docker-compose.build.yml build' "$DOCKER_LOG"; then
  ok "o build local foi EXECUTADO (prova que o que trava o caso 2 é o portão)"
else
  nao "build local executado" "docker compose … -f docker-compose.build.yml build" \
      "$(grep -c 'docker-compose.build.yml' "$DOCKER_LOG") ocorrência(s)"
fi
if [ "$RC3" -eq 0 ] && grep -q 'Atualização concluída' "$OUT3"; then
  ok "a atualização fechou no ar (RC 0, 'Atualização concluída')"
else
  nao "atualização concluída" "RC 0 com a frase final" "RC $RC3"
fi
if grep -qE ' (created|exited)$' "$DUB/estado.txt"; then
  nao "todos os serviços de pé" "sem created/exited" \
      "$(grep -E ' (created|exited)$' "$DUB/estado.txt" | tr '\n' ' ')"
else
  ok "app, worker, scheduler e proxy saíram SAUDÁVEIS"
fi
if grep -q "^APP_IMAGE=$NS/deskcommcrm:0.9.0$" "$R3/deskcommcrm/.env"; then
  ok "sem rollback: o .env ficou na versão nova (0.9.0)"
else
  nao ".env na versão nova" "APP_IMAGE=:0.9.0" "$(grep '^APP_IMAGE=' "$R3/deskcommcrm/.env")"
fi
if [ -f "$DIAG3" ] && grep -qiE 'concluído|sucesso' "$DIAG3"; then
  ok "o run de sucesso TAMBÉM deixa diagnóstico (status legível)"
else
  nao "diagnóstico do sucesso" "status de concluído" \
      "$(tail -4 "$DIAG3" 2>/dev/null | tr '\n' ' ')"
fi

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 9 — #5580: as imagens descem ANTES de o CRM parar"
# MEDIDO em duas VPS indo para a v1.132.0: ~3 min de CRM fora do ar, quase todo
# de download, porque o `dc pull` vinha depois do `dc stop app worker
# scheduler`. O log do dublê registra os comandos NA ORDEM em que o update.sh os
# deu, e é a ordem que esta prova lê — não a posição das linhas no arquivo.
preparar_vps
: > "$DUB/pull-ok"
R9="$WORK/caso9"; mkdir -p "$R9"; montar_instalacao "$R9"
OUT9="$WORK/saida9.txt"
rodar_update "$R9" "$OUT9"; RC9="$RC"
L_PULL="$(grep -n ' pull' "$DOCKER_LOG" | head -1 | cut -d: -f1)"
L_STOP="$(grep -n ' stop ' "$DOCKER_LOG" | head -1 | cut -d: -f1)"

if [ "$RC9" -eq 0 ] && grep -q 'Atualização concluída' "$OUT9"; then
  ok "a atualização fechou no ar (RC 0, 'Atualização concluída')"
else
  nao "atualização concluída" "RC 0 com a frase final" "RC $RC9: $(tail -3 "$OUT9" | tr '\n' ' ')"
fi
if [ -n "$L_PULL" ] && [ -n "$L_STOP" ] && [ "$L_PULL" -lt "$L_STOP" ]; then
  ok "o primeiro pull (linha $L_PULL do log) veio ANTES do stop (linha $L_STOP)"
else
  nao "pull antes da pausa" "linha do pull < linha do stop" "pull=${L_PULL:-nenhum} stop=${L_STOP:-nenhum}"
fi
if [ -n "$L_STOP" ] && tail -n "+$L_STOP" "$DOCKER_LOG" | grep -q ' pull'; then
  nao "nada desce com o CRM parado" "nenhum pull depois do stop" \
      "$(tail -n "+$L_STOP" "$DOCKER_LOG" | grep -m1 ' pull')"
else
  ok "nenhum pull depois da pausa: com o CRM parado só há banco e reinício"
fi
if grep -q 'docker-compose.build.yml' "$DOCKER_LOG"; then
  nao "nada construído" "sem build local" "$(grep -m1 'docker-compose.build.yml' "$DOCKER_LOG")"
else
  ok "nada foi construído aqui: o up -d subiu o que já estava no disco"
fi
if grep -q "^APP_IMAGE=$NS/deskcommcrm:0.9.0$" "$R9/deskcommcrm/.env"; then
  ok "o .env ficou na versão nova (0.9.0)"
else
  nao ".env na versão nova" "APP_IMAGE=:0.9.0" "$(grep '^APP_IMAGE=' "$R9/deskcommcrm/.env")"
fi

# Controle dos casos 9b/9c: tag com número de versão não é perguntada de novo.
if [ "$(head -1 "$DUB/waha-pull" 2>/dev/null)" = "devlikeapro/waha:latest-2026.11.1 missing" ]; then
  ok "WAHA de tag fixa desce com missing (o pin que já está no disco não é baixado de novo)"
else
  nao "WAHA fixo com missing" "devlikeapro/waha:latest-2026.11.1 missing" "$(head -1 "$DUB/waha-pull" 2>/dev/null || echo 'nenhum pull')"
fi

# O WAHA feito na própria VPS (`WAHA_IMAGE=waha-local:…`) é o outro defeito da
# #5580: sem `pull_policy`, o `docker compose pull` tentava buscá-lo num registro
# onde ele não existe e falhava em TODA atualização. O comportamento do Compose
# com `missing` foi medido à parte (v5.5.1: "Skipped Image is already present
# locally", rc 0); aqui se vigia que a chave continua no serviço.
WAHA_BLOCO="$(awk '/^  waha:$/{f=1; next} f && /^  [a-z]/{exit} f' "$RAIZ/docker-compose.prod.yml")"
if printf '%s\n' "$WAHA_BLOCO" | grep -qE '^    pull_policy: \$\{WAHA_PULL_POLICY:-missing\}$'; then
  ok "o serviço waha declara pull_policy missing (imagem local não derruba o pull)"
else
  nao "pull_policy do waha" 'pull_policy: ${WAHA_PULL_POLICY:-missing}' "$(printf '%s\n' "$WAHA_BLOCO" | grep pull_policy || echo ausente)"
fi

# ════════════════════════════════════════════════════════════════════════════
# O `missing` do compose vale para o `up -d`, não para o pull: quem segue uma tag
# MÓVEL do WAHA (o install.sh gravou `devlikeapro/waha`, sem tag, entre 02/07 e
# 13/08/2026) ficaria com o WAHA congelado, e a saída não pode ser editar o
# `.env`. A imagem feita na própria VPS segue sem ser buscada num registro.
waha_no_pull() {  # waha_no_pull <caso> <WAHA_IMAGE> <política esperada> <o que prova>
  preparar_vps
  : > "$DUB/pull-ok"
  local r="$WORK/caso$1" out="$WORK/saida$1.txt"
  mkdir -p "$r"; montar_instalacao "$r"
  printf 'WAHA_IMAGE=%s\n' "$2" >> "$r/deskcommcrm/.env"
  rodar_update "$r" "$out"
  if [ "$RC" -eq 0 ] && [ "$(head -1 "$DUB/waha-pull" 2>/dev/null)" = "$2 $3" ]; then
    ok "$4"
  else
    nao "$4" "RC 0 e pull com '$2 $3'" "RC $RC, pull com '$(head -1 "$DUB/waha-pull" 2>/dev/null || echo nenhum)'"
  fi
  if grep -q '^WAHA_PULL_POLICY=' "$r/deskcommcrm/.env"; then
    nao "o .env não ganha WAHA_PULL_POLICY" "sem a chave" "$(grep '^WAHA_PULL_POLICY=' "$r/deskcommcrm/.env")"
  fi
}
echo "── caso 9b — #5580: WAHA de tag móvel continua descendo a cada atualização"
waha_no_pull 9b devlikeapro/waha always "WAHA sem tag (latest implícita) desce de novo, com always, sem tocar o .env"
echo "── caso 9c — #5580: WAHA feito na própria VPS não é buscado num registro"
waha_no_pull 9c waha-local:latest missing "WAHA feito na VPS (sem RepoDigests) segue com missing, mesmo com tag latest"

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 3b — a saída de escape vale com o registro FORA desde o início"
# A recusa do portão ensina `DESKCOMM_BUILD_LOCAL=1 … --force`. Com o registro
# ainda fora, o preflight não pode recusar justamente esse pedido.
preparar_vps
rm -f "$DUB/registro"
R3B="$WORK/caso3b"; mkdir -p "$R3B"; montar_instalacao "$R3B"
OUT3B="$WORK/saida3b.txt"
rodar_update "$R3B" "$OUT3B" DESKCOMM_BUILD_LOCAL=1; RC3B="$RC"
if [ "$RC3B" -eq 0 ] && grep -q -- '-f docker-compose.build.yml build' "$DOCKER_LOG"; then
  ok "com DESKCOMM_BUILD_LOCAL=1 o preflight não recusa: construiu e concluiu (RC 0)"
else
  nao "saída de escape aceita" "RC 0 com build local" "RC $RC3B; $(grep -m1 'Motivo' "$OUT3B")"
fi

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 5 — critério 6: app saudável com outro serviço fora do ar VOLTA a versão"
# O app responde, mas o worker da versão nova caiu (`exited`) ou nem apareceu
# no `ps`. A atualização não pode fechar como sucesso: tem de sair com falha e
# devolver os pins. O controle com tudo `running` é o caso 3, que conclui.
for jeito in exited some; do
  preparar_vps
  : > "$DUB/worker-$jeito"
  R5="$WORK/caso5-$jeito"; mkdir -p "$R5"; montar_instalacao "$R5"
  OUT5="$WORK/saida5-$jeito.txt"
  rodar_update "$R5" "$OUT5" DESKCOMM_BUILD_LOCAL=1; RC5="$RC"
  if [ "$RC5" -ne 0 ] && grep -q 'NÃO subiram: worker' "$OUT5"; then
    ok "worker $jeito: a atualização FALHOU e nomeou o worker (RC $RC5)"
  else
    nao "worker $jeito acusado" "RC≠0 e 'NÃO subiram: worker'" "RC $RC5; $(tail -2 "$OUT5" | tr '\n' ' ')"
  fi
  if grep -q "^APP_IMAGE=$NS/deskcommcrm:0.8.0$" "$R5/deskcommcrm/.env" \
     && grep -q "^WORKER_IMAGE=$NS/deskcomm-worker:0.8.0$" "$R5/deskcommcrm/.env"; then
    ok "worker $jeito: os pins voltaram para a versão anterior (0.8.0)"
  else
    nao "worker $jeito: pins de volta" "…:0.8.0" "$(grep -E '^(APP|WORKER)_IMAGE=' "$R5/deskcommcrm/.env" | tr '\n' ' ')"
  fi
done

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 4 — critério 1: release com imagem faltando NÃO é oferecida"
# shellcheck disable=SC1091
. "$RAIZ/hostgator-setup-kit/_common.sh"
set +e
preparar_vps
# UM argumento só, de propósito: é assim que o preflight do update.sh e o
# portão do build (build_local_permitido) chamam. A forma com a versão
# instalada (a do agent.sh) é medida em sonda-das-quatro-nao-esconde-a-release.
v="$(veredito_das_imagens_da_release 0.9.0)"
if [ "$v" = "prontas" ]; then ok "as quatro prontas: a release pode ser anunciada"
else nao "as quatro prontas" "prontas" "$v"; fi

rm -f "$DUB/voz-pronta"
v="$(veredito_das_imagens_da_release 0.9.0)"
if [ "$v" = "incompleta" ]; then ok "voz sem publicar: a release está INCOMPLETA e não se oferece"
else nao "release incompleta" "incompleta" "$v"; fi
v="$(veredito_das_imagens_da_release v0.9.0)"
if [ "$v" = "incompleta" ]; then ok "e o 'v' da tag não confunde a sonda"
else nao "sonda com o v da tag" "incompleta" "$v"; fi
# O registro respondeu (3 de 4): o build local de recuperação (#1060/#1143)
# continua permitido — só o registro FORA o recusa.
if ( unset DESKCOMM_BUILD_LOCAL; build_local_permitido 0.9.0 ); then
  ok "registro de pé com 3 de 4: o portão segue permitindo o build local"
else nao "build local com registro de pé" "permitido (rc 0)" "recusado"; fi

rm -f "$DUB/registro"
v="$(veredito_das_imagens_da_release 0.9.0)"
if [ "$v" = "indisponivel" ]; then
  ok "CONTROLE: registro fora → indisponível, que é o estado que NÃO cala o agente"
else nao "registro fora" "indisponivel" "$v"; fi

AGENTE="$(cat "$RAIZ/hostgator-setup-kit/agent.sh")"
case "$AGENTE" in
  *veredito_das_imagens_da_release*) ok "o agent.sh consulta as QUATRO imagens antes de anunciar" ;;
  *) nao "agent.sh consulta as quatro" "chamada a veredito_das_imagens_da_release" "ausente" ;;
esac
case "$AGENTE" in
  *'= "incompleta"'*) ok "e só cala quando há imagem FALTANDO (incompleta)" ;;
  *) nao "silencia em incompleta" 'teste contra "incompleta"' "ausente" ;;
esac

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 6 — Docker travado: a conferência e o diagnóstico têm PRAZO"
# O diagnóstico roda no gatilho de saída, inclusive quando o preflight recusou
# porque o Docker não respondeu: sem prazo no `ps`, a atualização nunca
# terminaria. O `timeout` daqui encurta qualquer prazo para 2s (e existe no
# macOS, que não tem um), para a prova não custar 30s por chamada.
mkdir -p "$WORK/bin-prazo"
cat > "$WORK/bin-prazo/timeout" <<'STUB'
#!/usr/bin/env bash
shift
"$@" & p=$!
( sleep 2; kill -TERM "$p" ) >/dev/null 2>&1 & k=$!
wait "$p"; rc=$?
kill "$k" 2>/dev/null
exit "$rc"
STUB
chmod +x "$WORK/bin-prazo/timeout"
PATH_ANTES="$PATH"; PATH="$WORK/bin-prazo:$PATH"
preparar_vps
: > "$DUB/trava"
inicio=$SECONDS; fora6="$(servicos_fora_do_ar)"; dur=$((SECONDS - inicio))
if [ "$dur" -lt 10 ] && [ -z "$fora6" ]; then
  ok "servicos_fora_do_ar volta em ${dur}s com o Docker travado, e 'não sei' não acusa ninguém"
else
  nao "conferência com prazo" "menos de 10s e lista vazia" "${dur}s, lista '$fora6'"
fi
DIAGNOSTICO_ARQUIVO="$WORK/diag6.log"
inicio=$SECONDS; diagnostico_de_atualizacao 3; dur=$((SECONDS - inicio))
if [ "$dur" -lt 10 ] && grep -q 'não respondeu' "$DIAGNOSTICO_ARQUIVO" 2>/dev/null; then
  ok "o diagnóstico volta em ${dur}s e escreve que o Docker não respondeu"
else
  nao "diagnóstico com prazo" "menos de 10s e 'não respondeu' no arquivo" "${dur}s; $(tail -2 "$DIAGNOSTICO_ARQUIVO" 2>/dev/null | tr '\n' ' ')"
fi
rm -f "$DUB/trava"
PATH="$PATH_ANTES"

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 7 — sem o plugin buildx, o motivo diz buildx, não DNS"
preparar_vps
: > "$DUB/sem-buildx"
motivo7="$(preflight_atualizacao 0.9.0)"; rc7=$?
if [ "$rc7" -ne 0 ] && printf '%s' "$motivo7" | grep -q 'buildx' \
   && ! printf '%s' "$motivo7" | grep -q 'DNS'; then
  ok "recusa nomeando o plugin buildx ausente"
else
  nao "motivo do buildx ausente" "rc≠0 citando buildx e não DNS" "rc $rc7: $motivo7"
fi

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 7b — a remediação manda instalar o pacote que ESTA VPS tem (#2754)"
# Defeito medido: o motivo mandava instalar `docker-buildx-plugin`, que é o
# nome do repositório oficial do Docker — numa VPS Ubuntu com Docker do
# repositório do Ubuntu o `apt-get install` devolve "E: Não é possível
# encontrar o pacote". O nome certo sai do cache LOCAL do apt, então os dois
# dublês do `apt-cache` decidem qual nome a "VPS" tem, sem rede nenhuma.
mkdir -p "$WORK/bin-apt-ubuntu" "$WORK/bin-apt-repo-docker" "$WORK/bin-apt-vazio" \
         "$WORK/bin-apt-ambos"
cat > "$WORK/bin-apt-ubuntu/apt-cache" <<'STUB'
#!/usr/bin/env bash
# Ubuntu: o plugin existe como `docker-buildx` (#2754)
[ "${1:-}" = show ] || exit 2
case "${2:-}" in docker-buildx) exit 0 ;; *) exit 100 ;; esac
STUB
cat > "$WORK/bin-apt-repo-docker/apt-cache" <<'STUB'
#!/usr/bin/env bash
# Repo oficial do Docker habilitado: lá o nome é `docker-buildx-plugin`
[ "${1:-}" = show ] || exit 2
case "${2:-}" in docker-buildx-plugin) exit 0 ;; *) exit 100 ;; esac
STUB
cat > "$WORK/bin-apt-vazio/apt-cache" <<'STUB'
#!/usr/bin/env bash
# Sem nenhum dos dois nomes no índice: o motivo tem de citar os DOIS
[ "${1:-}" = show ] || exit 2
exit 100
STUB
cat > "$WORK/bin-apt-ambos/apt-cache" <<'STUB'
#!/usr/bin/env bash
# docker-ce (repo do Docker) + universe do Ubuntu: os DOIS nomes no índice.
# O `docker-buildx` do Ubuntu depende de docker.io, que conflita com docker-ce.
[ "${1:-}" = show ] || exit 2
case "${2:-}" in docker-buildx|docker-buildx-plugin) exit 0 ;; *) exit 100 ;; esac
STUB
chmod +x "$WORK/bin-apt-ubuntu/apt-cache" "$WORK/bin-apt-repo-docker/apt-cache" \
         "$WORK/bin-apt-vazio/apt-cache" "$WORK/bin-apt-ambos/apt-cache"
PATH_ANTES7="$PATH"

PATH="$WORK/bin-apt-ubuntu:$PATH"
motivo7b="$(preflight_atualizacao 0.9.0)"; rc7b=$?
PATH="$PATH_ANTES7"
if [ "$rc7b" -ne 0 ] && printf '%s' "$motivo7b" | grep -qE 'Instale o pacote docker-buildx\.( |$)'; then
  ok "com o pacote do Ubuntu no cache, manda instalar docker-buildx"
else
  nao "pacote do Ubuntu" "rc≠0 com 'Instale o pacote docker-buildx. '" "rc $rc7b: $motivo7b"
fi
if ! printf '%s' "$motivo7b" | grep -q 'docker-buildx-plugin'; then
  ok "e NÃO manda instalar docker-buildx-plugin, que o apt desta VPS não tem"
else
  nao "sem o nome do repo Docker" "sem 'docker-buildx-plugin' na remediação" "$motivo7b"
fi

PATH="$WORK/bin-apt-repo-docker:$PATH"
motivo7c="$(preflight_atualizacao 0.9.0)"; rc7c=$?
PATH="$PATH_ANTES7"
if [ "$rc7c" -ne 0 ] && printf '%s' "$motivo7c" | grep -qE 'Instale o pacote docker-buildx-plugin\.( |$)'; then
  ok "com o repo do Docker habilitado, manda instalar docker-buildx-plugin"
else
  nao "pacote do repo Docker" "rc≠0 com 'Instale o pacote docker-buildx-plugin. '" "rc $rc7c: $motivo7c"
fi

PATH="$WORK/bin-apt-ambos:$PATH"
motivo7e="$(preflight_atualizacao 0.9.0)"; rc7e=$?
PATH="$PATH_ANTES7"
if [ "$rc7e" -ne 0 ] && printf '%s' "$motivo7e" | grep -qE 'Instale o pacote docker-buildx-plugin\.( |$)'; then
  ok "com os dois nomes no índice (docker-ce + universe), manda instalar docker-buildx-plugin"
else
  nao "dois nomes no índice" "rc≠0 com 'Instale o pacote docker-buildx-plugin. '" "rc $rc7e: $motivo7e"
fi

PATH="$WORK/bin-apt-vazio:$PATH"
motivo7d="$(preflight_atualizacao 0.9.0)"; rc7d=$?
PATH="$PATH_ANTES7"
# O 'docker-buildx' tem de aparecer SOZINHO (o 'docker-buildx-plugin' já
# o contém como prefixo — um grep solto passaria com um nome só).
if [ "$rc7d" -ne 0 ] && printf '%s' "$motivo7d" | grep -qE 'docker-buildx[^-]' \
   && printf '%s' "$motivo7d" | grep -q 'docker-buildx-plugin'; then
  ok "sem os nomes no índice, cita os DOIS nomes em vez de adivinhar"
else
  nao "sem índice do apt" "rc≠0 citando os dois nomes" "rc $rc7d: $motivo7d"
fi

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 8 — árvore suja: recusa ANTES do backup, nomeando o arquivo"
# Defeito medido numa VPS real em 15/10/2026: quem clicou em "Atualizar" na tela
# passou o preflight, teve o backup inteiro feito (banco + sessões do WhatsApp +
# 403 MB de anexos) e só então parou em "Your local changes to the following
# files would be overwritten by checkout: hostgator-setup-kit/install.sh", sem
# dizer o que fazer com o arquivo. O preflight é o lugar da pergunta "dá para
# atualizar?" — e a resposta era não.
preparar_vps
R8="$WORK/caso8"; mkdir -p "$R8"; montar_instalacao "$R8"
# `topo.txt` existe no topo e NÃO existe na v0.9.0: é um dos arquivos que a troca
# de versão mexe, e é por ele que o `git checkout` recusaria (medido: o git
# recusa exatamente nos arquivos que `git diff HEAD <tag>` lista).
printf 'ajuste local de quem opera\n' >> "$R8/deskcommcrm/topo.txt"
OUT8="$WORK/saida8.txt"
rodar_update "$R8" "$OUT8"; RC8="$RC"

if [ "$RC8" -eq 3 ]; then
  ok "o update RECUSOU sem começar (RC 3 — o agente não tenta desfazer)"
else
  nao "recusa em árvore suja" "RC 3" "RC $RC8"
fi
# Na MENSAGEM DO KIT (a linha "Motivo:"), não no erro cru do git: o erro cru
# também nomeia o arquivo, e é ele que o dono via quando a recusa vinha tarde.
if grep -q 'Motivo:.*topo\.txt' "$OUT8"; then
  ok "e o motivo NOMEIA o arquivo alterado (não é um 'parece haver')"
else
  nao "motivo nomeia o arquivo" "topo.txt na mensagem" "$(tail -3 "$OUT8" | tr '\n' ' ')"
fi
if [ ! -f "$R8/marca-backup" ]; then
  ok "o backup NUNCA rodou (a recusa veio antes dele)"
else
  nao "backup não iniciado" "marca-backup ausente" "marca-backup foi criada"
fi
if grep -qE ' stop | up -d| rm -f' "$DOCKER_LOG"; then
  nao "nenhum serviço foi parado/recriado" "sem stop/up/rm no log do docker" \
      "$(grep -E ' stop | up -d| rm -f' "$DOCKER_LOG" | head -2 | tr '\n' ';')"
else
  ok "nenhum serviço foi parado, recriado ou removido"
fi

# A frase da moldura do update.sh ("nada foi parado") sai UMA vez: o motivo
# repetia "Nada foi parado nem baixado" logo abaixo dela.
n8="$(grep -ci 'nada foi parado' "$OUT8")"
if [ "$n8" -eq 1 ]; then
  ok "'nada foi parado' aparece uma vez só na tela"
else
  nao "frase sem repetição" "1 ocorrência de 'nada foi parado'" "$n8"
fi

# ════════════════════════════════════════════════════════════════════════════
echo "── caso 8b — CONTROLE: alteração local que a versão alvo NÃO troca não trava"
# O par do caso 8 isola a variável: mesma instalação, mesma sujeira, arquivo
# outro. `hostgator-setup-kit/install.sh` é IDÊNTICO na 0.8.0 (HEAD) e na 0.9.0
# (a tag), e é isso que o git mede antes de recusar um checkout — então este
# update tem de SEGUIR. Sem este controle, um preflight que recusasse por
# qualquer arquivo alterado passaria no caso 8 e travaria quem só editou um
# arquivo que a versão nova nem toca.
preparar_vps
R8B="$WORK/caso8b"; mkdir -p "$R8B"; montar_instalacao "$R8B"
printf '# ajuste local de quem opera\n' >> "$R8B/deskcommcrm/hostgator-setup-kit/install.sh"
OUT8B="$WORK/saida8b.txt"
rodar_update "$R8B" "$OUT8B" DESKCOMM_BUILD_LOCAL=1; RC8B="$RC"

if [ "$RC8B" -eq 0 ] && grep -q 'Atualização concluída' "$OUT8B"; then
  ok "a atualização SEGUIU e fechou no ar (RC 0, 'Atualização concluída')"
else
  nao "árvore suja irrelevante não trava" "RC 0 com a frase final" "RC $RC8B: $(tail -3 "$OUT8B" | tr '\n' ' ')"
fi
if grep -qE ' (created|exited)$' "$DUB/estado.txt"; then
  nao "todos os serviços de pé" "sem created/exited" \
      "$(grep -E ' (created|exited)$' "$DUB/estado.txt" | tr '\n' ' ')"
else
  ok "app, worker, scheduler e proxy saíram SAUDÁVEIS"
fi

# ════════════════════════════════════════════════════════════════════════════
# Casos 8c–8g: a régua do preflight é a MESMA do checkout (doc 144). A régua do
# #2932 divergia em três casos medidos; cada um vira caso aqui, e cada um fica
# vermelho com a régua antiga de volta (sabotagem conferida ao escrever).
#
# segue_8 <nome> <descrição> <preparo>: o update tem de SEGUIR e fechar no ar.
segue_8() {
  local nome="$1" desc="$2" preparo="$3" r out
  preparar_vps
  r="$WORK/caso$nome"; mkdir -p "$r"; montar_instalacao "$r"
  ( cd "$r/deskcommcrm" && eval "$preparo" ) >/dev/null 2>&1
  out="$WORK/saida$nome.txt"
  rodar_update "$r" "$out" DESKCOMM_BUILD_LOCAL=1
  if [ "$RC" -eq 0 ] && grep -q 'Atualização concluída' "$out"; then
    ok "$desc: a atualização SEGUIU e fechou no ar"
  else
    nao "$desc" "RC 0 com 'Atualização concluída'" "RC $RC: $(grep -m1 'Motivo:' "$out" || tail -3 "$out" | tr '\n' ' ')"
  fi
}
# recusa_8 <nome> <descrição> <preparo> <regex...>: RC 3 antes do backup, e a
# linha "Motivo:" do kit casa com CADA regex.
recusa_8() {
  local nome="$1" desc="$2" preparo="$3" r out padrao; shift 3
  preparar_vps
  r="$WORK/caso$nome"; mkdir -p "$r"; montar_instalacao "$r"
  ( cd "$r/deskcommcrm" && eval "$preparo" ) >/dev/null 2>&1
  out="$WORK/saida$nome.txt"
  rodar_update "$r" "$out"
  if [ "$RC" -eq 3 ] && [ ! -f "$r/marca-backup" ]; then
    ok "$desc: recusou ANTES do backup (RC 3)"
  else
    nao "$desc" "RC 3 sem marca-backup" "RC $RC, backup $( [ -f "$r/marca-backup" ] && echo rodou || echo 'não rodou')"
  fi
  for padrao in "$@"; do
    if grep -q "Motivo:.*$padrao" "$out"; then
      ok "$desc: a mensagem do kit diz '$padrao'"
    else
      nao "$desc" "'$padrao' na linha Motivo:" "$(grep -m1 'Motivo:' "$out" || tail -3 "$out" | tr '\n' ' ')"
    fi
  done
}

echo "── caso 8c — arquivo APAGADO na VPS que a versão nova troca: segue"
segue_8 8c "apagado sem git rm" 'rm versao.txt'

echo "── caso 8d — alteração no índice IGUAL ao arquivo da versão nova: segue"
segue_8 8d "staged igual ao alvo" 'printf "alvo\n" > versao.txt && git add versao.txt'

echo "── caso 8e — só a data mudou (mtime) num arquivo que a versão troca: segue"
segue_8 8e "mtime-only" 'touch -t 202001010000 versao.txt'

echo "── caso 8f — arquivo FORA do git que a versão nova traz: recusa antes do backup"
recusa_8 8f "untracked sobrescrito" 'printf "meu\n" > so-na-versao.txt' \
  'so-na-versao\.txt' 'fora do git' 'Mova-os'

echo "── caso 8g — vários: a mensagem nomeia TODOS, não só o primeiro"
recusa_8 8g "vários de uma vez" \
  'echo x >> topo.txt && echo x >> versao.txt && printf "meu\n" > so-na-versao.txt' \
  'topo\.txt' ' versao\.txt' 'so-na-versao\.txt' 'git checkout HEAD -- '

printf '\n'
if [ "$falhas" -eq 0 ]; then echo "TUDO VERDE"; exit 0; fi
echo "$falhas caso(s) vermelho(s)"
exit 1
