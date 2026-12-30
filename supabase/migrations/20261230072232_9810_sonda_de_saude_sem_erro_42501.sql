-- manifest: **A sonda de saúde pergunta à `fn_health_ping()` e não deixa mais erro 42501 no log do Postgres.** Função mínima SECURITY INVOKER (`select true`), EXECUTE só a `anon`, para a rota `/api/v1/health` pingar o banco sem atravessar a política que chama `fn_user_org_ids()` — que o `anon` não pode executar de propósito.
--
-- 9810: sonda de saúde (/api/v1/health) sem deixar erro no log do Postgres
--
-- Issue #7040. A sonda do `/api/v1/health` perguntava a `organizations`: a
-- política `orgs_select` chama `fn_user_org_ids()`, e a 0108 tira de `anon`
-- o EXECUTE dessa função (de propósito). O papel anônimo — que é a chave que
-- a sonda usa — caía no `permission denied` 42501 a CADA consulta, embora o
-- PostgREST respondesse 401/403 e a sonda tratasse como banco no ar. Com dois
-- monitores externos de 5 minutos, ~24 erros por hora no log do Postgres:
-- ruído que esconde erro real e dispara alerta de quem vigia o log por código.
--
-- O remédio é uma função MÍNIMA só para a sonda: `fn_health_ping()` não lê
-- tabela, não passa por política nenhuma, e é SECURITY INVOKER (nada que um
-- invoker sem leitura possa escalar). O anon a executa sem erro, e o `200`
-- dela é a mesma prova de alcance + PostgREST + API key que o 401/403 era.
-- A rota (`app/api/v1/health/route.ts`) pergunta a ela e SÓ cai na leitura
-- antiga quando o PostgREST responde 404 PGRST202 — instalação que ainda não
-- rodou esta migration — para não trocar "banco no ar" por "down" por causa
-- de SQL que não chegou.
--
-- NÃO liberar `fn_user_org_ids()` ao anon: a restrição é intencional e fica.
-- Idempotente: `create or replace` atualiza, `revoke` de privilégio ausente
-- é no-op.

create or replace function public.fn_health_ping() returns boolean
    language "sql" stable security invoker
    set "search_path" to ''
    as $$
  select true;
$$;

-- Duas origens de EXECUTE a fechar (a 0108 documenta as duas): o grant a
-- PUBLIC que o Postgres dá ao criar a função, e o grant DIRETO do ALTER
-- DEFAULT PRIVILEGES do baseline. O que a sonda precisa é só do anon.
revoke execute on function public.fn_health_ping() from public;
revoke execute on function public.fn_health_ping() from authenticated;
grant execute on function public.fn_health_ping() to anon;
