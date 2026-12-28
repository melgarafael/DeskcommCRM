#!/usr/bin/env bash
# O restore não pode descobrir um arquivo corrompido depois de escrever o banco
# ou apagar a sessão/anexos anteriores. gzip e tar são REAIS; só o Docker/psql
# é um dublê, e as montagens são pastas descartáveis deste teste.
set -uo pipefail
unset COMPOSE_PROJECT_NAME PSQL_DOCKER_NETWORK REVERSE_PROXY SINGLE_SERVER

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
KIT_DIR="$ROOT/hostgator-setup-kit"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export DUBLE_ROOT="$WORK" DUBLE_LOG="$WORK/docker.log"
PROJ="$WORK/projeto"
DUMP="$PROJ/backups/db-20261026-030000.sql.gz"
WAHA="$PROJ/backups/waha-20261026-030000.tgz"
STORAGE="$PROJ/backups/storage-20261026-030000.tgz"
FAILS=0
check() {
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}
igual() { [ "$1" = "$2" ] || { printf '    esperado [%s], veio [%s]\n' "$2" "$1"; return 1; }; }
contem() { grep -qF -- "$2" "$1"; }
nao_contem() { ! grep -qF -- "$2" "$1"; }

mkdir -p "$WORK/bin" "$WORK/fixture"
printf 'sessão do backup\n' > "$WORK/fixture/sessao"
printf 'anexo do backup\n' > "$WORK/fixture/anexo"
tar czf "$WORK/valido.tgz" -C "$WORK/fixture" .

cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$DUBLE_LOG"
case " $* " in
  *"/*conf-tabelas*/"*) printf 'public.contacts\n'; exit 0 ;;
  *"/*conf-linhas*/"*) printf 'public.contacts|1\n'; exit 0 ;;
  *"/*conf-storage*/"*"storage.objects"*)
    if [ "${DUBLE_STORAGE_OBJECTS:-1}" = error ]; then
      printf 'ERROR: relation storage.objects does not exist\n' >&2
      exit 1
    fi
    printf '%s\n' "${DUBLE_STORAGE_OBJECTS:-1}"; exit 0 ;;
  *"/*conf-storage*/"*"storage.buckets"*) printf '%s\n' "${DUBLE_STORAGE_BUCKETS:-2}"; exit 0 ;;
  *"pg_tables"*) printf '0\n'; exit 0 ;;
  *"/*conf-acesso*/"*) printf '%s' "${DUBLE_ACESSO:-}"; exit 0 ;;
  *"create extension"*|*" -f /b.sql "*) exit 0 ;;
  *" psql "*)
    cat > /dev/null
    if [ "${DUBLE_STORAGE_OBJECTS:-1}" = 0 ]; then printf 'ERROR: permission denied for table objects\n' >&2; fi
    touch "$DUBLE_ROOT/banco-escrito"; exit 0 ;;
  *" stop app worker scheduler "*) touch "$DUBLE_ROOT/crm-paused"; exit 0 ;;
  *" ps --filter label=com.docker.compose.project="*)
    if [ "${DUBLE_CRM_NO_AR:-}" = 1 ] && [ ! -f "$DUBLE_ROOT/crm-paused" ]; then printf 'app\n'; fi
    exit 0 ;;
  *" ps -a -q waha "*) printf 'waha-duble\n'; exit 0 ;;
  *" inspect "*) printf 'bind||%s/sessoes\n' "$DUBLE_ROOT"; exit 0 ;;
esac

# Leia as montagens pedidas pelo script e execute o MESMO sh -c, com /data e
# /in mapeados para o scratch. Assim o teste observa o apagamento/extração,
# não apenas a presença de um comando no log.
dados=""; entrada=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -v)
      shift
      case "$1" in
        *:/data) dados="${1%:/data}" ;;
        *:/in:ro) entrada="${1%:/in:ro}" ;;
      esac ;;
    sh)
      shift
      [ "${1:-}" = '-c' ] || exit 91
      shift
      comando="$1"; shift
      # Nunca execute limpeza fora das duas pastas que este teste criou.
      case "$dados" in
        "$DUBLE_ROOT/sessoes") tipo=waha ;;
        "$DUBLE_ROOT/projeto/.runtime/supabase/volumes/storage") tipo=storage ;;
        *) exit 92 ;;
      esac
      case "$entrada" in
        "$DUBLE_ROOT/projeto/backups"|"$DUBLE_ROOT/projeto/db-backups") ;;
        *) exit 93 ;;
      esac
      if [ "${DUBLE_FALHA:-}" = "$tipo" ]; then
        printf 'tar: falha de escrita simulada\n' >&2
        exit 2
      fi
      comando="${comando//\/data/$dados}"
      comando="${comando//\/in/$entrada}"
      exec bash -c "$comando" "$@" ;;
  esac
  shift
done
exit 0
STUB
chmod +x "$WORK/bin/docker"
PATH="$WORK/bin:$PATH"

preparar() {
  rm -rf "$PROJ" "$WORK/sessoes"
  rm -f "$WORK/banco-escrito" "$WORK/crm-paused"
  mkdir -p "$PROJ/backups" "$PROJ/.runtime/supabase/volumes/storage" "$WORK/sessoes"
  : > "$PROJ/docker-compose.prod.yml"
  mkdir -p "$PROJ/supabase"; : > "$PROJ/supabase/baseline.sql"
  printf '%s\n' 'SINGLE_SERVER="1"' \
    'SUPABASE_DB_URL="postgresql://postgres@db.exemplo:5432/postgres"' \
    'NEXT_PUBLIC_SUPABASE_URL="https://exemplo.supabase.co"' > "$PROJ/.env"
  printf 'sessão anterior\n' > "$WORK/sessoes/anterior"
  printf 'anexo anterior\n' > "$PROJ/.runtime/supabase/volumes/storage/anterior"
  printf '%s\n' 'COPY public.contacts (id) FROM stdin;' \
    '11111111-1111-1111-1111-111111111111' '\.' | gzip > "$DUMP"
  cp "$WORK/valido.tgz" "$WAHA"
  cp "$WORK/valido.tgz" "$STORAGE"
  : > "$DUBLE_LOG"
}

incluir_metadados_storage() {
  printf '%s\n' 'COPY storage.buckets (id) FROM stdin;' fotos documentos '\.' \
    'COPY "storage"."objects" (id, bucket_id, name) FROM stdin;' \
    $'22222222-2222-2222-2222-222222222222\tfotos\tanexo' '\.' | gzip >> "$DUMP"
}

conferencia_storage_antes_do_baseline() {
  awk '
    /\/\*conf-storage\*\// { if (baseline) exit 1; contagens++ }
    / -f \/b\.sql([[:space:]]|$)/ { baseline = 1 }
    END { if (!baseline || contagens != 2) exit 1 }
  ' "$DUBLE_LOG"
}

rodar() {
  RC=0
  ( cd "$PROJ" && printf 'RESTAURAR\n' \
      | DUBLE_FALHA="${1:-}" bash "$KIT_DIR/restore.sh" "${2:-backups/db-20261026-030000.sql.gz}" \
    ) > "$WORK/saida" 2>&1 || RC=$?
}

corromper_crc() {
  local tamanho pos byte
  tamanho="$(wc -c < "$1")"
  pos=$((tamanho - 8))
  byte="$(od -An -tu1 -j "$pos" -N1 "$1")"
  printf "\\$(printf '%03o' "$((byte ^ 255))")" \
    | dd of="$1" bs=1 seek="$pos" conv=notrunc 2>/dev/null
}

recusa_antes_de_escrever() {
  local caso="$1" arquivo="$2"
  rodar "" "${3:-}"
  check "$caso: sai com erro" test "$RC" -ne 0
  check "$caso: nomeia o arquivo recusado" contem "$WORK/saida" "$arquivo"
  check "$caso: não chama Docker nem psql" test ! -s "$DUBLE_LOG"
  check "$caso: preserva as sessões anteriores" contem "$WORK/sessoes/anterior" 'sessão anterior'
  check "$caso: preserva os anexos anteriores" contem "$PROJ/.runtime/supabase/volumes/storage/anterior" 'anexo anterior'
}

echo 'arquivos presentes são conferidos antes de qualquer restauração:'
preparar
corromper_crc "$DUMP"
recusa_antes_de_escrever 'dump com CRC inválido' 'db-20261026-030000.sql.gz'

preparar
dd if="$DUMP" of="$WORK/cortado" bs=1 count=20 2>/dev/null
mv "$WORK/cortado" "$DUMP"
recusa_antes_de_escrever 'dump truncado' 'db-20261026-030000.sql.gz'

for tipo in waha storage; do
  preparar
  arquivo="$PROJ/backups/$tipo-20261026-030000.tgz"
  corromper_crc "$arquivo"
  recusa_antes_de_escrever "$tipo com CRC inválido" "$tipo-20261026-030000.tgz"

  preparar
  dd if="$arquivo" of="$WORK/cortado" bs=1 count=20 2>/dev/null
  mv "$WORK/cortado" "$arquivo"
  recusa_antes_de_escrever "$tipo truncado" "$tipo-20261026-030000.tgz"

  preparar
  printf 'gzip íntegro, mas isto não é um tar\n' | gzip > "$arquivo"
  recusa_antes_de_escrever "$tipo com gzip válido e tar inválido" "$tipo-20261026-030000.tgz"
done

preparar
mkdir -p "$WORK/vazio"
tar czf "$WAHA" -C "$WORK/vazio" .
recusa_antes_de_escrever 'WAHA só com o diretório raiz' "${WAHA##*/}"

preparar
tar czf "$WAHA" -T /dev/null
recusa_antes_de_escrever 'WAHA sem entradas' "${WAHA##*/}"

echo 'controles: arquivos íntegros e snapshots opcionais ausentes:'
preparar
rodar
check 'arquivos íntegros: sai com zero' igual "$RC" 0
check 'arquivos íntegros: o banco é restaurado' test -f "$WORK/banco-escrito"
check 'arquivos íntegros: a sessão é extraída de verdade' contem "$WORK/sessoes/sessao" 'sessão do backup'
check 'arquivos íntegros: o anexo é extraído de verdade' contem "$PROJ/.runtime/supabase/volumes/storage/anexo" 'anexo do backup'
check 'arquivos íntegros: a sessão anterior é substituída' test ! -f "$WORK/sessoes/anterior"
check 'arquivos íntegros: o anexo anterior é substituído' test ! -f "$PROJ/.runtime/supabase/volumes/storage/anterior"

echo 'paired Storage archive with declared metadata (#6982):'
preparar
incluir_metadados_storage
DUBLE_STORAGE_OBJECTS=0 DUBLE_STORAGE_BUCKETS=1 DUBLE_CRM_NO_AR=1 rodar
check 'missing metadata: restores with the existing exit status' igual "$RC" 0
check 'missing metadata: the psql load error is visible' contem "$WORK/saida" 'permission denied for table objects'
check 'missing metadata: reports the object count' contem "$WORK/saida" 'storage.objects (esperado 1 linha(s), obtido 0)'
check 'missing metadata: reports the bucket count' contem "$WORK/saida" 'storage.buckets (esperado 2 linha(s), obtido 1)'
check 'missing metadata: both tables are counted before the baseline' conferencia_storage_antes_do_baseline
check 'missing metadata: the attachment archive still reaches disk' contem "$PROJ/.runtime/supabase/volumes/storage/anexo" 'anexo do backup'
check 'missing metadata: the app is restarted' contem "$DUBLE_LOG" 'up -d app'
check 'missing metadata: public/auth verification still reports only its tables' contem "$WORK/saida" '1 tabela(s) de public/auth conferidas contra os COPY do dump (1 linha(s))'
check 'missing metadata: no claim that errors cost no row' nao_contem "$WORK/saida" 'nenhum deles custou uma linha'
check 'missing metadata: no unqualified attachment success' nao_contem "$WORK/saida" '✓ anexos restaurados'
check 'missing metadata: the final attachment status explains the distinction' contem "$WORK/saida" 'Os arquivos dos anexos foram extraídos, mas os metadados do Storage não conferem'

preparar
incluir_metadados_storage
rodar
check 'matching metadata: both counts are checked' conferencia_storage_antes_do_baseline
check 'matching metadata: keeps the attachment success message' contem "$WORK/saida" '✓ anexos restaurados'

preparar
incluir_metadados_storage
DUBLE_STORAGE_OBJECTS=error rodar
check 'unavailable metadata count: still restores with zero exit status' igual "$RC" 0
check 'unavailable metadata count: warns instead of asserting success' contem "$WORK/saida" 'storage.objects (esperado 1 linha(s), obtido: contagem indisponível)'
check 'unavailable metadata count: no unqualified attachment success' nao_contem "$WORK/saida" '✓ anexos restaurados'

preparar
incluir_metadados_storage
rm -f "$STORAGE"
rodar
check 'single-server without paired archive: no metadata check' nao_contem "$DUBLE_LOG" '/*conf-storage*/'
check 'single-server without paired archive: restores with zero exit status' igual "$RC" 0

# The backup script can allocate a numeric suffix when a timestamp repeats.
# The restore must still find both companion snapshots by the full identifier.
preparar
mv "$DUMP" "${DUMP%.sql.gz}-1.sql.gz"
mv "$WAHA" "${WAHA%.tgz}-1.tgz"
mv "$STORAGE" "${STORAGE%.tgz}-1.tgz"
rodar "" "${DUMP%.sql.gz}-1.sql.gz"
check 'timestamp suffix: restore succeeds' igual "$RC" 0
check 'timestamp suffix: the matching WhatsApp snapshot is restored' contem "$WORK/sessoes/sessao" 'sessão do backup'
check 'timestamp suffix: the matching Storage snapshot is restored' contem "$PROJ/.runtime/supabase/volumes/storage/anexo" 'anexo do backup'

preparar
mv "$PROJ/backups" "$PROJ/db-backups"
rodar "" "$PROJ/db-backups/${DUMP##*/}"
check 'pasta db-backups: sai com zero' igual "$RC" 0
check 'pasta db-backups: restaura a sessão ao lado do dump' contem "$WORK/sessoes/sessao" 'sessão do backup'
check 'pasta db-backups: restaura o anexo ao lado do dump' contem "$PROJ/.runtime/supabase/volumes/storage/anexo" 'anexo do backup'

preparar
mv "$PROJ/backups" "$PROJ/db-backups"
corromper_crc "$PROJ/db-backups/${WAHA##*/}"
recusa_antes_de_escrever 'WAHA corrompido na pasta db-backups' "${WAHA##*/}" "db-backups/${DUMP##*/}"

preparar
rm -f "$WAHA" "$STORAGE"
rodar
check 'sem snapshots opcionais: sai com zero' igual "$RC" 0
check 'sem snapshots opcionais: restaura o banco' test -f "$WORK/banco-escrito"
check 'sem snapshot Storage: mantém o aviso de anexos ausentes' contem "$WORK/saida" 'os ANEXOS não'
check 'sem snapshots opcionais: não limpa sessões' test -f "$WORK/sessoes/anterior"
check 'sem snapshots opcionais: não limpa anexos' test -f "$PROJ/.runtime/supabase/volumes/storage/anterior"

preparar
mkdir -p "$WORK/vazio"
tar czf "$STORAGE" -C "$WORK/vazio" .
rodar
check 'Storage vazio mas íntegro continua sendo restaurável' igual "$RC" 0

# Um tar sem entradas também é válido. O padding pode continuar depois do
# marcador de fim: quem lista o arquivo pode parar ali, mas a conferência não
# pode matar o gunzip com SIGPIPE e recusar um backup íntegro por causa disso.
preparar
{
  tar cf - -T /dev/null
  dd if=/dev/zero bs=1024 count=1024 2>/dev/null
} | gzip > "$STORAGE"
rodar
check 'tar sem entradas com padding longo continua sendo restaurável' igual "$RC" 0

preparar
printf 'SINGLE_SERVER="0"\n' >> "$PROJ/.env"
printf 'snapshot local alheio ao modo nuvem\n' > "$STORAGE"
incluir_metadados_storage
rodar
check 'modo nuvem não exige o snapshot Storage local' igual "$RC" 0
check 'modo nuvem não altera o Storage local' test -f "$PROJ/.runtime/supabase/volumes/storage/anterior"
check 'cloud mode: no local metadata check' nao_contem "$DUBLE_LOG" '/*conf-storage*/'

echo 'erro de extração depois do pré-voo não termina verde:'
for tipo in waha storage; do
  preparar
  rodar "$tipo"
  check "$tipo: falha de extração sai com erro" test "$RC" -ne 0
  check "$tipo: diz que o banco JÁ foi restaurado" contem "$WORK/saida" 'O banco JÁ foi restaurado'
  check "$tipo: não manda repetir o restore sobre o banco populado" contem "$WORK/saida" 'repetir este script não restaura por cima do banco'
  check "$tipo: não chega à instrução final de ligar o sistema" nao_contem "$WORK/saida" 'Para ligar:'
done

echo 'regras de acesso pendentes: o que veio no backup volta mesmo assim, e a saída é erro:'
preparar
export DUBLE_ACESSO='fn_de_exemplo(uuid)'
rodar
unset DUBLE_ACESSO
check 'acesso pendente: sai com erro' test "$RC" -ne 0
check 'acesso pendente: não anuncia o banco restaurado' nao_contem "$WORK/saida" '✓ banco restaurado'
check 'acesso pendente: a sessão volta (o script não roda de novo)' contem "$WORK/sessoes/sessao" 'sessão do backup'
check 'acesso pendente: o anexo volta' contem "$PROJ/.runtime/supabase/volumes/storage/anexo" 'anexo do backup'
check 'acesso pendente: não chega à instrução de ligar o sistema' nao_contem "$WORK/saida" 'Para ligar:'
for tipo in waha storage; do
  preparar
  export DUBLE_ACESSO='fn_de_exemplo(uuid)'
  rodar "$tipo"
  unset DUBLE_ACESSO
  check "acesso pendente e falha em $tipo: sai com erro" test "$RC" -ne 0
  check "acesso pendente e falha em $tipo: ainda mostra o passo que conclui a etapa" \
    contem "$WORK/saida" 'bash hostgator-setup-kit/update.sh --to'
done

[ "$FAILS" -eq 0 ] || { echo "✖ $FAILS falha(s)" >&2; exit 1; }
echo 'ok: restore confere arquivos antes de escrever e falha alto na extração'
