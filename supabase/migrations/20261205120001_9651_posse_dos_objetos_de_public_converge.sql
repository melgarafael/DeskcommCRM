-- manifest: numa instalação com Supabase próprio em que a `SUPABASE_DB_ADMIN_URL` foi declarada DEPOIS de o banco existir, cada atualização que cria tabela deixa essa tabela com dono `supabase_admin` enquanto as funções antigas seguem com dono `postgres` (`create or replace` mantém o dono), e a `security definer` de dono `postgres` que faz `drop`/`create policy` numa tabela do outro dono derruba a atualização com `must be owner of table …` e suspende o módulo `financeiro` em silêncio — esta migration acrescenta `public.fn_normalizar_posse_do_public()`, varredura idempotente que alinha o dono das tabelas/views/sequências de `public` ao dono MAJORITÁRIO do schema (o que a instalação já tinha antes de a ADMIN_URL entrar, e o que ela tem de volta depois), rodada duas vezes pelo `baseline.sql`: antes de `fn_reaplicar_modulos_instalados()` e de novo no fim do arquivo.
-- A POSSE MISTURADA DE `public` — a divergência que derruba a atualização (issue #5537).
--
-- ── O que acontece, e por quê ───────────────────────────────────────────────
--
-- O kit tem DUAS conexões: `SUPABASE_DB_URL` é a role do app (em Supabase próprio, `postgres`,
-- que NÃO é superusuária) e `SUPABASE_DB_ADMIN_URL` é o dono do banco (`supabase_admin`), que
-- roda o schema. Quem instala só com a primeira cria o `public` inteiro como `postgres`;
-- declarar a segunda DEPOIS — que é o caminho que o próprio kit recomenda quando o banco
-- acusa `permission denied` — faz toda DDL seguinte correr como `supabase_admin`. Resultado num
-- banco real (medido pela instalação da issue, 01/12): 35 tabelas com dono `supabase_admin` e as
-- demais com `postgres`; 351 funções com dono `supabase_admin` e 388 com `postgres`.
--
-- `create or replace function` NÃO muda o dono: a função antiga continua de `postgres`. E
-- `fn_financeiro_provisionar()` é `security definer`, logo executa como `postgres` — e faz
-- `alter table … enable row level security`, `revoke` e `drop`/`create policy` nas tabelas. Numa
-- tabela de `supabase_admin` o Postgres responde `must be owner of table contact_identities`, o
-- módulo `financeiro` é marcado `suspenso` por `fn_reaplicar_modulos_instalados()` (D6) e, a partir
-- da 1.123, `fn_conferir_modulos_instalados()` passa a barrar TODA atualização — sem dizer que a
-- causa é o dono da tabela.
--
-- ── A CORREÇÃO: alinhar o dono das RELAÇÕES ao dono majoritário, de forma idempotente ──────
--
-- A varredura abaixo move tabelas, views, views materializadas e sequências de `public` para o
-- dono que JÁ É DONO DA MAIORIA das tabelas do schema. Esse é o dono que a instalação tinha
-- antes de a `SUPABASE_DB_ADMIN_URL` entrar (o applier é superusuário ou membro dele: é assim que
-- o baseline consegue aplicar DDL em objeto `postgres` hoje), então a convergência não elege dono
-- novo nem tira privilégio de ninguém: ela devolve o `public` ao estado uniforme que existia.
--
-- Por que o MAJORITÁRIO, e não "a role que roda o schema": mover tudo para o applier inverteria o
-- veredito de quem pode o quê em toda instalação que já está mista, e escolher um lado é decisão
-- de produto (a issue deixa isso explícito para o mantenedor). A maioria é MEDIDA no banco: numa
-- instalação uniforme — nova, ou já curada — é no-op por construção.
--
-- FUNÇÕES NÃO SÃO MOVIDAS, de propósito. O dono da função é a âncora do `create or replace`, e
-- mudá-lo troca a identidade em que TODA `security definer` corre — escalando (ou perdendo)
-- privilégio de centenas de funções de uma vez. O que quebra a atualização é a TABELA estar num
-- dono que a função não é; alinhada a tabela, o dono da função deixa de importar. Medido no
-- `baseline.sql`: as 11 `security definer` do apêndice que fazem DDL são todas provisionadoras —
-- criam a tabela DELAS (mesmo dono, por construção) — mais `fn_financeiro_ligar_caixa_a_comanda`,
-- que só altera `financial_entries` quando a FK ainda não existe (o topo da 0619 já a cria).
--
-- ── Idempotência, e o que ela NÃO faz ──────────────────────────────────────
--
-- A varredura só emite `alter … owner to` para relação cujo dono DIFERE do alvo: rodar duas vezes
-- move zero objetos na segunda (é o que `tests/invariants/posse-mista-nao-derruba-a-atualizacao`
-- cobra). Objeto de EXTENSÃO fica de fora (`pg_depend … deptype = 'e'`): o dono dele acompanha a
-- extensão, e mexer nele é o caminho para quebrar `alter extension … update`.
--
-- Um `alter … owner to` que o papel em curso não tem poder de fazer (não é dono, nem membro do
-- dono, nem membro do alvo) NÃO derruba a atualização: é contado em `recusadas` e sai como
-- WARNING com o SQLSTATE, porque uma instalação em que o schema roda por uma role menor ainda
-- precisa terminar a atualização e DIZER o que não conseguiu alinhar. Abortar aqui seria trocar
-- um módulo suspenso por uma atualização interrompida.
--
-- No `baseline.sql` a chamada aparece DUAS vezes, e as duas são necessárias: antes de
-- `fn_reaplicar_modulos_instalados()` — para que as tabelas criadas pelo apêndice desta rodada já
-- estejam no dono certo quando a provisionadora as proteger, NA MESMA passada — e no fim do
-- arquivo, para fechar o estado do schema depois dos últimos blocos do apêndice.
create or replace function public.fn_normalizar_posse_do_public(p_dono text default null)
returns table (dono text, relacoes integer, recusadas integer)
language plpgsql
set search_path = pg_catalog, public
as $fn$
declare
  v_dono text;
  v_dono_oid oid;
  v_rel integer := 0;
  v_rec integer := 0;
  r record;
begin
  if p_dono is null then
    -- O ALVO É MEDIDO: o dono da maioria das TABELAS de `public`. Empate resolve a favor de quem
    -- está aplicando o schema (é ele quem vai fazer a DDL daqui para a frente) e, se ainda empatar,
    -- pelo nome, para que duas execuções no mesmo banco escolham sempre o mesmo.
    select t.tableowner
      into v_dono
      from pg_tables t
     where t.schemaname = 'public'
     group by t.tableowner
     order by count(*) desc, (t.tableowner = current_user) desc, t.tableowner
     limit 1;
  else
    v_dono := p_dono;
  end if;

  -- Sem tabela nenhuma em `public` não há maioria a eleger e nada a convergir: alvo = quem aplica,
  -- e o laço abaixo não acha relação para mover.
  if v_dono is null then
    v_dono := current_user;
  end if;

  v_dono_oid := (select oid from pg_roles where rolname = v_dono);
  if v_dono_oid is null then
    -- Alvo explícito que não existe é erro de quem chamou, e o erro diz o nome: cair no
    -- `current_user` em silêncio esconderia o typo e a varredura pareceria ter funcionado.
    raise exception 'papel_desconhecido: o papel % não existe neste banco', v_dono
      using errcode = '42704';
  end if;

  for r in
    select c.oid, c.relname, c.relkind
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p', 'v', 'm', 'S')
       and c.relowner <> v_dono_oid
       and not exists (
         select 1 from pg_depend d
          where d.classid = 'pg_class'::regclass
            and d.objid = c.oid
            and d.deptype = 'e')
       -- Sequência de identity/serial acompanha a tabela no `alter table … owner`, e sozinha o
       -- Postgres a recusa com 0A000 (`cannot change owner of sequence … linked to table`) ANTES de
       -- checar privilégio: se a tabela dela foi recusada, mover a sequência abortaria a varredura.
       and not exists (
         select 1 from pg_depend d2
          where d2.classid = 'pg_class'::regclass
            and d2.objid = c.oid
            and d2.refclassid = 'pg_class'::regclass
            and d2.deptype in ('a', 'i'))
     order by c.relname
  loop
    begin
      execute format('alter %s public.%I owner to %I',
                     case r.relkind
                       when 'v' then 'view'
                       when 'm' then 'materialized view'
                       when 'S' then 'sequence'
                       else 'table'
                     end,
                     r.relname,
                     v_dono);
      v_rel := v_rel + 1;
    exception
      when insufficient_privilege then
        v_rec := v_rec + 1;
        raise warning 'posse: public.%I continua com o dono anterior — sem privilégio para dar a % (%)',
          r.relname, v_dono, sqlerrm;
    end;
  end loop;

  dono := v_dono;
  relacoes := v_rel;
  recusadas := v_rec;
  return next;
end
$fn$;

-- Quem chama é quem aplica o schema (o dono das relações), como `fn_aplicar_travas_de_suporte()`:
-- o EXECUTE sai das DUAS origens e dos papéis que o default ACL do Supabase alcança. As DUAS
-- porque `revoke … from public` não remove o grant direto a `anon` do `alter default privileges` do
-- baseline, e `revoke … from anon` não remove o grant a PUBLIC que o Postgres dá ao criar a função.
revoke execute on function public.fn_normalizar_posse_do_public(text) from public, anon, authenticated, service_role;

comment on function public.fn_normalizar_posse_do_public(text) is
  'Alinha o dono das tabelas, views, views materializadas e sequências de public ao dono MAJORITÁRIO do schema (ou a p_dono, quando dado), de forma idempotente: só emite alter … owner to quando o dono difere. Existe porque declarar SUPABASE_DB_ADMIN_URL depois de o banco existir deixa tabela nova com dono supabase_admin e função antiga com dono postgres, e a security definer de dono postgres que faz drop/create policy numa tabela do outro dono derruba a atualização com must be owner of table (issue #5537). Funções não são movidas de propósito: o dono da função é a âncora do create or replace.';

-- A varredura roda no apêndice do `baseline.sql` (antes de reaplicar os módulos e de novo no fim);
-- esta chamada existe para quem aplica a CADEIA pelo Supabase CLI, onde o apêndice não passa.
do $f$
declare r record;
begin
  select * into r from public.fn_normalizar_posse_do_public();
  raise notice 'posse de public: % relação(ões) alinhada(s) a %; % recusada(s) por falta de privilégio',
    r.relacoes, r.dono, r.recusadas;
end
$f$;
