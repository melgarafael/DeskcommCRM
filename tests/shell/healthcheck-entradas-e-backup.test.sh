#!/usr/bin/env bash
# O healthcheck mostra a assinatura do webhook do WhatsApp e a idade do último backup.
#
#   bash tests/shell/healthcheck-entradas-e-backup.test.sh
#
# Por que estas duas seções existem: o webhook `/api/v1/webhooks/waha/<token>` aceita
# entrega sem assinatura por default (proposital — o WAHA community não assina sem
# `WHATSAPP_HOOK_HMAC_KEY`), e a barreira que sobra é o token no caminho; já o backup
# que parou de rodar não faz barulho nenhum, porque o erro do `backup.sh` cai no
# `>/dev/null` do cron. Nos dois casos o dono não tinha onde olhar.
#
# Nada aqui encosta na máquina: `docker` e `crontab` são dublês, e o projeto é um
# diretório temporário.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
KIT_REAL="$(cd "$REPO_ROOT/hostgator-setup-kit" && pwd)"
FAILS=0

check() {  # check <descrição> <comando...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/bin"
printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/bin/docker"
# Sem cron do agente: é o ramo mais curto, e não é o assunto deste teste.
printf '#!/usr/bin/env bash\nexit 1\n' > "$WORK/bin/crontab"
chmod +x "$WORK/bin/docker" "$WORK/bin/crontab"

PROJ="$WORK/projeto"
mkdir -p "$PROJ"
printf 'services:\n  app:\n    image: x\n' > "$PROJ/docker-compose.prod.yml"
printf 'APP_IMAGE=exemplo/deskcommcrm:1.0.0\nNEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br\n' > "$PROJ/.env"

saida() {
  ( cd "$PROJ" && env -i PATH="$WORK/bin:$PATH" HOME="$WORK" bash "$KIT_REAL/healthcheck.sh" ) 2>&1
}
contem() { printf '%s' "$1" | grep -qF -- "$2"; }
nao_contem() { ! printf '%s' "$1" | grep -qF -- "$2"; }

echo "── 1. sem a variável: diz que entrega sem assinatura é aceita, e onde olhar"
s="$(saida)"
check "mostra a seção de entradas de fora" contem "$s" "Entradas de fora (webhook do WhatsApp)"
check "diz que entrega sem assinatura é aceita" contem "$s" "é aceita: hoje a barreira é o token do caminho"
check "aponta a tela que mostra o estado real" contem "$s" "/admin/sistema"
check "avisa que ligar sem o outro lado para a ingestão" contem "$s" "a ingestão para"

echo "── 2. com WAHA_WEBHOOK_REQUIRE_SIGNATURE=true: uma linha só, sem o sermão"
printf 'WAHA_WEBHOOK_REQUIRE_SIGNATURE=true\n' >> "$PROJ/.env"
s="$(saida)"
check "diz que só aceita assinatura válida" contem "$s" "só aceita entrega com assinatura válida"
check "não repete o aviso de entrega aceita" nao_contem "$s" "é aceita: hoje a barreira"

echo "── 3. sem pasta de backups"
s="$(saida)"
check "mostra a seção de backups" contem "$s" "Backups"
check "diz que não há pasta" contem "$s" "não há pasta de backups"

echo "── 4. pasta existe e está vazia"
mkdir -p "$PROJ/backups"
s="$(saida)"
check "diz que nenhum dump existe" contem "$s" "nenhum dump do banco"
check "manda rodar o backup" contem "$s" "bash hostgator-setup-kit/backup.sh"

echo "── 5. dump fresco (menos de 1h) e um segundo guardado"
printf 'x' > "$PROJ/backups/db-20260101-000000.sql.gz"
printf 'x' > "$PROJ/backups/db-20260101-010000.sql.gz"
s="$(saida)"
check "diz que o último é de menos de 1h" contem "$s" "último dump do banco: menos de 1h atrás"
check "conta os guardados" contem "$s" "2 guardados"
check "não avisa que parou de rodar" nao_contem "$s" "parou de rodar"

echo "── 6. dump velho (5 dias): backup parou de rodar"
touch -d '5 days ago' "$PROJ/backups/db-20260101-000000.sql.gz" "$PROJ/backups/db-20260101-010000.sql.gz"
s="$(saida)"
check "diz que é mais velho que 48h" contem "$s" "é mais velho que 48h"
check "diz que o backup parou" contem "$s" "parou de rodar"

echo "── 6b. BACKUP_DIR no .env: olha a pasta onde o backup.sh grava, não o default"
mkdir -p "$WORK/fora"
printf 'x' > "$WORK/fora/db-20260101-020000.sql.gz"
printf 'BACKUP_DIR=%s\n' "$WORK/fora" >> "$PROJ/.env"
s="$(saida)"
check "acha o dump fresco na pasta do BACKUP_DIR" contem "$s" "último dump do banco: menos de 1h atrás"
check "não acusa backup parado" nao_contem "$s" "parou de rodar"

echo "── 6c. single-server: the latest database dump must have its own Storage companion"
# A previous Storage snapshot does not complete the newest DB-only backup.
# Both are in the custom backup directory and the latest dump has a numeric
# suffix (the diagnostic must preserve the complete identifier).
printf 'SINGLE_SERVER=1\n' >> "$PROJ/.env"
printf 'older archive' > "$WORK/fora/storage-20260101-020000.tgz"
printf 'new dump' > "$WORK/fora/db-20260101-020000-1.sql.gz"
touch -d '2 minutes ago' "$WORK/fora/db-20260101-020000.sql.gz"
s="$(saida)"
check "warns the newest Storage companion is missing" contem "$s" "storage-20260101-020000-1.tgz"
check "warns that attachments are missing from this backup" contem "$s" "os anexos deste backup não estão disponíveis"
check "suggests running backup again" contem "$s" "bash hostgator-setup-kit/backup.sh"

# An empty file is incomplete, while a genuine tar.gz of an empty directory
# still contains tar and gzip metadata and must not trigger this check.
: > "$WORK/fora/storage-20260101-020000-1.tgz"
s="$(saida)"
check "also warns about a zero-byte Storage snapshot" contem "$s" "os anexos deste backup não estão disponíveis"
mkdir "$WORK/vazio"
tar czf "$WORK/fora/storage-20260101-020000-1.tgz" -C "$WORK/vazio" .
s="$(saida)"
check "matching snapshot of empty Storage is accepted" nao_contem "$s" "os anexos deste backup não estão disponíveis"

printf 'SINGLE_SERVER=0\n' >> "$PROJ/.env"
: > "$WORK/fora/storage-20260101-020000-1.tgz"
s="$(saida)"
check "cloud deployments do not expect local Storage snapshots" nao_contem "$s" "os anexos deste backup não estão disponíveis"

echo "── 7. as seções novas não mexem no código de saída (quem manda é a saúde do app)"
( cd "$PROJ" && env -i PATH="$WORK/bin:$PATH" HOME="$WORK" bash "$KIT_REAL/healthcheck.sh" ) >/dev/null 2>&1
rc=$?
check "sem app saudável o código continua 1" test "$rc" -eq 1

echo
if [ "$FAILS" -eq 0 ]; then echo "ok — todas as verificações passaram"; else echo "FALHOU: $FAILS verificação(ões)"; exit 1; fi
