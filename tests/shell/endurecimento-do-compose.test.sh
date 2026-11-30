#!/usr/bin/env bash
# Todo serviço do compose de produção sobe com `no-new-privileges`, e os serviços Node
# não recebem capability nenhuma — enquanto quem abre porta privilegiada fica de fora do
# `cap_drop`.
#
#   bash tests/shell/endurecimento-do-compose.test.sh
#
# Por que existe: endurecimento é a primeira coisa que se perde numa revisão — alguém
# adiciona um serviço novo ao compose e ele nasce sem a trava, e nada acusa. Este teste
# é a catraca: serviço novo entra na conta e o teste fica vermelho até ele ser endurecido.
#
# Não precisa de Docker: lê o arquivo.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE="$REPO_ROOT/docker-compose.prod.yml"
FAILS=0

check() {  # check <descrição> <comando...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}

# O bloco `services:` vai do cabeçalho até a primeira chave top-level seguinte
# (`volumes:`, `networks:`) — os nomes de volume têm o mesmo recuo de um serviço.
bloco_de_servicos() { awk '/^services:[[:space:]]*$/{f=1; next} /^[a-z]/{f=0} f' "$COMPOSE"; }
# O bloco de UM serviço: do cabeçalho dele até o próximo cabeçalho de serviço.
bloco_de() { bloco_de_servicos | awk -v alvo="  $1:" '$0==alvo{f=1; next} /^  [a-z0-9_-]+:[[:space:]]*$/{f=0} f'; }

servicos="$(bloco_de_servicos | grep -cE '^  [a-z0-9_-]+:[[:space:]]*$')"
travados="$(bloco_de_servicos | grep -c 'no-new-privileges:true')"
printf 'serviços=%s  com no-new-privileges=%s\n' "$servicos" "$travados"

check "o compose tem serviços" test "$servicos" -ge 5
check "TODO serviço sobe com no-new-privileges" test "$servicos" -eq "$travados"

echo "── serviços Node: sem capability alguma"
for s in app worker scheduler voice-agent; do
  if bloco_de_servicos | grep -qE "^  $s:[[:space:]]*$"; then
    check "$s tem cap_drop: ALL" bash -c 'printf "%s" "$1" | grep -q "cap_drop:" && printf "%s" "$1" | grep -q "\- ALL"' _ "$(bloco_de "$s")"
  fi
done

echo "── quem abre porta privilegiada NÃO pode levar cap_drop: ALL (perderia NET_BIND_SERVICE)"
for s in caddy asterisk; do
  if bloco_de_servicos | grep -qE "^  $s:[[:space:]]*$"; then
    check "$s não tem cap_drop: ALL" bash -c '! printf "%s" "$1" | grep -q "cap_drop:"' _ "$(bloco_de "$s")"
  fi
done

echo "── o compose continua válido para o Docker"
# O `env_file: .env` do compose precisa existir: sem ele o `docker compose config`
# sai 1 por arquivo ausente, e não por erro de sintaxe. Então valida-se numa cópia,
# com um `.env` vazio ao lado — o clone do dev não tem `.env`, e o teste não pode
# inventar um no repositório.
if command -v docker >/dev/null 2>&1; then
  tmp_compose="$(mktemp -d)"
  cp "$COMPOSE" "$tmp_compose/docker-compose.prod.yml"
  : > "$tmp_compose/.env"
  check "docker compose config aceita o arquivo" bash -c \
    'cd "$1" && docker compose -f docker-compose.prod.yml config -q >/dev/null 2>&1' _ "$tmp_compose"
  rm -rf "$tmp_compose"
else
  printf '  · docker ausente aqui — a validação de sintaxe fica para o CI\n'
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ok — todas as verificações passaram"; else echo "FALHOU: $FAILS verificação(ões)"; exit 1; fi
