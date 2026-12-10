-- manifest: O faturamento decide a que dia pertence uma comanda no fuso declarado da organização (organizations.timezone), e não no fuso da sessão do Postgres; nova fn_dia_no_fuso_da_organizacao (#5904).
--
-- 9676 — #5904. O corpo de `fn_relatorio_financeiro` abaixo é o da 9675, com UMA
-- linha trocada: o filtro de período da comanda deixa de ser
-- `finalized_at::date between $2 and $3` (fuso da sessão) e passa a ser
-- `fn_dia_no_fuso_da_organizacao($1, finalized_at) between $2 and $3` (fuso da
-- organização). Assinatura, grants, campos e contas do relatório não mudam; o
-- lado do CAIXA (`financial_entries.entry_date`) também não, porque ali a data
-- já é um `date` gravado — a coerência entre as duas fontes é a pergunta de
-- produto da issue, não uma mudança silenciosa deste arquivo.
--
-- A função nova é a régua única do "dia da empresa": quem for classificar
-- lançamento por dia (a decisão que a #5904 deixou em aberto) chama esta.

-- ─── #5904 — o dia de uma venda é o dia da ORGANIZAÇÃO, não o do servidor ────
--
-- O relatório financeiro classificava a comanda com `finalized_at::date`, e o
-- `::date` de um `timestamptz` acontece no fuso da SESSÃO do Postgres. Numa
-- instalação cujo servidor roda em UTC — o caso de qualquer VPS — uma venda das
-- 23:30 em São Paulo (01:30Z do dia seguinte) entrava no dia 1º, e o fechamento
-- do mês perdia a venda do último dia enquanto o mês seguinte ganhava uma que
-- não é dele. Trocar `timezone` da sessão movia a MESMA venda de volta, com as
-- mesmas datas pedidas: o total do faturamento dependia de configuração de
-- servidor, não do fato de negócio.
--
-- A régua é a que a tela de Faturamento já usa para escolher o período (#2943):
-- o dia CIVIL no fuso declarado da organização (`organizations.timezone`), que
-- o onboarding grava e a tela de Configurações edita. Nada de offset fixo: o
-- `at time zone` resolve o deslocamento — inclusive o horário de verão, onde o
-- dia pode ter 23 ou 25 horas.
--
-- ⚠️ Por que uma função e não um `coalesce` copiado em cada chamador: a regra
-- ("dia de negócio = dia no fuso da empresa") é uma só, e a próxima leitura do
-- faturamento tem de chamar a MESMA. A resolução do fuso repete a degradação de
-- `fn_fuso_valido` (fuso inexistente cai no padrão do produto em vez de
-- derrubar o relatório com 22023) porque aquela é `service_role`-only e este
-- relatório é INVOKER — chamá-la daqui daria `permission denied` para
-- `authenticated`.
--
-- INVOKER de propósito: ela só lê uma linha de `organizations`, e a RLS dessa
-- tabela é justamente o que garante que uma sessão não resolve o fuso de uma
-- empresa que não enxerga.
create or replace function public.fn_dia_no_fuso_da_organizacao(
  p_org uuid,
  p_instante timestamptz
)
returns date
language sql
stable
set search_path = ''
as $$
  select (p_instante at time zone coalesce(
    (select z.name
       from public.organizations o
       join pg_timezone_names z on z.name = btrim(o.timezone)
      where o.id = p_org),
    'America/Sao_Paulo'))::date
$$;

-- `anon` fica fora: o relatório já é negado a ele, e a sonda de fuso de uma
-- empresa não precisa ser alcançável sem sessão.
revoke execute on function public.fn_dia_no_fuso_da_organizacao(uuid, timestamptz) from public, anon;
grant execute on function public.fn_dia_no_fuso_da_organizacao(uuid, timestamptz) to authenticated, service_role;

create or replace function public.fn_relatorio_financeiro(
  p_org uuid,
  p_de date,
  p_ate date
)
returns jsonb
language plpgsql
stable
set search_path = public
as $fn$
-- ⚠️ `plpgsql` e NÃO `language sql`, por D7 da ADR-0002: as tabelas da comanda
-- (`sales`, `commissions`, `sale_items`) saíram do baseline e só existem onde o
-- módulo está instalado, e a forma `language sql` é validada na CRIAÇÃO
-- (medido em Postgres 15: `relation does not exist`).
--
-- O relatório tem DUAS fontes — o caixa (`financial_entries`, do núcleo) e a
-- comanda. Onde o módulo não está instalado, o relatório não some: ele devolve o
-- MESMO formato com as seções da comanda vazias e o caixa fechado. Um relatório
-- que volta `null` faria a tela quebrar num banco sem o módulo, e um relatório
-- que fingisse "R$ 0,00 em comandas" seria mentira de negócio.
declare
  v jsonb;
  no_sales jsonb;
begin
  if to_regclass('public.sales') is null then
    -- Cash entries remain available on installations without the sales module.
    no_sales := jsonb_build_object(
      'comandas_finalizadas', 0,
      'comandas_estornadas', 0,
      'faturado_cents', 0,
      'ticket_medio_cents', 0,
      'por_forma', '[]'::jsonb,
      'por_profissional', '[]'::jsonb,
      'por_servico', '[]'::jsonb,
      'por_cliente', '[]'::jsonb
    );
    return (
      with cash as (
        select currency,
               coalesce(sum(amount_cents) filter (where direction = 'in'), 0) as received,
               coalesce(sum(amount_cents) filter (where direction = 'out'), 0) as spent
          from public.financial_entries
         where organization_id = p_org and status = 'paid'
           and entry_date between p_de and p_ate
         group by currency
      )
      select no_sales || jsonb_build_object(
        'de', p_de,
        'ate', p_ate,
        'entradas_cents', coalesce(sum(received), 0),
        'saidas_cents', coalesce(sum(spent), 0),
        'saldo_cents', coalesce(sum(received - spent), 0),
        'por_moeda', coalesce(jsonb_object_agg(currency, no_sales || jsonb_build_object(
          'entradas_cents', received,
          'saidas_cents', spent,
          'saldo_cents', received - spent
        )), '{}'::jsonb)
      )
      from cash
    );
  end if;

  -- Os parâmetros plpgsql NÃO são visíveis dentro de EXECUTE (SQL dinâmico): sem o
  -- USING, a primeira chamada em banco COM o módulo morria com
  -- `column "p_org" does not exist` na linha 43 do corpo (medido no #1907, no teste
  -- relatorio-financeiro-por-moeda). O USING resolve os três por posição e mantém o
  -- D7: nada é validado na criação, e a query da comanda só existe para quem tem a
  -- comanda — instalação sem módulo nem chega aqui (o `if to_regclass` de cima volta).
  execute $q$
  with lancamentos as (
    select direction, amount_cents, currency
      from public.financial_entries
     where organization_id = $1
       and status = 'paid'
       and entry_date between $2 and $3
  ),
  comandas as (
    select id, status, total_cents, currency, reversed_at, payment_method_id, contact_id
      from public.sales
     where organization_id = $1
       and finalized_at is not null
       -- O dia da VENDA é o dia civil no fuso da ORGANIZAÇÃO (#5904). O
       -- `finalized_at::date` acontecia no fuso da SESSÃO: numa VPS em UTC,
       -- uma venda das 23:30 em São Paulo caía no dia seguinte e trocava de mês.
       and public.fn_dia_no_fuso_da_organizacao($1, finalized_at) between $2 and $3
  ),
  por_forma as (
    select coalesce(pm.name, 'Sem forma') as nome,
           count(*)                       as quantidade,
           sum(c.total_cents)             as total_cents
      from comandas c
      left join public.payment_methods pm
        on pm.id = c.payment_method_id and pm.organization_id = $1
     group by 1
  ),
  por_profissional as (
    select co.attendant_user_id,
           count(*)              as itens,
           sum(co.amount_cents)  as comissao_cents
      from public.commissions co
      join public.sale_items si
        on si.id = co.sale_item_id and si.organization_id = $1
      join comandas s on s.id = si.sale_id
     where co.organization_id = $1
       and co.status <> 'reversed'
     group by 1
  ),
  por_servico as (
    -- Agrupa pela DESCRIÇÃO congelada no item, e não pelo nome atual do tipo de
    -- evento. É o que o cliente comprou, com o nome que tinha na hora — e é o
    -- único agrupamento que continua verdadeiro depois de alguém renomear um
    -- serviço. O item avulso (sem `event_type_id`) entra por aqui também, em vez
    -- de sumir do relatório.
    select si.description       as nome,
           sum(si.quantity)     as quantidade,
           sum(si.total_cents)  as total_cents
      from public.sale_items si
      join comandas s on s.id = si.sale_id
     where si.organization_id = $1
     group by 1
  ),
  por_cliente as (
    select c.contact_id,
           count(*)             as comandas,
           sum(c.total_cents)   as total_cents
      from comandas c
     where c.contact_id is not null
     group by 1
  ),
  -- Daqui para baixo, os mesmos agrupamentos com a moeda na chave. Ficam
  -- paralelos aos de cima, em vez de o topo passar a somar os blocos, para que
  -- se prove por leitura que nenhum campo antigo mudou de conta.
  moedas as (
    select currency as moeda from lancamentos
    union
    select currency from comandas
  ),
  forma_por_moeda as (
    select c.currency                     as moeda,
           coalesce(pm.name, 'Sem forma') as nome,
           count(*)                       as quantidade,
           sum(c.total_cents)             as total_cents
      from comandas c
      left join public.payment_methods pm
        on pm.id = c.payment_method_id and pm.organization_id = $1
     group by 1, 2
  ),
  profissional_por_moeda as (
    select s.currency            as moeda,
           co.attendant_user_id,
           count(*)              as itens,
           sum(co.amount_cents)  as comissao_cents
      from public.commissions co
      join public.sale_items si
        on si.id = co.sale_item_id and si.organization_id = $1
      join comandas s on s.id = si.sale_id
     where co.organization_id = $1
       and co.status <> 'reversed'
     group by 1, 2
  ),
  servico_por_moeda as (
    select s.currency           as moeda,
           si.description       as nome,
           sum(si.quantity)     as quantidade,
           sum(si.total_cents)  as total_cents
      from public.sale_items si
      join comandas s on s.id = si.sale_id
     where si.organization_id = $1
     group by 1, 2
  ),
  cliente_por_moeda as (
    select c.currency           as moeda,
           c.contact_id,
           count(*)             as comandas,
           sum(c.total_cents)   as total_cents
      from comandas c
     where c.contact_id is not null
     group by 1, 2
  )
  select jsonb_build_object(
    'de', $2,
    'ate', $3,
    'entradas_cents', coalesce((select sum(amount_cents) from lancamentos where direction = 'in'), 0),
    'saidas_cents',   coalesce((select sum(amount_cents) from lancamentos where direction = 'out'), 0),
    'saldo_cents',    coalesce((select sum(case when direction = 'in' then amount_cents else -amount_cents end) from lancamentos), 0),
    'comandas_finalizadas', (select count(*) from comandas),
    'comandas_estornadas',  (select count(*) from comandas where reversed_at is not null),
    'faturado_cents',       coalesce((select sum(total_cents) from comandas), 0),
    'ticket_medio_cents',   coalesce((select sum(total_cents) / nullif(count(*), 0) from comandas), 0),
    'por_forma', coalesce((
      select jsonb_agg(jsonb_build_object('nome', nome, 'quantidade', quantidade, 'total_cents', total_cents)
             order by total_cents desc)
        from por_forma
    ), '[]'::jsonb),
    'por_profissional', coalesce((
      select jsonb_agg(jsonb_build_object('attendant_user_id', attendant_user_id, 'itens', itens, 'comissao_cents', comissao_cents)
             order by comissao_cents desc)
        from por_profissional
    ), '[]'::jsonb),
    'por_servico', coalesce((
      select jsonb_agg(jsonb_build_object('nome', nome, 'quantidade', quantidade, 'total_cents', total_cents)
             order by total_cents desc)
        from (select * from por_servico order by total_cents desc limit 10) t
    ), '[]'::jsonb),
    'por_cliente', coalesce((
      select jsonb_agg(jsonb_build_object('contact_id', contact_id, 'comandas', comandas, 'total_cents', total_cents)
             order by total_cents desc)
        from (select * from por_cliente order by total_cents desc limit 10) t
    ), '[]'::jsonb),
    -- O corte de 10 vale POR MOEDA: a lista do real e a do euro são listas
    -- diferentes, e cortar a soma misturada deixaria a moeda menor sem linha.
    'por_moeda', coalesce((
      select jsonb_object_agg(m.moeda, jsonb_build_object(
        'entradas_cents', coalesce((select sum(l.amount_cents) from lancamentos l where l.currency = m.moeda and l.direction = 'in'), 0),
        'saidas_cents',   coalesce((select sum(l.amount_cents) from lancamentos l where l.currency = m.moeda and l.direction = 'out'), 0),
        'saldo_cents',    coalesce((select sum(case when l.direction = 'in' then l.amount_cents else -l.amount_cents end) from lancamentos l where l.currency = m.moeda), 0),
        'comandas_finalizadas', (select count(*) from comandas c where c.currency = m.moeda),
        'comandas_estornadas',  (select count(*) from comandas c where c.currency = m.moeda and c.reversed_at is not null),
        'faturado_cents',       coalesce((select sum(c.total_cents) from comandas c where c.currency = m.moeda), 0),
        'ticket_medio_cents',   coalesce((select sum(c.total_cents) / nullif(count(*), 0) from comandas c where c.currency = m.moeda), 0),
        'por_forma', coalesce((
          select jsonb_agg(jsonb_build_object('nome', f.nome, 'quantidade', f.quantidade, 'total_cents', f.total_cents)
                 order by f.total_cents desc)
            from forma_por_moeda f
           where f.moeda = m.moeda
        ), '[]'::jsonb),
        'por_profissional', coalesce((
          select jsonb_agg(jsonb_build_object('attendant_user_id', p.attendant_user_id, 'itens', p.itens, 'comissao_cents', p.comissao_cents)
                 order by p.comissao_cents desc)
            from profissional_por_moeda p
           where p.moeda = m.moeda
        ), '[]'::jsonb),
        'por_servico', coalesce((
          select jsonb_agg(jsonb_build_object('nome', t.nome, 'quantidade', t.quantidade, 'total_cents', t.total_cents)
                 order by t.total_cents desc)
            from (select * from servico_por_moeda sv where sv.moeda = m.moeda order by sv.total_cents desc limit 10) t
        ), '[]'::jsonb),
        'por_cliente', coalesce((
          select jsonb_agg(jsonb_build_object('contact_id', t.contact_id, 'comandas', t.comandas, 'total_cents', t.total_cents)
                 order by t.total_cents desc)
            from (select * from cliente_por_moeda cl where cl.moeda = m.moeda order by cl.total_cents desc limit 10) t
        ), '[]'::jsonb)
      ))
        from moedas m
    ), '{}'::jsonb)
  );
  $q$ into v using p_org, p_de, p_ate;
  return v;
end $fn$;

revoke execute on function public.fn_relatorio_financeiro(uuid, date, date) from public, anon;
grant  execute on function public.fn_relatorio_financeiro(uuid, date, date) to authenticated, service_role;
