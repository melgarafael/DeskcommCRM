-- manifest: **A recusa do atendimento por IA fica presa ao cliente, e não só à ficha.** Com a recusa gravada em `contacts.consent.automated_service` (régua dura de `recusouAtendimentoAutomatizado`, agora também em SQL: `fn_recusou_atendimento_automatizado`), o gatilho `trg_contacts_recusa_da_ia_presa_ao_titular` (BEFORE INSERT/UPDATE/DELETE, para todo papel) recusa com 42501 `recusa_da_ia_so_pelo_titular` tirar a recusa, trocar o número gravado nela e soltar `force_human`; recusa a exclusão da ficha (a anonimização passa sempre, e a exclusão em cascata da organização também); e, para a sessão (`authenticated`/`anon`), congela o telefone e o `lid` do WhatsApp que a ficha já tinha. Só a futura confirmação do titular passa, pela chave `deskcomm.reconsentimento_do_titular` local à transação, e só fora da sessão. O número da recusa (`declined_phone`, E.164 plausível ou nulo, por `fn_telefone_da_recusa`) e o `lid` (`declined_wa_lid`) são gravados pelo gatilho no momento da recusa, com `declined_phone_origem`, e imutáveis no ciclo; o valor mandado pela sessão ou pela API é ignorado. `trg_contacts_recusa_da_ia_segue_o_numero` (definer) faz a ficha que nasce, ou que passa a ter, o número ou o `lid` de uma recusa viva da organização nascer com a recusa, a trava e sem autorização de IA. Preenchimento genérico das recusas antigas (`declined_phone_origem = 'backfill'`), sem mexer em `updated_at`. Funções com `revoke` de `public, anon`. Prova em `tests/invariants/recusa-da-ia-presa-ao-titular.test.ts`.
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

-- ── 2. A guarda ─────────────────────────────────────────────────────────────
-- Para TODO papel, `service_role` incluído: um escritor do servidor que esqueça
-- de preservar a recusa também é barrado. A chave da transação só vale fora da
-- sessão (a sessão não a liga, e mesmo ligada não passa). Quem a liga a
-- restaura antes de sair (molde da 0581).
create or replace function public.fn_contacts_recusa_da_ia_presa_ao_titular()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sessao boolean := current_user in ('authenticated', 'anon');
  v_liberado boolean := current_user not in ('authenticated', 'anon')
    and coalesce(current_setting('deskcomm.reconsentimento_do_titular', true), '') = 'on';
  v_antes jsonb;
  v_depois jsonb;
  v_chave text;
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
      or (nullif(pg_catalog.regexp_replace(coalesce(old.source_metadata ->> 'waha_lid', ''), '@.*$', ''), '') is not null
          and nullif(pg_catalog.regexp_replace(coalesce(new.source_metadata ->> 'waha_lid', ''), '@.*$', ''), '')
                is distinct from
              nullif(pg_catalog.regexp_replace(coalesce(old.source_metadata ->> 'waha_lid', ''), '@.*$', ''), ''))
    ) then
      raise exception 'recusa_da_ia_so_pelo_titular'
        using errcode = '42501', detail = 'O telefone e o WhatsApp de quem recusou o atendimento por IA não mudam pela tela.';
    end if;

    v_antes := old.consent -> 'automated_service';
    v_depois := new.consent -> 'automated_service';
    if jsonb_typeof(v_depois) <> 'object' then
      v_depois := jsonb_build_object('granted', false, 'valor_original', v_depois);
    end if;
    if jsonb_typeof(v_antes) = 'object' and v_antes ? 'declined_phone' then
      -- O número do ciclo não muda: mandado diferente é recusado, omitido é mantido.
      foreach v_chave in array array['declined_phone', 'declined_wa_lid', 'declined_phone_origem'] loop
        if v_depois ? v_chave and (v_depois -> v_chave) is distinct from (v_antes -> v_chave) then
          raise exception 'recusa_da_ia_so_pelo_titular'
            using errcode = '42501', detail = 'O número gravado na recusa do atendimento por IA não muda.';
        end if;
        if v_antes ? v_chave then
          v_depois := v_depois || jsonb_build_object(v_chave, v_antes -> v_chave);
        end if;
      end loop;
    else
      -- Recusa de antes desta migration: o número é o que a ficha tem agora.
      v_depois := v_depois || jsonb_build_object(
        'declined_phone', public.fn_telefone_da_recusa(old.phone_number),
        'declined_wa_lid', nullif(pg_catalog.regexp_replace(coalesce(old.source_metadata ->> 'waha_lid', ''), '@.*$', ''), ''),
        'declined_phone_origem', 'backfill');
    end if;
    new.consent := pg_catalog.jsonb_set(new.consent, '{automated_service}', v_depois);
    return new;
  end if;

  if public.fn_recusou_atendimento_automatizado(new.consent) then
    -- Recusa nova: o número é o da ficha neste momento. O que a sessão ou a API
    -- mandar no lugar é ignorado. Só um escritor de dentro do banco (a fusão,
    -- `security definer`) traz o número do ciclo que herdou.
    v_depois := new.consent -> 'automated_service';
    if not v_sessao and current_user <> 'service_role'
       and jsonb_typeof(v_depois) = 'object' and v_depois ? 'declined_phone'
       and (v_depois ->> 'declined_phone') is not distinct from public.fn_telefone_da_recusa(v_depois ->> 'declined_phone') then
      return new;
    end if;
    if jsonb_typeof(v_depois) <> 'object' then
      v_depois := jsonb_build_object('granted', false, 'valor_original', v_depois);
    end if;
    v_depois := v_depois || jsonb_build_object(
      'declined_phone', public.fn_telefone_da_recusa(new.phone_number),
      'declined_wa_lid', nullif(pg_catalog.regexp_replace(coalesce(new.source_metadata ->> 'waha_lid', ''), '@.*$', ''), ''),
      'declined_phone_origem', 'na_recusa');
    new.consent := pg_catalog.jsonb_set(new.consent, '{automated_service}', v_depois);
  end if;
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
-- número ou o `lid` gravado numa recusa viva da organização nasce recusada, com
-- a trava e sem autorização de IA. `security definer` para enxergar a
-- organização inteira, e não só o recorte de quem grava. Roda depois da guarda
-- (ordem alfabética dos gatilhos BEFORE).
create or replace function public.fn_contacts_recusa_da_ia_segue_o_numero()
returns trigger
language plpgsql
security definer
set search_path = ''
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

  select c.id, c.consent -> 'automated_service' into v_de, v_recusa
    from public.contacts c
   where c.organization_id = new.organization_id
     and c.id <> new.id
     and not coalesce(c.is_anonymized, false)
     and ((v_tel is not null and c.consent #>> '{automated_service,declined_phone}' = v_tel)
       or (v_lid is not null and c.consent #>> '{automated_service,declined_wa_lid}' = v_lid))
     and public.fn_recusou_atendimento_automatizado(c.consent)
   order by c.created_at, c.id
   limit 1;
  if v_de is null then
    return new;
  end if;

  new.consent := case when jsonb_typeof(new.consent) = 'object' then new.consent else '{}'::jsonb end
    || jsonb_build_object('automated_service', v_recusa || jsonb_build_object('herdada_de', v_de));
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

drop trigger if exists trg_contacts_recusa_da_ia_segue_o_numero on public.contacts;
create trigger trg_contacts_recusa_da_ia_segue_o_numero
  before insert or update of phone_number, source_metadata on public.contacts
  for each row
  execute function public.fn_contacts_recusa_da_ia_segue_o_numero();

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
