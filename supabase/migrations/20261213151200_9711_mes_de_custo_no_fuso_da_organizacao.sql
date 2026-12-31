-- manifest: O mês de cobrança de IA passa a virar no fuso da ORGANIZAÇÃO (padrão do produto quando a coluna está vazia ou não é fuso) e o contador `ai_budgets.current_month_consumed_cents` passa a ser do PERÍODO — reinicia na primeira chamada do mês novo e ignora linha de mês passado, em vez de somar desde a instalação (#5021, itens 1 e 3). Espelho no `baseline.sql`.
--
-- ═══ 1 · O MÊS VIRA EM UTC ═══
--
-- `fn_gasto_de_ia_do_mes` cortava o mês com `date_trunc('month', now())`, isto
-- é, no fuso da SESSÃO do Postgres — UTC na instalação de qualquer VPS. No
-- Brasil o mês começa às 21h do último dia: o gasto das 21h às 24h entrava no
-- mês seguinte e o teto era liberado três horas antes. O número exibido e o
-- número que decide são o mesmo (`fn_gasto_de_ia_do_mes`), então o erro não era
-- de tela: era a proteção abrindo cedo.
--
-- O mesmo corte em UTC estava em mais quatro lugares, e todos passam a chamar
-- UMA função — `fn_mes_de_custo(org, agora)`:
--
--   * `fn_gasto_de_ia_do_mes` (a régua do teto, do card e do painel de saúde);
--   * a CTE `avisado_antes` de `SQL_ORCAMENTO` (o aviso de limiar do mês);
--   * `fn_cobranca_avisar_teto_de_ia` (o aviso de 80% do teto do PLANO);
--   * os recomputos de install/update da 0095 e da 0140, que ATRIBUEM o
--     contador materializado.
--
-- A régua do mês é a mesma do faturamento (#5904, `fn_relatorio_financeiro`) e
-- da agenda: o dia/mês CIVIL no fuso declarado da organização
-- (`organizations.timezone`), com o padrão do produto (`America/Sao_Paulo`)
-- quando a coluna está vazia ou não é um fuso. Nada de um terceiro critério.
--
-- POR QUE A RESOLUÇÃO DO FUSO NÃO CHAMA `fn_fuso_valido`: ela é criada ~70 mil
-- linhas DEPOIS deste ponto do `baseline.sql` (o arquivo aplica os recomputos da
-- 0095 e da 0140 no install, e eles precisam desta função), e é
-- `service_role`-only, enquanto esta é INVOKER e é chamada pelo pool do engine
-- (dono do schema) e pelo admin client. A degradação é a mesma das duas.
--
-- POR QUE NÃO `pg_timezone_names` COMO O RELATÓRIO: medido em pg15,
-- `pg_timezone_names` custa ~31 ms por consulta — e esta função roda no gatilho
-- de TODA linha de `llm_calls`. A validação aqui é o próprio `at time zone`
-- dentro de um bloco de exceção (~0,1 ms): fuso inexistente levanta 22023 e cai
-- no padrão, com o mesmo resultado e sem varrer o catálogo de fusos.
--
-- ═══ 3 · O CONTADOR ACUMULADO ═══
--
-- `fn_update_budget_consumption` somava `NEW.cost_cents` ao contador
-- materializado sem olhar a data e sem nunca reiniciar: o número crescia desde
-- a instalação. Quem o lê hoje é a saúde por tenant (rede, quando a régua não
-- responde) e o `getBudgetStatus` (mesma rede); o painel do dono passou a ler a
-- régua no #5021 item 3, que já está na main. O conserto do contador é o outro
-- lado: ele passa a ser do PERÍODO — `current_period_start` guarda o dia 1º do
-- mês de custo e a primeira chamada de um mês novo REINICIA o valor em vez de
-- somar ao do mês anterior. Linha de mês passado (backfill, chamada atrasada)
-- não entra na conta, e o recomputo do fim ATRIBUI (não incrementa) o gasto do
-- mês, do mesmo jeito que a 0140 — reaplicar chega no mesmo número.
--
-- FORA DE ESCOPO, declarado: os itens 2 (Uso conta falhas como "chamadas sem
-- preço" — já entregue no #5554), 4 (custo do teste do agente) e 5 (notas de
-- preço do catálogo) desta issue.

-- ---- A · em que dia começou o mês de custo: a ÚNICA definição (#5021) ----
create or replace function public.fn_mes_de_custo(
  p_org uuid,
  p_agora timestamptz default now()
)
returns table (inicio timestamptz, dia date, fuso text)
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_fuso   text;
  v_inicio timestamptz;
begin
  -- O fuso DECLARADO da organização, lido UMA vez. Organização inexistente (ou
  -- invisível pela RLS, já que a função é INVOKER) e coluna vazia caem no
  -- padrão do produto.
  select nullif(btrim(coalesce(o.timezone, '')), '') into v_fuso
    from public.organizations o
   where o.id = p_org;

  begin
    v_inicio := date_trunc('month', p_agora at time zone coalesce(v_fuso, 'America/Sao_Paulo'))
                  at time zone coalesce(v_fuso, 'America/Sao_Paulo');
    v_fuso := coalesce(v_fuso, 'America/Sao_Paulo');
  exception when invalid_parameter_value then
    -- Fuso que não existe (`organizations.timezone` é texto livre): o mesmo
    -- padrão do produto, e não um erro que derrubaria o teto inteiro.
    v_inicio := date_trunc('month', p_agora at time zone 'America/Sao_Paulo')
                  at time zone 'America/Sao_Paulo';
    v_fuso := 'America/Sao_Paulo';
  end;

  return query select v_inicio, (v_inicio at time zone v_fuso)::date, v_fuso;
end;
$fn$;

comment on function public.fn_mes_de_custo(uuid, timestamptz) is
  'O mês de cobrança de IA da organização: (inicio = primeiro instante do mês no fuso da organização, dia = dia 1º civil nesse fuso, fuso = o fuso IANA usado). É a ÚNICA definição do corte do mês de custo — a régua do gasto (fn_gasto_de_ia_do_mes), o aviso de limiar (SQL_ORCAMENTO), o aviso de 80% do plano (fn_cobranca_avisar_teto_de_ia), o gatilho do contador e os recomputos de install/update chamam esta função, e o app a chama por RPC em vez de calcular "dia 1º em UTC". p_agora existe para o invariante poder perguntar "e às 22h de 31/01?"; produção não passa. Fuso vazio ou inválido cai em America/Sao_Paulo, o padrão do produto. security invoker: recebe a organização por argumento e não valida membership.';

revoke execute on function public.fn_mes_de_custo(uuid, timestamptz) from public, anon, authenticated;
grant  execute on function public.fn_mes_de_custo(uuid, timestamptz) to service_role;

-- ---- B · o contador do orçamento é do PERÍODO (#5021, item 3) ----
create or replace function public.fn_update_budget_consumption()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_mes record;
begin
  select * into v_mes from public.fn_mes_de_custo(NEW.organization_id);

  -- Linha de MÊS PASSADO (o backfill da 0130, uma chamada que chegou atrasada)
  -- não é gasto DESTE mês: somá-la aqui era o que fazia o contador carregar o
  -- histórico inteiro para dentro de um teto mensal.
  if NEW.created_at is null or NEW.created_at < v_mes.inicio then
    return NEW;
  end if;

  insert into public.ai_budgets (organization_id, current_month_consumed_cents, current_period_start)
  values (NEW.organization_id, coalesce(NEW.cost_cents, 0), v_mes.dia)
  on conflict (organization_id) do update
  set current_month_consumed_cents =
        case
          -- Primeira chamada de um mês novo: o valor do mês anterior NÃO é base.
          when public.ai_budgets.current_period_start is distinct from excluded.current_period_start
            then coalesce(NEW.cost_cents, 0)
          else public.ai_budgets.current_month_consumed_cents + coalesce(NEW.cost_cents, 0)
        end,
      current_period_start = excluded.current_period_start,
      updated_at = now();
  return NEW;
end;
$fn$;

comment on function public.fn_update_budget_consumption() is
  'Mantém ai_budgets.current_month_consumed_cents e current_period_start. O contador é do PERÍODO (#5021): a primeira chamada de um mês novo reinicia o valor, e linha de mês passado não entra na conta. O corte do mês é fn_mes_de_custo (fuso da organização).';

revoke all     on function public.fn_update_budget_consumption() from public;
revoke execute on function public.fn_update_budget_consumption() from anon, authenticated;
grant  all     on function public.fn_update_budget_consumption() to service_role;

-- ---- C · a régua do gasto, agora com o mês da organização (#5021, item 1) ----
-- A assinatura de DOIS argumentos nasce ANTES da de um sair: durante o
-- `update.sh` a chamada de um argumento passa a resolver nesta pelo DEFAULT, e
-- não existe instante em que a régua não exista — o gate a chama a cada
-- chamada de IA paga.
create or replace function public.fn_gasto_de_ia_do_mes(
  p_org uuid,
  p_agora timestamptz default now()
)
returns numeric
  language sql
  stable
  security invoker
  set search_path to 'public', 'pg_temp'
as $fn$
  select coalesce(sum(cost_cents), 0)::numeric
    from public.llm_calls
   where organization_id = p_org
     and created_at >= (select f.inicio from public.fn_mes_de_custo(p_org, p_agora) f);
$fn$;

drop function if exists public.fn_gasto_de_ia_do_mes(uuid);

comment on function public.fn_gasto_de_ia_do_mes(uuid, timestamptz) is
  'Gasto de IA da organização no mês corrente, em centavos de DÓLAR (llm_calls.cost_cents vem de pricing.ts, que calcula em USD). É a ÚNICA definição de gasto do produto: o gate a chama dentro de SQL_ORCAMENTO (lib/agent-engine/edge/llm/orcamento.ts), a tela a chama por RPC e o painel de saúde por tenant a chama. O mês é o da ORGANIZAÇÃO (#5021): vem de fn_mes_de_custo, nunca de date_trunc em UTC — no Brasil o mês vira às 21h do último dia. p_agora existe para o invariante; produção não passa. security invoker: recebe a organização por argumento e não valida membership, então definer aqui seria leitura cross-tenant.';

revoke execute on function public.fn_gasto_de_ia_do_mes(uuid, timestamptz)
  from public, anon, authenticated;
grant  execute on function public.fn_gasto_de_ia_do_mes(uuid, timestamptz)
  to service_role;

-- ---- D · o aviso de 80% do teto do PLANO, no mês da organização (#5021) ----
create or replace function public.fn_cobranca_avisar_teto_de_ia(p_org uuid, p_titulo text, p_corpo text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $fn$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_org::text, 2284));
  if exists (select 1 from public.agent_inbox_items
              where organization_id = p_org and kind = 'cobranca' and ref_kind = 'plano'
                and created_at >= (select f.inicio from public.fn_mes_de_custo(p_org) f)) then
    return false;
  end if;
  insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
  values (p_org, 'cobranca', 'warn', p_titulo, p_corpo, 'plano', p_org);
  return true;
end;
$fn$;

revoke execute on function public.fn_cobranca_avisar_teto_de_ia(uuid, text, text) from public, anon, authenticated;
grant  execute on function public.fn_cobranca_avisar_teto_de_ia(uuid, text, text) to service_role;

-- ---- E · o recomputo que dá a última palavra (#5021, item 3) ----
-- Atribui (não incrementa) o gasto do mês no contador materializado, contando
-- cada linha uma vez só — o mesmo desenho da 0140, com dois acréscimos: o corte
-- do mês é o da organização e `current_period_start` passa a dizer qual mês é
-- esse (sem isso a próxima chamada do mês seguinte somaria ao acumulado).
-- Idempotente: rodar de novo chega no mesmo número.
insert into public.ai_budgets (organization_id, current_month_consumed_cents, current_period_start)
select o.id,
       coalesce((select sum(c.cost_cents) from public.llm_calls c
                  where c.organization_id = o.id
                    and c.created_at >= f.inicio), 0)
     + coalesce((select sum(i.cost_cents) from public.ai_invocations i
                  where i.organization_id = o.id
                    and i.created_at >= f.inicio
                    and not exists (
                      select 1 from public.llm_calls c2 where c2.legacy_invocation_id = i.id
                    )), 0),
       f.dia
from public.organizations o
cross join lateral public.fn_mes_de_custo(o.id) f
on conflict (organization_id) do update
set current_month_consumed_cents = excluded.current_month_consumed_cents,
    current_period_start = excluded.current_period_start,
    updated_at = now();

notify pgrst, 'reload schema';
