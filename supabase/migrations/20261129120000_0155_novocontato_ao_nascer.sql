-- 0155 — contato nasce com tag, não com conjunto vazio
--
-- ═══ O QUE FOI MEDIDO ═══
--
-- Produção, 2026-11-28: 651 de 2123 contatos vivos (`is_merged_into is null`)
-- com `tags = '{}'` — nenhum deles com `client_tag_by_system`,
-- `first_service_at` ou `client_recognized_at` preenchido, ou seja, nenhum é um
-- cliente/aluno mal-rotulado: é a coorte real de lead nunca triado. `tags`
-- (text[] not null default '{}') nasce vazio em TODA inserção de
-- `fn_upsert_wa_contact` (0027, reescrita pela 0122) — nenhum caminho vivo
-- atribui tag na criação, e é o único caminho de criação de contato no app
-- (nenhum `.from("contacts").insert` em app/lib; a API de criação manual em
-- `app/api/v1/contacts/_handler.ts` aceita `input.tags` explícito do operador,
-- cenário distinto — humano escolhendo tag de propósito, fora do escopo aqui).
--
-- `novocontato` (minúsculo, sem separador) já existe como tag em 644 contatos
-- — aplicada à mão pela operação, nunca por código (varrido: zero referências
-- em app/lib/migrations). É o vocabulário que a própria operação já usa para
-- "lead novo"; esta migration passa a aplicá-lo automaticamente em vez de
-- inventar um rótulo novo que fragmentaria a taxonomia.
--
-- ═══ POR QUE É SEGURO ═══
--
-- Nenhum pointer de follow-up ativo referencia `novocontato` em
-- `trigger_config.params.segments` hoje — o backfill abaixo é inerte no
-- primeiro tick do cron, não enfileira os 651 contatos em nenhuma automação
-- viva. `tags.length === 0` só é lido em UM lugar do app
-- (`app/app/contacts/[id]/_client.tsx`), e só para exibir "—" em vez da lista
-- de badges — puramente cosmético, nada quebra ao deixar de ser vazio.

-- ---- 1 · a RPC passa a nascer com a tag, não com conjunto vazio ----
-- Mesma assinatura de 6 parâmetros da 0122 (congelada pelos invariantes de
-- hardening que a citam) — só o literal de `tags` no INSERT muda.
create or replace function public.fn_upsert_wa_contact(
  p_org uuid, p_kind text, p_phone text, p_lid text, p_chat_id text, p_notify text
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_conflito text;
  v_lid text := nullif(regexp_replace(coalesce(p_lid, ''), '@.*$', ''), '');
  v_phone text := nullif(p_phone, '');
begin
  if v_lid is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and wa_lid = v_lid and is_merged_into is null
     limit 1;
  end if;

  if v_id is null and v_phone is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and phone_number = v_phone and is_merged_into is null
     limit 1;
  end if;

  if v_id is not null and v_phone is not null and exists (
    select 1 from public.contacts
     where organization_id = p_org and phone_number = v_phone
       and is_merged_into is null and id <> v_id
  ) then
    v_conflito := v_phone;
    v_phone := null;
  end if;

  if v_id is not null then
    update public.contacts set
      phone_number = coalesce(phone_number, v_phone),
      display_name = coalesce(display_name, nullif(p_notify, '')),
      source_metadata = source_metadata
        || case when v_lid is not null then jsonb_build_object('waha_lid', v_lid) else '{}'::jsonb end
        || case when p_chat_id is not null then jsonb_build_object('waha_chat_id', p_chat_id) else '{}'::jsonb end
        || case when nullif(p_notify, '') is not null then jsonb_build_object('notify_name', p_notify) else '{}'::jsonb end
        || case when v_conflito is not null then jsonb_build_object('telefone_em_conflito', v_conflito) else '{}'::jsonb end,
      updated_at = now()
    where id = v_id;
    return v_id;
  end if;

  -- ⚠️ Único literal que muda nesta migration, em relação ao corpo da 0122:
  -- `'{}'::text[]` -> `array['novocontato']::text[]`. Nada mais no INSERT é
  -- tocado.
  insert into public.contacts (organization_id, phone_number, source, consent, tags, source_metadata, display_name)
  values (p_org, v_phone, 'whatsapp', '{}'::jsonb, array['novocontato']::text[],
    case when v_lid is not null
      then jsonb_build_object('waha_lid', v_lid, 'waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, ''))
      else jsonb_build_object('waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, '')) end,
    nullif(p_notify, ''))
  returning id into v_id;
  return v_id;
end; $$;

-- Mesma assinatura da 0027/0122: os grants já existentes continuam valendo,
-- nenhum invariante de hardening precisa ser tocado.

-- ---- 2 · backfill dos contatos que já nasceram sem tag ----
-- `and is_anonymized = false` pela mesma razão da 0122 (L-04, sem exceção):
-- um contato anonimizado não ganha tag nova — ganhar `novocontato` o tornaria
-- elegível a um gatilho de silêncio segmentado por essa tag no futuro, que é
-- justamente o oposto do que a anonimização pediu.
update public.contacts
   set tags = array['novocontato']::text[], updated_at = now()
 where tags = '{}'::text[]
   and is_merged_into is null
   and is_anonymized = false;
