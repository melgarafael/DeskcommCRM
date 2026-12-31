#!/usr/bin/env bash
# Exercise the complete healthcheck with healthy application probes and independently stalled email checks.
set -eu

kit="$(cd "$(dirname "$0")/../../hostgator-setup-kit" && pwd)"
work="$(mktemp -d)"
trap 'rm -r "$work"' EXIT
mkdir "$work/bin"
EMAIL_PROBE_TIMEOUT="$(command -v timeout)"
export EMAIL_PROBE_TIMEOUT
cat > "$work/bin/timeout" <<'SH'
#!/usr/bin/env bash
# Use the actual process-group timeout, with shorter deadlines for the fixture.
case "$1" in
  -k) shift 3; exec "$EMAIL_PROBE_TIMEOUT" -k 1 1 "$@" ;;
  *)  shift; exec "$EMAIL_PROBE_TIMEOUT" 1 "$@" ;;
esac
SH
cat > "$work/bin/docker" <<'SH'
#!/usr/bin/env bash
set -eu
stall() {
  # Keep both the test client and its subprocess alive until the kill-after deadline.
  trap '' TERM
  sleep 20
}
case " $* " in
  *"/api/v1/health"*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;;
  *"/email-templates/confirmation"*)
    echo template >> "$EMAIL_PROBE_TRACE"
    [[ "$EMAIL_PROBE_CASE" != template ]] || stall
    echo 'token_hash={{ .TokenHash }}' ;;
  " ps "*)
    echo list >> "$EMAIL_PROBE_TRACE"
    [[ "$EMAIL_PROBE_CASE" != list ]] || stall
    echo auth ;;
  " inspect "*)
    echo inspect >> "$EMAIL_PROBE_TRACE"
    [[ "$EMAIL_PROBE_CASE" != inspect ]] || stall
    echo 'GOTRUE_MAILER_TEMPLATES_CONFIRMATION=http://app:3000/email-templates/confirmation' ;;
esac
SH
printf '#!/bin/sh\nexit 1\n' > "$work/bin/crontab"
chmod +x "$work/bin/"*
printf 'services:\n  app:\n    image: example\n' > "$work/docker-compose.prod.yml"
export EMAIL_PROBE_TRACE="$work/trace"
cd "$work"

for EMAIL_PROBE_CASE in template list inspect success cloud; do
  export EMAIL_PROBE_CASE
  supabase=https://supabase.example.test
  [[ "$EMAIL_PROBE_CASE" != cloud ]] || supabase=https://example.supabase.co
  printf 'NEXT_PUBLIC_SUPABASE_URL=%s\nWAHA_IMAGE=unused\n' "$supabase" > .env
  : > "$EMAIL_PROBE_TRACE"
  if ! "$EMAIL_PROBE_TIMEOUT" -k 1 6 env PATH="$work/bin:$PATH" bash "$kit/healthcheck.sh" > output 2>&1; then
    cat output >&2
    echo "Healthcheck did not complete successfully for $EMAIL_PROBE_CASE" >&2
    exit 1
  fi
  grep -qF 'app saudável' output
  grep -qF 'TLS do banco (Supabase)' output
  case "$EMAIL_PROBE_CASE" in
    template) grep -qF 'o app não serviu /email-templates/confirmation' output ;;
    list|inspect) grep -qF 'Não foi possível conferir' output ;;
    success) grep -qF 'GoTrue (auth) busca o molde do app' output ;;
    cloud) test ! -s "$EMAIL_PROBE_TRACE" ;;
  esac
  echo "ok — $EMAIL_PROBE_CASE"
done
