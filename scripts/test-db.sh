#!/usr/bin/env bash
# gov-loop G1-02 — baseline install+update gate + RLS isolation invariants.
#
# Sobe um Postgres efêmero (`pgvector/pgvector`, na major do PISO por padrão —
# quem quiser outra passa `TEST_DB_IMAGE`, e é assim que a matriz do job
# `invariants` roda pg15 e pg17), aplica supabase/baseline.sql
# em modo install e depois em modo update — as DUAS passadas com ON_ERROR_STOP=1,
# que é o que torna a segunda uma prova de idempotência e não só um "terminou"
# (issue #184) — e roda a suíte vitest de invariantes (tests/invariants/**)
# conectada ao container via `docker exec psql`, com a ordem dos arquivos
# EMBARALHADA e cada arquivo num banco próprio (issue #207).
# O container é SEMPRE derrubado no EXIT (sucesso ou falha).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# ⛔ O `vitest` TEM DE EXISTIR, e a conferência vem ANTES de subir o container.
#
# Medido em 2026-09-20: rodar `bash scripts/test-db.sh <arquivo>` (em vez de
# `pnpm test:db <arquivo>`) sai com **exit 127** e um log que parece sucesso — o
# container sobe, o baseline aplica em install E update, a saída enche de ✓, e a
# única linha vermelha é `vitest: comando não encontrado`, perdida no meio.
# Quem olha o rodapé não acha `Tests N failed` porque a suíte NUNCA RODOU: o
# instrumento faltou, e a ausência dele se parece com "rodou e passou".
#
# É a mesma classe de "instrumento quebrado devolve zero". O `pnpm` põe
# `node_modules/.bin` no PATH; um `bash` direto não. A guarda não conserta o
# caminho de propósito — ela RECUSA, dizendo qual comando usar, porque adivinhar
# o gerenciador de pacotes de quem chamou seria outro palpite.
#
# Antes do container: a recusa custa milissegundos em vez de um ciclo inteiro de
# subida e teardown.
if ! command -v vitest >/dev/null 2>&1; then
  echo "ERRO: \`vitest\` não está no PATH — a suíte de invariantes não rodaria." >&2
  echo "      Use \`pnpm test:db\` (ele põe node_modules/.bin no PATH)." >&2
  echo "      Você chamou: $0 $*" >&2
  exit 1
fi
BASELINE="$ROOT/supabase/baseline.sql"
# A PORTA: quem PEDE escolhe; quem não pede deixa o Docker escolher.
#
# Antes era 54329 fixo, e duas sessões rodando `test:db` ao mesmo tempo colidiam:
# a segunda morria com `Bind for 127.0.0.1:54329 failed: port is already
# allocated` e exit 125, ANTES de aplicar o baseline — um vermelho que não fala
# de schema nenhum. O contorno era combinar `TEST_DB_PORT` a mão entre as
# sessões, o que é disciplina onde devia ser mecanismo.
#
# Procurar uma porta livre e depois pedi-la teria uma corrida entre o "está
# livre" e o "me dá": duas sessões podem ver a mesma porta livre no mesmo
# instante. Publicar em `127.0.0.1::5432` faz o DAEMON alocar e devolver — não
# há janela. A porta efetiva é lida depois com `docker port`.
PORT_PEDIDA="${TEST_DB_PORT:-}"
PUBLICACAO="127.0.0.1::5432"
[ -n "$PORT_PEDIDA" ] && PUBLICACAO="127.0.0.1:${PORT_PEDIDA}:5432"

# O NOME não diz de quem é o container. Quando duas sessões precisam limpar "só
# os seus", a única saída hoje é inferir por porta publicada ou por prefixo de
# nome — e foi assim que uma limpeza de containers de uma sessão passou por cima
# dos de outra. Os labels fazem "só os meus" ser uma query:
#   docker ps --filter label=deskcomm.worktree=$PWD
DONO_WORKTREE="$ROOT"
DONO_BRANCH="$(git -C "$ROOT" branch --show-current 2>/dev/null || echo desconhecida)"
CONTAINER="deskcomm-test-db-$$"
# A MAJOR da imagem: quem PEDE escolhe, quem não pede fica no PISO — mesma
# forma da PORTA acima, e pelo mesmo motivo (mecanismo, não disciplina de quem
# chama). A matriz do job `invariants` (ci.yml) passa `TEST_DB_IMAGE` para
# cobrir pg15 E pg17; a máquina de quem só digita `pnpm test:db` continua
# medindo a versão mais pobre que dizemos suportar.
#
# pg15 e não pg17: o piso real do baseline é pg15 (`security_invoker` em view,
# baseline.sql:1215). O 17 vinha de 9 `GRANT … MAINTAIN` que o `pg_dump` de um
# projeto Supabase pg17 emitiu sozinho ao serializar o ACL das tabelas
# append-only — ninguém os escreveu, e nenhum código do projeto usa o
# privilégio. Testar no piso é o que faz este gate cobrir a instalação mais
# pobre que dizemos suportar, em vez da mais rica que temos à mão.
# Quem guarda o PADRÃO (pg15 no default, mesmo com a variável no lugar) é
# tests/unit/baseline-no-piso-do-postgres.test.ts.
IMAGE="${TEST_DB_IMAGE:-pgvector/pgvector:pg15}"
# O baseline é aplicado UMA vez, num banco-MOLDE. Cada ARQUIVO de tests/invariants
# recebe uma cópia nova dele — `create database postgres template $TEMPLATE`, ~0,2s
# medidos — feita pelo setupFile declarado em vitest.db.config.ts.
#
# Sem isso os 100 arquivos dividem um único banco global e o veredito do job
# obrigatório `invariants` passa a depender da ORDEM em que o vitest resolveu
# rodá-los (issue #207): medido em a8b09280, 3 de 4 seeds de
# `--sequence.shuffle.files` ficavam vermelhas — por colisão de fixture entre
# arquivos, não por defeito do produto. Gate que sorteia não prova o isolamento
# multi-tenant que ele carrega.
TEMPLATE="inv_baseline"
TEMPLATE_UMA_APLICACAO="inv_baseline_uma_aplicacao"

[ -f "$BASELINE" ] || { echo "FATAL: $BASELINE não encontrado" >&2; exit 1; }

# O DETECTOR DE ÁRVORE VIVA — o script desconfiando de si mesmo.
#
# Esta suíte lê o `baseline.sql` no começo e roda por até ~15 minutos. Se alguém
# (ou você, noutra janela) editar o baseline ou um invariante NO MEIO da corrida,
# o veredito do fim não descreve nenhuma árvore que exista: metade dele mediu o
# arquivo antigo. Já aconteceu — 44 minutos de suíte sobre um baseline que estava
# sendo reescrito, e a divergência só apareceu depois, comparando mtime a mão.
#
# `find -newer` em vez de `stat`: `stat -f %m` (BSD/macOS) e `stat -c %Y` (GNU/CI)
# têm sintaxes incompatíveis, e um detector que falhe no CI é pior que nenhum.
# ⚠️ SEM `-t`, e com os X explícitos. O `mktemp -t <prefixo>` do BSD (macOS)
# aceita template sem `XXXXXX`; o GNU (Linux, que é o runner do CI) recusa com
# "too few X's in template" e derruba o job em 22 segundos, antes de subir banco
# nenhum. Verde no meu laptop, vermelho no CI — e a branch nunca tinha passado
# por CI para a divergência aparecer.
#
# Esta forma é idêntica nos dois: caminho completo, seis X, sem depender de como
# cada `mktemp` interpreta `-t`.
CARIMBO="$(mktemp "${TMPDIR:-/tmp}/deskcomm-test-db-carimbo.XXXXXX")"
MEDIDOS=("$BASELINE" "$ROOT/tests/invariants" "$ROOT/scripts/test-db.sh" "$ROOT/vitest.db.config.ts")

arvore_mexeu() {
  find "${MEDIDOS[@]}" -type f -newer "$CARIMBO" 2>/dev/null | head -20
}

# A RECUSA. Chamada depois do vitest e ANTES da palavra "verde", porque o que se
# recusa aqui é o próprio resultado — inclusive um resultado que passou.
recusar_se_a_arvore_mexeu() {
  mexidos="$(arvore_mexeu)"
  if [ -n "$mexidos" ]; then
    echo "" >&2
    echo "FATAL: a árvore mudou DURANTE a corrida — este resultado não vale, tenha ele passado ou não." >&2
    echo "       Arquivos tocados depois do início:" >&2
    echo "$mexidos" | sed 's/^/         /' >&2
    echo "       O veredito acima mediu uma mistura: parte do run viu o arquivo antigo," >&2
    echo "       parte viu o novo, e nenhuma árvore que existe hoje foi medida inteira." >&2
    echo "       Rode de novo com a árvore parada." >&2
    exit 1
  fi
}

# O PARALELO: `TEST_DB_WORKERS=N` (padrão 1, que é o caminho de sempre).
#
# Com N > 1, este processo não sobe container nenhum. Ele chama N vezes este
# mesmo script como PREPARADOR (cada um sobe o SEU container e faz o preparo
# inteiro de sempre, com todas as conferências) e roda UM vitest com N workers.
# O setupFile (tests/db/banco-limpo-por-arquivo.ts) aponta cada worker para um
# container pelo `VITEST_POOL_ID`: cada arquivo continua com banco próprio, e
# dois workers nunca dividem um container — o isolamento da issue #207 por
# construção, sem mudar teste nenhum.
#
# A ordem do encerramento é a que não deixa container para trás:
#   1. escreve "parar" e manda TERM aos preparadores (o trap de cada um remove
#      o seu container);
#   2. ESPERA todos saírem;
#   3. só então remove o que ainda tiver o label desta rodada — o container de
#      um preparador morto por kill -9, que não rodou trap nenhum.
# Varrer antes de esperar perderia o container que um preparador ainda lento
# cria depois da varredura.
WORKERS="${TEST_DB_WORKERS:-1}"
case "$WORKERS" in
  ''|*[!0-9]*|0) echo "FATAL: TEST_DB_WORKERS precisa ser um inteiro maior que zero (veio '$WORKERS')" >&2; exit 1;;
esac
if [ -z "${TEST_DB_PREPARO:-}" ] && [ "$WORKERS" -gt 1 ]; then
  if [ -n "$PORT_PEDIDA" ]; then
    echo "FATAL: TEST_DB_PORT=$PORT_PEDIDA com TEST_DB_WORKERS=$WORKERS: N containers não publicam a mesma porta." >&2
    exit 1
  fi
  RODADA="test-db-$$-$(date +%s)"
  DIR_RODADA="$(mktemp -d "${TMPDIR:-/tmp}/deskcomm-test-db-rodada.XXXXXX")"
  PREPARADORES=()
  encerrar_rodada() {
    touch "$DIR_RODADA/parar"
    for p in ${PREPARADORES[@]+"${PREPARADORES[@]}"}; do kill -TERM "$p" 2>/dev/null || true; done
    for p in ${PREPARADORES[@]+"${PREPARADORES[@]}"}; do wait "$p" 2>/dev/null || true; done
    sobras="$(docker ps -aq --filter "label=deskcomm.rodada=$RODADA" 2>/dev/null || true)"
    if [ -n "$sobras" ]; then
      echo "==> teardown: removendo container de preparador que não saiu sozinho"
      # shellcheck disable=SC2086
      docker rm -fv $sobras >/dev/null 2>&1 || true
    fi
    rm -rf "$DIR_RODADA"
    rm -f "$CARIMBO"
  }
  trap encerrar_rodada EXIT

  # As tags da conferência do update.sh, UMA vez, antes dos preparadores. Num
  # checkout raso (o do CI) cada preparador buscaria as mesmas tags ao mesmo
  # tempo, e os N disputam o `.git/shallow.lock`: medido no ubuntu-latest com
  # N=4 (#6613, run 50339452724), o preparo caiu em 30 s com "Unable to create
  # '.git/shallow.lock': File exists". Com a release fixada no ambiente e as
  # tags já no repositório, o preparador só lê.
  release_do_kit="$(bash "$ROOT/scripts/conferir-isolamento-do-kit.sh" --prepare-releases)"
  export CONFERENCIA_KIT_RELEASE="${release_do_kit#CONFERENCIA_KIT_RELEASE=}"

  echo "==> $WORKERS containers, um por worker do vitest (rodada $RODADA)"
  for i in $(seq 1 "$WORKERS"); do
    TEST_DB_PREPARO="$DIR_RODADA/$i" TEST_DB_RODADA="$RODADA" TEST_DB_PAI="$$" \
      bash "$0" > "$DIR_RODADA/$i.log" 2>&1 &
    PREPARADORES+=("$!")
  done

  # Espera os N. Um preparador que sai antes de ficar pronto derruba a rodada:
  # rodar com menos containers do que workers poria dois workers no mesmo banco.
  while :; do
    prontos=0
    for i in $(seq 1 "$WORKERS"); do
      if [ -f "$DIR_RODADA/$i.pronto" ]; then
        prontos=$((prontos + 1))
      elif ! kill -0 "${PREPARADORES[$((i - 1))]}" 2>/dev/null; then
        echo "FATAL: o preparo do container $i de $WORKERS falhou. O log dele:" >&2
        cat "$DIR_RODADA/$i.log" >&2
        exit 1
      fi
    done
    [ "$prontos" -eq "$WORKERS" ] && break
    sleep 1
  done

  # O preparo é o mesmo nos N: mostrar um basta, e um vermelho de schema
  # aparece acima, no log de quem falhou, sem N cópias intercaladas.
  cat "$DIR_RODADA/1.log"
  echo "    ✓ os outros $((WORKERS - 1)) containers passaram pelo mesmo preparo"
  POOL=""
  for i in $(seq 1 "$WORKERS"); do POOL="$POOL $(cat "$DIR_RODADA/$i.pronto")"; done

  echo "==> invariantes: vitest com $WORKERS workers, um container cada — banco novo por ARQUIVO, ordem sorteada"
  TEST_DB_POOL="${POOL# }" TEST_DB_TEMPLATE="$TEMPLATE" \
    TEST_DB_TEMPLATE_UMA_APLICACAO="$TEMPLATE_UMA_APLICACAO" \
    vitest run --config vitest.db.config.ts --sequence.shuffle.files=true \
      --fileParallelism --maxWorkers="$WORKERS" "$@"

  recusar_se_a_arvore_mexeu
  echo "==> test:db verde"
  exit 0
fi

cleanup() {
  echo "==> teardown: removendo container $CONTAINER"
  # `-v` REMOVE OS VOLUMES ANÔNIMOS, e sem ele cada rodada vazava ~68 MB.
  #
  # A imagem `pgvector/pgvector` — em qualquer das tags que este harness usa,
  # pg15 ou pg17 — declara `VOLUME /var/lib/postgresql/data` no
  # Dockerfile (`docker image inspect … .Config.Volumes`), então todo container
  # criado sem `-v` explícito ganha um volume ANÔNIMO. O `--rm` do `docker run`
  # cuidaria disso ao término normal, mas quem chega primeiro é este trap, e
  # `docker rm -f` sem `-v` remove o container e DEIXA o volume.
  #
  # Medido, com contagem antes/depois: `docker rm -f` → +1 volume órfão;
  # `docker rm -fv` → nenhum. Numa máquina de desenvolvimento onde esta suíte
  # roda dezenas de vezes por dia, isso somou **355 volumes órfãos e 24 GB** —
  # o suficiente para encher o disco e derrubar o daemon do Docker, que é como
  # o defeito apareceu (2026-08-25: `No space left on device` em toda escrita,
  # inclusive a do próprio harness).
  #
  # O sintoma não aponta para cá: o disco enche horas depois, e quem paga é a
  # próxima sessão a rodar qualquer coisa.
  docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
  rm -f "$CARIMBO"
}
trap cleanup EXIT

echo "==> subindo $IMAGE como $CONTAINER (worktree $DONO_WORKTREE, branch $DONO_BRANCH)"
# `jit=off` porque o Postgres do Supabase vem sem JIT (`pg_jit_available()` = f, medido nas
# imagens 15.8.1.085 e 15.19.0.007) e esta imagem tem: com a RLS aninhada de `conversations`, ele gastava ~3 s compilando uma
# consulta de ~25 ms, e o caso que a repete 48 vezes encostava no limite de 30 s.
docker run -d --rm --name "$CONTAINER" \
  -p "$PUBLICACAO" \
  --label "deskcomm.harness=test-db" \
  --label "deskcomm.rodada=${TEST_DB_RODADA:-$$}" \
  --label "deskcomm.worktree=$DONO_WORKTREE" \
  --label "deskcomm.branch=$DONO_BRANCH" \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=postgres \
  "$IMAGE" -c jit=off >/dev/null

# A porta EFETIVA só se sabe depois de o daemon alocar.
#
# ⚠️ E ela tem de ser EXPORTADA para o vitest: 49 arquivos de tests/invariants
# abrem conexão TCP em `process.env.TEST_DB_PORT ?? 54329`. Hoje isso funciona
# por acidente — a env do shell de quem chamou é herdada. Com a porta escolhida
# aqui dentro, sem o export os 49 iriam bater na 54329, que é de outra pessoa ou
# de ninguém.
PORT="$(docker port "$CONTAINER" 5432/tcp | head -1 | sed 's/.*://')"
[ -n "$PORT" ] || { echo "FATAL: não consegui ler a porta publicada do container" >&2; exit 1; }
export TEST_DB_PORT="$PORT"
echo "    ✓ publicado em 127.0.0.1:$PORT"

# Espera o servidor DEFINITIVO (o initdb sobe um temporário só em socket;
# testar via TCP 127.0.0.1 evita o falso-ready da fase de init).
ready=0
for _ in $(seq 1 60); do
  if docker exec "$CONTAINER" psql -h 127.0.0.1 -U postgres -d postgres -c "select 1" >/dev/null 2>&1; then
    ready=1; break
  fi
  sleep 1
done
[ "$ready" = 1 ] || { echo "FATAL: postgres não ficou pronto em 60s" >&2; exit 1; }

docker exec "$CONTAINER" psql -U postgres -d postgres -q -c "create database $TEMPLATE" >/dev/null

psql_install() {
  docker exec -i "$CONTAINER" psql -U postgres -d "$TEMPLATE" -v ON_ERROR_STOP=1 -q -f - "$@"
}

# Toda aplicação do baseline deixa UMA linha em `test_db.aplicacoes_do_baseline`,
# no próprio molde. Com isso um invariante PROVA quantas aplicações o banco que ele
# lê recebeu, em vez de confiar na posição das linhas deste script.
aplicar_baseline() {
  psql_install < "$BASELINE"
  psql_install <<'SQL'
set client_min_messages = warning;
create schema if not exists test_db;
create table if not exists test_db.aplicacoes_do_baseline (aplicada_em timestamptz not null default clock_timestamp());
insert into test_db.aplicacoes_do_baseline default values;
SQL
}

echo "==> prelude: stubs mínimos do Supabase (roles, auth.uid(), extensions)"
# Um Postgres cru não tem os roles/schemas do Supabase que o baseline (pg_dump) supõe.
# Criamos os stubs mínimos AQUI — nunca editar o baseline.sql pra isso.
psql_install <<'SQL'
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
  -- O papel do serviço de login (GoTrue), que existe em todo projeto Supabase.
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    create role supabase_auth_admin nologin;
  end if;
end
$$;

-- O DEFAULT ACL QUE TODO PROJETO SUPABASE JÁ TEM ANTES DE QUALQUER SQL NOSSO.
--
-- Sem estas 4 linhas o Postgres efêmero NÃO é o banco do produto, e a diferença
-- não é cosmética: ela apaga uma classe inteira de defeito do campo de visão do
-- job `invariants`.
--
-- O `pg_dump` do baseline emite, na linha ~3960, o `ALTER DEFAULT PRIVILEGES ...
-- GRANT ALL ON FUNCTIONS TO anon` — mas ele só o emite PORQUE a entrada já
-- existia no projeto de origem. Num Supabase de verdade (nuvem, que é o que o
-- `hostgator-setup-kit/install.sh` manda o cliente usar, ou a CLI local) essa
-- entrada em `pg_default_acl` é gravada pelo bootstrap do Supabase, ANTES de
-- `install.sh`/`update.sh` rodarem. Consequência: toda função que o baseline cria
-- — inclusive as ~27 do CORPO do dump — nasce com EXECUTE para anon.
--
-- Num Postgres cru, ao contrário, a entrada só passa a existir NA linha 3960 — e
-- as funções do corpo, criadas antes dela, nascem limpas. Medido em 2026-08-08,
-- pg17 descartável, baseline @9249e6f2 aplicado com e sem este bloco:
--
--     sem  -> 0 de 27 SECURITY DEFINER de public executáveis por anon
--     com  -> 6 de 27  (activate_kb_version, fn_decrypt_oauth, fn_encrypt_oauth,
--                       fn_lgpd_cascade_redact_contact, fn_update_budget_consumption,
--                       retrieve_top_k_chunks)
--
-- As mesmas 6, exatamente, que `select ... has_function_privilege('anon', ...)`
-- devolve no `supabase_db_deskcomm-crm` desta máquina hoje. Ou seja: o gate estava
-- verde medindo um universo onde o defeito não pode existir.
--
-- `revoke execute ... from public` no default também é fiel ao produto: no
-- Supabase real o `proacl` das definer de public NÃO tem `=X` (grant a PUBLIC),
-- então lá a exposição vem do grant DIRETO a anon — o caminho que
-- `revoke from public` sozinho não fecha.
alter default privileges for role postgres in schema public grant all on functions to anon;
alter default privileges for role postgres in schema public grant all on functions to authenticated;
alter default privileges for role postgres in schema public grant all on functions to service_role;
alter default privileges for role postgres in schema public revoke execute on functions from public;

-- O MESMO DEFAULT ACL, PARA TABELAS (issue #887).
--
-- O bloco acima cobria só funções, e o gate ficava cego para privilégio das
-- tabelas do CORPO do dump. Num Supabase de verdade toda tabela criada em
-- `public` nasce com privilégio total para anon, authenticated e service_role, e
-- o `GRANT` que o dump enumera depois só ACRESCENTA — não revoga nada. Aqui, sem
-- estas linhas, a tabela do corpo nascia só com o que o dump concede, e um
-- invariante do tipo "o papel X não tem o privilégio Y na tabela Z" sobre ela
-- ficava verde por construção. As tabelas do apêndice nunca tiveram o problema:
-- nascem depois do `ALTER DEFAULT PRIVILEGES … ON TABLES` que o próprio dump grava.
-- Foi assim que o `service_role` seguia apagando e reescrevendo linhas de
-- `api_audit_log` com este gate verde, até a migration 0258.
--
-- Medido em 2026-09-17 no `pg_default_acl` de um Supabase local
-- (supabase/postgres:17.6.1.106):
--
--     postgres | public | TABLES | {postgres=arwdDxtm,anon=arwdDxtm,
--                                   authenticated=arwdDxtm,service_role=arwdDxtm}
--
-- `grant all` reproduz as duas majors: o `m` (MAINTAIN) só existe no pg17.
--
-- `scripts/test-update-com-dados.sh` extrai este bloco inteiro, então as linhas
-- abaixo valem para os dois scripts.
alter default privileges for role postgres in schema public grant all on tables to anon;
alter default privileges for role postgres in schema public grant all on tables to authenticated;
alter default privileges for role postgres in schema public grant all on tables to service_role;

-- PERFIL LEGADO DO BOOTSTRAP, TAMBÉM PARA SEQUENCES (Refs #887).
--
-- O harness reproduz o perfil ALL observado nas imagens Supabase legadas, para
-- que um REVOKE do produto seja testado contra uma origem realmente concedida.
-- Isso NÃO obriga tabelas finais a manter ALL nem desfaz o fechamento escolhido
-- pelo provedor (decisão219A). É uma régua do instrumento, não uma migration.
-- Em sequence, ALL concede SELECT, UPDATE e USAGE. nextval aceita USAGE OU
-- UPDATE; currval/lastval aceitam USAGE OU SELECT. Sem a concessão de sequence,
-- o modelo fica mais restritivo que o perfil legado e uma negação pode passar
-- no gate enquanto o papel conseguiria usar a sequence no produto modelado.
--
-- Perfil medido em supabase/postgres:15.19.0.004 (26/10/2026):
-- postgres/public: TABLES arwdDxt, SEQUENCES rwU, FUNCTIONS X nos três papéis.
-- No PG17, ALL de tabela inclui também MAINTAIN. A sonda abaixo registra o
-- conjunto inteiro da major, antes de qualquer SQL do baseline.
alter default privileges for role postgres in schema public grant all on sequences to anon;
alter default privileges for role postgres in schema public grant all on sequences to authenticated;
alter default privileges for role postgres in schema public grant all on sequences to service_role;

create schema if not exists auth;
create schema if not exists extensions;

-- O baseline referencia extensions.uuid_generate_v4/gen_random_bytes e os tipos
-- public.vector/public.citext + gin_trgm_ops, mas não cria as extensões (pg_dump).
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists vector with schema public;
create extension if not exists citext with schema public;
create extension if not exists pg_trgm with schema public;

-- Stubs de storage (o apêndice do baseline cria buckets + policies em storage.objects).
create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz not null default now()
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text,
  owner uuid,
  metadata jsonb,
  created_at timestamptz not null default now()
);

-- Stub de auth.users (FKs do baseline apontam pra cá).
--
-- `raw_user_meta_data` entrou com a migration 0202 (fn_conversation_assign
-- passou a ler `raw_user_meta_data->>'full_name'` dentro da definer) — é o
-- nome real da coluna no GoTrue, não um apelido do stub.
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Contrato Supabase usado pelo suporte: sessão é do Auth, nunca do produto.
create table if not exists auth.sessions (
 id uuid primary key, user_id uuid not null references auth.users(id),
 aal text, not_after timestamptz
);
create table if not exists auth.mfa_factors (
 id uuid primary key, user_id uuid not null references auth.users(id), status text, factor_type text default 'totp'
);
create or replace function auth.jwt() returns jsonb language sql stable as $$
 select coalesce(nullif(current_setting('request.jwt.claim',true),''),nullif(current_setting('request.jwt.claims',true),''))::jsonb;
$$;

-- Stub de auth.uid() lendo o claim `sub` de request.jwt.claims (mesmo contrato
-- do Supabase; os testes simulam o JWT via set_config).
--
-- O CORPO ABAIXO É CÓPIA FIEL do `auth.uid()` do Supabase — conferido em
-- 2026-08-11 com `pg_get_functiondef` no `supabase_db_deskcomm-crm` (imagem
-- supabase/postgres:17.6.1.106). A cópia importa por causa de UM detalhe que a
-- versão anterior deste stub errava:
--
--     antes:  nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')
--     real:   nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
--
-- O `nullif` do original protege o CAST; o do stub protegia o resultado. Um GUC
-- customizado que já foi tocado numa transação anterior passa a existir com
-- string VAZIA em vez de NULL — e aí o stub estourava
-- `invalid input syntax for type json` onde o Supabase devolve NULL sossegado.
-- Consequência: qualquer função que chame `auth.uid()` incondicionalmente (o
-- guard `if auth.uid() is not null and not fn_role_at_least(...)`, que é o
-- padrão deste schema) quebrava no gate e passava em produção. Instrumento que
-- diverge do produto não mede o produto.
create or replace function auth.uid() returns uuid
  language sql stable
  as $fn$
    select coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    )::uuid
  $fn$;

grant usage on schema auth, extensions, storage to anon, authenticated, service_role;
grant select on auth.users to anon, authenticated, service_role;
SQL

echo "==> conferindo que o banco efêmero é o do PRODUTO (antes do baseline)"
# A guarda tem de rodar AQUI e não na suíte de invariantes, e isto foi medido:
# o próprio baseline traz o `ALTER DEFAULT PRIVILEGES … TO anon` na linha ~3960,
# então DEPOIS de aplicá-lo a entrada em pg_default_acl existe de qualquer jeito e
# uma asserção lá dentro passa sempre — verde por não medir nada. A diferença entre
# o banco fiel e o fictício só é observável NESTE instante: antes do baseline.
#
# A sonda cria uma definer de mentira e mede o ACL dela. Se as 4 linhas de `alter
# default privileges` acima desaparecerem — perda silenciosa, que nenhum grep de
# símbolo acha e que qualquer convergência no prelude sobrescreve sem conflito —,
# este passo derruba o run com a razão escrita, em vez de a suíte inteira ficar
# verde medindo o universo errado.
#
# O QUE ELA MEDE, e por que não é `has_function_privilege`: a primeira versão
# perguntava se `anon` PODE executar, e aprovava os dois mundos. Num Postgres cru
# a função nasce com o grant a PUBLIC (`=X/postgres`), do qual `anon` herda — o
# privilégio EFETIVO é `true` sem nenhum default ACL. É a mesma armadilha das duas
# origens de EXECUTE que a doutrina descreve (CLAUDE.md, migrations item 9), aqui
# do lado do instrumento. O que distingue os mundos é o grant DIRETO a `anon` no
# `proacl`, que só existe se `pg_default_acl` tiver a entrada.
#
# `-q` é obrigatório: sem ele o stdout leva "CREATE FUNCTION"/"DROP FUNCTION"
# junto do resultado e a comparação com "t" falha sempre — sonda que reprova o
# banco certo é tão inútil quanto sonda que aprova o errado.
# Recibo próprio do harness, anterior ao baseline. O schema test_db já é usado
# pelos marcadores; sua ACL compartilhada permanece intacta. Só esta tabela nova
# é fechada aos papéis da API. Os moldes copiam o recibo, não os objetos de sonda.
psql_install <<'SQL'
create schema if not exists test_db;
create table test_db.acl_do_bootstrap (
  familia text not null,
  papel text not null,
  major integer not null,
  perfil text not null,
  antes_do_baseline boolean not null,
  sondas_removidas_antes_do_baseline boolean not null default false,
  diretos text[] not null,
  efetivos text[] not null,
  primary key (familia, papel)
);
revoke all on table test_db.acl_do_bootstrap from public, anon, authenticated, service_role;
SQL

fidelidade="$(docker exec -i "$CONTAINER" psql -U postgres -d "$TEMPLATE" -v ON_ERROR_STOP=1 -q -tA -f - <<'SQL'
create function public.fn_sonda_fidelidade_do_harness() returns int
  language sql security definer as $fn$ select 1 $fn$;
select exists (
  select 1 from pg_proc p, unnest(coalesce(p.proacl, '{}'::aclitem[])) a
   where p.proname = 'fn_sonda_fidelidade_do_harness'
     and split_part(a::text, '=', 1) = 'anon'
);

-- A ACL direta registra a origem; a efetiva também pode vir de herança/PUBLIC.
insert into test_db.acl_do_bootstrap
  (familia, papel, major, perfil, antes_do_baseline, diretos, efetivos)
select 'functions', papel, current_setting('server_version_num')::integer / 10000,
       'supabase-public-legado-all',
       to_regclass('public.organizations') is null
         and to_regclass('test_db.aplicacoes_do_baseline') is null,
       coalesce((select array_agg(distinct a.privilege_type order by a.privilege_type)
                   from pg_proc objeto, aclexplode(objeto.proacl) a
                  where objeto.oid = 'public.fn_sonda_fidelidade_do_harness()'::regprocedure and a.grantee = papel::regrole), '{}'::text[]),
       coalesce((select array_agg(privilegio order by privilegio)
                   from unnest(array['EXECUTE']::text[]) privilegios(privilegio)
                  where has_function_privilege(papel, 'public.fn_sonda_fidelidade_do_harness()', privilegio)), '{}'::text[])
  from (values ('anon'), ('authenticated'), ('service_role')) papeis(papel);
drop function public.fn_sonda_fidelidade_do_harness();
SQL
)"
if [ "$fidelidade" != "t" ]; then
  echo "FATAL: neste banco uma SECURITY DEFINER nova em public NÃO nasce com grant DIRETO a anon." >&2
  echo "       Num projeto Supabase de verdade — o que install.sh manda o cliente criar — ela nasce," >&2
  echo "       porque o bootstrap do Supabase grava um ALTER DEFAULT PRIVILEGES … TO anon em" >&2
  echo "       pg_default_acl ANTES de qualquer SQL nosso. Sem reproduzir isso aqui, o gate" >&2
  echo "       hardening-definer-varredura fica VERDE com 6 funções expostas à anon key em" >&2
  echo "       produção (medido 2026-08-08, baseline 9249e6f2). Restaure as 4 linhas de" >&2
  echo "       'alter default privileges … on functions' no prelude acima." >&2
  exit 1
fi
echo "    ✓ definer nova nasce com grant direto a anon (armadilha do produto reproduzida)"

# A GÊMEA PARA TABELAS (issue #887), no mesmo instante e pelo mesmo motivo da de
# funções. O próprio baseline grava um `ALTER DEFAULT PRIVILEGES … ON TABLES`,
# DEPOIS das tabelas do corpo do dump: uma tabela de sonda criada depois do
# baseline nasceria certa com ou sem as linhas do prelude. Só antes dele a sonda
# mede o prelude e nada além. Depois do baseline os dois bancos ainda diferem,
# mas só nas tabelas do corpo cujo GRANT enumerado omite o privilégio:
#   grep -nE '^GRANT [A-Z,]+ ON TABLE' supabase/baseline.sql | grep -v 'GRANT ALL'
#
# Mede os TRÊS papéis, e não só anon como a sonda de funções: o dano que abriu a
# issue foi do service_role, e uma sonda que olhasse só anon aprovaria o prelude
# sem a linha dele. DELETE é o privilégio medido porque é o que apaga linha de
# tabela append-only.
fidelidade_tabelas="$(docker exec -i "$CONTAINER" psql -U postgres -d "$TEMPLATE" -v ON_ERROR_STOP=1 -q -tA -f - <<'SQL'
create table public.sonda_fidelidade_do_harness (id int);
select count(distinct a.grantee)
  from pg_class c, aclexplode(c.relacl) a
 where c.oid = 'public.sonda_fidelidade_do_harness'::regclass
   and a.privilege_type = 'DELETE'
   and a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole);

-- A ACL direta registra a origem; a efetiva também pode vir de herança/PUBLIC.
insert into test_db.acl_do_bootstrap
  (familia, papel, major, perfil, antes_do_baseline, diretos, efetivos)
select 'tables', papel, current_setting('server_version_num')::integer / 10000,
       'supabase-public-legado-all',
       to_regclass('public.organizations') is null
         and to_regclass('test_db.aplicacoes_do_baseline') is null,
       coalesce((select array_agg(distinct a.privilege_type order by a.privilege_type)
                   from pg_class objeto, aclexplode(objeto.relacl) a
                  where objeto.oid = 'public.sonda_fidelidade_do_harness'::regclass and a.grantee = papel::regrole), '{}'::text[]),
       coalesce((select array_agg(privilegio order by privilegio)
                   from unnest(array['DELETE','INSERT','REFERENCES','SELECT','TRIGGER','TRUNCATE','UPDATE']::text[] || case when current_setting('server_version_num')::integer >= 170000 then array['MAINTAIN']::text[] else '{}'::text[] end) privilegios(privilegio)
                  where has_table_privilege(papel, 'public.sonda_fidelidade_do_harness', privilegio)), '{}'::text[])
  from (values ('anon'), ('authenticated'), ('service_role')) papeis(papel);
drop table public.sonda_fidelidade_do_harness;
SQL
)"
if [ "$fidelidade_tabelas" != "3" ]; then
  echo "FATAL: neste banco uma tabela nova em public NÃO nasce com DELETE direto para anon," >&2
  echo "       authenticated e service_role (achei ${fidelidade_tabelas:-nada} de 3). Num projeto" >&2
  echo "       Supabase de verdade ela nasce, porque o bootstrap grava um ALTER DEFAULT PRIVILEGES" >&2
  echo "       … ON TABLES em pg_default_acl antes de qualquer SQL nosso. Sem reproduzir isso," >&2
  echo "       um invariante que afirme 'o papel X não tem o privilégio Y na tabela Z' sobre uma" >&2
  echo "       tabela do corpo do dump fica VERDE por construção (issue #887). Restaure as 3 linhas de" >&2
  echo "       'alter default privileges … on tables' no prelude acima." >&2
  exit 1
fi
echo "    ✓ tabela nova nasce com DELETE direto para anon, authenticated e service_role"

# A terceira família é medida também antes do baseline, em objeto próprio.
# USAGE direto nos três papéis identifica a concessão do perfil legado. Não é a
# única forma de autorizar nextval: UPDATE também basta. O recibo guarda SELECT,
# UPDATE e USAGE, por papel, para não confundir essa sonda com prova de uso.
fidelidade_sequences="$(docker exec -i "$CONTAINER" psql -U postgres -d "$TEMPLATE" -v ON_ERROR_STOP=1 -q -tA -f - <<'SQL'
create sequence public.sonda_fidelidade_do_harness_seq;
select count(distinct a.grantee)
  from pg_class c, aclexplode(c.relacl) a
 where c.oid = 'public.sonda_fidelidade_do_harness_seq'::regclass
   and a.privilege_type = 'USAGE'
   and a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole);

-- A ACL direta registra a origem; a efetiva também pode vir de herança/PUBLIC.
insert into test_db.acl_do_bootstrap
  (familia, papel, major, perfil, antes_do_baseline, diretos, efetivos)
select 'sequences', papel, current_setting('server_version_num')::integer / 10000,
       'supabase-public-legado-all',
       to_regclass('public.organizations') is null
         and to_regclass('test_db.aplicacoes_do_baseline') is null,
       coalesce((select array_agg(distinct a.privilege_type order by a.privilege_type)
                   from pg_class objeto, aclexplode(objeto.relacl) a
                  where objeto.oid = 'public.sonda_fidelidade_do_harness_seq'::regclass and a.grantee = papel::regrole), '{}'::text[]),
       coalesce((select array_agg(privilegio order by privilegio)
                   from unnest(array['SELECT','UPDATE','USAGE']::text[]) privilegios(privilegio)
                  where has_sequence_privilege(papel, 'public.sonda_fidelidade_do_harness_seq', privilegio)), '{}'::text[])
  from (values ('anon'), ('authenticated'), ('service_role')) papeis(papel);
drop sequence public.sonda_fidelidade_do_harness_seq;
SQL
)"
if [ "$fidelidade_sequences" != "3" ]; then
  echo "FATAL: o bootstrap de teste não reproduziu USAGE direto em sequence nos três papéis." >&2
  echo "       Perfil legado ALL: sem essa origem, o modelo é mais restritivo e pode aprovar" >&2
  echo "       uma negação que não valeria no produto modelado. Confira as três concessões" >&2
  echo "       on sequences do prelude; nextval admite USAGE OU UPDATE." >&2
  exit 1
fi
echo "    ✓ sequence nova nasce com USAGE direto para anon, authenticated e service_role"

# A prova de remoção também é anterior ao produto, não apenas ao Vitest.
psql_install <<'SQL'
update test_db.acl_do_bootstrap
   set sondas_removidas_antes_do_baseline =
       to_regclass('public.sonda_fidelidade_do_harness') is null
       and to_regclass('public.sonda_fidelidade_do_harness_seq') is null
       and to_regprocedure('public.fn_sonda_fidelidade_do_harness()') is null
       and to_regclass('public.organizations') is null
       and to_regclass('test_db.aplicacoes_do_baseline') is null;
SQL

echo "==> modo INSTALL: aplicando baseline.sql com ON_ERROR_STOP=1"
aplicar_baseline
echo "    ✓ install ok"

# O MOLDE DE APLICAÇÃO ÚNICA: cópia do banco NESTE instante, antes do UPDATE.
#
# O `install.sh` aplica o baseline UMA vez. O molde acima recebe DUAS, e a segunda
# esconde toda diferença entre instalação nova e atualização: o que a primeira
# passada deixou de fazer por ordem dentro do arquivo, a segunda faz. Invariante
# que precisa medir a instalação nova lê `$TEST_DB_TEMPLATE_UMA_APLICACAO` e confere
# em `test_db.aplicacoes_do_baseline` que ela é de fato de UMA aplicação.
docker exec "$CONTAINER" psql -U postgres -d template1 -q -v ON_ERROR_STOP=1 \
  -c "create database $TEMPLATE_UMA_APLICACAO template $TEMPLATE" >/dev/null
echo "    ✓ molde de aplicação única: $TEMPLATE_UMA_APLICACAO"

# COM `ON_ERROR_STOP=1`, e é isto que torna o passo uma prova (issue #184).
#
# Antes ele re-aplicava SEM a flag e chamava o resultado de "idempotência". Não
# era: sem a flag o psql segue após cada erro, então o passo saía verde com 301
# erros dentro — inclusive os 4 `policy already exists` que faziam uma mudança de
# RLS do apêndice NÃO chegar ao clone. O `update.sh` também roda sem a flag e
# filtra esses erros como benignos, então nem ele nem este gate viam o defeito, e
# o README dizia "provando idempotência" apontando para cá.
#
# A flag é a diferença entre "re-aplicar terminou" e "re-aplicar não errou".
echo "==> modo UPDATE: re-aplicando baseline.sql COM ON_ERROR_STOP=1 (idempotência de verdade)"
aplicar_baseline
echo "    ✓ update ok (zero erro na re-aplicação)"

# A conferência de isolamento do KIT, contra o banco que acabou de receber o
# baseline — a do update.sh deste checkout, a da última release publicada (é a que
# roda do disco de quem atualiza) e a da v1.63.0, última sem filtro por tabela.
# Por que essas três: cabeçalho de scripts/conferir-isolamento-do-kit.sh. Sem
# este passo o #1578 passou pelos cinco checks e travou toda atualização da
# v1.61.0 à v1.63.0 (issue #1909).
echo "==> conferência de isolamento do update.sh (checkout, última release, v1.63.0)"
bash "$ROOT/scripts/conferir-isolamento-do-kit.sh" "$CONTAINER" "$TEMPLATE"

echo "==> banco \`postgres\` a partir do molde (o setupFile o recria a cada arquivo)"
# Criar aqui, ALÉM do reset por arquivo, tem dois motivos medidos:
#  - `docker exec … psql -d postgres` (o que se digita para depurar o container)
#    continua funcionando;
#  - se alguém remover o `setupFiles` de vitest.db.config.ts, a suíte volta ao
#    regime ANTIGO — banco global compartilhado — em vez de explodir com
#    "database postgres does not exist" em 99 arquivos. Aí o invariante
#    tests/invariants/harness-isola-por-arquivo.test.ts aponta a regressão certa,
#    com duas asserções, em vez de o run virar um muro de ruído.
docker exec -i "$CONTAINER" psql -U postgres -d template1 -q -v ON_ERROR_STOP=1 -f - <<SQL
drop database if exists postgres with (force);
create database postgres template $TEMPLATE;
SQL

# O PREPARADOR (TEST_DB_WORKERS > 1): quem chamou este processo foi o bloco
# "O PARALELO", lá em cima, e quem roda o vitest é ele. Aqui o container está
# pronto: avisa, e fica de pé até o pai escrever "parar" ou morrer. O `kill -0`
# é o que impede um pai morto por kill -9 de deixar este container de pé para
# sempre; a saída passa pelo trap, que remove o container.
if [ -n "${TEST_DB_PREPARO:-}" ]; then
  printf '%s:%s\n' "$CONTAINER" "$PORT" > "$TEST_DB_PREPARO.escrevendo"
  mv "$TEST_DB_PREPARO.escrevendo" "$TEST_DB_PREPARO.pronto"
  while [ ! -e "$(dirname "$TEST_DB_PREPARO")/parar" ] && kill -0 "$TEST_DB_PAI" 2>/dev/null; do
    sleep 1
  done
  exit 0
fi

echo "==> invariantes: vitest (tests/invariants) — banco novo por ARQUIVO, ordem sorteada"
# `--sequence.shuffle.files`: com o isolamento por arquivo a ordem deixa de ser
# variável escondida, e sortear é o que impede a próxima colisão de fixture de
# ficar dormente até alguém renomear um arquivo.
TEST_DB_CONTAINER="$CONTAINER" TEST_DB_TEMPLATE="$TEMPLATE" TEST_DB_PORT="$PORT" \
  TEST_DB_TEMPLATE_UMA_APLICACAO="$TEMPLATE_UMA_APLICACAO" \
  vitest run --config vitest.db.config.ts --sequence.shuffle.files=true "$@"

recusar_se_a_arvore_mexeu

echo "==> test:db verde"
