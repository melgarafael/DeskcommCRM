-- manifest: **A marca de apagamento passa a cobrir o e-mail e a responder "desde quando".** `lgpd_marcas_de_apagamento` ganha `marca_email` (HMAC com sal próprio por linha, do `email_normalized` da ficha), a restrição `alguma_marca` passa a aceitá-la (troca num bloco `do`), e a data de cada marca fica arredondada para o fim do dia em UTC (a coluna, o padrão e as linhas já gravadas). O telefone da marca é gravado e comparado na forma brasileira canônica (`fn_lgpd_telefone_da_marca`: número de 10 ou 11 dígitos sem `+` ganha o 55, celular antigo ganha o nono dígito). Três funções novas, só do servidor: `fn_lgpd_titular_apagado_desde` (houve apagamento, depois da referência, de quem tem este telefone ou este e-mail?), `fn_lgpd_criar_contato_fora_da_marca` (confere e cria o contato numa só transação) e `fn_yampi_gravar_pedido` (confere e grava o pedido da Yampi, na forma pessoal ou na suprimida, sob a trava do contato e a da organização). Todas tomam a trava consultiva da organização em modo compartilhado; a virada de `is_anonymized` a toma em modo exclusivo, num gatilho BEFORE, antes de gravar a marca. Funções novas revogadas de `public`, `anon` e `authenticated`. Idempotente; espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon. Pedido anonimizado deixa de guardar rastreio (`tracking_code` e as chaves `tracking_code`/`tracking_url` do `payload`): gatilho no estado em `orders` e uma passada idempotente nos já anonimizados. Prova em `tests/invariants/lgpd-marca-de-apagamento.test.ts` e `tests/invariants/yampi-worker-grava-no-banco.test.ts`.
--
-- A data arredondada: comparar a marca com a data de um aviso pede só o dia.
-- Com a hora exata, a marca era a mesma do `anonymized_at` da ficha. O
-- arredondamento é para CIMA, e a pergunta usa `>=`: um aviso do próprio dia
-- da anonimização conta como anterior a ela (falha fechada).
--
-- A trava: a pergunta e a criação do contato rodam DEPOIS de tomar a trava
-- compartilhada, em comando próprio (função volátil: cada comando lê o estado
-- confirmado naquele instante). Uma anonimização em andamento segura a
-- exclusiva desde ANTES de alterar a ficha até o commit: quem cria espera e,
-- ao seguir, já enxerga a marca. A exclusiva é tomada antes de tocar a ficha
-- para que quem cria nunca espere por uma linha que a anonimização já alterou.

alter table public.lgpd_marcas_de_apagamento add column if not exists marca_email bytea;

do $marca_email$
begin
  alter table public.lgpd_marcas_de_apagamento
    drop constraint if exists lgpd_marcas_de_apagamento_alguma_marca,
    add constraint lgpd_marcas_de_apagamento_alguma_marca
      check (num_nonnulls(marca_telefone, marca_lid, marca_email) >= 1);
end
$marca_email$;

alter table public.lgpd_marcas_de_apagamento
  alter column created_at set default (date_trunc('day', now(), 'UTC') + interval '1 day');
-- Só a linha que ainda não está na virada do dia: reaplicar não empurra a data.
update public.lgpd_marcas_de_apagamento
   set created_at = date_trunc('day', created_at, 'UTC') + interval '1 day'
 where created_at <> date_trunc('day', created_at, 'UTC');

create index if not exists lgpd_marcas_de_apagamento_org_data
  on public.lgpd_marcas_de_apagamento (organization_id, created_at);

-- O telefone na forma em que a marca o guarda: só dígitos, com o 55 quando o
-- número veio sem DDI (10 ou 11 dígitos, sem `+`, como o `ddd+number` da
-- Yampi) e com o nono dígito no celular antigo, a mesma regra de
-- `fn_telefone_canonico`. Número com `+` é tomado como veio.
create or replace function public.fn_lgpd_telefone_da_marca(p_telefone text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when x.d = '' then null
    when x.d ~ '^55[1-9][0-9][6-9][0-9]{7}$'
      then '55' || substr(x.d, 3, 2) || '9' || substr(x.d, 5)
    else x.d
  end
  from (
    select case
      when s.mais or s.d !~ '^[1-9][1-9][0-9]{8,9}$' then s.d
      else '55' || s.d
    end as d
    from (
      select pg_catalog.ltrim(pg_catalog.regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'), '0') as d,
             pg_catalog.btrim(coalesce(p_telefone, '')) like '+%' as mais
    ) as s
  ) as x;
$$;
revoke execute on function public.fn_lgpd_telefone_da_marca(text) from public, anon, authenticated;
grant execute on function public.fn_lgpd_telefone_da_marca(text) to service_role;

-- A chave da trava consultiva da organização, num lugar só.
create or replace function public.fn_lgpd_chave_da_marca(p_org uuid)
returns bigint
language sql
immutable
parallel safe
set search_path = ''
as $$
  select pg_catalog.hashtextextended('lgpd_marca_de_apagamento:' || p_org::text, 0);
$$;
revoke execute on function public.fn_lgpd_chave_da_marca(uuid) from public, anon, authenticated;
grant execute on function public.fn_lgpd_chave_da_marca(uuid) to service_role;

create or replace function public.fn_lgpd_trava_marca_de_apagamento()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(public.fn_lgpd_chave_da_marca(new.organization_id));
  return new;
end $$;
revoke execute on function public.fn_lgpd_trava_marca_de_apagamento() from public, anon, authenticated, service_role;

drop trigger if exists trg_lgpd_trava_marca_de_apagamento on public.contacts;
create trigger trg_lgpd_trava_marca_de_apagamento before update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_lgpd_trava_marca_de_apagamento();

-- A marca: uma linha por telefone (principal e extras, com o lid de cada um) e
-- uma pelo e-mail, cada uma com sal próprio, todas com a data do fim do dia.
create or replace function public.fn_lgpd_guardar_marca_de_apagamento()
returns trigger language plpgsql security definer
set search_path = public, extensions, pg_temp as $$
declare
  v_alvo record;
  v_sal bytea;
  v_dia timestamptz := date_trunc('day', now(), 'UTC') + interval '1 day';
  v_email text := nullif(lower(btrim(coalesce(old.email, ''))), '');
begin
  for v_alvo in
    select distinct public.fn_lgpd_telefone_da_marca(a.telefone) as telefone, a.lid
      from (
        select old.phone_number as telefone, old.wa_lid as lid
        union all
        select t.phone_number, t.wa_lid
          from public.contact_phones t
         where t.organization_id = new.organization_id and t.contact_id = new.id
      ) as a
  loop
    continue when v_alvo.telefone is null and v_alvo.lid is null;
    v_sal := gen_random_bytes(32);
    insert into public.lgpd_marcas_de_apagamento (organization_id, sal, marca_telefone, marca_lid, created_at)
    values (
      new.organization_id,
      v_sal,
      case when v_alvo.telefone is null then null else hmac(convert_to(v_alvo.telefone, 'UTF8'), v_sal, 'sha256') end,
      case when v_alvo.lid is null then null else hmac(convert_to(v_alvo.lid, 'UTF8'), v_sal, 'sha256') end,
      v_dia
    );
  end loop;
  if v_email is not null then
    v_sal := gen_random_bytes(32);
    insert into public.lgpd_marcas_de_apagamento (organization_id, sal, marca_email, created_at)
    values (new.organization_id, v_sal, hmac(convert_to(v_email, 'UTF8'), v_sal, 'sha256'), v_dia);
  end if;
  return null;
end $$;
revoke execute on function public.fn_lgpd_guardar_marca_de_apagamento() from public, anon, authenticated, service_role;

-- A pergunta. Volátil e em plpgsql: a consulta roda DEPOIS da trava, num
-- comando que lê o estado confirmado agora. Referência nula = qualquer data.
create or replace function public.fn_lgpd_titular_apagado_desde(
  p_org uuid,
  p_referencia timestamptz,
  p_telefone text,
  p_email text
)
returns boolean language plpgsql volatile
set search_path = public, extensions, pg_temp as $$
declare
  v_telefone text := public.fn_lgpd_telefone_da_marca(p_telefone);
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
begin
  if v_telefone is null and v_email is null then
    return false;
  end if;
  perform pg_advisory_xact_lock_shared(public.fn_lgpd_chave_da_marca(p_org));
  return exists (
    select 1
      from public.lgpd_marcas_de_apagamento m
     where m.organization_id = p_org
       and (p_referencia is null or m.created_at >= p_referencia)
       and (
         (v_telefone is not null and m.marca_telefone is not null and exists (
            select 1 from unnest(public.fn_telefone_variantes(v_telefone)) as v(digitos)
             where m.marca_telefone = hmac(convert_to(v.digitos, 'UTF8'), m.sal, 'sha256')))
         or (v_email is not null and m.marca_email is not null
             and m.marca_email = hmac(convert_to(v_email, 'UTF8'), m.sal, 'sha256'))
       )
  );
end $$;
revoke execute on function public.fn_lgpd_titular_apagado_desde(uuid, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.fn_lgpd_titular_apagado_desde(uuid, timestamptz, text, text) to service_role;

-- Conferir e criar na mesma transação, com a trava compartilhada tomada pela
-- pergunta e segura até o commit. Devolve o id novo, ou nulo quando a marca
-- casa. Colisão de telefone ou e-mail sobe como 23505, igual ao insert direto.
create or replace function public.fn_lgpd_criar_contato_fora_da_marca(
  p_org uuid,
  p_referencia timestamptz,
  p_nome text,
  p_telefone text,
  p_email text,
  p_source text,
  p_source_metadata jsonb
)
returns uuid language plpgsql volatile
set search_path = public, pg_temp as $$
declare
  v_id uuid;
begin
  if public.fn_lgpd_titular_apagado_desde(p_org, p_referencia, p_telefone, p_email) then
    return null;
  end if;
  insert into public.contacts (organization_id, name, phone_number, email, source, source_metadata)
  values (p_org, p_nome, p_telefone, p_email, p_source, coalesce(p_source_metadata, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.fn_lgpd_criar_contato_fora_da_marca(uuid, timestamptz, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.fn_lgpd_criar_contato_fora_da_marca(uuid, timestamptz, text, text, text, text, jsonb) to service_role;

-- A escrita do pedido da Yampi, sob as MESMAS travas da anonimização e na
-- mesma ordem dela: a do contato (`fn_service_lock`, a primeira coisa que a
-- cascata toma) e depois a da organização. Com as travas na mão, confere a
-- marca de apagamento, o contato e o pedido, e grava na forma pessoal ou na
-- suprimida. O `payload` da Yampi já chega sem dado pessoal e é operacional:
-- o pedido suprimido o mantém, como qualquer pedido sem contato. `p_pessoal`
-- (id do cliente e rastreio) nulo = quem chama já decidiu suprimir. Devolve
-- `pessoal` (os gatilhos podem sair) e `previo` (a linha já existia).
create or replace function public.fn_yampi_gravar_pedido(
  p_org uuid,
  p_external_id text,
  p_referencia timestamptz,
  p_telefone text,
  p_email text,
  p_contato uuid,
  p_operacional jsonb,
  p_pessoal jsonb
)
returns jsonb language plpgsql volatile
set search_path = public, pg_temp as $$
declare
  v_pedido public.orders;
  v_op public.orders := jsonb_populate_record(null::public.orders, coalesce(p_operacional, '{}'::jsonb));
  v_pe public.orders := jsonb_populate_record(null::public.orders, coalesce(p_pessoal, '{}'::jsonb));
  v_pessoal boolean;
  v_vinculo_apagado boolean;
  v_sobrevivente uuid := p_contato;
  v_acima uuid;
begin
  -- Ficha absorvida: a trava da SOBREVIVENTE vem antes da dela, a ordem da
  -- cascata (que trava a sobrevivente, vira a ficha e só então, na recursão,
  -- trava as absorvidas). Na ordem inversa, as duas esperariam uma à outra.
  for v_i in 1..5 loop
    select c.is_merged_into into v_acima
      from public.contacts c
     where c.organization_id = p_org and c.id = v_sobrevivente;
    exit when v_acima is null;
    v_sobrevivente := v_acima;
  end loop;
  if v_sobrevivente is not null and v_sobrevivente is distinct from p_contato then
    perform public.fn_service_lock(p_org, v_sobrevivente);
  end if;
  if p_contato is not null then
    perform public.fn_service_lock(p_org, p_contato);
  end if;
  perform pg_advisory_xact_lock_shared(public.fn_lgpd_chave_da_marca(p_org));

  select * into v_pedido from public.orders
   where organization_id = p_org and external_provider = 'yampi' and external_id = p_external_id
   for update;

  v_pessoal := p_pessoal is not null
    and not coalesce(v_pedido.is_anonymized, false)
    and not public.fn_lgpd_titular_apagado_desde(p_org, p_referencia, p_telefone, p_email)
    and (p_contato is null or exists (
      select 1 from public.contacts c
       where c.organization_id = p_org and c.id = p_contato and not c.is_anonymized));

  if v_pedido.id is null then
    insert into public.orders (
      organization_id, external_provider, external_id, status, total_cents, currency,
      payment_method, fulfillment_status, ordered_at, updated_at_remote,
      contact_id, customer_external_id, payload, tracking_code)
    values (
      p_org, 'yampi', p_external_id, v_op.status, v_op.total_cents, coalesce(v_op.currency, 'BRL'),
      v_op.payment_method, v_op.fulfillment_status, v_op.ordered_at, v_op.updated_at_remote,
      case when v_pessoal then p_contato end,
      case when v_pessoal then v_pe.customer_external_id end,
      coalesce(v_op.payload, '{}'::jsonb),
      case when v_pessoal then v_pe.tracking_code end);
  elsif v_pessoal then
    update public.orders set
      status = v_op.status, total_cents = v_op.total_cents, currency = coalesce(v_op.currency, currency),
      payment_method = v_op.payment_method, fulfillment_status = v_op.fulfillment_status,
      ordered_at = v_op.ordered_at, updated_at_remote = v_op.updated_at_remote, updated_at = now(),
      payload = coalesce(v_op.payload, payload),
      contact_id = p_contato, customer_external_id = v_pe.customer_external_id,
      tracking_code = v_pe.tracking_code
     where id = v_pedido.id;
  else
    -- Suprimido: o operacional muda. A linha sem contato perde o pessoal e não
    -- ganha marca (é um pedido sem contato como os outros). A linha ainda ligada
    -- a um contato já anonimizado (a cascata não a alcançou) é tratada como a
    -- cascata a trataria: perde o pessoal e é marcada. A ligada a outro contato
    -- vivo não é tocada no pessoal.
    v_vinculo_apagado := v_pedido.contact_id is not null and exists (
      select 1 from public.contacts c
       where c.organization_id = p_org and c.id = v_pedido.contact_id and c.is_anonymized);
    update public.orders set
      status = v_op.status, total_cents = v_op.total_cents, currency = coalesce(v_op.currency, currency),
      payment_method = v_op.payment_method, fulfillment_status = v_op.fulfillment_status,
      ordered_at = v_op.ordered_at, updated_at_remote = v_op.updated_at_remote, updated_at = now(),
      payload = coalesce(v_op.payload, payload),
      is_anonymized = is_anonymized or v_vinculo_apagado,
      contact_id = case when v_pedido.contact_id is null or v_vinculo_apagado then null else contact_id end,
      customer_external_id = case when v_pedido.contact_id is null or v_vinculo_apagado then null else customer_external_id end,
      tracking_code = case when v_pedido.contact_id is null or v_vinculo_apagado then null else tracking_code end
     where id = v_pedido.id;
  end if;

  return jsonb_build_object('pessoal', v_pessoal, 'previo', v_pedido.id is not null);
end $$;
revoke execute on function public.fn_yampi_gravar_pedido(uuid, text, timestamptz, text, text, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.fn_yampi_gravar_pedido(uuid, text, timestamptz, text, text, uuid, jsonb, jsonb) to service_role;

-- Pedido anonimizado não guarda rastreio. A cascata (passo 6) tira do pedido o
-- contato, o id do cliente e as chaves de pessoa do `payload`, mas deixava o
-- `tracking_code` e as chaves de rastreio do `payload`, que levam ao endereço
-- de entrega na transportadora. Gatilho NO ESTADO, e não um passo copiado para
-- dentro da cascata: alcança a cascata, `fn_yampi_gravar_pedido` e qualquer
-- caminho que marque o pedido, e vale também para quem regravar a linha depois.
-- O nome fala do PEDIDO: a cerca `lgpd-exporta-o-que-redige` lê `new.<coluna> :=`
-- de função com "anonimiz" no nome como coluna de `contacts`.
create or replace function public.fn_lgpd_pedido_sem_rastreio()
returns trigger language plpgsql
set search_path = public, pg_temp as $$
begin
  new.tracking_code := null;
  new.payload := coalesce(new.payload, '{}'::jsonb) - 'tracking_code' - 'tracking_url';
  return new;
end $$;
revoke execute on function public.fn_lgpd_pedido_sem_rastreio() from public, anon, authenticated, service_role;

drop trigger if exists trg_lgpd_pedido_sem_rastreio on public.orders;
create trigger trg_lgpd_pedido_sem_rastreio before insert or update on public.orders
  for each row when (new.is_anonymized)
  execute function public.fn_lgpd_pedido_sem_rastreio();

-- Os pedidos já anonimizados: uma passada só, que reaplicar não repete (a
-- condição só pega linha que ainda tem rastreio).
update public.orders
   set tracking_code = null,
       payload = coalesce(payload, '{}'::jsonb) - 'tracking_code' - 'tracking_url'
 where is_anonymized
   and (tracking_code is not null or payload ? 'tracking_code' or payload ? 'tracking_url');

notify pgrst, 'reload schema';
