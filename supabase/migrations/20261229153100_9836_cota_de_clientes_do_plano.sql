-- manifest: **O plano vendido por clientes atendidos.** `cobranca_planos.cota_clientes_mes` diz quantos o plano inclui; `fn_clientes_atendidos_do_mes` conta (contato distinto por dia, fuso da empresa, fora de grupo). `fn_cota_de_clientes` responde se um contato está dentro (cota + 10% de cortesia, por ordem de chegada do dia); `fn_cobranca_avisar_cota` grava na Central um aviso por nível (80, 100, 110), mês e cota; `fn_conversas_paradas_pela_cota` lista as que voltam para a IA quando há vaga. Plano sem cota, empresa isenta ou módulo de cobrança desligado: ninguém é cortado.
--
-- ── Por que ──────────────────────────────────────────────────────────────────
--
-- O plano só sabia cortar por CUSTO de IA em dólares (`teto_ia_usd_cents`). Quem
-- revende vende por outra unidade («até 900 conversas por mês»), e com modelo
-- barato os dois números se separam: um plano de 900 clientes com teto folgado de
-- IA deixa passar milhares, e o revendedor paga a diferença sem saber.
--
-- São dois limites, e vale o que chegar primeiro. O teto de IA segue como está. A
-- cota ganha avisos, 10% de cortesia e um corte que só alcança conversa NOVA:
-- quem já conversava naquele dia termina com a IA. Quem corta é o motor, antes de
-- chamar o modelo; quem avisa e devolve é a rodada horária da cobrança.
--
-- `conversations.last_handoff_reason = 'cota_de_clientes'` é a marca que liga as
-- duas pontas. Constante no TypeScript: `HANDOFF_REASON_COTA`
-- (lib/escalacao/devolucao-automatica.ts). A coluna é vocabulário aberto, sem CHECK.
--
-- Idempotente e portável em psql puro. Nenhum dado existente é tocado: a coluna
-- nasce nula em todo plano.

-- 1. A cota, no plano.
alter table public.cobranca_planos
  add column if not exists cota_clientes_mes integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'cobranca_planos_cota_clientes_mes_check'
       and conrelid = 'public.cobranca_planos'::regclass
  ) then
    alter table public.cobranca_planos
      add constraint cobranca_planos_cota_clientes_mes_check
      check (cota_clientes_mes is null or cota_clientes_mes >= 1);
  end if;
end $$;

comment on column public.cobranca_planos.cota_clientes_mes is
  'Clientes atendidos por mês que o plano inclui. Vale junto com teto_ia_usd_cents: corta o que chegar primeiro. Nulo = plano que não é vendido por clientes (o painel mostra a IA em dólares, como antes). Migration 9836.';

-- 2. O número que a tela mostra. «Cliente atendido» = um contato que escreveu num
--    dia, no fuso da empresa, fora de grupo.
create or replace function public.fn_clientes_atendidos_do_mes(p_org uuid)
returns integer
language sql
stable
security invoker
set search_path to 'public', 'pg_temp'
as $fn$
  select count(*)::integer
    from (
      select distinct m.contact_id, (m.sent_at at time zone f.fuso)::date
        from public.fn_mes_de_custo(p_org) f
        join public.messages m
          on m.organization_id = p_org
         and m.sent_at >= f.inicio
        join public.conversations c
          on c.id = m.conversation_id and c.organization_id = m.organization_id
       where m.direction = 'inbound'
         and not c.is_group
    ) d;
$fn$;

comment on function public.fn_clientes_atendidos_do_mes(uuid) is
  'Clientes atendidos no mês corrente: contato distinto por dia, com mensagem recebida, fora de grupo. Mês e dia saem de fn_mes_de_custo (fuso da empresa), o mesmo corte de fn_gasto_de_ia_do_mes. security invoker: recebe a organização por argumento e não valida membership, então definer aqui seria leitura cross-tenant; só service_role executa. Migration 9836.';

revoke execute on function public.fn_clientes_atendidos_do_mes(uuid) from public, anon, authenticated;
grant execute on function public.fn_clientes_atendidos_do_mes(uuid) to service_role;

-- 3. A memória do aviso, na linha da assinatura: UM aviso por nível, por mês e
--    por cota. A cota entra na chave porque a troca de plano muda a conta: quem
--    foi avisado de 100% no plano de 900 tem de ouvir os 80% do de 1.800.
alter table public.cobranca_assinaturas
  add column if not exists cota_avisada_mes date,
  add column if not exists cota_avisada_cota integer,
  add column if not exists cota_avisada_nivel integer;

comment on column public.cobranca_assinaturas.cota_avisada_mes is
  'Dia 1º do mês (fuso da empresa) do último aviso da cota de clientes. Com cota_avisada_cota e cota_avisada_nivel, é a chave que faz cada nível (80, 100, 110) avisar uma vez só. Escrita só por fn_cobranca_avisar_cota. Migration 9836.';

-- 4. A cota da empresa AGORA e se este contato está dentro dela. É a ÚNICA
--    definição da cortesia de 10% (limite = cota + cota/10, divisão inteira).
--    `dentro` olha a ORDEM: os clientes do mês são ordenados pela primeira
--    mensagem do dia, e cabe quem chegou até a posição `limite`. Por isso a
--    conversa que já tinha começado hoje termina com a IA, e só as novas param.
--    Contato sem mensagem neste mês (a última foi na virada): cabe se há vaga.
--    Sem cobrança ligada, sem assinatura (isenta) ou plano sem cota: tudo nulo e
--    dentro = true.
create or replace function public.fn_cota_de_clientes(p_org uuid, p_contact uuid default null)
returns table (cota integer, limite integer, usados integer, dentro boolean)
language plpgsql
stable
security invoker
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_cota   integer;
  v_limite integer;
  v_inicio timestamptz;
  v_fuso   text;
begin
  if public.fn_cobranca_ligada() then
    select p.cota_clientes_mes into v_cota
      from public.cobranca_assinaturas a
      join public.cobranca_planos p on p.id = a.plano_id
     where a.organization_id = p_org;
  end if;
  if v_cota is null then
    return query select null::integer, null::integer, null::integer, true;
    return;
  end if;
  v_limite := v_cota + v_cota / 10;
  -- Lido ANTES da contagem: com o início em variável, o recorte do mês entra no
  -- índice (organization_id, direction, sent_at) em vez de filtrar o histórico.
  select f.inicio, f.fuso into v_inicio, v_fuso from public.fn_mes_de_custo(p_org) f;

  return query
  with dias as (
    -- O mesmo recorte de fn_clientes_atendidos_do_mes (o número da tela).
    select m.contact_id, (m.sent_at at time zone v_fuso)::date as dia, min(m.sent_at) as primeira
      from public.messages m
      join public.conversations c
        on c.id = m.conversation_id and c.organization_id = m.organization_id
     where m.organization_id = p_org
       and m.direction = 'inbound'
       and m.sent_at >= v_inicio
       and not c.is_group
     group by 1, 2
  ), deste as (
    select max(d.primeira) as primeira from dias d where d.contact_id = p_contact
  )
  select v_cota, v_limite, count(d.dia)::integer,
         case when e.primeira is null then count(d.dia) < v_limite
              else count(d.dia) filter (where d.primeira <= e.primeira) <= v_limite
         end
    from deste e
    left join dias d on true
   group by e.primeira;
end;
$fn$;

comment on function public.fn_cota_de_clientes(uuid, uuid) is
  'A cota de clientes do plano da empresa — cota, limite (cota + 10% de cortesia), usados no mês e se o contato informado está dentro (posição pela primeira mensagem do dia). Consultada pelo motor antes de responder e pelo cron da cobrança. security invoker: recebe a organização por argumento e não valida membership; só service_role executa. Migration 9836.';

revoke execute on function public.fn_cota_de_clientes(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_cota_de_clientes(uuid, uuid) to service_role;

-- 5. O estado da cota de TODAS as empresas com plano vendido por clientes: é o
--    que a rodada horária lê para avisar.
create or replace function public.fn_cobranca_cotas_do_mes()
returns table (organization_id uuid, nome text, status text, locale text, cota integer, limite integer, usados integer)
language sql
stable
security invoker
set search_path to 'public', 'pg_temp'
as $fn$
  select o.id, coalesce(nullif(btrim(o.display_name), ''), o.legal_name), o.status, o.locale, q.cota, q.limite, q.usados
    from public.cobranca_assinaturas a
    join public.cobranca_planos p on p.id = a.plano_id and p.cota_clientes_mes is not null
    join public.organizations o on o.id = a.organization_id
    cross join lateral public.fn_cota_de_clientes(o.id) q
   where q.cota is not null;
$fn$;

comment on function public.fn_cobranca_cotas_do_mes() is
  'Cota, limite e usados do mês de cada empresa com plano vendido por clientes. Lida pela rodada horária da cobrança (avisos de 80, 100 e 110%). Atravessa empresas: só service_role executa. Migration 9836.';

revoke execute on function public.fn_cobranca_cotas_do_mes() from public, anon, authenticated;
grant execute on function public.fn_cobranca_cotas_do_mes() to service_role;

-- 6. O aviso na Central. Devolve true só para quem GANHOU a gravação daquele
--    nível: é o recibo que autoriza os e-mails.
create or replace function public.fn_cobranca_avisar_cota(
  p_org uuid, p_cota integer, p_nivel integer, p_severidade text, p_titulo text, p_corpo text
) returns boolean
language plpgsql
security invoker
set search_path to 'public', 'pg_temp'
as $fn$
begin
  update public.cobranca_assinaturas a
     set cota_avisada_mes = f.dia, cota_avisada_cota = p_cota, cota_avisada_nivel = p_nivel
    from public.fn_mes_de_custo(p_org) f
   where a.organization_id = p_org
     and (a.cota_avisada_mes is distinct from f.dia
          or a.cota_avisada_cota is distinct from p_cota
          or coalesce(a.cota_avisada_nivel, 0) < p_nivel);
  if not found then
    return false;
  end if;
  insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
  values (p_org, 'cobranca', p_severidade, p_titulo, p_corpo, 'cota', p_org);
  return true;
end;
$fn$;

comment on function public.fn_cobranca_avisar_cota(uuid, integer, integer, text, text, text) is
  'Grava na Central o aviso da cota de clientes (80, 100 ou 110) uma vez por mês, cota e nível. True = esta chamada gravou, e só ela manda os e-mails. Migration 9836.';

revoke execute on function public.fn_cobranca_avisar_cota(uuid, integer, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_cobranca_avisar_cota(uuid, integer, integer, text, text, text) to service_role;

-- 7. As conversas que a cota parou e que já podem voltar para a IA: a empresa
--    tem vaga de novo (mês novo, plano maior, plano sem cota) e NINGUÉM da
--    equipe assumiu nem respondeu. `desde` é o corte que a devolução confere
--    sob o lock da linha. As mais novas primeiro: são as que ainda têm o cliente
--    esperando a resposta.
create or replace function public.fn_conversas_paradas_pela_cota(p_max integer default 100)
returns table (organization_id uuid, conversation_id uuid, parada_em timestamptz, desde timestamptz)
language sql
stable
security invoker
set search_path to 'public', 'pg_temp'
as $fn$
  with cheias as materialized (
    select q.organization_id from public.fn_cobranca_cotas_do_mes() q where q.usados >= q.limite
  )
  select c.organization_id, c.id, c.last_handoff_at,
         greatest(c.last_handoff_at, coalesce(c.last_outbound_at, c.last_handoff_at))
    from public.conversations c
    join public.organizations o on o.id = c.organization_id and o.status = 'active'
    join public.contacts k on k.id = c.contact_id and k.organization_id = c.organization_id and not k.ai_opt_out
   where c.last_handoff_reason = 'cota_de_clientes'
     and c.last_handoff_at is not null
     and c.bot_silenced_until = 'infinity'
     and c.assigned_to_user_id is null
     and c.assignee_kind is distinct from 'user'
     and c.status in ('open', 'pending', 'claimed', 'ai_handling')
     and not exists (select 1 from cheias q where q.organization_id = c.organization_id)
     and not exists (
       select 1 from public.messages m
        where m.organization_id = c.organization_id
          and m.conversation_id = c.id
          and m.direction = 'outbound'
          and (m.sent_via in ('user', 'crm', 'external_device') or m.sent_on_behalf_of_user_id is not null)
          and m.type not in ('reaction', 'system')
          and m.created_at > c.last_handoff_at)
   order by c.last_handoff_at desc
   limit greatest(1, least(coalesce(p_max, 100), 500));
$fn$;

comment on function public.fn_conversas_paradas_pela_cota(integer) is
  'Conversas que a cota de clientes passou para a equipe (last_handoff_reason = cota_de_clientes) e que já podem voltar para a IA — a empresa tem vaga e ninguém da equipe assumiu nem respondeu. Lida pela rodada horária da cobrança. Atravessa empresas: só service_role executa. Migration 9836.';

revoke execute on function public.fn_conversas_paradas_pela_cota(integer) from public, anon, authenticated;
grant execute on function public.fn_conversas_paradas_pela_cota(integer) to service_role;

notify pgrst, 'reload schema';
