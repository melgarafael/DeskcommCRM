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

# 9b. O roteiro não rodou numa VPS (#5462). O aviso só sai de propósito, junto
#     da prova ponta a ponta — nunca por acidente numa edição do texto.
grep -q 'não foi executado de ponta a ponta' "$DOC" \
  || falha "o aviso 'ainda não foi executado de ponta a ponta numa VPS' sumiu do topo do runbook"

# 9c. Prova de 22/12/2026: colado num bloco só, o comando que vinha depois de um
#     `sudo` apareceu na tela e não rodou (o banco ficou parado no recomeço).
for b in "${blocos[@]}"; do
  awk '/^[[:space:]]*sudo / { s = 1; next } s && NF && !/^[[:space:]]*#/ { exit 1 }' "$b" \
    || falha "bloco $(basename "$b"): há comando depois de um sudo; o sudo descarta o que foi colado à frente"
done

# 9d. Prova de 22/12/2026: o restore.sh deixa auth.identities vazia (o COPY dela
#     vem antes do de auth.users) e declara sucesso. O reparo vem depois dele.
n_reparo="$(grep -n "COPY auth" "$TMP/todos.sh" | head -1 | cut -d: -f1)"
n_rest="$(grep -n 'bash hostgator-setup-kit/restore.sh' "$TMP/todos.sh" | head -1 | cut -d: -f1)"
if [ -z "$n_reparo" ] || ! grep -q 'identities' "$TMP/todos.sh"; then
  falha "nenhum bloco devolve auth.identities depois do restore.sh"
elif [ -n "$n_rest" ] && [ "$n_reparo" -lt "$n_rest" ]; then
  falha "o reparo de auth.identities tem de vir depois do restore.sh"
fi

# 9e. Na CLI 3.x, `supabase storage` sem --remote fala com um Supabase LOCAL e
#     responde com sucesso (medido na 3.7.0): o download sairia de outro banco.
if grep -E '^[^#]*supabase storage ' "$TMP/todos.sh" | sed 's/[[:space:]]#.*//' | grep -vqE -- '--(remote|linked)'; then
  falha "há 'supabase storage' sem --remote/--linked: na CLI 3.x o alvo padrão é o Supabase local"
fi

# 10 e 11. load_env faz `export` de cada chave, e o load_env de um processo
#    filho só sobrescreve as chaves que EXISTEM no arquivo. Apagar a linha do
#    .env não basta: a sessão que já leu o .env continua com o valor e o passa
#    adiante (revisão do #5462). Aqui os blocos rodam de verdade, numa pasta
#    falsa com o kit da árvore e um `docker` que só anota os argumentos.
FAKE="$TMP/projeto"; mkdir -p "$FAKE/bin"
ln -s "$ROOT/hostgator-setup-kit" "$FAKE/hostgator-setup-kit"
printf '#!/bin/sh\necho "docker $*" >> "%s/docker.log"\n' "$FAKE" > "$FAKE/bin/docker"
chmod +x "$FAKE/bin/docker"
cabecalho='source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env'

# 10. Passo 3: depois do `sed`, o update.sh do passo 5 (mesmo terminal) não
#     pode herdar a SUPABASE_DB_ADMIN_URL da nuvem.
bloco_sed="$(grep -lE "sed -i.*SUPABASE_DB_ADMIN_URL" "${blocos[@]}" | head -1)"
if [ -z "$bloco_sed" ]; then
  falha "nenhum bloco apaga SUPABASE_DB_ADMIN_URL (prova da sessão)"
else
  printf 'SUPABASE_DB_ADMIN_URL=postgresql://NUVEM-ADMIN\nSUPABASE_DOCKER_NETWORK=rede-nuvem\nSUPABASE_SSL_ROOT_CERT=/ca-nuvem.crt\nSUPABASE_DB_URL=postgresql://LOCAL\n' > "$FAKE/.env"
  herdado="$(cd "$FAKE" && PATH="$FAKE/bin:$PATH" env -u SUPABASE_DB_ADMIN_URL -u SUPABASE_DOCKER_NETWORK -u SUPABASE_SSL_ROOT_CERT bash -c "
    $cabecalho
    $(cat "$bloco_sed")
    bash -c 'source hostgator-setup-kit/_common.sh; set +euo pipefail; load_env .env; printf \"%s|%s|%s\" \"\${SUPABASE_DB_ADMIN_URL:-}\" \"\${SUPABASE_DOCKER_NETWORK:-}\" \"\${SUPABASE_SSL_ROOT_CERT:-}\"'
  " 2>/dev/null | tail -1)"
  [ "$herdado" = "||" ] \
    || falha "depois do passo 3, um update.sh no mesmo terminal ainda vê ADMIN_URL|DOCKER_NETWORK|SSL_ROOT_CERT = '$herdado' (falta unset na sessão)"
fi

# 11. Passo 8: depois de voltar o .env.nuvem, `dc up -d` sobe SEM o overlay
#     single-server. O .env da nuvem não tem SINGLE_SERVER; o 1 da sessão vence.
bloco_volta="$(grep -lF 'cp .env.nuvem .env' "${blocos[@]}" | head -1)"
if [ -z "$bloco_volta" ]; then
  falha "nenhum bloco volta o .env.nuvem (passo 8)"
else
  printf 'SINGLE_SERVER=1\nSINGLE_SERVER_NETWORK=x_supabase\nPSQL_DOCKER_NETWORK=x_supabase\nSUPABASE_INTERNAL_URL=http://127.0.0.1:8000\n' > "$FAKE/.env"
  printf 'NEXT_PUBLIC_SUPABASE_URL=https://ref.supabase.co\n' > "$FAKE/.env.nuvem"
  : > "$FAKE/docker.log"
  # Só até o `dc up -d`: o healthcheck e o dc_supabase não importam aqui.
  ate_up="$(sed -n '1,/dc up -d/p' "$bloco_volta" | sed -E 's/dc up -d.*/dc up -d/')"
  sessao="$(cd "$FAKE" && PATH="$FAKE/bin:$PATH" env -u SINGLE_SERVER -u SINGLE_SERVER_NETWORK -u PSQL_DOCKER_NETWORK -u SUPABASE_INTERNAL_URL bash -c "
    $ate_up
    printf '%s|%s|%s|%s' \"\${SINGLE_SERVER:-}\" \"\${SINGLE_SERVER_NETWORK:-}\" \"\${PSQL_DOCKER_NETWORK:-}\" \"\${SUPABASE_INTERNAL_URL:-}\"
  " 2>/dev/null | tail -1)"
  grep 'up -d' "$FAKE/docker.log" | grep -q 'single-server' \
    && falha "passo 8: dc up -d ainda sobe com docker-compose.single-server.yml: $(grep 'up -d' "$FAKE/docker.log")"
  grep -q 'up -d' "$FAKE/docker.log" || falha "passo 8: o bloco não chegou ao dc up -d"
  [ "$sessao" = "|||" ] \
    || falha "passo 8: a sessão continua com SINGLE_SERVER|SINGLE_SERVER_NETWORK|PSQL_DOCKER_NETWORK|SUPABASE_INTERNAL_URL = '$sessao'"
fi

if [ "$falhas" -gt 0 ]; then
  printf '✗ runbook migrar-para-supabase-local: %d falha(s)\n' "$falhas" >&2
  exit 1
fi
printf '✓ runbook migrar-para-supabase-local: %d blocos bash, scripts citados e guardas do banco\n' "${#blocos[@]}"
