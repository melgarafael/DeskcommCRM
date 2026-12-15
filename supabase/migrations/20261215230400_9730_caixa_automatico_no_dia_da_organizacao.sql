-- manifest: As entradas automáticas do caixa (comanda, estorno e baixa de parcela) gravam `entry_date` no dia civil da organização (`organizations.timezone`), pela mesma régua do #5904; data escolhida à mão e histórico ficam intactos (#6240).

-- 9730 — #6240. `financial_entries.entry_date` nasce com `default current_date`,
-- que é o dia no fuso da SESSÃO do Postgres. Numa VPS em UTC, uma comanda
-- finalizada às 19:46 UTC de 14/12 numa organização em Pacific/Auckland
-- (08:46 de 15/12 lá) já aparecia em 15/12 no relatório de VENDAS (#5904),
-- mas o caixa que ela gera caía em 14/12.
--
-- Saída 1 (a menor): as TRÊS entradas automáticas — `fn_finalizar_comanda`,
-- `fn_estornar_comanda` e `fn_honorarios_parcela_pagar` — passam a gravar
-- `entry_date` como o dia CIVIL no fuso declarado da organização no instante
-- do evento (`fn_dia_civil_da_organizacao`, que resolve o fuso uma vez, usa o
-- `at time zone` para respeitar horário de verão e cai em `America/Sao_Paulo`
-- quando `organizations.timezone` é vazio ou inválido — mesma degradação de
-- `fn_fuso_valido`). O default da coluna NÃO muda: data escolhida à mão (rota de
-- lançamentos e recorrência, que já passam `entry_date`) é respeitada.
-- Histórico não é reescrito.
--
-- Assinatura e grants das três funções não mudam; a função nova é
-- `security invoker` (recebe a organização por argumento e lê `organizations`
-- sob a RLS de quem chama) e só o `service_role` executa — as três definer
-- a chamam como dona. A regra da venda (`finalized_at`) já é a mesma desde a
-- 9682 (#5904) e não foi tocada.

-- ─── o dia civil da organização no instante do evento (#6240) ────────────────
create or replace function public.fn_dia_civil_da_organizacao(
  p_org uuid,
  p_instante timestamptz default now()
)
returns date
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_fuso text;
begin
  -- O fuso DECLARADO da organização, lido UMA vez. Organização inexistente (ou
  -- invisível pela RLS, já que a função é INVOKER) e coluna vazia caem no
  -- padrão do produto, a mesma degradação de `fn_fuso_valido`.
  select nullif(btrim(coalesce(o.timezone, '')), '') into v_fuso
    from public.organizations o
   where o.id = p_org;
  begin
    return (p_instante at time zone coalesce(v_fuso, 'America/Sao_Paulo'))::date;
  exception when invalid_parameter_value then
    -- Fuso que não existe (`organizations.timezone` é texto livre): o mesmo
    -- padrão do produto, e não um erro que derrubaria a finalização inteira.
    return (p_instante at time zone 'America/Sao_Paulo')::date;
  end;
end;
$fn$;

comment on function public.fn_dia_civil_da_organizacao(uuid, timestamptz) is
  'O dia CIVIL da organização no instante pedido (#6240): (p_instante at time zone organizations.timezone)::date, com fallback America/Sao_Paulo para fuso vazio ou inválido. É a régua do caixa automático (comanda, estorno e baixa de parcela), a mesma do relatório desde #5904. p_instante existe para o invariante poder perguntar "e às 19:46 UTC de 14/12 em Auckland?"; produção não passa. security invoker: recebe a organização por argumento e não valida membership; EXECUTE revogado de public, anon e authenticated (as funções definer a chamam como dona).';

revoke execute on function public.fn_dia_civil_da_organizacao(uuid, timestamptz) from public, anon, authenticated;
grant  execute on function public.fn_dia_civil_da_organizacao(uuid, timestamptz) to service_role;

create or replace function public.fn_finalizar_comanda(
  p_org uuid,
  p_sale uuid,
  p_payment_method uuid,
  p_loyalty_points integer default 0
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  -- ⚠️ `record` e NÃO `public.sales%rowtype`, por D7 da ADR-0002: a tabela é do
  -- módulo e não existe onde ele não está instalado, e `%rowtype` é resolvido na
  -- CRIAÇÃO da função (medido em Postgres 15: `relation does not exist`).
  -- `record` não é um afrouxo: os campos são lidos por nome, e a função só roda
  -- onde a comanda existe — o guard logo abaixo recusa o resto.
  v_sale       record;
  v_conta      uuid;
  v_plano      uuid;
  v_total      bigint;
  v_item       record;
  v_entry      uuid;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'agent') then
    raise exception 'comanda_forbidden' using errcode = '42501';
  end if;
  if to_regclass('public.sales') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001',
      hint = 'O módulo financeiro não está instalado nesta instalação.';
  end if;

  -- FOR UPDATE: duas finalizações simultâneas da mesma comanda geravam
  -- lançamento em dobro. O lock é o que torna esta função idempotente de fato,
  -- e não só na intenção.
  select * into v_sale from public.sales
   where id = p_sale and organization_id = p_org
   for update;

  if not found then
    raise exception 'comanda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_sale.status = 'finalized' then
    -- Não é erro: quem chamou duas vezes recebe o mesmo desfecho.
    return jsonb_build_object('sale_id', v_sale.id, 'ja_finalizada', true);
  end if;
  if v_sale.status = 'cancelled' then
    raise exception 'comanda_cancelada' using errcode = '22023';
  end if;

  -- ─── #4845 — a comanda não fatura o atendimento de OUTRA empresa ───────────
  --
  -- A função é SECURITY DEFINER e conferia a empresa da COMANDA (`p_sale`), da
  -- forma de pagamento e da conta de destino — nunca a do `appointment_id` nem
  -- a do `contact_id` que a comanda carrega. Como ela grava `commissions` e um
  -- `financial_entries` PAGO na `p_org`, uma comanda da A apontando para um
  -- atendimento da B criava dinheiro na A por um serviço prestado na B.
  --
  -- Pior: o passo que marca o agendamento filtra `organization_id = p_org`,
  -- então o da B continuava `confirmed` e podia ser faturado outra vez lá. O
  -- índice único é por `(organization_id, appointment_id)`, logo nada impedia
  -- a cobrança dupla.
  --
  -- A guarda é do BANCO porque a função não tem um chamador só: `faturar-lote`
  -- e `comandas/[id]/finalizar` a chamam, e ela é EXECUTÁVEL por
  -- `authenticated` — pelo PostgREST, qualquer sessão com papel `agent` numa
  -- empresa alcança o RPC direto. Consertar apenas a rota deixaria a segunda
  -- porta aberta.
  --
  -- Roda ANTES de qualquer escrita (venda, comissões, lançamento, ponto,
  -- agendamento) e o erro não diz nada sobre a outra empresa: nem nome, nem
  -- valor, nem de quem é o id.
  if v_sale.appointment_id is not null and not exists (
    select 1 from public.calendar_appointments
     where id = v_sale.appointment_id and organization_id = p_org
  ) then
    raise exception 'agendamento_de_outra_organizacao' using errcode = '42501';
  end if;

  if v_sale.contact_id is not null and not exists (
    select 1 from public.contacts
     where id = v_sale.contact_id and organization_id = p_org
  ) then
    raise exception 'contato_de_outra_organizacao' using errcode = '42501';
  end if;

  select account_id into v_conta from public.payment_methods
   where id = p_payment_method and organization_id = p_org and is_active;
  if not found then
    raise exception 'forma_de_pagamento_invalida' using errcode = '22023';
  end if;
  if v_conta is null then
    -- A forma existe e não diz para onde o dinheiro vai. Recusar aqui é melhor
    -- que escolher uma conta por conta própria.
    raise exception 'forma_sem_conta'
      using errcode = '22023',
            hint = 'Esta forma de pagamento ainda não tem conta de destino. Defina em Configurações → Financeiro.';
  end if;

  select coalesce(sum(total_cents), 0) into v_total
    from public.sale_items where sale_id = p_sale;
  v_total := greatest(v_total - coalesce(v_sale.discount_cents, 0), 0);

  -- (1) a venda
  update public.sales
     set status = 'finalized',
         finalized_at = now(),
         payment_method_id = p_payment_method,
         total_cents = v_total
   where id = p_sale;

  -- (2) a comissão por item, com o percentual CONGELADO na inclusão
  for v_item in
    select * from public.sale_items where sale_id = p_sale and attendant_user_id is not null
  loop
    insert into public.commissions
      (organization_id, sale_item_id, attendant_user_id, percent, amount_cents)
    values (
      p_org, v_item.id, v_item.attendant_user_id, v_item.commission_percent,
      -- Sobre o item, NUNCA sobre o desconto da comanda: um desconto de caixa
      -- não pode reduzir o que quem atendeu combinou.
      floor(v_item.total_cents * v_item.commission_percent / 100.0)
    )
    on conflict (sale_item_id) do nothing;
  end loop;

  -- (3) a entrada na conta que a FORMA DE PAGAMENTO determina
  select id into v_plano from public.account_plans
   where organization_id = p_org and direction = 'in' and is_active
   order by created_at limit 1;

  -- #6240 — o caixa nasce no dia CIVIL da organização no instante do evento,
  -- a mesma régua da venda no relatório (#5904), e não no dia da sessão do
  -- Postgres (`default current_date`).
  insert into public.financial_entries
    (organization_id, account_id, account_plan_id, sale_id, direction, amount_cents,
     currency, description, entry_date, status, paid_at, origin, created_by_user_id)
  values (
    p_org, v_conta, v_plano, p_sale, 'in', greatest(v_total, 1),
    v_sale.currency, format('Comanda #%s', v_sale.number),
    public.fn_dia_civil_da_organizacao(p_org, now()), 'paid', now(), 'sale', auth.uid()
  )
  returning id into v_entry;

  -- (4) o ponto de fidelidade, idempotente pela chave da comanda
  if p_loyalty_points > 0 and v_sale.contact_id is not null then
    insert into public.loyalty_ledger
      (organization_id, contact_id, points, reason, sale_id, idempotency_key, created_by_user_id)
    values (
      p_org, v_sale.contact_id, p_loyalty_points, 'Comanda finalizada', p_sale,
      format('sale:%s', p_sale), auth.uid()
    )
    on conflict do nothing;
  end if;

  -- (5) o agendamento conclui — e SÓ se ainda estiver de pé.
  if v_sale.appointment_id is not null then
    update public.calendar_appointments
       set status = 'completed', outcome_recorded_at = now()
     where id = v_sale.appointment_id
       and organization_id = p_org
       -- A guarda que o sistema de origem não tinha em todos os caminhos:
       -- cancelado e faltou são desfechos DECIDIDOS, e faturar não os desfaz.
       and status not in ('cancelled', 'no_show');
  end if;

  return jsonb_build_object(
    'sale_id', v_sale.id,
    'number', v_sale.number,
    'total_cents', v_total,
    'entry_id', v_entry
  );
end $$;

revoke execute on function public.fn_finalizar_comanda(uuid, uuid, uuid, integer) from public, anon;
grant execute on function public.fn_finalizar_comanda(uuid, uuid, uuid, integer) to authenticated;

create or replace function public.fn_estornar_comanda(p_org uuid, p_sale uuid, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  -- ⚠️ `record` e NÃO `%rowtype`, por D7 da ADR-0002 (medido: `%rowtype` contra
  -- tabela do módulo ausente faz a CRIAÇÃO da função falhar).
  v_sale   record;
  v_orig   record;
  v_novo   uuid;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'manager') then
    raise exception 'estorno_forbidden' using errcode = '42501';
  end if;
  if to_regclass('public.sales') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001',
      hint = 'O módulo financeiro não está instalado nesta instalação.';
  end if;

  select * into v_sale from public.sales
   where id = p_sale and organization_id = p_org for update;
  if not found then raise exception 'comanda_nao_encontrada' using errcode = 'P0002'; end if;
  if v_sale.status <> 'finalized' then
    raise exception 'comanda_nao_finalizada' using errcode = '22023';
  end if;
  if v_sale.reversed_at is not null then
    return jsonb_build_object('sale_id', v_sale.id, 'ja_estornada', true);
  end if;

  update public.sales set reversed_at = now(), reverse_reason = p_motivo where id = p_sale;

  -- O contra-lançamento de cada entrada da comanda. A original NÃO é tocada:
  -- ela está paga e é imutável (o trigger acima recusaria).
  for v_orig in
    select * from public.financial_entries
     where sale_id = p_sale and organization_id = p_org and origin = 'sale'
  loop
    -- #6240 — o contra-lançamento cai no dia CIVIL da organização no instante
    -- do estorno, a mesma régua da entrada original.
    insert into public.financial_entries
      (organization_id, account_id, account_plan_id, sale_id, direction, amount_cents,
       currency, description, entry_date, status, paid_at, origin, reverses_entry_id, created_by_user_id)
    values (
      p_org, v_orig.account_id, v_orig.account_plan_id, p_sale,
      case when v_orig.direction = 'in' then 'out' else 'in' end,
      v_orig.amount_cents, v_orig.currency,
      format('Estorno da comanda #%s', v_sale.number),
      public.fn_dia_civil_da_organizacao(p_org, now()), 'paid', now(), 'reversal',
      v_orig.id, auth.uid()
    )
    returning id into v_novo;
  end loop;

  -- A comissão vira 'reversed' — não some, porque ela existiu e alguém pode já
  -- ter sido pago por ela.
  update public.commissions c
     set status = 'reversed', reversed_at = now()
    from public.sale_items i
   where c.sale_item_id = i.id and i.sale_id = p_sale and c.status <> 'reversed';

  -- E o ponto de fidelidade volta como movimento NEGATIVO, nunca apagando o
  -- ganho: o livro-razão conta as duas coisas.
  insert into public.loyalty_ledger
    (organization_id, contact_id, points, reason, sale_id, idempotency_key, created_by_user_id)
  select p_org, v_sale.contact_id, -l.points, 'Estorno da comanda', p_sale,
         format('reversal:%s', p_sale), auth.uid()
    from public.loyalty_ledger l
   where l.sale_id = p_sale and l.organization_id = p_org and l.points > 0
     and v_sale.contact_id is not null
  on conflict do nothing;

  return jsonb_build_object('sale_id', v_sale.id, 'estornada', true);
end $$;

revoke execute on function public.fn_estornar_comanda(uuid, uuid, text) from public, anon;
grant execute on function public.fn_estornar_comanda(uuid, uuid, text) to authenticated;

create or replace function public.fn_honorarios_parcela_pagar(
  p_org uuid,
  p_parcela uuid,
  p_account_id uuid,
  p_account_plan_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_parcela record;
  v_entry uuid;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'manager') then
    raise exception 'honorarios_forbidden' using errcode = '42501';
  end if;

  select * into v_parcela from public.honorarios_parcelas
   where id = p_parcela and organization_id = p_org
   for update;

  if not found then
    raise exception 'parcela_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_parcela.status = 'pago' then
    raise exception 'parcela_ja_paga' using errcode = '22023';
  end if;

  -- A conta e o plano vêm do corpo da requisição, e a função é definer: sem esta
  -- conferência a FK aceitaria a conta de OUTRA organização e o dinheiro desta
  -- entraria no extrato de lá. fn_finalizar_comanda resolve a conta pela forma de
  -- pagamento filtrada por p_org; aqui a conta chega direto, então o filtro é este.
  if not exists (
    select 1 from public.financial_accounts
     where id = p_account_id and organization_id = p_org and is_active
  ) then
    raise exception 'conta_invalida' using errcode = '22023';
  end if;
  if p_account_plan_id is not null and not exists (
    select 1 from public.account_plans
     where id = p_account_plan_id and organization_id = p_org and is_active
  ) then
    raise exception 'conta_invalida' using errcode = '22023';
  end if;

  -- A entrada do caixa nasce na MOEDA DA PARCELA (#3379): `financial_entries`
  -- tem `default 'BRL'`, então sem esta coluna o dinheiro de uma parcela em
  -- dólar entrava no extrato em real — o valor certo no bloco errado do
  -- relatório.
  -- #6240 — a baixa de parcela é entrada automática: o caixa nasce no dia
  -- CIVIL da organização no instante do pagamento, não no dia da sessão.
  insert into public.financial_entries
    (organization_id, account_id, account_plan_id, direction, amount_cents, currency,
     description, entry_date, status, paid_at, origin, created_by_user_id)
  values (
    p_org, p_account_id, p_account_plan_id, 'in', v_parcela.valor_cents, v_parcela.currency,
    format('Parcela %s de honorários', v_parcela.numero),
    public.fn_dia_civil_da_organizacao(p_org, now()), 'paid', now(), 'manual', auth.uid()
  )
  returning id into v_entry;

  update public.honorarios_parcelas
     set status = 'pago', financial_entry_id = v_entry
   where id = p_parcela;

  return jsonb_build_object(
    'id', v_parcela.id,
    'contrato_id', v_parcela.contrato_id,
    'numero', v_parcela.numero,
    'valor_cents', v_parcela.valor_cents,
    'status', 'pago',
    'financial_entry_id', v_entry
  );
end;
$$;

revoke execute on function public.fn_honorarios_parcela_pagar(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.fn_honorarios_parcela_pagar(uuid, uuid, uuid, uuid) to authenticated;
