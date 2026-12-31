#!/usr/bin/env bash
# Todo serviço do compose de produção sobe com `no-new-privileges`, os serviços Node não
# recebem capability nenhuma, o crond do scheduler recebe só a SETGID (ele chama setgroups
# antes de cada rotina) — e caddy (porta 80/443) e asterisk (não medido) ficam fora do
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
#
# Guardado numa VARIÁVEL, nunca relido por pipe: com `pipefail`, `awk ... | grep -q`
# mata o awk de SIGPIPE quando o grep acha cedo e sai, o pipe devolve falha, e o `if`
# que perguntava "o serviço existe?" pulava a verificação em silêncio — medido: 10 de
# 10 rodadas pulavam app/worker/scheduler, e a sabotagem passava verde.
SERVICOS="$(awk '/^services:[[:space:]]*$/{f=1; next} /^[a-z]/{f=0} f' "$COMPOSE")"
# O bloco de UM serviço: do cabeçalho dele até o próximo cabeçalho de serviço.
bloco_de() { awk -v alvo="  $1:" '$0==alvo{f=1; next} /^  [a-z0-9_-]+:[[:space:]]*$/{f=0} f' <<<"$SERVICOS"; }
existe() { grep -qE "^  $1:[[:space:]]*$" <<<"$SERVICOS"; }
# Só linha de YAML conta — comentário que CITA a chave não pode satisfazer a conferência.
tem_cap_drop_all() {
  local depois; depois="$(grep -A3 -E '^[[:space:]]+cap_drop:[[:space:]]*$' <<<"$1")"
  grep -qE '^[[:space:]]+- ALL[[:space:]]*$' <<<"$depois"
}
sem_cap_drop() { ! grep -qE '^[[:space:]]+cap_drop:' <<<"$1"; }
# Os itens da lista `cap_add:` de um bloco, um por linha, em ordem alfabética.
itens_cap_add() {
  awk '/^[[:space:]]+cap_add:[[:space:]]*$/{f=1; next} f && /^[[:space:]]+- /{sub(/^[[:space:]]+- /,""); sub(/[[:space:]]+$/,""); print; next} f{f=0}' <<<"$1" | sort
}
cap_add_e() { [ "$(itens_cap_add "$1")" = "$2" ]; }

servicos="$(grep -cE '^  [a-z0-9_-]+:[[:space:]]*$' <<<"$SERVICOS")"
travados="$(grep -cE '^[[:space:]]+- no-new-privileges:true[[:space:]]*$' <<<"$SERVICOS")"
printf 'serviços=%s  com no-new-privileges=%s\n' "$servicos" "$travados"

check "o compose tem serviços" test "$servicos" -ge 5
check "TODO serviço sobe com no-new-privileges" test "$servicos" -eq "$travados"

echo "── serviços Node: sem capability alguma"
for s in app worker voice-agent; do
  existe "$s" || { check "$s existe no compose" false; continue; }
  check "$s tem cap_drop: ALL" tem_cap_drop_all "$(bloco_de "$s")"
done

# scheduler é o crond do busybox como root: ele chama setgroups antes de cada rotina e,
# sem CAP_SETGID, segue vivo (healthcheck verde) sem rodar rotina nenhuma. Medido na imagem
# publicada: drop ALL → 0 rotinas; drop ALL + SETGID → todas; drop ALL + SETUID → 0.
echo "── scheduler: drop de tudo, menos a SETGID"
if existe scheduler; then
  bloco="$(bloco_de scheduler)"
  check "scheduler tem cap_drop: ALL" tem_cap_drop_all "$bloco"
  check "scheduler tem cap_add exatamente [SETGID]" cap_add_e "$bloco" "SETGID"
else
  check "scheduler existe no compose" false
fi

# caddy abre porta privilegiada (80/443) e perderia NET_BIND_SERVICE; asterisk não foi
# medido com o drop.
echo "── caddy e asterisk NÃO levam cap_drop"
for s in caddy asterisk; do
  existe "$s" || { check "$s existe no compose" false; continue; }
  check "$s não tem cap_drop" sem_cap_drop "$(bloco_de "$s")"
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
