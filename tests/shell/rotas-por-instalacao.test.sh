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
S="$RAIZ/hostgator-setup-kit/supabase-single-server.override.yml"
# Nenhum rótulo de rota/serviço/middleware com nome literal no app.
check "app: nenhuma rota com nome fixo" \
  bash -c "! grep -E 'traefik\.http\.(routers|services|middlewares)\.[a-z]' '$F'"
check "app: rótulos em lista (o Compose só troca variável no valor)" \
  grep -q '      - "traefik.http.routers.${TRAEFIK_ROTA:-${COMPOSE_PROJECT_NAME:-deskcomm}}.rule=' "$F"
check "manutenção: rota com o nome da instalação" \
  bash -c "! grep -E 'routers\.[a-z][a-z0-9]*-manutencao' '$M' && grep -q 'routers.\${rota}-manutencao.rule' '$M'"
# Sem a variável, o nome cai no padrão de hoje — nunca vazio (`routers..rule`).
check "app: padrão deskcomm quando falta o nome do projeto" \
  bash -c "! grep -E 'COMPOSE_PROJECT_NAME\}' '$F'"
check "supabase: padrão deskcomm-supabase quando falta o nome do projeto" \
  bash -c "! grep -E 'COMPOSE_PROJECT_NAME\}' '$S'"
check "supabase: nenhuma rota com nome fixo" \
  bash -c "! grep -E 'traefik\.http\.(routers|services|middlewares)\.[a-z]' '$S'"
check "supabase: rota com o nome do projeto do Supabase" \
  grep -qF 'traefik.http.routers.${COMPOSE_PROJECT_NAME:-deskcomm-supabase}.rule=' "$S"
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
  # .env sem COMPOSE_PROJECT_NAME (a maioria das instalações): nenhum nome vazio.
  check "docker: .env sem a variável não gera rota sem nome" \
    bash -c "! grep -qE 'routers\.\.|services\.\.|middlewares\.-' '$T/loja-a.out' && grep -q 'routers.loja-a-waha-block.service: loja-a' '$T/loja-a.out'"
  # TRAEFIK_ROTA vence o nome do projeto, nas referências cruzadas também.
  (cd "$T/loja-a" && TRAEFIK_ROTA=minha DOMAIN=x.test docker compose -f base.yml -f docker-compose.traefik.yml config 2>/dev/null) > "$T/rota.out"
  check "docker: TRAEFIK_ROTA nomeia rota, serviço e middlewares" \
    bash -c "grep -q 'routers.minha-http.service: minha' '$T/rota.out' && grep -q 'routers.minha.middlewares: minha-compress' '$T/rota.out' && ! grep -q 'routers.loja-a' '$T/rota.out'"
  # Troca de domínio: o endereço anterior atende os webhooks e leva as páginas ao novo.
  (cd "$T/loja-a" && DOMAIN_ANTERIOR=velho.test DOMAIN=novo.test docker compose -f base.yml -f docker-compose.traefik.yml config 2>/dev/null) > "$T/anterior.out"
  check "docker: o endereço anterior atende só /api, com o webhook do WAHA fechado" \
    bash -c "grep -q 'routers.loja-a-anterior-api.rule: Host(.velho.test.) && PathPrefix(./api/.)' '$T/anterior.out' && grep -q 'routers.loja-a-anterior-waha-block.middlewares: loja-a-deny' '$T/anterior.out'"
  check "docker: as páginas do endereço anterior vão para o novo" \
    bash -c "grep -qF 'loja-a-anterior.redirectregex.regex: ^https?://velho.test/(.*)' '$T/anterior.out' && grep -qF 'redirectregex.replacement: https://novo.test/' '$T/anterior.out'"
  check "docker: sem DOMAIN_ANTERIOR nenhuma página é redirecionada" \
    bash -c "grep -qF 'redirectregex.regex: ^https?://sem-endereco-anterior.invalid/(.*)' '$T/loja-a.out' && grep -q 'routers.loja-a-anterior.rule: Host(.x.test.)' '$T/loja-a.out'"
else
  echo "- docker indisponível: prova de ponta pulada"
fi
exit $falhas
