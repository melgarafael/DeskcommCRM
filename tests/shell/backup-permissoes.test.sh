#!/usr/bin/env bash
# Prova de que o backup.sh guarda o que salva só para o dono: todo arquivo de
# backup 600 e a pasta backups/ 700, QUALQUER que seja o umask de quem chama.
#
#   bash tests/shell/backup-permissoes.test.sh
#
# O defeito, medido numa VPS (PR 4, #2524): com umask 022 o dump do banco saía
# 644 e a pasta 755; e a sessão do WhatsApp (waha-*.tgz) e os anexos dos
# clientes (storage-*.tgz) saíam 644 MESMO com umask 077 — o `tar` deles roda
# dentro de um contêiner alpine, que nasce com o umask PRÓPRIO (022) e não herda
# o do host. A sessão do WhatsApp é o pareamento do número inteiro: quem a lê
# fala em nome da empresa.
#
# O dublê de docker reproduz a semântica que importa: EXECUTA o comando do
# contêiner com umask 022 (o padrão de uma imagem alpine), com /data trocado
# pela pasta montada. E RECUSA montagem gravável: o contêiner roda como root, e
# o que ele grava numa pasta do host nasce root:root — quem roda o backup pelo
# grupo docker, sem ser root, não lê o próprio snapshot (o `tar_tem_sessao` o
# daria por vazio e o apagaria). O snapshot tem de sair pela saída padrão e
# nascer no host, do umask e do dono de quem chamou. Nada aqui toca o docker de
# verdade nem o stack do CRM.
set -uo pipefail
unset COMPOSE_PROJECT_NAME

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
KIT_DIR="$ROOT/hostgator-setup-kit"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
case "$WORK" in *"/data"*) echo "WORK ($WORK) colide com a troca de caminho do dublê" >&2; exit 2 ;; esac

FAILS=0
check() {  # check <descrição> <comando...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}
modo() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
modo_e() {  # modo_e <arquivo> <modo esperado>
  local m; m="$(modo "$1")"
  [ "$m" = "$2" ] || { printf '    %s: esperado %s, veio %s\n' "${1##*/}" "$2" "$m"; return 1; }
}
tar_legivel() { tar -tzf "$1" >/dev/null; }
nao_contem() { ! grep -qF -- "$2" "$1"; }

# ── Dublê de docker ──────────────────────────────────────────────────────────
export SESSOES="$WORK/volume-waha"
mkdir -p "$WORK/bin" "$SESSOES/noweb"
head -c 4096 /dev/urandom > "$SESSOES/noweb/waha.sqlite3"
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -uo pipefail
case " $* " in *" run "*) ;; *) exit 0 ;; esac          # compose ps/inspect: nada a dizer
case " $* " in *" pg_dump "*) echo "-- dump"; exit 0 ;; esac
shift                                                     # "run"
declare -A monta=()
while [ $# -gt 0 ]; do
  case "$1" in
    --rm|-i) shift ;;
    -e|--network) shift 2 ;;
    -v) case "$2" in *:ro) ;; *) echo "dublê: montagem gravável '$2' — o que o contêiner (root) grava ali nasce root:root, ilegível para quem chamou sem ser root" >&2; exit 1 ;; esac
        m="${2%:ro}"; destino="${m##*:}"; origem="${m%:*}"
        case "$origem" in
          "$STORAGE_DIR") mkdir -p "$origem" ;; # -v cria a origem ausente no host
          /*) ;;
          *) origem="$SESSOES" ;; # volume nomeado
        esac
        monta["$destino"]="$origem"; shift 2 ;;
    --mount)
        case "$2" in
          type=bind,\"source=*\",target=/data,readonly) ;;
          *) echo "dublê: montagem dos anexos inválida ou gravável" >&2; exit 125 ;;
        esac
        origem="${2#type=bind,\"source=}"
        origem="${origem%\",target=/data,readonly}"
        origem="${origem//\"\"/\"}"
        [ -d "$origem" ] || { echo "bind source path does not exist: $origem" >&2; exit 125; }
        if [ -n "${CORRUPTED_STORAGE:-}" ]; then cat "$CORRUPTED_STORAGE"; exit 0; fi
        monta[/data]="$origem"; shift 2 ;;
    *) break ;;
  esac
done
shift                                                     # a imagem
cmd=()
for a in "$@"; do
  [ -n "${monta[/data]:-}" ] && a="${a//\/data/${monta[/data]}}"
  cmd+=("$a")
done
# O contêiner nasce com o umask da imagem, não o de quem chamou o docker.
( umask 022; "${cmd[@]}" )
STUB
chmod +x "$WORK/bin/docker"
PATH="$WORK/bin:$PATH"

# Uma instalação single-server falsa: os três tipos de arquivo saem num backup só.
PROJ="$WORK/root/Deskcomm CRM, cliente"
export STORAGE_DIR="$PROJ/.runtime/supabase/volumes/storage"
mkdir -p "$STORAGE_DIR/stub"
printf 'foto' > "$STORAGE_DIR/stub/anexo.jpg"
: > "$PROJ/docker-compose.prod.yml"
printf '%s\n' 'SINGLE_SERVER="1"' 'SUPABASE_DB_URL="postgresql://postgres:x@supabase-db:5432/postgres"' > "$PROJ/.env"

for mascara in 022 077; do
  echo "backup.sh chamado com umask $mascara:"
  rm -rf "$PROJ/backups"
  mkdir -p "$PROJ/backups"; chmod 755 "$PROJ/backups"   # a pasta que um backup antigo deixou
  ( umask "$mascara"; cd "$PROJ" && bash "$KIT_DIR/backup.sh" ) > "$WORK/saida-$mascara.txt" 2>&1; rc=$?
  check "o backup termina bem" test "$rc" -eq 0
  [ "$rc" -eq 0 ] || sed 's/^/    | /' "$WORK/saida-$mascara.txt"
  check "a pasta backups/ é 700" modo_e "$PROJ/backups" 700
  for tipo in db-'*'.sql.gz waha-'*'.tgz storage-'*'.tgz; do
    arq="$(ls "$PROJ"/backups/$tipo 2>/dev/null | head -1 || true)"
    if [ -z "$arq" ]; then check "$tipo existe" false; continue; fi
    check "${tipo%%-*} é 600" modo_e "$arq" 600
  done
done

# Pasta onde o `chmod` não pega (CIFS/NFS, BACKUP_DIR customizado): o backup é
# o passo que o update.sh exige antes de mexer em produção, e abortar aqui
# derrubaria a atualização inteira por causa do modo de uma PASTA — os arquivos
# já nascem 600. O backup segue e avisa.
echo "backup.sh numa pasta que não aceita chmod:"
CHMOD_REAL="$(command -v chmod)"
mkdir -p "$WORK/bin-chmod"
cat > "$WORK/bin-chmod/chmod" <<STUB
#!/usr/bin/env bash
[ "\${!#}" = "$PROJ/backups" ] && { echo "chmod: Operation not permitted" >&2; exit 1; }
exec "$CHMOD_REAL" "\$@"
STUB
"$CHMOD_REAL" +x "$WORK/bin-chmod/chmod"
rm -rf "$PROJ/backups"; mkdir -p "$PROJ/backups"
( cd "$PROJ" && PATH="$WORK/bin-chmod:$PATH" bash "$KIT_DIR/backup.sh" ) > "$WORK/saida-chmod.txt" 2>&1; rc=$?
check "o backup termina bem" test "$rc" -eq 0
check "e avisa que a pasta ficou como estava" grep -q "não consegui fechar a pasta" "$WORK/saida-chmod.txt"
arq="$(ls "$PROJ"/backups/waha-*.tgz 2>/dev/null | head -1 || true)"
if [ -n "$arq" ]; then check "a sessão do WhatsApp sai 600 mesmo assim" modo_e "$arq" 600; else check "waha-*.tgz existe" false; fi

echo 'origem dos anexos em uma instalação single-server:'
mv "$STORAGE_DIR" "$WORK/storage-com-anexo"
mkdir "$STORAGE_DIR"
( cd "$PROJ" && BACKUP_DIR="$WORK/backup-vazio" bash "$KIT_DIR/backup.sh" ) > "$WORK/saida-vazio.txt" 2>&1; rc=$?
check 'Storage existente e vazio: o backup termina bem' test "$rc" -eq 0
check 'Storage existente e vazio: o arquivo é um tar legível' tar_legivel "$WORK"/backup-vazio/storage-*.tgz

rmdir "$STORAGE_DIR"
( cd "$PROJ" && BACKUP_DIR="$WORK/backup-sem-storage" bash "$KIT_DIR/backup.sh" ) > "$WORK/saida-sem-storage.txt" 2>&1; rc=$?
check 'Storage ausente: o backup sai com erro' test "$rc" -ne 0
check 'Storage ausente: o backup não cria a origem vazia' test ! -e "$STORAGE_DIR"
check 'Storage ausente: o backup não publica snapshot dos anexos' test -z "$(find "$WORK/backup-sem-storage" -name '*storage-*.tgz*' -print)"
check 'Storage ausente: explica que o backup está incompleto' grep -qF 'este backup NÃO está completo' "$WORK/saida-sem-storage.txt"
check 'Storage ausente: não anuncia conclusão' nao_contem "$WORK/saida-sem-storage.txt" 'backup concluído'

echo 'Storage archive damaged despite a successful transport:'
mkdir -p "$STORAGE_DIR" "$WORK/backup-corrupted-storage"
printf 'example attachment' > "$STORAGE_DIR/file.txt"
tar czf "$WORK/valid-storage.tgz" -C "$STORAGE_DIR" .
size="$(wc -c < "$WORK/valid-storage.tgz")"
dd if="$WORK/valid-storage.tgz" of="$WORK/corrupted-storage.tgz" bs=1 count="$((size - 4))" 2>/dev/null
old_storage="$WORK/backup-corrupted-storage/storage-20260101-000000.tgz"
cp "$WORK/valid-storage.tgz" "$old_storage"
touch -d '5 days ago' "$old_storage"
( cd "$PROJ" && CORRUPTED_STORAGE="$WORK/corrupted-storage.tgz" BACKUP_KEEP=1 \
  BACKUP_DIR="$WORK/backup-corrupted-storage" bash "$KIT_DIR/backup.sh" ) > "$WORK/saida-corrupted-storage.txt" 2>&1; rc=$?
check 'corrupt mandatory Storage snapshot: fails the backup' test "$rc" -ne 0
check 'corrupt mandatory Storage snapshot: previous valid archive survives' gzip -t "$old_storage"
check 'corrupt mandatory Storage snapshot: only the previous archive remains' test "$(find "$WORK/backup-corrupted-storage" -name 'storage-*.tgz' -print)" = "$old_storage"
check 'corrupt mandatory Storage snapshot: no temporary archive remains' test -z "$(find "$WORK/backup-corrupted-storage" -name '*.parcial' -print)"
check 'corrupt mandatory Storage snapshot: explains that backup is incomplete' grep -qF 'este backup NÃO está completo' "$WORK/saida-corrupted-storage.txt"
check 'corrupt mandatory Storage snapshot: does not report success' nao_contem "$WORK/saida-corrupted-storage.txt" 'backup concluído'

# O outro backup do repositório: scripts/backup-db.sh (o "Backup diário" do
# docs/deploy-selfhost) chama o pg_dump do host, e o dump seguia o umask de
# quem chama — no cron, 022 → 644, pasta nova 755.
echo "scripts/backup-db.sh chamado com umask 022:"
mkdir -p "$WORK/bin-pg"
cat > "$WORK/bin-pg/pg_dump" <<'STUB'
#!/usr/bin/env bash
for a in "$@"; do
  case "$a" in --file=*) printf '%s\n' "${TEST_DUMP_CONTENT:--- dump}" > "${a#--file=}" ;; esac
done
exit "${TEST_DUMP_STATUS:-0}"
STUB
cat > "$WORK/bin-pg/date" <<'STUB'
#!/usr/bin/env bash
echo '20261205T010203Z'
STUB
chmod +x "$WORK/bin-pg/pg_dump" "$WORK/bin-pg/date"
( umask 022; PATH="$WORK/bin-pg:$PATH" SUPABASE_DB_URL="postgresql://postgres:x@localhost:5432/postgres" \
    bash "$ROOT/scripts/backup-db.sh" "$WORK/dumps" ) > "$WORK/saida-db.txt" 2>&1; rc=$?
check "o backup termina bem" test "$rc" -eq 0
[ "$rc" -eq 0 ] || sed 's/^/    | /' "$WORK/saida-db.txt"
check "a pasta nova é 700" modo_e "$WORK/dumps" 700
arq="$(ls "$WORK"/dumps/deskcomm-*.dump 2>/dev/null | head -1 || true)"
if [ -n "$arq" ]; then check "o dump é 600" modo_e "$arq" 600; else check "deskcomm-*.dump existe" false; fi

# Simulate a retry within the same second that fails after writing part of its output.
PATH="$WORK/bin-pg:$PATH" SUPABASE_DB_URL="postgresql://localhost/example" \
  TEST_DUMP_CONTENT="incomplete" TEST_DUMP_STATUS=7 \
  bash "$ROOT/scripts/backup-db.sh" "$WORK/dumps" > "$WORK/retry.log" 2>&1
check "the backup propagates pg_dump's failure" test "$?" -eq 7
check "a failed retry preserves the completed archive" grep -Fxq -- "-- dump" "$arq"
check "no temporary archive remains after failure" test "$(find "$WORK/dumps" -type f | wc -l)" -eq 1

[ "$FAILS" -eq 0 ] || { echo "✖ $FAILS falha(s)" >&2; exit 1; }
echo 'ok: backup.sh e backup-db.sh guardam banco, sessão do WhatsApp e anexos só para o dono, qualquer que seja o umask'
