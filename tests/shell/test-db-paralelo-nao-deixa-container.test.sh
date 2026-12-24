#!/usr/bin/env bash
# `TEST_DB_WORKERS=N` no scripts/test-db.sh: N containers, um por worker do
# vitest. Mais containers são mais coisas para sobrar de pé, e um container que
# sobra é o tipo de defeito que só aparece horas depois, no disco de outra
# pessoa (o cabeçalho do cleanup do script conta os 355 volumes órfãos).
#
# O que se prova aqui, com Docker de verdade e um `vitest` de mentira:
#   1. o vitest recebe N containers DISTINTOS e `--maxWorkers=N`, e quando ele
#      falha o script falha junto, sem deixar container;
#   2. um preparador morto por kill -9 no meio do preparo (não roda trap nenhum)
#      derruba a rodada, e o container dele é removido pela varredura do pai;
#   3. o PAI morto por kill -9 com o vitest rodando: cada preparador percebe
#      sozinho e remove o seu container.
#
# O caso 2 é o que pega a varredura sumir ou ir para antes da espera: sem ela,
# o container do preparador morto fica de pé. O 3 pega o preparador que só
# espera o "parar" — um pai que não escreve mais nada o deixaria de pé para
# sempre.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$RAIZ/scripts/test-db.sh"
falhas=0
tmp="$(mktemp -d "${TMPDIR:-/tmp}/test-db-paralelo.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

# Os containers desta árvore ANTES de cada caso: uma sobra conta só para o caso
# que a deixou, e nunca se confunde com outra corrida na mesma árvore.
dela() { docker ps -aq --filter "label=deskcomm.harness=test-db" --filter "label=deskcomm.worktree=$RAIZ" | sort; }
antes="$(dela)"
sobrou() { comm -13 <(printf '%s\n' "$antes") <(dela) | grep -c . || true; }

mkdir -p "$tmp/bin"
cat > "$tmp/bin/vitest" <<EOF
#!/bin/sh
printf '%s\n' "\$TEST_DB_POOL" > "$tmp/pool"
printf '%s\n' "\$*" > "$tmp/args"
if [ -n "\${VITEST_DE_MENTIRA_DORME:-}" ]; then
  touch "$tmp/vitest.ready"
  # A late start must also observe a timeout that raced with readiness.
  while [ -d "$tmp" ] && [ ! -e "$tmp/stop" ]; do sleep 1; done
fi
exit 7
EOF
chmod +x "$tmp/bin/vitest"

echo "== 1/3 · N=2: o vitest recebe 2 containers distintos; a falha dele chega ao código de saída; nada sobra"
codigo=0
inicio=$SECONDS
PATH="$tmp/bin:$PATH" TEST_DB_WORKERS=2 TEST_DB_PORT= bash "$SCRIPT" > "$tmp/caso1.log" 2>&1 || codigo=$?
# Case 3 repeats this setup. Keep the two-minute minimum and allow 50%
# headroom over the measured run when preparing two databases is slower.
limite=$(( (SECONDS - inicio) * 3 / 2 ))
if [ "$limite" -lt 120 ]; then limite=120; fi
nomes="$(tr ' ' '\n' < "$tmp/pool" 2>/dev/null | cut -d: -f1 | grep -c . || true)"
distintos="$(tr ' ' '\n' < "$tmp/pool" 2>/dev/null | cut -d: -f1 | sort -u | grep -c . || true)"
if [ "$nomes" = 2 ] && [ "$distintos" = 2 ]; then echo "  ok: 2 containers distintos no TEST_DB_POOL"
else echo "  FALHOU: TEST_DB_POOL='$(cat "$tmp/pool" 2>/dev/null)'" >&2; tail -30 "$tmp/caso1.log" >&2; falhas=$((falhas + 1)); fi
case "$(cat "$tmp/args" 2>/dev/null)" in
  *"--fileParallelism"*"--maxWorkers=2"*) echo "  ok: o vitest roda em paralelo com 2 workers";;
  *) echo "  FALHOU: argumentos do vitest: $(cat "$tmp/args" 2>/dev/null)" >&2; falhas=$((falhas + 1));;
esac
if [ "$codigo" = 7 ]; then echo "  ok: saiu com o código do vitest (7)"
else echo "  FALHOU: código $codigo, esperado 7" >&2; falhas=$((falhas + 1)); fi
n="$(sobrou)"
if [ "$n" = 0 ]; then echo "  ok: nenhum container sobrou"
else echo "  FALHOU: $n container(es) sobraram" >&2; falhas=$((falhas + 1)); fi

echo "== 2/3 · kill -9 num preparador no meio do preparo: a rodada cai e o container dele não sobra"
antes="$(dela)"
rm -f "$tmp/pool"
PATH="$tmp/bin:$PATH" TEST_DB_WORKERS=2 TEST_DB_PORT= bash "$SCRIPT" > "$tmp/caso2.log" 2>&1 &
pai=$!
vitima=""
# Espera um container da rodada existir; mata o preparador DONO dele com -9.
for _ in $(seq 1 120); do
  c="$(comm -13 <(printf '%s\n' "$antes") <(dela) | head -1)"
  if [ -n "$c" ]; then
    rodada="$(docker inspect -f '{{index .Config.Labels "deskcomm.rodada"}}' "$c" 2>/dev/null || true)"
    nome="$(docker inspect -f '{{.Name}}' "$c" 2>/dev/null | sed 's#^/##; s#^deskcomm-test-db-##')"
    if [ -n "$nome" ] && kill -0 "$nome" 2>/dev/null; then vitima="$nome"; kill -9 "$vitima"; break; fi
  fi
  sleep 0.5
done
codigo=0
wait "$pai" || codigo=$?
if [ -n "$vitima" ]; then echo "  ok: preparador $vitima morto por kill -9 (rodada ${rodada:-?})"
else echo "  FALHOU: não achei preparador para matar" >&2; tail -30 "$tmp/caso2.log" >&2; falhas=$((falhas + 1)); fi
if [ "$codigo" != 0 ] && grep -q "falhou. O log dele" "$tmp/caso2.log"; then echo "  ok: a rodada caiu dizendo qual preparo falhou"
else echo "  FALHOU: código $codigo; a rodada não acusou o preparo morto" >&2; tail -30 "$tmp/caso2.log" >&2; falhas=$((falhas + 1)); fi
if [ ! -e "$tmp/pool" ]; then echo "  ok: o vitest não rodou com container faltando"
else echo "  FALHOU: o vitest rodou mesmo com um preparo morto" >&2; falhas=$((falhas + 1)); fi
n="$(sobrou)"
if [ "$n" = 0 ]; then echo "  ok: nenhum container sobrou, nem o do preparador morto"
else echo "  FALHOU: $n container(es) sobraram" >&2; falhas=$((falhas + 1)); fi

echo "== 3/3 · kill -9 no PAI com o vitest rodando: os preparadores percebem e nada sobra"
antes="$(dela)"
rm -f "$tmp/pool"
PATH="$tmp/bin:$PATH" TEST_DB_WORKERS=2 TMPDIR="$tmp" TEST_DB_PORT= VITEST_DE_MENTIRA_DORME=1 \
  bash "$SCRIPT" > "$tmp/caso3.log" 2>&1 &
pai=$!
for _ in $(seq 1 "$((limite * 2))"); do
  [ -e "$tmp/vitest.ready" ] && break
  kill -0 "$pai" 2>/dev/null || break
  sleep 0.5
done
if [ -e "$tmp/vitest.ready" ]; then
  echo "  ok: vitest rodando com $(sobrou) container(es) de pé"
  kill -9 "$pai"; wait "$pai" 2>/dev/null || true
  touch "$tmp/stop"
  # o preparador olha o pai a cada 1 s; o trap remove o container
  for _ in $(seq 1 30); do [ "$(sobrou)" = 0 ] && break; sleep 1; done
  n="$(sobrou)"
  if [ "$n" = 0 ]; then echo "  ok: os preparadores saíram sozinhos e removeram os containers"
  else echo "  FALHOU: $n container(es) de pé 30 s depois de o pai morrer" >&2; falhas=$((falhas + 1)); fi
else
  # Keep the fake vitest on PATH until the parent's EXIT trap has reaped
  # its workers and removed this run's containers.
  touch "$tmp/stop"
  kill -TERM "$pai" 2>/dev/null || true
  wait "$pai" 2>/dev/null || true
  echo "  FALHOU: o vitest de mentira não chegou a rodar" >&2; tail -30 "$tmp/caso3.log" >&2; falhas=$((falhas + 1))
fi

if [ "$falhas" -ne 0 ]; then
  echo "FALHAS: $falhas" >&2
  exit 1
fi
echo "TODOS OS CASOS OK"
