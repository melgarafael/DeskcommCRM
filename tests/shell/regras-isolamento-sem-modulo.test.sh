#!/usr/bin/env bash
# Prova de que o `update.sh` só cobra regra de isolamento de tabela que EXISTE
# no banco — e não de regra escrita dentro do corpo de uma função que ainda não
# rodou (issue #1897; mesma causa na #1893 e na #1899).
#
#   bash tests/shell/regras-isolamento-sem-modulo.test.sh
#
# O defeito medido: `hostgator-setup-kit/update.sh:396` monta a lista `esperadas`
# com TODO `create policy … on public.X` que exista no texto do
# `supabase/baseline.sql` — inclusive os que estão DENTRO do corpo de
# `public.fn_honorarios_provisionar()` (baseline.sql:36801, primeira policy em
# :36896), função que só executa quando alguém chama
# `fn_modulo_instalar('honorarios', …)`. Criar a função não cria tabela nenhuma.
# Sem o módulo instalado, `honorarios_contratos` e `honorarios_parcelas` não
# existem: a recriação responde `relation does not exist`, a segunda conferência
# acusa as MESMAS 8 regras e o script sai em `update.sh:493` com o CRM parado —
# era a atualização inteira de toda instalação SEM o módulo de honorários.
#
# O que está sob prova (uma instalação mentira por caso):
#   1. instalação SEM honorários: as regras escritas dentro do `$f$` da função
#      provisionadora NÃO entram em `esperadas` — a atualização termina em 0,
#      com o ✓ da conferência e sem "REGRAS DE ISOLAMENTO AUSENTES".
#   2. NÃO afrouxa: regra de tabela que EXISTE e não está no banco continua
#      sendo cobrada — sai em 1 e nomeia a regra faltante na tela.
#   3. módulo INSTALADO (tabelas e regras no banco): segue em verde — o conserto
#      não pune quem tem o módulo.
#   4. consulta de tabelas vazia (banco fora do ar): a conferência NÃO vira
#      muda — sem a lista de tabelas não se filtra nada e o aviso continua
#      saindo em 1. Sem esta guarda, filtrar sobre lista vazia derrubaria
#      `esperadas` inteira e o ✓ sairia com "0 declaradas".
#
# Nada aqui toca a máquina de quem roda: `docker`, `crontab`, `flock`, `curl` e
# `uname` são dublês, nenhum container sobe, nenhum crontab real é escrito, e o
# repositório git é descartável (mktemp).
set -uo pipefail
# Isolamento do git: um GIT_DIR herdado (suíte rodada de dentro de um hook ou de
# um `rebase --exec`) manda por cima de todo `cd`/`git -C` dos repositórios
# descartáveis abaixo, e init/commit/config caem no repositório de quem roda.
# Zera o ambiente local do git e dá a identidade por ambiente: nenhum teste
# aqui mede o autor.
unset $(git rev-parse --local-env-vars)
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t.t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t.t

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# O namespace das imagens publicadas, lido da FONTE (hostgator-setup-kit/_common.sh)
# em vez de repetido aqui: o que está sob prova aqui independe de quem publica.
NS="$(sed -n 's/^IMG_NS=\"\(.*\)\"$/\1/p' "$REPO_ROOT/hostgator-setup-kit/_common.sh" | head -1)"
[ -n "$NS" ] || { echo "não consegui ler IMG_NS de _common.sh"; exit 1; }
export NS

WORK="$(mktemp -d)"
# Guarda de raio de ação: com TMPDIR apontando para diretório inexistente o
# `mktemp` acima falha e WORK fica VAZIA — aí "$WORK/bin/docker" vira /bin/docker
# e os dublês abaixo sobrescrevem os binários da máquina de quem roda.
if [ -z "$WORK" ] || [ ! -d "$WORK" ] || [ "$WORK" = / ]; then
  echo "abortado: mktemp -d não devolveu um sandbox (WORK='$WORK') — TMPDIR inválido?" >&2
  exit 1
fi
trap 'rm -rf "$WORK"' EXIT

REAL_UNAME="$(command -v uname)"

FAILS=0
check() {  # check <descrição> <comando de verificação...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}
nao_contem() { ! grep -q -- "$1" "$2"; }  # nao_contem <texto> <arquivo>
contem_em_uma_linha() { tr '\n' ' ' < "$2" | grep -q -- "$1"; }  # o comando partido em linhas, lido como um só

# ── Dublês ───────────────────────────────────────────────────────────────────
mkdir -p "$WORK/bin"
# O `docker` não sobe nada. As consultas da conferência de regras são respondidas
# por variáveis de ambiente do CASO: é assim que cada caso diz qual banco existe
# (TABELAS_EXISTENTES) e quais regras já estão no lugar (POLICIAS_EXISTENTES),
# sem precisar de um Postgres de verdade.
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case " $* " in
  # Consulta das regras existentes (pg_policy) da conferência do update.sh.
  *"select p.polname"*"pg_policy"*)
    [ -n "${POLICIAS_EXISTENTES:-}" ] && printf '%s\n' "$POLICIAS_EXISTENTES"
    ;;
  # Consulta das tabelas existentes (pg_class) — a régua que decide o que cobrar.
  *"select c.relname from pg_class"*)
    [ -n "${TABELAS_EXISTENTES:-}" ] && printf '%s\n' "$TABELAS_EXISTENTES"
    ;;
  # Healthcheck do update.sh: o app responde o que ele RESPONDE DE VERDADE
  # (status geral + corpo em JSON), capturado de uma instalação real.
  *" exec "*) printf 'healthy\n{"data":{"status":"healthy","version":"0.1.0","checks":{"supabase":{"status":"ok","latency_ms":268}}}}\n' ;;
  # Imagem em execução, que o agent.sh guarda para poder voltar.
  *" images "*) printf 'sha256:deadbeef\n' ;;
  *" image inspect "*) printf 'x@sha256:aaa\n' ;;
  *" imagetools inspect --raw "*) printf '%s' '{"schemaVersion":2,"manifests":[{"platform":{"os":"linux","architecture":"amd64"}}]}' ;;
  *" imagetools inspect --format "*) printf 'linux/amd64\n' ;;
  *"/*id-do-banco*/"*) printf '%s\n' "${BANCO_ID:-}" ;;
  *"/*conf-acesso*/"*) printf '%s' "${ACESSO:-}"; exit "${ACESSO_RC:-0}" ;;
  # Aplicação do baseline: sai limpa, como sai um psql que não achou erro nenhum.
  *" -f /b.sql "*) ;;
esac
# A recriação das regras que faltam manda o SQL pelo stdin de um `psql` sem
# `-c` nem `-f`: guardá-lo é o que deixa o caso 5 provar QUE comando chegou ao
# banco — e não só que a conferência reclamou.
case " $* " in
  *" -c "*|*" -f "*) ;;
  *" -i "*" psql "*) cat >> "$DOCKER_STDIN_LOG" ;;
esac
exit 0
STUB
# `crontab` guarda a tabela num arquivo: o update.sh instala a linha do agente no
# fim, e escrever no crontab real da máquina de quem roda não é aceitável.
cat > "$WORK/bin/crontab" <<'STUB'
#!/usr/bin/env bash
[ "${1:-}" = "-l" ] && { [ -f "$FAKE_CRONTAB" ] && cat "$FAKE_CRONTAB"; exit 0; }
[ "${1:-}" = "-" ] && { cat > "$FAKE_CRONTAB"; exit 0; }
exit 0
STUB
# flock não existe no macOS e o kit depende dele; a exclusão mútua não está sob
# prova aqui, então este dublê só deixa passar.
cat > "$WORK/bin/flock" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
# curl: nenhuma saída deste arquivo deve tocar a rede (o heartbeat do agente não
# está sob prova aqui).
cat > "$WORK/bin/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *ghcr.io/token*) printf '%s' '{"token":"teste"}' ;;
  *ghcr.io/v2/*) printf 200 ;;
  *) printf '{"data":{}}\n200' ;;
esac
STUB
# `uname -m` responde x86_64: o `_common.sh` recusa, antes de qualquer trabalho,
# todo update.sh que não roda em amd64 — e aqui quem está sob prova é a
# conferência de regras, não o processador de quem roda a suíte. A recusa de ARM
# tem prova própria em tests/shell/arquitetura-kit.test.sh.
cat > "$WORK/bin/uname" <<STUB
#!/usr/bin/env bash
[ "\$*" = "-m" ] && { printf 'x86_64\n'; exit 0; }
exec "$REAL_UNAME" "\$@"
STUB
chmod +x "$WORK/bin/docker" "$WORK/bin/crontab" "$WORK/bin/flock" "$WORK/bin/curl" "$WORK/bin/uname"
export DOCKER_LOG="$WORK/docker.log" DOCKER_STDIN_LOG="$WORK/docker-stdin.sql" FAKE_CRONTAB="$WORK/crontab.txt"
export PATH="$WORK/bin:$PATH"
# O baseline do teste é aplicado por um dublê que não dorme entre tentativas.
export BASELINE_ESPERA_S=0

# ── O baseline sob prova ─────────────────────────────────────────────────────
# É uma rédução do `supabase/baseline.sql` REAL com as DUAS formas de declarar
# regra que ele usa: as de `leads` no texto solto (tabela que existe), e as de
# `honorários` DENTRO do corpo de `public.fn_honorarios_provisionar()` — que é
# como o baseline de verdade faz desde a migration 0480 / ADR-0002 (linha 36801).
BASELINE_FIXTURE="$WORK/baseline-fixture.sql"
cat > "$BASELINE_FIXTURE" <<'SQL'
-- Tabela que existe: a regra nasce aqui e é conferida.
drop policy if exists "leads_select" on public.leads;
create policy leads_select on public.leads
  for select using (true);

create policy leads_insert on public.leads
  for insert with check (true);

-- Regra em DUAS linhas (`create policy X` / `on public.Y`): a forma que o
-- baseline usa desde o #1906, justamente para o `update.sh` ANTIGO não a ver.
-- A conferência daqui do repo tem de enxergar as DUAS formas — foi a de duas
-- linhas que escapou em produção (49 das 386 regras, #1897).
drop policy if exists leads_update on public.leads;
create policy leads_update
  on public.leads
  for update using (true);

-- Módulo de honorários NÃO instalado: criar a função não cria tabela nenhuma.
create or replace function public.fn_honorarios_provisionar()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  create policy honorarios_contratos_select
    on public.honorarios_contratos
    for select using (true);
  create policy honorarios_contratos_insert
    on public.honorarios_contratos
    for insert with check (true);
  create policy honorarios_contratos_update
    on public.honorarios_contratos
    for update using (true);
  create policy honorarios_contratos_delete
    on public.honorarios_contratos
    for delete using (true);
  create policy honorarios_parcelas_select
    on public.honorarios_parcelas
    for select using (true);
  create policy honorarios_parcelas_insert
    on public.honorarios_parcelas
    for insert with check (true);
  create policy honorarios_parcelas_update
    on public.honorarios_parcelas
    for update using (true);
  create policy honorarios_parcelas_delete
    on public.honorarios_parcelas
    for delete using (true);
end;
$f$;
SQL

# As 11 regras do baseline: 3 de `leads` (tabela existente) e as 8 de honorários.
REGRAS_LEADS='leads_select|leads
leads_insert|leads
leads_update|leads'
REGRAS_LEADS_SELECT='leads_select|leads'
REGRAS_HONORARIOS='honorarios_contratos_select|honorarios_contratos
honorarios_contratos_insert|honorarios_contratos
honorarios_contratos_update|honorarios_contratos
honorarios_contratos_delete|honorarios_contratos
honorarios_parcelas_select|honorarios_parcelas
honorarios_parcelas_insert|honorarios_parcelas
honorarios_parcelas_update|honorarios_parcelas
honorarios_parcelas_delete|honorarios_parcelas'
# As 8 menos `honorarios_contratos_delete`: o banco de uma instalação COM o
# módulo em que alguém apagou uma regra de verdade (caso 5).
REGRAS_HONORARIOS_SEM_DELETE='honorarios_contratos_select|honorarios_contratos
honorarios_contratos_insert|honorarios_contratos
honorarios_contratos_update|honorarios_contratos
honorarios_parcelas_select|honorarios_parcelas
honorarios_parcelas_insert|honorarios_parcelas
honorarios_parcelas_update|honorarios_parcelas
honorarios_parcelas_delete|honorarios_parcelas'
TABELAS_HONORARIOS='honorarios_contratos
honorarios_parcelas'

# ── Instalação de mentira: kit + .env + repo git descartável ─────────────────
# Uma raiz por caso: fixture compartilhada entre casos é como um estado vazado
# vira verde falso — cada caso nasce limpo, como cada instalação de verdade.
montar_instalacao() {  # montar_instalacao <raiz>
  local raiz="$1" proj="$1/deskcommcrm"
  mkdir -p "$proj"
  cp -RL "$REPO_ROOT/hostgator-setup-kit" "$proj/"
  # backup.sh de mentira: deixa uma marca no disco. É o marco "o script já
  # começou a mexer", e ele não faz backup nenhum aqui — o que está sob prova é
  # a conferência de regras, não o backup (que tem prova própria).
  case "$proj/hostgator-setup-kit/backup.sh" in
    "$REPO_ROOT"/*) echo "recuso plantar o dublê dentro do repo"; exit 1 ;;
  esac
  cat > "$proj/hostgator-setup-kit/backup.sh" <<STUB
#!/usr/bin/env bash
touch "$raiz/marca-backup"
STUB
  chmod +x "$proj/hostgator-setup-kit/backup.sh"
  mkdir -p "$proj/supabase"
  cp "$BASELINE_FIXTURE" "$proj/supabase/baseline.sql"
  # shellcheck disable=SC2016  # o ${APP_IMAGE} é literal DENTRO do compose
  printf 'services:\n  app:\n    image: \\${APP_IMAGE:-x}\n' > "$proj/docker-compose.prod.yml"
  # O overlay de build local existe no repo de verdade e o caminho de
  # recuperação do update.sh o referencia por nome.
  printf 'services:\n  app:\n    pull_policy: never\n    build:\n      context: .\n' > "$proj/docker-compose.build.yml"
  cat > "$proj/.env" <<ENV
APP_IMAGE=${NS}/deskcommcrm:latest
APP_PULL_POLICY=always
SUPABASE_DB_URL=postgresql://x/y
NEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br
INTERNAL_SECRET=segredo
NUVEMSHOP_OAUTH_ENCRYPTION_KEY=chave
ENV
  chmod 600 "$proj/.env"
  (
    cd "$proj" || exit 1
    git init --quiet
    git add -A
    git commit --quiet -m "v0.9.0"
    git tag v0.9.0
    # Instalação que SEGUE A MAIN: HEAD à frente da última tag publicada — o
    # estado de quem acabou de instalar e recebeu um aviso de atualização.
    echo topo > topo.txt
    git add -A
    git commit --quiet -m "topo da main"
  ) >/dev/null 2>&1
}

# rodar <caso> <POLICIAS> <TABELAS> → saída em $OUTFILE, status em $RC
# Uma raiz por caso, e as duas variáveis dizem QUAL banco o dublê do docker tem.
rodar() {
  local raiz="$WORK/$1"
  shift
  POLICIAS_EXISTENTES="$1" TABELAS_EXISTENTES="$2" \
    bash -c 'cd "$1/deskcommcrm" && exec bash hostgator-setup-kit/update.sh --to "${ALVO:-v0.9.0}" --force' \
    _ "$raiz" > "$OUTFILE" 2>&1 < /dev/null || RC=$?
}

# ── 1. Instalação SEM o módulo de honorários: o sintoma da issue ─────────────
echo "── 1. Sem honorários instalado: a atualização NÃO para na conferência"
montar_instalacao "$WORK/caso1"
OUTFILE="$WORK/saida1.txt"; RC=0
rodar caso1 "$REGRAS_LEADS" "leads"
check "a atualização termina com sucesso (status 0)" test "$RC" -eq 0
check "a conferência rodou e passou" \
  grep -q "✓ regras de isolamento conferidas (3 declaradas, todas no lugar)" "$OUTFILE"
check "sem o aviso vermelho que parava o CRM" \
  nao_contem "REGRAS DE ISOLAMENTO AUSENTES" "$OUTFILE"
check "nenhuma regra de honorários foi cobrada" nao_contem "honorarios" "$OUTFILE"
check "e a atualização chegou ao fim" grep -q "Atualização concluída" "$OUTFILE"

# ── 2. O conserto NÃO afrouxa: tabela existe, regra ausente, continua cobrada ─
echo "── 2. Tabela que EXISTE sem a regra continua sendo cobrada"
montar_instalacao "$WORK/caso2"
OUTFILE="$WORK/saida2.txt"; RC=0
# Só `leads_select` no banco: `leads_insert` (uma linha) e `leads_update`
# (duas linhas) faltam, e a tabela existe.
rodar caso2 "$REGRAS_LEADS_SELECT" "leads"
rc2="$RC"
# O mesmo banco, agora com as três regras de leads — controle do caso acima:
# o vermelho de baixo é da regra faltante, não do resto do harness.
montar_instalacao "$WORK/caso2b"
OUTFILE="$WORK/saida2b.txt"; RC=0
rodar caso2b "$REGRAS_LEADS" "leads"
check "sem a regra faltante a mesma instalação passa (controle)" test "$RC" -eq 0
OUTFILE="$WORK/saida2.txt"; RC="$rc2"
check "sai em 1" test "$RC" -eq 1
check "o aviso vermelho aparece" grep -q "REGRAS DE ISOLAMENTO AUSENTES" "$OUTFILE"
check "e nomeia a regra que falta, na tabela que existe" \
  grep -q "leads_insert na tabela leads" "$OUTFILE"
check "e nomeia também a que está escrita em DUAS linhas" \
  grep -q "leads_update na tabela leads" "$OUTFILE"
check "a lista tem as 2, e só as 2" test "$(grep -c '^   • ' "$OUTFILE")" -eq 2
check "nenhuma regra de honorários entra na lista" nao_contem "honorarios" "$OUTFILE"

# ── 3. Módulo INSTALADO: tabelas e regras no banco, segue em verde ───────────
echo "── 3. Com o módulo instalado, as regras dele continuam conferidas"
montar_instalacao "$WORK/caso3"
OUTFILE="$WORK/saida3.txt"; RC=0
rodar caso3 "$REGRAS_LEADS
$REGRAS_HONORARIOS" "leads
$TABELAS_HONORARIOS"
check "a atualização termina com sucesso (status 0)" test "$RC" -eq 0
check "todas as 11 regras entram na conferência" \
  grep -q "✓ regras de isolamento conferidas (11 declaradas, todas no lugar)" "$OUTFILE"
check "sem o aviso vermelho" nao_contem "REGRAS DE ISOLAMENTO AUSENTES" "$OUTFILE"

# ── 4. Consulta de tabelas vazia: a conferência não pode virar muda ──────────
echo "── 4. Banco fora do ar (nada de tabela respondida): o aviso continua saindo"
montar_instalacao "$WORK/caso4"
OUTFILE="$WORK/saida4.txt"; RC=0
rodar caso4 "" ""
check "sai em 1, como saía antes do conserto" test "$RC" -eq 1
check "o aviso vermelho aparece" grep -q "REGRAS DE ISOLAMENTO AUSENTES" "$OUTFILE"
check "e NÃO é um ✓ com zero regras conferidas" \
  nao_contem "✓ regras de isolamento conferidas (0 declaradas" "$OUTFILE"

# ── 5. O buraco que o #1906 deixou: módulo instalado, regra de DUAS linhas
#       apagada de verdade. Antes, a conferência não a via e dizia "todas no
#       lugar" — o ✓ mentia justamente para quem tem o módulo.
echo "── 5. Módulo instalado e uma regra de duas linhas faltando: ainda reprova"
montar_instalacao "$WORK/caso5"
OUTFILE="$WORK/saida5.txt"; RC=0
: > "$DOCKER_STDIN_LOG"
rodar caso5 "$REGRAS_LEADS
$REGRAS_HONORARIOS_SEM_DELETE" "leads
$TABELAS_HONORARIOS"
check "sai em 1" test "$RC" -eq 1
check "o aviso vermelho aparece" grep -q "REGRAS DE ISOLAMENTO AUSENTES" "$OUTFILE"
check "aponta exatamente a regra apagada" \
  grep -q "honorarios_contratos_delete na tabela honorarios_contratos" "$OUTFILE"
check "e só ela (as outras continuam no lugar)" test "$(grep -c '^   • ' "$OUTFILE")" -eq 1
check "não diz que está tudo no lugar" nao_contem "todas no lugar" "$OUTFILE"
# O dublê não muda o banco depois da recriação, então a segunda conferência
# reprova de novo; o que se prova aqui é o SQL que a recriação ENVIOU. Com o
# espaço literal de antes entre o nome e `on public.`, a regra de duas linhas
# não casava e o `psql` recebia nada, em silêncio.
check "a recriação manda ao banco a regra de duas linhas, inteira" \
  contem_em_uma_linha 'create policy honorarios_contratos_delete  *on public\.honorarios_contratos  *for delete using (true);' "$DOCKER_STDIN_LOG"
check "e só ela (nenhuma regra no lugar é recriada)" \
  test "$(grep -c 'create policy' "$DOCKER_STDIN_LOG")" -eq 1

# ── 6. Idempotência: a mesma instalação, duas execuções seguidas ─────────────
echo "── 6. Rodar duas vezes seguidas: mesma saída, sem recriar nada"
montar_instalacao "$WORK/caso6"
OUTFILE="$WORK/saida6a.txt"; RC=0
rodar caso6 "$REGRAS_LEADS
$REGRAS_HONORARIOS" "leads
$TABELAS_HONORARIOS"
rc6a="$RC"
OUTFILE="$WORK/saida6b.txt"; RC=0
rodar caso6 "$REGRAS_LEADS
$REGRAS_HONORARIOS" "leads
$TABELAS_HONORARIOS"
rc6b="$RC"
check "a primeira execução termina em 0" test "$rc6a" -eq 0
check "a segunda execução termina em 0" test "$rc6b" -eq 0
check "as duas dizem a mesma contagem" \
  test "$(grep -o 'conferidas ([0-9]* declaradas' "$WORK/saida6a.txt")" \
       = "$(grep -o 'conferidas ([0-9]* declaradas' "$WORK/saida6b.txt")"
check "nenhuma das duas recriou regra" \
  nao_contem "Faltaram regras de isolamento" "$WORK/saida6b.txt"

# ── 7. A conferência do acesso ao banco ──────────────────────────────────────
echo "── 7. Acesso que não confere: sem ✓ do banco, e o aviso é a última coisa na tela"
for caso in reprova nao-roda; do
  montar_instalacao "$WORK/caso7$caso"
  OUTFILE="$WORK/saida7$caso.txt"; RC=0
  case "$caso" in reprova) export ACESSO='fn_x()' ;; *) export ACESSO_RC=2 ;; esac
  rodar "caso7$caso" "$REGRAS_LEADS" "leads"
  unset ACESSO ACESSO_RC
  check "$caso: não anuncia ✓ banco atualizado" nao_contem "✓ banco atualizado" "$OUTFILE"
  check "$caso: não anuncia ✓ Atualização concluída" nao_contem "✓ Atualização concluída" "$OUTFILE"
  check "$caso: o schema entrou, então o app novo sobe (status 0)" test "$RC" -eq 0
  check "$caso: repete o aviso no fim" grep -q "o banco NÃO terminou limpo nesta atualização" "$OUTFILE"
  check "$caso: e diz a causa certa" grep -q "regras de acesso dele não conferem" "$OUTFILE"
done

# ── 8. O update.sh conclui a restauração que ficou com o acesso pendente ─────
echo "── 8. Restauração pendente: só religa com o acesso conferido"
pendente() {  # pendente <caso>
  montar_instalacao "$WORK/$1"
  printf '%s\n' 'x/y' '111/y' 'app worker' 'supabase-rest' > "$WORK/$1/deskcommcrm/.deskcomm-acesso-pendente"
  : > "$DOCKER_LOG"; OUTFILE="$WORK/saida-$1.txt"; RC=0
}
pendente caso8a; ACESSO='fn_x()' rodar caso8a "$REGRAS_LEADS" "leads"
check "reprovado: sai em 1" test "$RC" -eq 1
check "reprovado: a API do banco não volta" nao_contem "^start " "$DOCKER_LOG"
check "reprovado: nem o app" nao_contem " up -d" "$DOCKER_LOG"
check "reprovado: a tela diz por quê" grep -q "DESLIGADO de propósito" "$OUTFILE"
check "reprovado: a marca fica" test -e "$WORK/caso8a/deskcommcrm/.deskcomm-acesso-pendente"
check "reprovado: a volta automática não fica armada" test ! -e "$WORK/caso8a/deskcommcrm/.update-vigia"
pendente caso8b; rodar caso8b "$REGRAS_LEADS_SELECT" "leads"
check "isolamento faltando: a API do banco também não volta" nao_contem "^start " "$DOCKER_LOG"
pendente caso8c; rodar caso8c "$REGRAS_LEADS" "leads"
check "conferido: status 0" test "$RC" -eq 0
check "conferido: religa a peça que a restauração parou" grep -q "^start supabase-rest" "$DOCKER_LOG"
check "conferido: sobe o app" grep -q " up -d" "$DOCKER_LOG"
check "conferido: a marca sai" test ! -e "$WORK/caso8c/deskcommcrm/.deskcomm-acesso-pendente"

# O operador troca a conexão do .env entre a restauração e a atualização.
echo "── 9. Restauração pendente e outra conexão no .env"
trocar() { printf 'SUPABASE_DB_ADMIN_URL=%s\n' "$2" >> "$WORK/$1/deskcommcrm/.env"; }
n=0
for url in 'postgresql://dono:s@x/y' 'postgresql://dono.p:s@pooler:6543/y'; do
  n=$((n + 1))
  pendente caso9r$n; trocar caso9r$n "$url"
  BANCO_ID=111/y ACESSO='fn_x()' rodar caso9r$n "$REGRAS_LEADS" "leads"
  check "$url, reprovado: sai em 1" test "$RC" -eq 1
  check "$url, reprovado: a API do banco não volta" nao_contem "^start " "$DOCKER_LOG"
  check "$url, reprovado: nem o app" nao_contem " up -d" "$DOCKER_LOG"
  check "$url, reprovado: a marca fica" test -e "$WORK/caso9r$n/deskcommcrm/.deskcomm-acesso-pendente"
  pendente caso9c$n; trocar caso9c$n "$url"
  BANCO_ID=111/y rodar caso9c$n "$REGRAS_LEADS" "leads"
  check "$url, conferido: status 0" test "$RC" -eq 0
  check "$url, conferido: religa a API do banco" grep -q "^start supabase-rest" "$DOCKER_LOG"
  check "$url, conferido: a marca sai" test ! -e "$WORK/caso9c$n/deskcommcrm/.deskcomm-acesso-pendente"
done
pendente caso9o; trocar caso9o 'postgresql://dono:s@outro/y'
BANCO_ID=222/y rodar caso9o "$REGRAS_LEADS" "leads"
check "outro banco, conferido: status 0" test "$RC" -eq 0
check "outro banco, conferido: sobe o app" grep -q " up -d" "$DOCKER_LOG"
check "outro banco: a API do que não terminou fica desligada" nao_contem "^start " "$DOCKER_LOG"
check "outro banco: e a tela diz qual peça" grep -q "segue desligada: supabase-rest" "$OUTFILE"
# A API que ficou desligada só volta com a conferência fechada no banco dela.
API="$WORK/caso9o/deskcommcrm/.deskcomm-acesso-pendente-api"
check "outro banco: a API desligada fica guardada" grep -qx "supabase-rest" "$API"
: > "$DOCKER_LOG"; RC=0; BANCO_ID=222/y rodar caso9o "$REGRAS_LEADS" "leads"
check "atualização seguinte: status 0" test "$RC" -eq 0
check "atualização seguinte: a API segue desligada" nao_contem "^start " "$DOCKER_LOG"
trocar caso9o 'postgresql://dono:s@x/y'
: > "$DOCKER_LOG"; RC=0; ACESSO='fn_x()' rodar caso9o "$REGRAS_LEADS" "leads"
check "de volta ao banco dela, reprovado: a API segue desligada" nao_contem "^start " "$DOCKER_LOG"
check "de volta ao banco dela, reprovado: e a tela diz" grep -q "segue desligada: supabase-rest" "$OUTFILE"
: > "$DOCKER_LOG"; RC=0; rodar caso9o "$REGRAS_LEADS" "leads"
check "de volta ao banco dela, conferido: a API volta" grep -q "^start supabase-rest" "$DOCKER_LOG"
check "de volta ao banco dela, conferido: nada fica guardado" test ! -e "$API"
pendente caso9p; trocar caso9p 'postgresql://dono:s@outro/y'
BANCO_ID=222/y ACESSO='fn_x()' rodar caso9p "$REGRAS_LEADS" "leads"
check "outro banco, reprovado: a API do banco não volta" nao_contem "^start " "$DOCKER_LOG"
check "outro banco, reprovado: nem o app" nao_contem " up -d" "$DOCKER_LOG"

# O kit do alvo é o que manda depois do checkout: v0.8.0 aqui não tem a função.
echo "── 10. Restauração pendente e uma versão que não conhece a conferência"
versao_antiga() {  # versao_antiga <caso>
  (
    cd "$WORK/$1/deskcommcrm" || exit 1
    git checkout --quiet -b antiga v0.9.0
    sed -i.bak '/^acesso_pendente() /d' hostgator-setup-kit/_common.sh && rm hostgator-setup-kit/_common.sh.bak
    git commit --quiet -am "v0.8.0" && git tag v0.8.0 && git checkout --quiet v0.9.0
  ) >/dev/null 2>&1
}
no_alvo() { [ "$(git -C "$WORK/$1/deskcommcrm" describe --tags --exact-match HEAD 2>/dev/null)" = "$2" ]; }
pendente caso10; versao_antiga caso10
ALVO=v0.8.0 rodar caso10 "$REGRAS_LEADS" "leads"
check "recusa com o código de quem não começou (3)" test "$RC" -eq 3
check "o código não troca" no_alvo caso10 v0.9.0
check "sem backup, sem parar e sem subir nada" test ! -e "$WORK/caso10/marca-backup"
check "nenhum contêiner é tocado" nao_contem "stop\|start\| up -d" "$DOCKER_LOG"
check "a marca fica" test -e "$WORK/caso10/deskcommcrm/.deskcomm-acesso-pendente"
check "diz como concluir na versão instalada" grep -q "update.sh --to v0.9.0 --force" "$OUTFILE"
rm "$WORK/caso10/deskcommcrm/.deskcomm-acesso-pendente"; RC=0
ALVO=v0.8.0 rodar caso10 "$REGRAS_LEADS" "leads"
check "sem restauração pendente, a mesma ida segue (controle)" no_alvo caso10 v0.8.0
pendente caso10b; versao_antiga caso10b
mv "$WORK/caso10b/deskcommcrm/.deskcomm-acesso-pendente" "$WORK/caso10b/deskcommcrm/.deskcomm-acesso-pendente-api"
SINGLE_SERVER=1 ALVO=v0.8.0 rodar caso10b "$REGRAS_LEADS" "leads"
check "single-server, só com a API desligada: também recusa" test "$RC" -eq 3
check "single-server, só com a API desligada: o código não troca" no_alvo caso10b v0.9.0

printf '\n'
if [ "$FAILS" -eq 0 ]; then echo "OK — todas as provas passaram."; else echo "FALHOU — $FAILS prova(s)."; fi
exit $((FAILS > 0))
