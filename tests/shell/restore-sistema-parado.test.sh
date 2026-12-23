#!/usr/bin/env bash
# O ciclo do restore.sh: para o que fala com o banco, carrega, confere e só então
# religa. O `docker` é um dublê COM ESTADO (quem está no ar fica num arquivo), e
# nada toca a máquina de quem roda.
#
#   bash tests/shell/restore-sistema-parado.test.sh
set -uo pipefail
unset COMPOSE_PROJECT_NAME PSQL_DOCKER_NETWORK REVERSE_PROXY SINGLE_SERVER SUPABASE_DB_ADMIN_URL

KIT_DIR="$(cd "$(dirname "$0")/../.." && pwd)/hostgator-setup-kit"
WORK="$(mktemp -d)"
[ -n "$WORK" ] && [ -d "$WORK" ] || { echo "abortado: mktemp falhou" >&2; exit 1; }
trap 'rm -rf "$WORK"' EXIT
export BASELINE_ESPERA_S=0

FAILS=0
check() { if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi; }
igual() { [ "$1" = "$2" ] || { printf '    esperado [%s], veio [%s]\n' "$2" "$1"; return 1; }; }
contem() { grep -qF -- "$2" "$1" || { printf '    [%s] não está em %s\n' "$2" "$1"; return 1; }; }
nao_contem() { ! grep -qF -- "$2" "$1" || { printf '    [%s] apareceu em %s\n' "$2" "$1"; return 1; }; }

export NO_AR="$WORK/no-ar" LOG="$WORK/docker.log" DORMINDO="$WORK/dormindo"
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$LOG"
tira() { for x in "$@"; do grep -vxF -- "$x" "$NO_AR" > "$NO_AR.n"; mv "$NO_AR.n" "$NO_AR"; done; }
poe() { for x in "$@"; do grep -qxF -- "$x" "$NO_AR" || echo "$x" >> "$NO_AR"; done; }
case " $* " in
  *" ps "*"com.docker.compose.service"*) grep -xE 'app|worker|scheduler' "$NO_AR"; exit 0 ;;
  *" compose "*" stop "*) [ -n "${NAO_PARA:-}" ] || tira app worker scheduler; exit 0 ;;
  *" compose "*" up -d "*) a="$*"; poe ${a##*up -d }; exit 0 ;;
  *" compose "*) exit 0 ;;
esac
case "$1" in
  ps) grep -vxE 'app|worker|scheduler' "$NO_AR"; exit 0 ;;
  stop) shift; tira "$@"; exit 0 ;;
  start) shift; poe "$@"; exit 0 ;;
esac
case " $* " in
  *"pg_tables"*) echo 0 ;;
  *"/*id-do-banco*/"*) printf '%s\n' "${BANCO_ID-111/postgres}" ;;
  *"/*conf-tabelas*/"*) echo public.contacts ;;
  *"/*conf-linhas*/"*) echo "public.contacts|${LINHAS:-1}" ;;
  *"/*conf-acesso*/"*) tr '\n' ' ' < "$NO_AR" > "$NO_AR.na-conferencia"; printf '%s' "${ACESSO:-}" ;;
  *"create extension"*|*" -f /b.sql "*) ;;
  *" psql "*)
    tr '\n' ' ' < "$NO_AR" > "$NO_AR.na-carga"; cat > /dev/null
    if [ -e .update.lock ] && command -v flock >/dev/null; then
      if flock -n .update.lock true; then echo livre; else echo ocupado; fi > "$NO_AR.cadeado"
    fi
    [ -z "${SOME_A_MARCA:-}" ] || rm -f .deskcomm-acesso-pendente
    [ -z "${DORME:-}" ] || { : > "$DORMINDO"; sleep "$DORME"; } ;;
  *" alpine:"*) exit "${EXTRACAO_RC:-0}" ;;
esac
exit 0
STUB
chmod +x "$WORK/bin/docker"
export PATH="$WORK/bin:$PATH"

PROJ="$WORK/deskcommcrm"; MARCA="$PROJ/.deskcomm-acesso-pendente"
TUDO='app realtime-dev.supabase-realtime scheduler supabase-db supabase-rest supabase-studio worker '
SO_O_BANCO='supabase-db '
preparar() {
  rm -rf "$PROJ" "$DORMINDO"; mkdir -p "$PROJ/backups" "$PROJ/supabase"
  : > "$PROJ/docker-compose.prod.yml"; : > "$PROJ/supabase/baseline.sql"; : > "$LOG"
  printf '%s\n' 'SUPABASE_DB_URL="postgresql://postgres:segr3do@supabase-db:5432/postgres"' \
    'NEXT_PUBLIC_SUPABASE_URL="https://banco.exemplo.com"' > "$PROJ/.env"
  printf '%s\n' 'COPY public.contacts (id) FROM stdin;' 1 '\.' | gzip > "$PROJ/backups/db-1.sql.gz"
  printf '%s\n' ${1:-$TUDO} > "$NO_AR"
}
no_ar() { sort "$NO_AR" | tr '\n' ' '; }
rodar() { RC=0; (cd "$PROJ" && printf '%s\n' "${1:-RESTAURAR}" | bash "$KIT_DIR/restore.sh" backups/db-1.sql.gz) > "$WORK/saida" 2>&1 || RC=$?; }

echo 'restauração que fecha:'
preparar; rodar
check 'sai com zero' igual "$RC" 0
check 'durante a carga só o banco está no ar' igual "$(cat "$NO_AR.na-carga")" "$SO_O_BANCO"
check 'durante a conferência também' igual "$(cat "$NO_AR.na-conferencia")" "$SO_O_BANCO"
check 'no fim, tudo voltou' igual "$(no_ar)" "$TUDO"
check 'e a marca saiu' test ! -e "$MARCA"
check 'e diz que religou' contem "$WORK/saida" 'O sistema foi religado'
check 'o Postgres nunca foi parado' nao_contem "$LOG" 'stop supabase-db'

echo 'acesso que não confere:'
preparar; ACESSO='fn_x()' rodar
check 'sai com erro' test "$RC" -ne 0
check 'só o banco segue no ar' igual "$(no_ar)" "$SO_O_BANCO"
check 'diz que está desligado de propósito' contem "$WORK/saida" 'DESLIGADO DE PROPÓSITO'
check 'diz o comando que conclui' contem "$WORK/saida" 'update.sh --to'
check 'a marca guarda o que religar' contem "$MARCA" 'supabase-rest'
check 'e não guarda a senha do banco' nao_contem "$MARCA" 'segr3do'
# Outra restauração, agora num banco vazio: religa o que a primeira parou.
rodar
check 'uma nova restauração que fecha religa tudo' igual "$(no_ar)" "$TUDO"
check 'e tira a marca' test ! -e "$MARCA"

echo 'falha no meio, com dados incompletos:'
preparar; LINHAS=0 rodar
check 'sai com erro' test "$RC" -ne 0
check 'só o banco segue no ar' igual "$(no_ar)" "$SO_O_BANCO"
check 'diz que o banco está incompleto e que está desligado' contem "$WORK/saida" 'este banco está incompleto'

# A segunda execução com outra conexão no .env. Quem decide é o banco, não a conta.
conexao() { printf 'SUPABASE_DB_ADMIN_URL="%s"\n' "$1" >> "$PROJ/.env"; }
for caso in 'outra conta|postgresql://dono:outra@supabase-db:5432/postgres?sslmode=disable|' \
  'outra conta e outro endereço|postgresql://dono.x:o@utra@pooler.exemplo:6543/postgres|111/postgres' \
  'banco refeito no mesmo endereço|postgresql://dono:outra@supabase-db:5432/postgres|333/postgres'; do
  IFS='|' read -r nome url id <<< "$caso"
  echo "segunda restauração, $nome:"
  preparar; ACESSO='fn_x()' rodar; conexao "$url"
  ACESSO='fn_x()' BANCO_ID="$id" rodar
  check 'reprovada: só o banco segue no ar' igual "$(no_ar)" "$SO_O_BANCO"
  check 'reprovada: a marca guarda o que religar' contem "$MARCA" 'supabase-rest'
  check 'a marca não guarda a conta nem a senha' nao_contem "$MARCA" 'dono'
  BANCO_ID="$id" rodar
  check 'conferida: sai com zero' igual "$RC" 0
  check 'conferida: tudo voltou' igual "$(no_ar)" "$TUDO"
  check 'conferida: diz que religou' contem "$WORK/saida" 'O sistema foi religado'
  check 'e não fala do painel da nuvem' nao_contem "$WORK/saida" 'Data API'
done

echo 'segunda restauração, em outro banco:'
preparar; LINHAS=0 rodar; cp "$MARCA" "$WORK/marca"
conexao 'postgresql://postgres:x@outro:5432/postgres'
export BANCO_ID=222/postgres
echo app >> "$NO_AR"; NAO_PARA=1 rodar
check 'saída antes da carga: a marca anterior fica como estava' cmp -s "$MARCA" "$WORK/marca"
rodar
check 'sai com zero' igual "$RC" 0
check 'o CRM volta; a API do banco que não terminou, não' igual "$(no_ar)" 'app scheduler supabase-db worker '
check 'e a tela diz quais peças ficaram' contem "$WORK/saida" 'segue desligada: realtime-dev.supabase-realtime supabase-rest supabase-studio'
check 'e guarda essas peças à parte' contem "$MARCA-api" 'supabase-rest'
unset BANCO_ID
printf '%s\n' 'SUPABASE_DB_URL="postgresql://postgres:segr3do@supabase-db:5432/postgres"' \
  'NEXT_PUBLIC_SUPABASE_URL="https://banco.exemplo.com"' > "$PROJ/.env"
rodar
check 'de volta ao primeiro banco, conferida: a API dele religa' igual "$(no_ar)" "$TUDO"
check 'e nenhuma marca sobra' test ! -e "$MARCA" -a ! -e "$MARCA-api"

echo 'a marca some no meio da carga:'
preparar; SOME_A_MARCA=1 LINHAS=0 rodar
check 'sem conferência fechada: só o banco segue no ar' igual "$(no_ar)" "$SO_O_BANCO"
check 'e a marca volta, com o que religar' contem "$MARCA" 'supabase-rest'
preparar; SOME_A_MARCA=1 rodar
check 'com a conferência fechada: tudo voltou' igual "$(no_ar)" "$TUDO"

echo 'os instaladores com uma restauração pendente:'
preparar; LINHAS=0 rodar
cp -RL "$KIT_DIR" "$PROJ/"; cp "$PROJ/.env" "$WORK/env-antes"
instalar() {  # instalar <pasta de onde roda> <script...>
  local de="$1"; shift
  : > "$LOG"; RC=0
  (cd "$de" && bash "$PROJ/hostgator-setup-kit/$1" "${@:2}") > "$WORK/saida" 2>&1 </dev/null || RC=$?
}
recusou() {
  check "$1: sai com erro" test "$RC" -ne 0
  check "$1: não chama o docker" test ! -s "$LOG"
  check "$1: o .env fica como estava" cmp -s "$PROJ/.env" "$WORK/env-antes"
  check "$1: não cria nada" test ! -e "$PROJ/.runtime"
  check "$1: diz o comando que conclui" contem "$WORK/saida" 'update.sh --to'
  check "$1: não manda apagar o .env" nao_contem "$WORK/saida" 'rm -f .env'
}
instalar "$PROJ" install.sh --yes; recusou 'install.sh'
instalar "$WORK" install.sh --yes; recusou 'install.sh, da pasta de cima'
instalar "$PROJ" install-single-server.sh --domain crm.exemplo.com; recusou 'install-single-server.sh'
mv "$MARCA" "$MARCA-api"
instalar "$PROJ" install-single-server.sh --domain crm.exemplo.com; recusou 'install-single-server.sh, só com a API desligada'

if command -v flock >/dev/null; then
  echo 'o cadeado da atualização:'
  preparar; rodar
  check 'está tomado durante a carga' igual "$(cat "$NO_AR.cadeado")" 'ocupado'
  check 'e livre no fim' flock -n "$PROJ/.update.lock" true
  preparar; exec 7> "$PROJ/.update.lock"; flock -n 7; rodar 7>&-
  check 'ocupado: sai com erro' test "$RC" -ne 0
  check 'ocupado: diz que há outra em andamento' contem "$WORK/saida" 'em andamento'
  check 'ocupado: não chama o docker' test ! -s "$LOG"
  check 'ocupado: tudo segue no ar' igual "$(no_ar)" "$TUDO"
  exec 7>&-
else
  echo '  (sem flock nesta máquina: o cadeado não foi provado aqui)'
fi

for sinal in INT TERM HUP; do
  echo "interrupção no meio da carga ($sinal):"
  preparar
  # `set -m`: sem ele o bash ignora INT em processo de segundo plano.
  set -m
  (cd "$PROJ" && DORME=2 exec bash "$KIT_DIR/restore.sh" backups/db-1.sql.gz < <(echo RESTAURAR)) > "$WORK/saida" 2>&1 &
  pid=$!
  set +m
  for _ in $(seq 1 100); do [ -e "$DORMINDO" ] && break; sleep 0.1; done
  kill "-$sinal" "$pid"; rc=0; wait "$pid" || rc=$?
  check 'sai pelo sinal' test "$rc" -gt 128
  check 'só o banco segue no ar' igual "$(no_ar)" "$SO_O_BANCO"
  check 'avisa que está desligado' contem "$WORK/saida" 'DESLIGADO DE PROPÓSITO'
  check 'a marca fica' test -e "$MARCA"
done

echo 'antes da carga, a pausa é desfeita:'
preparar; NAO_PARA=1 rodar
check 'o app não parou: sai com erro' test "$RC" -ne 0
check 'e o dump não foi carregado' contem "$WORK/saida" 'nada foi restaurado'
check 'tudo segue no ar' igual "$(no_ar)" "$TUDO"
check 'sem marca' test ! -e "$MARCA"
preparar; rodar nao
check 'sem confirmação, nada é parado' igual "$(no_ar)" "$TUDO"

echo 'o que já estava desligado não é ligado:'
preparar 'supabase-db supabase-rest'; rodar
check 'só volta o que estava no ar' igual "$(no_ar)" 'supabase-db supabase-rest '
check 'e diz como ligar' contem "$WORK/saida" 'Para ligar: docker compose'

echo 'falha na volta das sessões, com o acesso conferido:'
preparar; tar czf "$PROJ/backups/waha-1.tgz" -C "$WORK/bin" .; EXTRACAO_RC=2 rodar
check 'sai com erro' test "$RC" -ne 0
check 'e o sistema está no ar' igual "$(no_ar)" "$TUDO"

echo 'Supabase na nuvem:'
preparar 'app worker scheduler'; rodar nao
check 'pede para desligar a Data API antes da confirmação' contem "$WORK/saida" 'Data API'
preparar 'app worker scheduler'; rodar
check 'no fim, lembra de religar' contem "$WORK/saida" 'ligue de novo no painel'
preparar; rodar
check 'com a API neste servidor, não fala do painel' nao_contem "$WORK/saida" 'Data API'

[ "$FAILS" -eq 0 ] || { echo "✖ $FAILS falha(s)" >&2; exit 1; }
echo 'ok: o restore.sh só religa o sistema depois da conferência'
