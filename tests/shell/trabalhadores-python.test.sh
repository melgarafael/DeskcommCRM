#!/usr/bin/env bash
# Os testes do porteiro, do iniciador e do baixador dos trabalhadores de IA, e os do Contribuidor.
#
#   bash tests/shell/trabalhadores-python.test.sh                        # todos
#   bash tests/shell/trabalhadores-python.test.sh trabalhadores/porteiro # só os que você citar
#
# Só a biblioteca padrão do Python, com servidores falsos em 127.0.0.1: nenhum
# programa de IA, nenhuma conta e nenhum fornecedor entram aqui.
set -uo pipefail

PASTA="$(cd "$(dirname "$0")/../../docker" && pwd)" || exit 1
export PYTHONDONTWRITEBYTECODE=1
FAILS=0
[ $# -gt 0 ] || set -- trabalhadores/porteiro trabalhadores/iniciar trabalhadores/baixar contribuidor/porta contribuidor/conferir
for t in "$@"; do
  # O `ok` é a última linha do arquivo: sem ela, o teste saiu antes de terminar.
  if saida="$(cd "$PASTA/${t%/*}" && python3 "test_${t#*/}.py" 2>&1)" && [ "$(tail -1 <<<"$saida")" = ok ]; then
    printf '  ✓ %s\n' "$t"
  else
    printf '  ✗ %s\n%s\n' "$t" "$saida"; FAILS=$((FAILS + 1))
  fi
done
[ "$FAILS" -eq 0 ] || { echo "FALHOU — $FAILS arquivo(s)."; exit 1; }
