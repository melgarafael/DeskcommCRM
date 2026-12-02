#!/usr/bin/env bash
# O runbook docs/runbooks/migrar-para-supabase-local.md é texto para COPIAR num
# terminal de produção com dados. Nenhuma outra suíte olha para ele: trocar
# `restore.sh` por `restorex.sh` no texto não reprovava nada (revisão do #5462).
# Esta prova lê os blocos ```bash do .md e confere o que dá para conferir sem
# subir nada: sintaxe, os scripts citados e as guardas que impedem perder o
# banco (segredos novos do setup.sh, baseline aplicado na nuvem).
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DOC="$ROOT/docs/runbooks/migrar-para-supabase-local.md"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
falhas=0
falha() { printf '✗ %s\n' "$1" >&2; falhas=$((falhas + 1)); }

[ -f "$DOC" ] || { printf '✗ runbook ausente: %s\n' "$DOC" >&2; exit 1; }

# Um arquivo por bloco ```bash, na ordem do texto.
awk -v dir="$TMP" '
  /^```bash[[:space:]]*$/ { n++; dentro = 1; arq = sprintf("%s/bloco-%02d.sh", dir, n); printf "" > arq; next }
  /^```[[:space:]]*$/ && dentro { dentro = 0; close(arq); next }
  dentro { print > arq }
' "$DOC"
blocos=("$TMP"/bloco-*.sh)
[ -f "${blocos[0]}" ] || { printf '✗ nenhum bloco bash extraído do runbook\n' >&2; exit 1; }
cat "${blocos[@]}" > "$TMP/todos.sh"

# 1. Sintaxe. Os placeholders `<ref-do-projeto>`, `<bucket>`, `<data>` são
#    intencionais; viram uma palavra comum só para o `bash -n`.
for b in "${blocos[@]}"; do
  sed -E 's/<[a-z][a-z-]*>/PLACEHOLDER/g' "$b" > "$b.n"
  bash -n "$b.n" 2>"$b.err" || falha "bloco $(basename "$b") não passa em bash -n: $(head -1 "$b.err")"
done

# 2. Todo arquivo do kit citado (nos blocos ou na prosa) existe.
while IFS= read -r caminho; do
  [ -f "$ROOT/$caminho" ] || falha "o runbook cita $caminho, que não existe"
done < <(grep -oE 'hostgator-setup-kit/[A-Za-z0-9_.-]+\.(sh|yml)' "$DOC" | sort -u)

# 3. Citação `arquivo:N-M` cabe no arquivo.
while IFS= read -r cit; do
  arq="${cit%%:*}"; faixa="${cit#*:}"; fim="${faixa#*-}"
  linhas="$(wc -l < "$ROOT/$arq" 2>/dev/null || echo 0)"
  [ "$fim" -le "$linhas" ] || falha "citação $cit passa do fim de $arq ($linhas linhas)"
done < <(grep -oE 'hostgator-setup-kit/[A-Za-z0-9_.-]+\.sh:[0-9]+(-[0-9]+)?' "$DOC" | sort -u)

# 4. A citação da recusa de banco vazio aponta para a recusa, não para o aviso.
cit_restore="$(grep -oE 'hostgator-setup-kit/restore\.sh:[0-9]+-[0-9]+' "$DOC" | head -1)"
if [ -z "$cit_restore" ]; then
  falha "o runbook não cita a faixa do restore.sh que recusa banco com tabelas"
else
  faixa="${cit_restore#*:}"
  sed -n "${faixa%-*},${faixa#*-}p" "$ROOT/hostgator-setup-kit/restore.sh" | grep -q '"\$tabela" -gt 0' \
    || falha "$cit_restore não contém a recusa (\"\$tabela\" -gt 0) do restore.sh"
fi

# 5. O setup.sh oficial GERA segredos: só roda se o .env do Supabase não existe,
#    como no install-single-server.sh. Reexecutar o passo 2 não pode trocá-los.
bloco_setup="$(grep -l 'sh /tmp/supabase-setup.sh' "${blocos[@]}" | head -1)"
if [ -z "$bloco_setup" ]; then
  falha "nenhum bloco roda o setup.sh do Supabase"
elif ! grep -qE '(\[|test) -f \.runtime/supabase/\.env' "$bloco_setup"; then
  falha "o bloco que roda o setup.sh não tem a guarda [ -f .runtime/supabase/.env ]"
fi

# 6. Apagar SUPABASE_DB_ADMIN_URL é COMANDO, com conferência, e vem antes do
#    restore.sh (passo 4) — senão o update.sh --force aplica o baseline na nuvem.
n_sed="$(grep -nE "sed -i.*'/\^\(?([A-Z_]+\|)*SUPABASE_DB_ADMIN_URL[|A-Z_)]*=/d' \.env" "$TMP/todos.sh" | head -1 | cut -d: -f1)"
n_conf="$(grep -n "grep -c .*\^SUPABASE_DB_ADMIN_URL=.* \.env" "$TMP/todos.sh" | head -1 | cut -d: -f1)"
n_restore="$(grep -n 'bash hostgator-setup-kit/restore.sh' "$TMP/todos.sh" | head -1 | cut -d: -f1)"
if [ -z "$n_sed" ] || [ -z "$n_conf" ]; then
  falha "nenhum bloco apaga SUPABASE_DB_ADMIN_URL do .env e confere com grep -c"
elif [ -z "$n_restore" ] || [ "$n_sed" -gt "$n_restore" ] || [ "$n_conf" -gt "$n_restore" ]; then
  falha "a remoção de SUPABASE_DB_ADMIN_URL tem de vir antes do restore.sh"
fi

# 7. `cmd || echo "PARE"` imprime e SEGUE: não serve de guarda num texto para colar.
grep -qE '\|\|[[:space:]]*echo[[:space:]]+"?PARE' "$TMP/todos.sh" \
  && falha "há '|| echo PARE' num bloco: o aviso sai e o bloco continua"

# 8. Com REVERSE_PROXY=traefik o .env do Supabase leva a rota (#2099), como no
#    instalador; TRAEFIK_ENABLE fixo em false mata /auth/v1.
grep -q 'TRAEFIK_HOST' "$TMP/todos.sh" \
  || falha "o passo 2 não grava TRAEFIK_HOST para quem está com REVERSE_PROXY=traefik"

# 9. A cópia dos anexos fica FORA do clone: dentro dele, a árvore suja deixa o
#    APP_REVISION vazio no update.sh.
if grep -E 'storage-nuvem' "$TMP/todos.sh" | grep -vqE '(\$HOME|~)/storage-nuvem'; then
  falha "storage-nuvem aparece num bloco sem \$HOME/ (dentro do clone)"
fi

if [ "$falhas" -gt 0 ]; then
  printf '✗ runbook migrar-para-supabase-local: %d falha(s)\n' "$falhas" >&2
  exit 1
fi
printf '✓ runbook migrar-para-supabase-local: %d blocos bash, scripts citados e guardas do banco\n' "${#blocos[@]}"
