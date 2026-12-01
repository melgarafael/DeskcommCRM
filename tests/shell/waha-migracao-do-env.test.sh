#!/usr/bin/env bash
# A troca do WAHA no .env de quem já instalou (`migrar_waha_do_env`, chamada por
# `gravar_imagens`) não pode deixar ninguém na 2026.7.2 — Node 24.11.1, vulnerável
# ao CVE-2026-111497 (Node2Shell) — sem dar por isso. Prova, com `.env` de teste:
#   1. um .env com CRLF é migrado, e o resto do arquivo fica intacto;
#   2. antes da troca há cópia `.env.bak-<AAAAMMDD-HHMMSS>`, modo 600, igual ao original;
#   3. um pino 2026.7.2 do produto que sobra (formato que a troca não sabe reescrever)
#      vira erro != 0 com aviso, e o conteúdo do .env nunca é impresso;
#   4. WAHA Plus e escolhas do operador ficam intactos e sem erro.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMMON="$ROOT/hostgator-setup-kit/_common.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
printf '%s\n' '#!/usr/bin/env bash' 'printf "%s\n" "${FAKE_ARCH:-x86_64}"' > "$TMP/bin/uname"
chmod +x "$TMP/bin/uname"

AMD='devlikeapro/waha:latest-2026.10.1@sha256:2fc1787ddbd343ed2e7d59482846d1b22aa5ca134e29aa8d42d0e88c54e24779'
ARM='devlikeapro/waha:noweb-arm-2026.10.1@sha256:fce6ae58ba819221521b2673704ef9e6d87f98571d67daec62eb737edd77c2c9'
SEGREDO='segredo-de-teste-nao-pode-aparecer'
fail=0
ok()  { printf '  ✓ %s\n' "$1"; }
bad() { printf '  ✗ %s\n' "$1"; fail=1; }
check() { local nome="$1"; shift; if "$@"; then ok "$nome"; else bad "$nome"; fi; }

# migrar <arquitetura> <dir> → roda a função num processo próprio; RC e saída em <dir>
migrar() {
  ( cd "$2" && env FAKE_ARCH="$1" PATH="$TMP/bin:$PATH" bash -c '. "$1"; migrar_waha_do_env .env' _ "$COMMON" ) \
    > "$2/saida" 2>&1
  echo $? > "$2/rc"
}
caso() {  # caso <nome> <conteúdo com \n e \r já expandidos> → dir
  local d="$TMP/$1"; mkdir -p "$d"; printf '%s' "$2" > "$d/.env"; chmod 640 "$d/.env"; printf '%s' "$d"
}
um_backup() { ls "$1"/.env.bak-* 2>/dev/null | head -1; }

echo '── 1. .env com CRLF é migrado (x86_64)'
D="$(caso crlf "$(printf 'SUPABASE_KEY=%s\r\n# comentario\r\nWAHA_IMAGE=devlikeapro/waha:latest-2026.7.2\r\nFOO="q z"\r\n' "$SEGREDO")")"
cp "$D/.env" "$TMP/crlf.original"
migrar x86_64 "$D"
check "sai com 0 (rc=$(cat "$D/rc"))" test "$(cat "$D/rc")" -eq 0
check "WAHA_IMAGE passa ao pino novo" grep -qxF "WAHA_IMAGE=$AMD" "$D/.env"
check "uma linha só de WAHA_IMAGE" test "$(grep -c 'WAHA_IMAGE' "$D/.env")" -eq 1
check "o resto do arquivo fica igual, CRLF incluído" \
  test "$(grep -v 'WAHA_IMAGE' "$D/.env")" = "$(grep -v 'WAHA_IMAGE' "$TMP/crlf.original")"
check "a troca é anunciada" grep -q 'WAHA atualizado para a versão fixada pelo produto' "$D/saida"

echo '── 2. backup antes da troca'
B="$(um_backup "$D")"
check "existe .env.bak-<AAAAMMDD-HHMMSS>" test -n "$B"
check "o nome segue o formato" bash -c '[[ "$(basename "$1")" =~ ^\.env\.bak-[0-9]{8}-[0-9]{6}$ ]]' _ "$B"
check "modo 600" test "$(stat -c '%a' "$B" 2>/dev/null || stat -f '%Lp' "$B")" = 600
check "conteúdo igual ao original (byte a byte)" cmp -s "$B" "$TMP/crlf.original"
check "a saída diz onde está a cópia" grep -qF "$(basename "$B")" "$D/saida"
check "a saída nunca mostra o conteúdo do .env" bash -c '! grep -qF "$1" "$2"' _ "$SEGREDO" "$D/saida"

echo '── 1b. CRLF em ARM64'
D="$(caso crlf-arm "$(printf 'WAHA_IMAGE=devlikeapro/waha:noweb-arm-2026.7.2\r\n')")"
migrar aarch64 "$D"
check "sai com 0" test "$(cat "$D/rc")" -eq 0
check "WAHA_IMAGE passa ao pino ARM64 novo" grep -qxF "WAHA_IMAGE=$ARM" "$D/.env"

echo '── 3. pino 2026.7.2 do produto que sobra → erro'
D="$(caso sobra "$(printf 'SUPABASE_KEY=%s\nexport WAHA_IMAGE=devlikeapro/waha:latest-2026.7.2\n' "$SEGREDO")")"
cp "$D/.env" "$TMP/sobra.original"
migrar x86_64 "$D"
check "sai com código != 0 (rc=$(cat "$D/rc"))" test "$(cat "$D/rc")" -ne 0
check "o aviso diz o que ficou" grep -q 'ainda aponta o WAHA para devlikeapro/waha:latest-2026.7.2' "$D/saida"
check "o aviso diz porquê (Node2Shell)" grep -q 'CVE-2026-111497' "$D/saida"
check "o aviso diz para onde trocar" grep -qF "$AMD" "$D/saida"
check "a saída nunca mostra o conteúdo do .env" bash -c '! grep -qF "$1" "$2"' _ "$SEGREDO" "$D/saida"
check "o .env fica intacto" cmp -s "$D/.env" "$TMP/sobra.original"

D="$(caso sobra-espacos "$(printf 'WAHA_IMAGE = "devlikeapro/waha:noweb-arm-2026.7.2"  # antigo\n')")"
migrar aarch64 "$D"
check "espaços à volta do = também sobram → erro" test "$(cat "$D/rc")" -ne 0

echo '── 4. escolhas do operador ficam intactas e sem erro'
for valor in 'devlikeapro/waha-plus:latest-2026.7.2' 'devlikeapro/waha:latest-2026.9.2' \
             'devlikeapro/waha:latest-2026.7.2@sha256:65e593e30bb702f891550b9da5d65e9e0eff8a926f5451fac6a582db84d3a323' "$AMD"; do
  D="$(caso "op-$RANDOM" "$(printf 'WAHA_IMAGE=%s\n' "$valor")")"
  migrar x86_64 "$D"
  check "x86_64 $valor: rc=0, intacto, sem backup" \
    bash -c 'test "$(cat "$1/rc")" -eq 0 && grep -qxF "WAHA_IMAGE=$2" "$1/.env" && ! ls "$1"/.env.bak-* >/dev/null 2>&1' _ "$D" "$valor"
done
D="$(caso comentado "$(printf '# WAHA_IMAGE=devlikeapro/waha:latest-2026.7.2\nWAHA_IMAGE=%s\n' "$AMD")")"
migrar x86_64 "$D"
check "linha comentada com o pino antigo não conta" test "$(cat "$D/rc")" -eq 0

echo
if [ "$fail" -ne 0 ]; then echo 'FALHOU'; exit 1; fi
echo 'OK — todas as provas passaram.'
