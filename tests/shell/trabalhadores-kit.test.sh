#!/usr/bin/env bash
# Trabalhadores de IA no kit: ligar recusa antes de mexer, falha volta ao que era, e a
# atualização do CRM nunca depende deles.
#
#   bash tests/shell/trabalhadores-kit.test.sh
#
# Docker, uname, curl, crontab, flock e psql são dublês, e nenhum contêiner sobe: o que se
# prova é QUAIS comandos o kit dá, em que ordem, e o que fica no .env. O isolamento de
# verdade é medido à parte, com os contêineres reais.
set -uo pipefail
unset $(git rev-parse --local-env-vars)
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t.t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t.t

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
NS="$(sed -n 's/^IMG_NS="\(.*\)"$/\1/p' "$REPO_ROOT/hostgator-setup-kit/_common.sh" | head -1)"
[ -n "$NS" ] || { echo "não consegui ler IMG_NS de _common.sh"; exit 1; }
WORK="$(mktemp -d)" && [ -d "$WORK" ] && [ "$WORK" != / ] || { echo "sem pasta de trabalho"; exit 1; }
trap '[ "${DK_KEEP:-0}" = 1 ] && echo "$WORK" || rm -rf "$WORK"' EXIT
REAL_UNAME="$(command -v uname)"

FAILS=0
check() { if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi; }
tem() { grep -qF -- "$1" "$2"; }
nao_tem() { ! grep -qF -- "$1" "$2"; }
valor() { sed -n "s/^$2=//p" "$1/.env" | tail -1 | tr -d "\"'"; }
linha() { grep -nF -- "$1" "$DOCKER_LOG" | head -1 | cut -d: -f1; }
antes_de() {  # antes_de <a> <b>: as duas chamadas existem, e a primeira veio antes
  local a b; a="$(linha "$1")"; b="$(linha "$2")"
  [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]
}

# ── Dublês ───────────────────────────────────────────────────────────────────
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
# REGISTRO_CAI: o pré-voo passa, e o registro some no meio do download.
[ ! -e "$DOCKER_LOG.caiu" ] || case " $* " in *" imagetools inspect "*) exit 1 ;; esac
case " $* " in
  *" trabalhadores-baixar "*) ;;
  *" pull "*) [ "${REGISTRO_CAI:-0}" = 0 ] || { touch "$DOCKER_LOG.caiu"; exit 1; } ;;
  *"{{.Server.Version}}"*) echo "${DOCKER_V:-29.1.0}"; exit 0 ;;
  *"{{.DockerRootDir}}"*) echo /; exit 0 ;;
  *" imagetools inspect --raw "*) printf '%s' '{"schemaVersion":2,"manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"arm64"}}]}'; exit 0 ;;
  *" imagetools inspect --format "*) printf 'linux/amd64\nlinux/arm64\n'; exit 0 ;;
esac
# Só o que é dos trabalhadores falha: é o que separa a peça opcional do CRM.
case " $* " in
  *" porteiro-"*|*" trabalhadores-baixar "*) # serviço que nenhum -f declara não existe para o Compose
    case " $* " in *" docker-compose.trabalhadores.yml "*) ;; *) echo "no such service" >> "$DOCKER_LOG"; exit 1 ;; esac ;;
esac
case " $* " in
  *" pull -q --policy "*" trabalhadores-baixar "*)
    [ "${IMAGEM_DESCE:-1}" = 1 ] || exit 1
    [ -z "${NO_DISCO:-}" ] || printf '%s\n' "$TRABALHADORES_IMAGE" >> "$NO_DISCO"; exit 0 ;;
  *" run --rm -T trabalhadores-baixar "*) [ "${BAIXA:-1}" = 1 ]; exit ;;
  *" up -d --pull never --no-build porteiro-"*) [ -z "${NO_DISCO:-}" ] || grep -qxF "$TRABALHADORES_IMAGE" "$NO_DISCO" || exit 1
    echo "sobe com $TRABALHADORES_IMAGE" >> "$DOCKER_LOG"; [ "${SOBE:-1}" = 1 ]; exit ;;
  *"/porteiro.py codigo "*) printf '%s\n' "${CODIGO-ABCDE23456}"; exit 0 ;;
  *" cat /tmp/situacao.json "*) printf '{"crm": %s, "saudavel": %s, "conta": "%s", "ocupado": false, "versao": "9.9.9"}' "${CRM_RESPONDE:-true}" "${SAUDAVEL:-true}" "${CONTA:-desconectada}"; exit 0 ;;
  *" exec "*) [ "${APP_DOENTE:-0}" = 0 ] || exit 1; printf 'healthy\n{"data":{"status":"healthy","version":"0.9.0","checks":{"supabase":{"status":"ok","latency_ms":12}}}}\n' ;;
esac
exit 0
STUB
cat > "$WORK/bin/crontab" <<'STUB'
#!/usr/bin/env bash
[ "${1:-}" = "-l" ] && { [ -f "$FAKE_CRONTAB" ] && cat "$FAKE_CRONTAB"; exit 0; }
[ "${1:-}" = "-" ] && { cat > "$FAKE_CRONTAB"; exit 0; }
exit 0
STUB
cat > "$WORK/bin/flock" <<'STUB'
#!/usr/bin/env bash
[ "${TRAVADO:-0}" = 0 ]
STUB
cat > "$WORK/bin/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *ghcr.io/token*deskcomm-trabalhadores*)
    case "${REGISTRO:-404}" in
      privado) case "$*" in *http_code*) printf 403; exit 0 ;; *) exit 22 ;; esac ;;
      fora) case "$*" in *http_code*) printf 000 ;; esac; exit 6 ;;
    esac
    printf '%s' '{"token":"teste"}' ;;
  *ghcr.io/token*) printf '%s' '{"token":"teste"}' ;;
  *deskcomm-trabalhadores*) printf '%s' "${REGISTRO:-404}" ;; # a imagem opcional nunca pode segurar a atualização
  *ghcr.io/v2/*) printf 200 ;;
  */auth/v1/verify*) printf '{"msg":"Verify requires a verification type"}\n400' ;;
  *supabase.co*|*crm.exemplo*|*http_code*) printf 200 ;;
  *) printf '{"tag_name":"v0.9.0"}' ;;
esac
STUB
printf '#!/usr/bin/env bash\n[ "$*" = "-m" ] && { printf "%%s\\n" "${FAKE_ARCH:-x86_64}"; exit 0; }\nexec "%s" "$@"\n' "$REAL_UNAME" > "$WORK/bin/uname"
printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/bin/psql"
chmod +x "$WORK"/bin/*
export DOCKER_LOG="$WORK/docker.log" FAKE_CRONTAB="$WORK/crontab.txt" PATH="$WORK/bin:$PATH"
export MEMINFO="$WORK/meminfo" TENTATIVAS_DO_SINAL=2 INTERVALO_DO_SINAL=0

instalacao() {  # instalacao <nome> [linhas a mais do .env] → caminho do projeto
  local proj="$WORK/$1/deskcommcrm"
  mkdir -p "$proj/supabase"
  cp -RL "$REPO_ROOT/hostgator-setup-kit" "$proj/"
  cp "$REPO_ROOT/docker-compose.build.yml" "$REPO_ROOT/docker-compose.trabalhadores.yml" "$proj/"
  printf 'select 1;\n' > "$proj/supabase/baseline.sql"
  printf 'services:\n  app:\n    image: ${APP_IMAGE:-x}\n' > "$proj/docker-compose.prod.yml"
  {
    printf '%s\n' "APP_IMAGE=$NS/deskcommcrm:0.9.0" APP_PULL_POLICY=missing WAHA_IMAGE=devlikeapro/waha:latest-2026.7.2 \
      SUPABASE_DB_URL=postgresql://x/y NEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br INTERNAL_SECRET=segredo \
      NUVEMSHOP_OAUTH_ENCRYPTION_KEY=chave
    [ -z "${2:-}" ] || printf '%s\n' "$2"
  } > "$proj/.env"
  chmod 600 "$proj/.env"
  printf 'instalado_em=2026-09-27T00:00:00Z\nversao=0.9.0\n' > "$proj/.deskcomm-instalado"
  printf '%s' "$proj"
}
kit_de_antes() {  # kit_de_antes <projeto>: tira do kit o que é dos trabalhadores, como nas versões que não os conhecem
  local k="$1/hostgator-setup-kit"
  sed -i.bak -e '/^if trabalhadores_ligados/,/^fi$/d' -e '/^ *\(atualizar\|parar\|subir\)_trabalhadores /d' "$k/update.sh"
  sed -i.bak -e '/^# ── Trabalhadores de IA/,/^# ── A CA do Supabase/d' -e '/^  if trabalhadores_ligados/d' \
    -e '/^  devolver_trabalhadores /d' -e '/TRABALHADORES_IMAGE/{/^CHAVES\|for /!d;}' "$k/_common.sh"
  rm "$k"/*.bak "$k/trabalhadores.sh" "$1/docker-compose.trabalhadores.yml"
  bash -n "$k/update.sh" && bash -n "$k/_common.sh" && ! grep -q "_trabalhadores\|trabalhadores_" "$k/update.sh" "$k/_common.sh"
}
versoes() {  # versoes <projeto> <0|1 a v0.9.0 conhece os trabalhadores>
  (
    cd "$1" || exit 1
    git init --quiet
    [ "$2" = 1 ] || { mkdir "$WORK/guardado"; cp -R hostgator-setup-kit docker-compose.trabalhadores.yml "$WORK/guardado/"; kit_de_antes . || touch "$WORK/kit-de-antes-falhou"; }
    git add -A && git commit --quiet -m "v0.9.0" && git tag v0.9.0
    [ "$2" = 1 ] || { cp -R "$WORK/guardado/." .; rm -rf "$WORK/guardado"; }
    echo topo > topo.txt; git add -A && git commit --quiet -m topo && git tag v0.10.0
  ) >/dev/null 2>&1
}
OUT="$WORK/saida.txt"
kit() {  # kit <projeto> <VAR=valor...> -- <argumentos do trabalhadores.sh>
  local proj="$1" amb=(); shift
  while [ "$1" != -- ]; do amb+=("$1"); shift; done; shift
  : > "$DOCKER_LOG"; RC=0
  (cd "$proj" && env ${amb[@]+"${amb[@]}"} bash hostgator-setup-kit/trabalhadores.sh "$@") > "$OUT" 2>&1 < /dev/null || RC=$?
}
atualiza() {  # atualiza <projeto> [VAR=valor...]; PARA diz a versão, SEM_BACKUP pula o backup
  local proj="$1"; shift
  : > "$DOCKER_LOG"; rm -f "$DOCKER_LOG.caiu"; RC=0
  (cd "$proj/.." && env FAKE_ARCH=x86_64 "$@" bash deskcommcrm/hostgator-setup-kit/update.sh --to "${PARA:-v0.9.0}" --force ${SEM_BACKUP:+--skip-backup}) > "$OUT" 2>&1 < /dev/null || RC=$?
}
memoria() { printf 'MemTotal: %s kB\nMemAvailable: %s kB\n' "$1" "$2" > "$MEMINFO"; }
memoria 8000000 4000000
LIGADO="TRABALHADORES_PROGRAMAS=claude
TRABALHADORES_SECRET=0123456789abcdef0123456789abcdef"

echo "── quem não ligou não vê a peça"
P="$(instalacao desligado)"
kit "$P" -- situacao
check "diz que está desligado" tem "desligados neste servidor" "$OUT"
kit "$P" -- desligar
check "o arquivo opcional não entra em comando nenhum" nao_tem "docker-compose.trabalhadores.yml" "$DOCKER_LOG"

echo "── ligar recusa antes de escrever"
recusa() {  # recusa <descrição> <texto> <VAR=valor>
  cp "$P/.env" "$WORK/env.antes"
  kit "$P" "$3" -- ligar claude
  check "$1" tem "$2" "$OUT"
  check "    sai com erro, .env intacto, nada sobe" sh -c '[ "$1" -ne 0 ] && cmp -s "$2" "$3" && ! grep -q " up -d\| run " "$4"' _ "$RC" "$P/.env" "$WORK/env.antes" "$DOCKER_LOG"
}
recusa "servidor ARM" "só funcionam em servidores x86_64" FAKE_ARCH=aarch64
recusa "Docker antigo" "precisa do 28" DOCKER_V=27.5.1
recusa "atualização em andamento" "Há uma atualização em andamento" TRAVADO=1
memoria 3900000 3000000; recusa "servidor pequeno" "servidor de 8 GB" X=1
memoria 8000000 900000; recusa "sem memória livre" "de memória livre agora" X=1
memoria 8000000 4000000
kit "$P" -- ligar gemini
check "programa desconhecido" tem "Diga qual: claude ou codex" "$OUT"

echo "── ligar"
kit "$P" -- ligar claude
check "termina bem (rc=$RC)" test "$RC" -eq 0
check "grava a escolha" test "$(valor "$P" TRABALHADORES_PROGRAMAS)" = claude
SEGREDO="$(valor "$P" TRABALHADORES_SECRET)"
check "cria um segredo de 64 caracteres" test "${#SEGREDO}" -eq 64
check "o segredo não aparece na tela nem nos comandos" sh -c '! grep -qF "$1" "$2" "$3"' _ "$SEGREDO" "$OUT" "$DOCKER_LOG"
check "a imagem acompanha a versão do CRM" test "$(valor "$P" TRABALHADORES_IMAGE)" = "$NS/deskcomm-trabalhadores:0.9.0"
check "baixa antes de recriar o CRM" antes_de "run --rm -T trabalhadores-baixar claude_code" "up -d app"
check "e só o programa pedido" nao_tem "trabalhadores-baixar claude_code codex" "$DOCKER_LOG"
check "o CRM volta antes de os trabalhadores subirem" antes_de "up -d app" "up -d --pull never --no-build porteiro-claude trabalhador-claude porteiro-claude-chave trabalhador-claude-chave"
kit "$P" -- ligar codex
check "o segundo se soma ao primeiro" test "$(valor "$P" TRABALHADORES_PROGRAMAS)" = claude,codex
check "e o segredo continua o mesmo" test "$(valor "$P" TRABALHADORES_SECRET)" = "$SEGREDO"
kit "$P" CONTA=limite_atingido -- situacao
check "situação em português simples" tem "a conta chegou ao limite do plano" "$OUT"
check "    com o CRM respondendo, sem conselho" nao_tem "não está respondendo" "$OUT"
kit "$P" CRM_RESPONDE=false -- situacao
check "o CRM não responde: o conselho do guia, com o módulo e o comando" sh -c 'grep -qF "Modo administrador › Módulos" "$1" && grep -qF "abre no navegador" "$1" && grep -qF "trabalhadores.sh ligar claude" "$1" && grep -qF "trabalhadores.sh ligar codex" "$1"' _ "$OUT"
kit "$P" -- codigo claude
check "o código sai em dois grupos, com o endereço certo" sh -c '[ "$1" -eq 0 ] && grep -qF "ABCDE-23456" "$2" && grep -qF "exec -T porteiro-claude python3 /opt/trabalhadores/porteiro.py codigo" "$3"' _ "$RC" "$OUT" "$DOCKER_LOG"
check "    sem o segredo na tela nem nos comandos" sh -c '! grep -qF "$1" "$2" "$3"' _ "$SEGREDO" "$OUT" "$DOCKER_LOG"
kit "$P" CODIGO= -- codigo claude
check "sem resposta do porteiro, diz como tentar de novo" sh -c '[ "$1" -ne 0 ] && grep -qF "trabalhadores.sh codigo claude" "$2"' _ "$RC" "$OUT"
: > "$DOCKER_LOG"
(cd "$P" && python3 -c 'import pty,sys; sys.exit(pty.spawn(sys.argv[1:]) and 1)' bash hostgator-setup-kit/trabalhadores.sh entrar claude) > "$OUT" 2>&1; RC=$?
check "entrar termina mostrando o código (rc=$RC)" tem "ABCDE-23456" "$OUT"
check "    e o trabalhador volta" antes_de "rm -f /tmp/login" "up -d --pull never --no-build porteiro-claude trabalhador-claude"
kit "$P" -- entrar claude
check "entrar sem terminal é recusado" tem "precisa de você no terminal" "$OUT"
check "    e nada para" nao_tem " stop " "$DOCKER_LOG"

echo "── restauração de backup que não terminou"
touch "$P/.deskcomm-acesso-pendente"; cp "$P/.env" "$WORK/env.antes"
for c in "ligar claude" "entrar claude" "sair claude" desligar "desligar --esquecer-contas"; do
  # shellcheck disable=SC2086
  kit "$P" -- $c
  check "$c recusa" tem "DESLIGADO DE PROPÓSITO" "$OUT"
  check "    sai com erro, .env intacto, nada sobe nem sai" sh -c '[ "$1" -ne 0 ] && cmp -s "$2" "$3" && ! grep -q " up -d\| stop \| run \| rm " "$4"' _ "$RC" "$P/.env" "$WORK/env.antes" "$DOCKER_LOG"
done
: > "$DOCKER_LOG"
(cd "$P" && bash -c 'source hostgator-setup-kit/_common.sh; enter_project; subir_trabalhadores') > "$OUT" 2>&1; RC=$?
check "nem a atualização os sobe" sh -c '[ "$1" -eq 0 ] && ! grep -q "porteiro-" "$2"' _ "$RC" "$DOCKER_LOG"
rm "$P/.deskcomm-acesso-pendente"
(cd "$P" && bash -c 'source hostgator-setup-kit/_common.sh; enter_project; subir_trabalhadores') > "$OUT" 2>&1
check "    controle: sem a marca, sobe" tem "--no-build porteiro-claude" "$DOCKER_LOG"

echo "── ligar que falha volta ao que era"
P="$(instalacao falha)"
kit "$P" BAIXA=0 -- ligar claude
check "não baixou: o CRM não é tocado" sh -c '[ "$1" -ne 0 ] && ! grep -q "up -d" "$2"' _ "$RC" "$DOCKER_LOG"
check "    e a escolha não fica gravada" test -z "$(valor "$P" TRABALHADORES_PROGRAMAS)"
check "    os programas é que não vieram: diz para tentar de novo" tem "Tente de novo daqui a pouco" "$OUT"
nao_desceu() {  # nao_desceu <o que o registro diz> <texto>
  kit "$P" IMAGEM_DESCE=0 "REGISTRO=$1" -- ligar claude
  check "a imagem não desce ($1): $2" sh -c '[ "$1" -ne 0 ] && grep -qF "$2" "$3" && ! grep -qF "Tente de novo daqui a pouco" "$3" && ! grep -q "up -d" "$4"' _ "$RC" "$2" "$OUT" "$DOCKER_LOG"
}
nao_desceu privado "ainda não foi aberta ao público"
check "    com quem resolve" tem "DeskcommCRM/issues" "$OUT"
check "    e como seguir sem esperar" tem "docker build -t $NS/deskcomm-trabalhadores:0.9.0 -f docker/trabalhadores/Dockerfile ." "$OUT"
check "    a que já está no disco basta" tem "pull -q --policy missing trabalhadores-baixar" "$DOCKER_LOG"
nao_desceu 404 "Espere meia hora"
nao_desceu 200 "Rode de novo em alguns minutos"
nao_desceu fora "Confira a internet e o firewall"
kit "$P" SAUDAVEL=false -- ligar claude
check "o programa não abriu: sai com erro (rc=$RC)" test "$RC" -ne 0
check "    remove os contêineres" tem "rm -sf porteiro-claude" "$DOCKER_LOG"
check "    a escolha volta a vazio" test -z "$(valor "$P" TRABALHADORES_PROGRAMAS)"
check "    o último up do CRM é sem o arquivo opcional" sh -c 'grep "up -d app" "$1" | tail -1 | grep -qv trabalhadores.yml' _ "$DOCKER_LOG"

echo "── desligar"
P="$(instalacao desliga "$LIGADO")"
kit "$P" -- desligar
check "remove e volta o CRM sem a peça" antes_de "rm -sf porteiro-claude" "up -d app"
check "a conta fica guardada" nao_tem "volume rm" "$DOCKER_LOG"
kit "$P" -- desligar --esquecer-contas
check "só apaga a conta quando pedem" tem "volume rm" "$DOCKER_LOG"

echo "── atualizar o CRM"
P="$(instalacao atualiza "$LIGADO")"; versoes "$P" 1
atualiza "$P"
check "termina bem (rc=$RC)" test "$RC" -eq 0
check "para os trabalhadores, e os sobe no fim" antes_de " stop porteiro-claude trabalhador-claude" "up -d --pull never --no-build porteiro-claude trabalhador-claude porteiro-claude-chave trabalhador-claude-chave"
check "a imagem deles segue a versão" test "$(valor "$P" TRABALHADORES_IMAGE)" = "$NS/deskcomm-trabalhadores:0.9.0"
atualiza "$P" BAIXA=0 SOBE=0
check "eles falham e o CRM atualiza assim mesmo (rc=$RC)" test "$RC" -eq 0
check "    e a pessoa fica sabendo" tem "trabalhadores.sh ligar" "$OUT"
check "    uma vez só" test "$(grep -c "ficaram parados" "$OUT")" -eq 1
P="$(instalacao comum)"; versoes "$P" 1
atualiza "$P"
check "quem não usa atualiza sem tocar neles (rc=$RC)" sh -c '[ "$1" -eq 0 ] && ! grep -q "porteiro-\|trabalhadores.yml" "$2"' _ "$RC" "$DOCKER_LOG"

echo "── instalar por cima"
jwt() { printf 'eyJhbGciOiJIUzI1NiJ9.%s.assinatura' "$(printf '{"iss":"supabase","ref":"abcdefghijklmnop","role":"%s"}' "$1" | base64 | tr -d '\n=' | tr '+/' '-_')"; }
instala() {  # instala <projeto> [VAR=valor...]
  local proj="$1"; shift
  : > "$DOCKER_LOG"; RC=0
  (cd "$proj" && env FAKE_ARCH=x86_64 SUPABASE_ACCESS_TOKEN= "$@" bash hostgator-setup-kit/install.sh --yes) > "$OUT" 2>&1 < /dev/null || RC=$?
}
INSTALADO="DOMAIN=crm.exemplo.com.br
ACME_EMAIL=eu@exemplo.com.br
NEXT_PUBLIC_SUPABASE_URL=https://abcdefghijklmnop.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=$(jwt anon)
SUPABASE_SERVICE_ROLE_KEY=$(jwt service_role)
SUPABASE_DB_URL=postgresql://postgres.abcdefghijklmnop:senha@aws-1-sa-east-1.pooler.supabase.com:5432/postgres
ANTHROPIC_API_KEY=sk-ant-teste
OWNER_EMAIL=eu@exemplo.com.br
OWNER_PASSWORD=senha12345"
P="$(instalacao por-cima "$INSTALADO
$LIGADO
TRABALHADORES_IMAGE=$NS/deskcomm-trabalhadores:0.8.0
TRABALHADORES_PULL_POLICY=missing")"
instala "$P"
check "termina bem (rc=$RC)" sh -c '[ "$1" -eq 0 ] && grep -q "Instalação concluída" "$2"' _ "$RC" "$OUT"
check "eles sobem na versão do CRM, depois dele" sh -c 'grep -qF "sobe com $1/deskcomm-trabalhadores:0.9.0" "$2"' _ "$NS" "$DOCKER_LOG"
check "    e baixam antes de subir" antes_de "run --rm -T trabalhadores-baixar claude_code" "--no-build porteiro-claude"
check "    com a escolha e o segredo guardados" test "$(valor "$P" TRABALHADORES_PROGRAMAS)$(valor "$P" TRABALHADORES_SECRET)" = claude0123456789abcdef0123456789abcdef
instala "$P" BAIXA=0
check "eles falham e a instalação termina (rc=$RC)" sh -c '[ "$1" -eq 0 ] && grep -q "Instalação concluída" "$2"' _ "$RC" "$OUT"
check "    e a pessoa sabe como tentar" tem "trabalhadores.sh ligar" "$OUT"
P="$(instalacao por-cima-comum "$INSTALADO")"
instala "$P"
check "quem não usa instala sem ver nada (rc=$RC)" sh -c '[ "$1" -eq 0 ] && grep -q "Instalação concluída" "$2" && ! grep -qi "trabalhadores de IA" "$2" && ! grep -q "porteiro-\|trabalhadores.yml" "$3"' _ "$RC" "$OUT" "$DOCKER_LOG"

echo "── voltar para uma versão que não os conhece"
P="$(instalacao volta "$LIGADO")"; versoes "$P" 0
atualiza "$P"
check "termina bem (rc=$RC)" test "$RC" -eq 0
check "remove os contêineres" tem "rm -sf porteiro-claude" "$DOCKER_LOG"
check "avisa" tem "voltam quando você atualizar" "$OUT"
check "    e o fim não fala em volta incompleta" nao_tem "não terminou" "$OUT"
check "a escolha fica para a volta" test "$(valor "$P" TRABALHADORES_PROGRAMAS)" = claude
check "    e a conta também" nao_tem "volume rm" "$DOCKER_LOG"
check "a versão de antes é mesmo sem eles" test ! -e "$WORK/kit-de-antes-falhou" -a ! -e "$P/docker-compose.trabalhadores.yml"

echo "── e atualizar de novo, com o update.sh que não os conhece"
export NO_DISCO="$WORK/no-disco.txt"
cp -R "$P" "$WORK/volta/reserva"
de_novo() {  # de_novo [VAR=valor...]
  rm -rf "$P"; cp -R "$WORK/volta/reserva" "$P"; echo "$NS/deskcomm-trabalhadores:0.9.0" > "$NO_DISCO"
  PARA=v0.10.0 atualiza "$P" "$@"
}
de_novo
check "termina bem (rc=$RC)" sh -c '[ "$1" -eq 0 ] && grep -q "Atualização concluída" "$2"' _ "$RC" "$OUT"
check "a imagem da versão nova desce, e eles sobem com ela" antes_de "run --rm -T trabalhadores-baixar claude_code" "sobe com $NS/deskcomm-trabalhadores:0.10.0"
check "    sem aviso" nao_tem "ficaram parados" "$OUT"
de_novo IMAGEM_DESCE=0
check "a imagem não desce e o CRM atualiza assim mesmo (rc=$RC)" sh -c '[ "$1" -eq 0 ] && grep -q "Atualização concluída" "$2"' _ "$RC" "$OUT"
check "    e a pessoa recebe o comando, uma vez" sh -c 'grep -qF "bash hostgator-setup-kit/trabalhadores.sh ligar" "$1" && [ "$(grep -c "ficaram parados" "$1")" -eq 1 ]' _ "$OUT"

echo "── descida recusada: a imagem do CRM não desceu"
P="$(instalacao recusada "$LIGADO
TRABALHADORES_IMAGE=$NS/deskcomm-trabalhadores:0.10.0")"; versoes "$P" 0
echo "$NS/deskcomm-trabalhadores:0.10.0" > "$NO_DISCO"
atualiza "$P" REGISTRO_CAI=1
check "recusa antes de parar o CRM (rc=$RC)" sh -c '[ "$1" -eq 3 ] && grep -q "ANTES de parar o CRM" "$2" && ! grep -q " stop " "$3"' _ "$RC" "$OUT" "$DOCKER_LOG"
check "eles saem e voltam, na versão que seguiu no ar" antes_de "rm -sf porteiro-claude" "sobe com $NS/deskcomm-trabalhadores:0.10.0"
check "    sem aviso" nao_tem "ficaram parados" "$OUT"
atualiza "$P" REGISTRO_CAI=1 SOBE=0
check "se não voltarem, a recusa é a mesma e a pessoa recebe o comando (rc=$RC)" sh -c '[ "$1" -eq 3 ] && grep -qF "bash hostgator-setup-kit/trabalhadores.sh ligar" "$2"' _ "$RC" "$OUT"

echo "── descida que não termina depois de trocar o código"
fim_diz_parados() {  # as três últimas linhas: parados, como voltam, e nenhum comando que não está no disco
  tail -3 "$OUT" > "$OUT.fim"
  [ "$RC" -eq 1 ] && [ ! -e "$P/hostgator-setup-kit/trabalhadores.sh" ] && tem "trabalhadores de IA estão parados" "$OUT.fim" \
    && tem "bash hostgator-setup-kit/update.sh" "$OUT.fim" && nao_tem "trabalhadores.sh" "$OUT"
}
mkdir "$WORK/sem-espera"; printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/sem-espera/sleep"; chmod +x "$WORK/sem-espera/sleep"
P="$(instalacao doente "$LIGADO")"; versoes "$P" 0
atualiza "$P" APP_DOENTE=1 PATH="$WORK/sem-espera:$PATH"
check "o app não respondeu: o fim diz que estão parados e como voltam (rc=$RC)" fim_diz_parados
check "    e nada deles sobe com o código da outra versão" nao_tem "--no-build porteiro-" "$DOCKER_LOG"
echo "$NS/deskcomm-trabalhadores:0.10.0" > "$NO_DISCO"
PARA=v0.10.0 atualiza "$P"
check "    e atualizar de novo os traz (rc=$RC)" sh -c '[ "$1" -eq 0 ] && grep -qF "sobe com" "$2"' _ "$RC" "$DOCKER_LOG"
P="$(instalacao sem-supabase "$LIGADO
SINGLE_SERVER=1")"; versoes "$P" 0
SEM_BACKUP=1 atualiza "$P"
check "o Supabase do servidor não subiu: o mesmo aviso no fim (rc=$RC)" fim_diz_parados
check "    e foi antes de mexer no banco" tem "NÃO mexi no banco do CRM" "$OUT"
unset NO_DISCO

echo; echo "── Contribuidor"
check "o kit do Contribuidor" bash "$REPO_ROOT/tests/shell/contribuidor-kit.sh"

[ "$FAILS" -eq 0 ] || { echo "FALHOU — $FAILS prova(s)."; exit 1; }
echo "OK"
