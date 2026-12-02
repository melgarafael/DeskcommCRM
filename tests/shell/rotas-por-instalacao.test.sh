#!/usr/bin/env bash
# Duas instalações na mesma VPS atrás do MESMO Traefik não podem ter
# rotas com o mesmo nome — as duas caem com 404. O nome
# da rota do app e da manutenção vem de TRAEFIK_ROTA ou do nome do projeto.
set -uo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
falhas=0
check() { local n="$1"; shift; if "$@"; then echo "✓ $n"; else echo "✗ $n"; falhas=1; fi; }
F="$RAIZ/docker-compose.traefik.yml"
M="$RAIZ/hostgator-setup-kit/manutencao.sh"
# Nenhum rótulo de rota/serviço/middleware com nome literal no app.
check "app: nenhuma rota com nome fixo" \
  bash -c "! grep -E 'traefik\.http\.(routers|services|middlewares)\.[a-z]' '$F'"
check "app: rótulos em lista (o Compose só troca variável no valor)" \
  grep -q '      - "traefik.http.routers.${TRAEFIK_ROTA:-${COMPOSE_PROJECT_NAME}}.rule=' "$F"
check "manutenção: rota com o nome da instalação" \
  bash -c "! grep -E 'routers\.[a-z][a-z0-9]*-manutencao' '$M' && grep -q 'routers.\${rota}-manutencao.rule' '$M'"
S="$RAIZ/hostgator-setup-kit/supabase-single-server.override.yml"
check "supabase: nenhuma rota com nome fixo" \
  bash -c "! grep -E 'traefik\.http\.(routers|services|middlewares)\.[a-z]' '$S'"
check "supabase: rota com o nome do projeto do Supabase" \
  grep -qF 'traefik.http.routers.${COMPOSE_PROJECT_NAME}.rule=' "$S"
# Com o docker à mão, prova de ponta: dois projetos, dois nomes.
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
  T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
  for p in loja-a loja-b; do
    mkdir -p "$T/$p"; cp "$F" "$T/$p/"
    printf 'services:\n  app:\n    image: alpine\n  caddy:\n    image: alpine\nnetworks:\n  internal: {}\n' > "$T/$p/base.yml"
    (cd "$T/$p" && DOMAIN=x.test docker compose -f base.yml -f docker-compose.traefik.yml config 2>/dev/null) > "$T/$p.out"
  done
  check "docker: projeto loja-a ganha rota loja-a" grep -q 'traefik.http.routers.loja-a.rule' "$T/loja-a.out"
  check "docker: projeto loja-b ganha rota loja-b" grep -q 'traefik.http.routers.loja-b.rule' "$T/loja-b.out"
else
  echo "- docker indisponível: prova de ponta pulada"
fi
exit $falhas
