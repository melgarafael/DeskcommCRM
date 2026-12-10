#!/usr/bin/env bash
# Backup do Postgres (Supabase) do DeskcommCRM — schema public completo
# (CRM + harness do agente). Roda no host ou num cron da VPS:
#   0 3 * * * /path/repo/scripts/backup-db.sh /var/backups/deskcomm
# Requer: pg_dump no PATH (major compatível) e a conexão do DONO no .env/.env.local — com a do app o dump sai parcial e sai verde.
set -euo pipefail

DIR="${1:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

URL="${SUPABASE_DB_ADMIN_URL:-${SUPABASE_DB_URL:-}}"
if [ -z "$URL" ]; then
  for f in "$ROOT/.env.local" "$ROOT/.env"; do
    if [ -f "$f" ]; then
      URL=$(grep -E '^SUPABASE_DB_ADMIN_URL=' "$f" | head -1 | cut -d= -f2- || true)
      if [ -z "$URL" ]; then URL=$(grep -E '^SUPABASE_DB_URL=' "$f" | head -1 | cut -d= -f2- || true); fi
      [ -n "$URL" ] && break
    fi
  done
fi
[ -n "$URL" ] || { echo "FATAL: SUPABASE_DB_ADMIN_URL/SUPABASE_DB_URL ausente (env ou .env/.env.local)" >&2; exit 1; }

# O dump é o banco inteiro: só o dono lê. No cron o umask é 022 (dump 644).
umask 077
mkdir -p "$DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="$DIR/deskcomm-$STAMP.dump"
# Publish only after pg_dump succeeds. It can create its output before connecting.
PARTIAL=$(mktemp "$DIR/.deskcomm-$STAMP.XXXXXXXX")
trap 'rm -f -- "$PARTIAL"' EXIT
pg_dump "$URL" --format=custom --schema=public --no-owner --no-privileges --file="$PARTIAL"
mv -- "$PARTIAL" "$OUT"
trap - EXIT
echo "backup ok: $OUT ($(du -h "$OUT" | cut -f1))"

# retenção: apaga dumps mais velhos que RETENTION_DAYS
find "$DIR" -name 'deskcomm-*.dump' -mtime +"$RETENTION_DAYS" -delete
echo "retenção aplicada (${RETENTION_DAYS}d)"
