-- manifest: **A recusa do atendimento por IA fica presa ao cliente, e não só à ficha.** Com a recusa gravada em `contacts.consent.automated_service` (régua dura de `recusouAtendimentoAutomatizado`, agora também em SQL: `fn_recusou_atendimento_automatizado`), o gatilho `trg_contacts_recusa_da_ia_presa_ao_titular` (BEFORE INSERT/UPDATE/DELETE, para todo papel) recusa com 42501 `recusa_da_ia_so_pelo_titular` tirar a recusa, trocar o número gravado nela e soltar `force_human`; recusa a exclusão da ficha (a anonimização passa sempre, e a exclusão em cascata da organização também); e, para a sessão (`authenticated`/`anon`), congela o telefone e o `lid` do WhatsApp que a ficha já tinha, e também os números extras (`trg_contact_phones_recusa_da_ia_presa_ao_titular`). Só a futura confirmação do titular passa, pela chave `deskcomm.reconsentimento_do_titular` local à transação, e só fora da sessão. O banco grava na recusa o número (`declined_phone`, E.164 plausível, por `fn_telefone_da_recusa`), o `lid` (`declined_wa_lid`), os extras (`declined_extra_phones`/`declined_extra_lids`, só crescem) e `declined_phone_origem`; nulo é "ainda não gravado" e é preenchido com o primeiro valor válido, e o gravado não muda; o valor mandado pela sessão ou pela API é ignorado. A recusa alcança o mesmo titular em qualquer ficha da organização: a ficha que nasce ou passa a ter o número, o `lid` ou um extra de uma recusa viva nasce recusada (`trg_contacts_recusa_da_ia_herda_pelo_numero`, `trg_contact_phones_recusa_da_ia_segue_o_numero`), e a recusa gravada se aplica às fichas vivas que já existem com o mesmo número canônico, `lid` ou extra (`trg_contacts_recusa_da_ia_alcanca_o_mesmo_numero`), sempre com a trava e sem autorização de IA; a ficha que recebe leva só os fatos da recusa (`fn_fatos_da_recusa`: `granted`, `declined_at`, `source`) e grava os próprios números, sem cópia dos dados da outra ficha, sob a trava consultiva por número da 9043. Preenchimento genérico das recusas antigas (`declined_phone_origem = 'backfill'`), sem mexer em `updated_at`. Funções com `revoke` de `public, anon`. Prova em `tests/invariants/recusa-da-ia-presa-ao-titular.test.ts`.
--
-- Idempotente: `create or replace function`, `drop trigger if exists` + `create`,
-- `create index if not exists`, e o preenchimento só toca recusa que ainda não
-- tem a chave `declined_phone`. Sem id de tenant. Espelho no apêndice do
-- `supabase/baseline.sql`, antes da VARREDURA anon.

-- ── 1. A régua da recusa, em SQL ────────────────────────────────────────────
-- A mesma de `recusouAtendimentoAutomatizado` (lib/lgpd/recusa-registrada.ts) e
-- do bloco 9747: com a finalidade presente, só a concessão explícita
-- (`granted: true`, sem `declined_at`) não é recusa.
create or replace function public.fn_recusou_atendimento_automatizado(p_consent jsonb)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select coalesce(
    jsonb_typeof(p_consent) = 'object'
    and coalesce(jsonb_typeof(p_consent -> 'automated_service'), 'null') <> 'null'
    and not (
      jsonb_typeof(p_consent -> 'automated_service') = 'object'
      and p_consent -> 'automated_service' -> 'granted' is not distinct from 'true'::jsonb
      and coalesce(p_consent -> 'automated_service' -> 'declined_at', 'null'::jsonb)
            in ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
    ),
    false);
$$;

-- O número que a recusa guarda: a forma canônica, e só se ela for um E.164
-- plausível. `0xx`, `00…` e o número sem DDI (sem `+` e sem `55`) ficam nulos:
-- `fn_telefone_canonico` os transforma em outro número (`11987654321` vira
-- `+1 198…`), e um número errado gravado na recusa é pior que nenhum.
create or replace function public.fn_telefone_da_recusa(p_telefone text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when t.canon ~ '^\+[1-9][0-9]{9,14}$'
     and (pg_catalog.btrim(coalesce(p_telefone, '')) like '+%' or t.canon ~ '^\+55[1-9][0-9]{10,11}$')
    then t.canon
  end
  from (select public.fn_telefone_canonico(p_telefone) as canon) as t;
$$;

revoke execute on function public.fn_recusou_atendimento_automatizado(jsonb) from public, anon;
grant execute on function public.fn_recusou_atendimento_automatizado(jsonb) to authenticated, service_role;
revoke execute on function public.fn_telefone_da_recusa(text) from public, anon;
grant execute on function public.fn_telefone_da_recusa(text) to authenticated, service_role;

-- A ficha tem a recusa viva? Para a guarda dos números extras, que roda com o
-- papel da sessão e não pode depender do recorte de leitura dela. Só responde
-- sobre organização de quem chama (o servidor, sem `auth.uid()`, sobre todas).
create or replace function public.fn_contato_recusou_atendimento_automatizado(p_org uuid, p_contact uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.contacts c
     where c.id = p_contact and c.organization_id = p_org
       and not coalesce(c.is_anonymized, false)
       and public.fn_recusou_atendimento_automatizado(c.consent))
    and (auth.uid() is null or p_org in (select public.fn_user_org_ids()));
$$;
revoke execute on function public.fn_contato_recusou_atendimento_automatizado(uuid, uuid) from public, anon;
grant execute on function public.fn_contato_recusou_atendimento_automatizado(uuid, uuid) to authenticated, service_role;

-- Só os FATOS da recusa (o que o titular fez, e quando), para levá-la a outra
-- ficha do mesmo titular. Os números, os `lid` e o id da ficha de origem não
-- viajam: a guarda grava na ficha que recebe os números DELA, e a anonimização
-- de uma ficha não deixa cópia dos dados dela em outra.
create or replace function public.fn_fatos_da_recusa(p_recusa jsonb)
returns jsonb
language sql
immutable
parallel safe
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_object_agg(e.key, e.value), '{}'::jsonb)
    from pg_catalog.jsonb_each(case when pg_catalog.jsonb_typeof(p_recusa) = 'object' then p_recusa else '{}'::jsonb end) as e
   where e.key in ('granted', 'declined_at', 'source');
$$;
revoke execute on function public.fn_fatos_da_recusa(jsonb) from public, anon, authenticated;
grant execute on function public.fn_fatos_da_recusa(jsonb) to service_role;

-- ── 2. A guarda ─────────────────────────────────────────────────────────────
-- Para TODO papel, `service_role` incluído: um escritor do servidor que esqueça
-- de preservar a recusa também é barrado. A chave da transação só vale fora da
-- sessão (a sessão não a liga, e mesmo ligada não passa). Quem a liga a
-- restaura antes de sair (molde da 0581).
--
-- O que a recusa guarda do titular, e só o banco escreve:
--   `declined_phone` / `declined_wa_lid`: o número e o `lid` da ficha. Nulo é
--     "ainda não gravado": o primeiro valor válido que a ficha tiver entra, e
--     daí em diante não muda;
--   `declined_extra_phones` / `declined_extra_lids`: os números extras da ficha
--     (`contact_phones`). Só crescem;
--   sempre os da PRÓPRIA ficha: a recusa levada a outra ficha leva só os fatos
--     (`fn_fatos_da_recusa`), e a guarda grava ali os números dela;
--   `declined_phone_origem`: `na_recusa`, `preenchido_depois` ou `backfill`.
-- O que a sessão ou a API mandam nessas chaves é ignorado. Só um escritor de
-- dentro do banco (a fusão, `security definer`) traz o número do ciclo herdado.
create or replace function public.fn_contacts_recusa_da_ia_presa_ao_titular()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sessao boolean := current_user in ('authenticated', 'anon');
  v_de_dentro boolean := current_user not in ('authenticated', 'anon', 'service_role');
  v_liberado boolean := current_user not in ('authenticated', 'anon')
    and coalesce(current_setting('deskcomm.reconsentimento_do_titular', true), '') = 'on';
  v_antes jsonb;
  v_depois jsonb;
  v_chave text;
  v_valor text;
  v_base_tel jsonb := '[]'::jsonb;
  v_base_lid jsonb := '[]'::jsonb;
  v_lid_antes text := case when tg_op = 'UPDATE'
    then nullif(pg_catalog.regexp_replace(coalesce(old.source_metadata ->> 'waha_lid', ''), '@.*$', ''), '') end;
  v_lid_depois text := case when tg_op <> 'DELETE'
    then nullif(pg_catalog.regexp_replace(coalesce(new.source_metadata ->> 'waha_lid', ''), '@.*$', ''), '') end;
begin
  if tg_op = 'DELETE' then
    -- A exclusão em cascata da organização passa: nela a organização já saiu.
    if public.fn_recusou_atendimento_automatizado(old.consent)
       and not coalesce(old.is_anonymized, false)
       and not v_liberado
       and exists (select 1 from public.organizations o where o.id = old.organization_id) then
      raise exception 'recusa_da_ia_so_pelo_titular'
        using errcode = '42501',
              detail = 'A ficha de quem recusou o atendimento por IA não é apagada; a anonimização segue disponível.';
    end if;
    return old;
  end if;

  -- A anonimização passa sempre (ela já é só do servidor).
  if coalesce(new.is_anonymized, false) or v_liberado then
    return new;
  end if;

  if tg_op = 'UPDATE' and public.fn_recusou_atendimento_automatizado(old.consent) then
    if not public.fn_recusou_atendimento_automatizado(new.consent) then
      raise exception 'recusa_da_ia_so_pelo_titular'
        using errcode = '42501', detail = 'A recusa do atendimento por IA só é desfeita pelo titular.';
    end if;
    if old.force_human and not coalesce(new.force_human, false) then
      raise exception 'recusa_da_ia_so_pelo_titular'
        using errcode = '42501', detail = 'Quem recusou o atendimento por IA segue com a equipe.';
    end if;
    -- A sessão não troca nem apaga o número nem o `lid` que a ficha já tinha.
    -- Completar o que estava vazio continua livre; a ingestão (servidor) também.
    if v_sessao and (
         (public.fn_telefone_canonico(old.phone_number) is not null
          and public.fn_telefone_canonico(new.phone_number)
                is distinct from public.fn_telefone_canonico(old.phone_number))
      or (v_lid_antes is not null and v_lid_depois is distinct from v_lid_antes)
    ) then
      raise exception 'recusa_da_ia_so_pelo_titular'
        using errcode = '42501', detail = 'O telefone e o WhatsApp de quem recusou o atendimento por IA não mudam pela tela.';
    end if;

    v_antes := old.consent -> 'automated_service';
    if jsonb_typeof(v_antes) is distinct from 'object' then
      v_antes := '{}'::jsonb;
    end if;
    v_depois := new.consent -> 'automated_service';
    if jsonb_typeof(v_depois) is distinct from 'object' then
      v_depois := jsonb_build_object('granted', false, 'valor_original', v_depois);
    end if;

    -- Gravado (não nulo) não muda: mandado diferente é recusado, omitido é mantido.
    foreach v_chave in array array['declined_phone', 'declined_wa_lid'] loop
      if coalesce(jsonb_typeof(v_antes -> v_chave), 'null') <> 'null' then
        -- Quem é de dentro do banco (a fusão trazendo a recusa da absorvida) não
        -- troca: o número da ficha fica, e o da absorvida já está nos extras dela.
        if not v_de_dentro and v_depois ? v_chave and (v_depois -> v_chave) is distinct from (v_antes -> v_chave) then
          raise exception 'recusa_da_ia_so_pelo_titular'
            using errcode = '42501', detail = 'O número gravado na recusa do atendimento por IA não muda.';
        end if;
        v_depois := v_depois || jsonb_build_object(v_chave, v_antes -> v_chave);
      end if;
    end loop;

    -- Ainda não gravado: o da ficha antes desta escrita; o que a escrita traz
    -- só vale vindo de dentro do banco (a ingestão completando o número).
    if coalesce(jsonb_typeof(v_antes -> 'declined_phone'), 'null') = 'null' then
      v_valor := coalesce(public.fn_telefone_da_recusa(old.phone_number),
                          case when v_de_dentro then public.fn_telefone_da_recusa(new.phone_number) end);
      v_depois := v_depois || jsonb_build_object(
        'declined_phone', v_valor,
        'declined_phone_origem', case
          when not (v_antes ? 'declined_phone_origem') then 'backfill'
          when v_valor is null then v_antes ->> 'declined_phone_origem'
          else 'preenchido_depois' end);
    else
      v_depois := v_depois || jsonb_build_object('declined_phone_origem', v_antes -> 'declined_phone_origem');
    end if;
    if coalesce(jsonb_typeof(v_antes -> 'declined_wa_lid'), 'null') = 'null' then
      v_depois := v_depois || jsonb_build_object('declined_wa_lid',
        coalesce(v_lid_antes, case when v_de_dentro then v_lid_depois end));
    end if;
    if jsonb_typeof(v_antes -> 'declined_extra_phones') = 'array' then
      v_base_tel := v_antes -> 'declined_extra_phones';
    end if;
    if jsonb_typeof(v_antes -> 'declined_extra_lids') = 'array' then
      v_base_lid := v_antes -> 'declined_extra_lids';
    end if;

  elsif public.fn_recusou_atendimento_automatizado(new.consent) then
    -- Recusa nova: o número é o da ficha neste momento.
    v_depois := new.consent -> 'automated_service';
    if jsonb_typeof(v_depois) is distinct from 'object' then
      v_depois := jsonb_build_object('granted', false, 'valor_original', v_depois);
    end if;
    if v_de_dentro and v_depois ? 'declined_phone'
       and (v_depois ->> 'declined_phone') is not distinct from public.fn_telefone_da_recusa(v_depois ->> 'declined_phone') then
      if jsonb_typeof(v_depois -> 'declined_extra_phones') = 'array' then
        v_base_tel := v_depois -> 'declined_extra_phones';
      end if;
      if jsonb_typeof(v_depois -> 'declined_extra_lids') = 'array' then
        v_base_lid := v_depois -> 'declined_extra_lids';
      end if;
    else
      v_depois := v_depois || jsonb_build_object(
        'declined_phone', public.fn_telefone_da_recusa(new.phone_number),
        'declined_wa_lid', v_lid_depois,
        'declined_phone_origem', 'na_recusa');
    end if;

  else
    return new;
  end if;

  -- Os números extras da ficha entram na recusa, e dela não saem.
  select coalesce((select jsonb_agg(distinct x order by x) from (
           select jsonb_array_elements_text(v_base_tel) as x
           union select t.phone_number from public.contact_phones t
            where t.organization_id = new.organization_id and t.contact_id = new.id and t.phone_number is not null) s), '[]'::jsonb),
         coalesce((select jsonb_agg(distinct x order by x) from (
           select jsonb_array_elements_text(v_base_lid) as x
           union select t.wa_lid from public.contact_phones t
            where t.organization_id = new.organization_id and t.contact_id = new.id and t.wa_lid is not null) s), '[]'::jsonb)
    into v_base_tel, v_base_lid;
  v_depois := v_depois || jsonb_build_object('declined_extra_phones', v_base_tel, 'declined_extra_lids', v_base_lid);

  new.consent := pg_catalog.jsonb_set(new.consent, '{automated_service}', v_depois);
  return new;
end $$;
revoke execute on function public.fn_contacts_recusa_da_ia_presa_ao_titular() from public, anon, authenticated, service_role;

drop trigger if exists trg_contacts_recusa_da_ia_presa_ao_titular on public.contacts;
create trigger trg_contacts_recusa_da_ia_presa_ao_titular
  before insert or update or delete on public.contacts
  for each row
  execute function public.fn_contacts_recusa_da_ia_presa_ao_titular();

-- ── 3. A recusa segue o número ──────────────────────────────────────────────
-- A ficha que nasce (ingestão, importação, API, tela) ou que passa a ter o
-- número ou o `lid` gravado numa recusa viva da organização (o principal ou um
-- extra de quem recusou) nasce recusada, com a trava e sem autorização de IA.
-- `security definer` para enxergar a organização inteira, e não só o recorte de
-- quem grava. Roda ANTES da guarda (ordem alfabética dos gatilhos BEFORE), que
-- grava na recusa herdada os números desta ficha. A
-- trava consultiva é a do "um número, uma ficha" (9043): uma recusa gravada ao
-- mesmo tempo espera, e uma das duas enxerga a outra.
create or replace function public.fn_contacts_recusa_da_ia_segue_o_numero()
returns trigger
language plpgsql
security definer
set search_path = ''
-- A busca abaixo roda uma vez por linha gravada: plano genérico (sem replanejar
-- a cada linha) e sempre pelos índices parciais, mesmo com a tabela vazia ou
-- a estatística velha, quando o planejador preferiria varrer e a importação
-- em lote ficaria quadrática.
set plan_cache_mode = force_generic_plan
set enable_seqscan = off
as $$
declare
  v_tel text;
  v_lid text;
  v_de uuid;
  v_recusa jsonb;
begin
  if coalesce(new.is_anonymized, false) or new.is_merged_into is not null
     or public.fn_recusou_atendimento_automatizado(new.consent) then
    return new;
  end if;
  v_tel := public.fn_telefone_da_recusa(new.phone_number);
  v_lid := nullif(pg_catalog.regexp_replace(coalesce(new.source_metadata ->> 'waha_lid', ''), '@.*$', ''), '');
  if tg_op = 'UPDATE' then
    if v_tel is not distinct from public.fn_telefone_da_recusa(old.phone_number) then v_tel := null; end if;
    if v_lid is not distinct from old.wa_lid then v_lid := null; end if;
  end if;
  if v_tel is null and v_lid is null then
    return new;
  end if;
  if v_tel is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'telefone:' || new.organization_id::text || ':' || v_tel, 0));
  end if;
  if v_lid is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'lid:' || new.organization_id::text || ':' || v_lid, 0));
  end if;

  -- Uma busca por índice parcial, e não um OR: com a estatística velha (a
  -- importação em lote, antes do autovacuum) o OR virava varredura da
  -- organização inteira por linha inserida, e importar N fichas custava N².
  -- Nulo não casa em nenhum ramo (`=` e `?` são estritos).
  select c.id, c.consent -> 'automated_service' into v_de, v_recusa
    from (select c1.* from public.contacts c1
           where c1.organization_id = new.organization_id
             and c1.consent #>> '{automated_service,declined_phone}' = v_tel
          union all
          -- `offset 0`: a organização fica fora deste ramo, senão o planejador a
          -- combina com o índice da organização e lê a organização inteira.
          (select c2.* from public.contacts c2
            where (c2.consent #> '{automated_service,declined_extra_phones}') ? v_tel offset 0)
          union all
          select c3.* from public.contacts c3
           where c3.organization_id = new.organization_id
             and c3.consent #>> '{automated_service,declined_wa_lid}' = v_lid
          union all
          (select c4.* from public.contacts c4
            where (c4.consent #> '{automated_service,declined_extra_lids}') ? v_lid offset 0)) c
   where c.organization_id = new.organization_id
     and c.id <> new.id
     and not coalesce(c.is_anonymized, false)
     and public.fn_recusou_atendimento_automatizado(c.consent)
   order by c.created_at, c.id
   limit 1;
  if v_de is null then
    return new;
  end if;

  new.consent := case when jsonb_typeof(new.consent) = 'object' then new.consent else '{}'::jsonb end
    || jsonb_build_object('automated_service', public.fn_fatos_da_recusa(v_recusa));
  new.force_human := true;
  new.ai_authorized_at := null;
  new.ai_authorized_reason := null;
  return new;
end $$;
revoke execute on function public.fn_contacts_recusa_da_ia_segue_o_numero() from public, anon, authenticated, service_role;

create index if not exists idx_contacts_recusa_declined_phone
  on public.contacts (organization_id, (consent #>> '{automated_service,declined_phone}'))
  where consent #>> '{automated_service,declined_phone}' is not null;
create index if not exists idx_contacts_recusa_declined_wa_lid
  on public.contacts (organization_id, (consent #>> '{automated_service,declined_wa_lid}'))
  where consent #>> '{automated_service,declined_wa_lid}' is not null;
create index if not exists idx_contacts_recusa_declined_extra_phones
  on public.contacts using gin ((consent #> '{automated_service,declined_extra_phones}'))
  where consent #> '{automated_service,declined_extra_phones}' is not null;
create index if not exists idx_contacts_recusa_declined_extra_lids
  on public.contacts using gin ((consent #> '{automated_service,declined_extra_lids}'))
  where consent #> '{automated_service,declined_extra_lids}' is not null;

drop trigger if exists trg_contacts_recusa_da_ia_herda_pelo_numero on public.contacts;
create trigger trg_contacts_recusa_da_ia_herda_pelo_numero
  before insert or update of phone_number, source_metadata on public.contacts
  for each row
  execute function public.fn_contacts_recusa_da_ia_segue_o_numero();

-- A recusa gravada alcança as fichas vivas que JÁ existem com o mesmo número
-- (canônico), o mesmo `lid` ou um extra igual: ganham a recusa, a trava e
-- perdem a autorização de IA. Com a mesma trava consultiva por número.
-- ponytail: varre as fichas da organização (o telefone canônico não tem
-- índice); a recusa é um evento raro. Índice em fn_telefone_canonico(phone_number) se pesar.
create or replace function public.fn_contacts_recusa_da_ia_alcanca_o_mesmo_numero()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recusa jsonb := new.consent -> 'automated_service';
  v_tels text[];
  v_lids text[];
  v_k text;
begin
  -- Primeiro o que é barato: quase toda escrita em `contacts` não mexe no consentimento.
  if (tg_op = 'UPDATE' and old.consent is not distinct from new.consent)
     or coalesce(new.is_anonymized, false) or new.is_merged_into is not null
     or not public.fn_recusou_atendimento_automatizado(new.consent) then
    return null;
  end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_tels from (
    select v_recusa ->> 'declined_phone' as x
    union all select public.fn_telefone_canonico(new.phone_number)
    union all select jsonb_array_elements_text(case when jsonb_typeof(v_recusa -> 'declined_extra_phones') = 'array'
                                                    then v_recusa -> 'declined_extra_phones' else '[]'::jsonb end)
  ) s where x is not null;
  select coalesce(array_agg(distinct x order by x), '{}') into v_lids from (
    select v_recusa ->> 'declined_wa_lid' as x
    union all select new.wa_lid
    union all select jsonb_array_elements_text(case when jsonb_typeof(v_recusa -> 'declined_extra_lids') = 'array'
                                                    then v_recusa -> 'declined_extra_lids' else '[]'::jsonb end)
  ) s where x is not null;
  if cardinality(v_tels) = 0 and cardinality(v_lids) = 0 then
    return null;
  end if;
  foreach v_k in array v_tels loop
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'telefone:' || new.organization_id::text || ':' || v_k, 0));
  end loop;
  foreach v_k in array v_lids loop
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'lid:' || new.organization_id::text || ':' || v_k, 0));
  end loop;

  update public.contacts c set
    consent = pg_catalog.jsonb_set(case when jsonb_typeof(c.consent) = 'object' then c.consent else '{}'::jsonb end,
                                   '{automated_service}', public.fn_fatos_da_recusa(v_recusa)),
    force_human = true,
    ai_authorized_at = null,
    ai_authorized_reason = null
   where c.organization_id = new.organization_id
     and c.id <> new.id
     and c.is_merged_into is null
     and not coalesce(c.is_anonymized, false)
     and not public.fn_recusou_atendimento_automatizado(c.consent)
     and (public.fn_telefone_canonico(c.phone_number) = any(v_tels)
          or c.wa_lid = any(v_lids)
          or exists (select 1 from public.contact_phones t
                      where t.organization_id = c.organization_id and t.contact_id = c.id
                        and (t.phone_number = any(v_tels) or t.wa_lid = any(v_lids))));
  return null;
end $$;
revoke execute on function public.fn_contacts_recusa_da_ia_alcanca_o_mesmo_numero() from public, anon, authenticated, service_role;

drop trigger if exists trg_contacts_recusa_da_ia_alcanca_o_mesmo_numero on public.contacts;
create trigger trg_contacts_recusa_da_ia_alcanca_o_mesmo_numero
  after insert or update on public.contacts
  for each row
  execute function public.fn_contacts_recusa_da_ia_alcanca_o_mesmo_numero();

-- ── 3b. Os números extras (`contact_phones`) ────────────────────────────────
-- A sessão não apaga nem muda o número, o `lid` ou a ficha de um extra de quem
-- recusou. Acrescentar um extra continua livre.
create or replace function public.fn_contact_phones_recusa_da_ia_presa_ao_titular()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') or tg_op = 'INSERT' then
    return coalesce(new, old);
  end if;
  if tg_op = 'UPDATE'
     and new.phone_number is not distinct from old.phone_number
     and new.wa_lid is not distinct from old.wa_lid
     and new.contact_id is not distinct from old.contact_id then
    return new;
  end if;
  if public.fn_contato_recusou_atendimento_automatizado(old.organization_id, old.contact_id) then
    raise exception 'recusa_da_ia_so_pelo_titular'
      using errcode = '42501', detail = 'Os telefones de quem recusou o atendimento por IA não mudam pela tela.';
  end if;
  return coalesce(new, old);
end $$;
revoke execute on function public.fn_contact_phones_recusa_da_ia_presa_ao_titular() from public, anon, authenticated, service_role;

drop trigger if exists trg_contact_phones_recusa_da_ia_presa_ao_titular on public.contact_phones;
create trigger trg_contact_phones_recusa_da_ia_presa_ao_titular
  before update or delete on public.contact_phones
  for each row
  execute function public.fn_contact_phones_recusa_da_ia_presa_ao_titular();

-- O extra que entra (ou muda) numa ficha: se a ficha já recusou, ele passa a
-- constar da recusa; se o número ou o `lid` dele é de uma recusa viva de outra
-- ficha, a ficha dele ganha a recusa.
create or replace function public.fn_contact_phones_recusa_da_ia_segue_o_numero()
returns trigger
language plpgsql
security definer
set search_path = ''
-- A busca abaixo roda uma vez por linha gravada: plano genérico (sem replanejar
-- a cada linha) e sempre pelos índices parciais, mesmo com a tabela vazia ou
-- a estatística velha, quando o planejador preferiria varrer e a importação
-- em lote ficaria quadrática.
set plan_cache_mode = force_generic_plan
set enable_seqscan = off
as $$
declare
  v_de uuid;
  v_recusa jsonb;
  v_lid text := nullif(new.wa_lid, '');
begin
  if tg_op = 'UPDATE'
     and new.phone_number is not distinct from old.phone_number
     and new.wa_lid is not distinct from old.wa_lid
     and new.contact_id is not distinct from old.contact_id then
    return null;
  end if;
  if new.phone_number is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'telefone:' || new.organization_id::text || ':' || new.phone_number, 0));
  end if;
  if v_lid is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'lid:' || new.organization_id::text || ':' || v_lid, 0));
  end if;

  if public.fn_contato_recusou_atendimento_automatizado(new.organization_id, new.contact_id) then
    -- A guarda de `contacts` acrescenta o extra à recusa.
    update public.contacts c set consent = c.consent
     where c.id = new.contact_id and c.organization_id = new.organization_id;
    return null;
  end if;

  -- Uma busca por índice parcial, como em fn_contacts_recusa_da_ia_segue_o_numero.
  select c.id, c.consent -> 'automated_service' into v_de, v_recusa
    from (select c1.* from public.contacts c1
           where c1.organization_id = new.organization_id
             and c1.consent #>> '{automated_service,declined_phone}' = new.phone_number
          union all
          -- `offset 0`: a organização fica fora deste ramo, senão o planejador a
          -- combina com o índice da organização e lê a organização inteira.
          (select c2.* from public.contacts c2
            where (c2.consent #> '{automated_service,declined_extra_phones}') ? new.phone_number offset 0)
          union all
          select c3.* from public.contacts c3
           where c3.organization_id = new.organization_id
             and c3.consent #>> '{automated_service,declined_wa_lid}' = v_lid
          union all
          (select c4.* from public.contacts c4
            where (c4.consent #> '{automated_service,declined_extra_lids}') ? v_lid offset 0)) c
   where c.organization_id = new.organization_id
     and c.id <> new.contact_id
     and not coalesce(c.is_anonymized, false)
     and public.fn_recusou_atendimento_automatizado(c.consent)
   order by c.created_at, c.id
   limit 1;
  if v_de is not null then
    update public.contacts c set
      consent = pg_catalog.jsonb_set(case when jsonb_typeof(c.consent) = 'object' then c.consent else '{}'::jsonb end,
                                     '{automated_service}', public.fn_fatos_da_recusa(v_recusa)),
      force_human = true,
      ai_authorized_at = null,
      ai_authorized_reason = null
     where c.id = new.contact_id and c.organization_id = new.organization_id
       and c.is_merged_into is null and not coalesce(c.is_anonymized, false);
  end if;
  return null;
end $$;
revoke execute on function public.fn_contact_phones_recusa_da_ia_segue_o_numero() from public, anon, authenticated, service_role;

drop trigger if exists trg_contact_phones_recusa_da_ia_segue_o_numero on public.contact_phones;
create trigger trg_contact_phones_recusa_da_ia_segue_o_numero
  after insert or update on public.contact_phones
  for each row
  execute function public.fn_contact_phones_recusa_da_ia_segue_o_numero();

-- ── 4. As recusas que já existem ganham o número ────────────────────────────
-- A guarda grava o número no primeiro toque da recusa antiga; este `update`
-- é esse toque, uma vez, para todas. `updated_at` fica como está (precedente da
-- 9043): o `do` é uma transação, e o gatilho não fica desligado se cair no meio.
-- Reaplicar não mexe em nada: só toca recusa sem a chave `declined_phone`.
do $recusas_antigas$
begin
  alter table public.contacts disable trigger trg_contacts_updated_at;
  update public.contacts c set consent = c.consent
   where public.fn_recusou_atendimento_automatizado(c.consent)
     and not coalesce(c.is_anonymized, false)
     and not (jsonb_typeof(c.consent -> 'automated_service') = 'object'
              and (c.consent -> 'automated_service') ? 'declined_phone');
  alter table public.contacts enable trigger trg_contacts_updated_at;
end $recusas_antigas$;

notify pgrst, 'reload schema';
