-- 9720 — a atribuição do anúncio da Meta vira linha: `meta_ad_attributions`
--
-- manifest: cria `public.meta_ad_attributions` — a prova causal de que o negócio
--   NASCEU de um clique do anúncio CTWA (`ctwa_clid`) passa a morar em tabela
--   primeira, e não só no jsonb `crm_leads.source_metadata.meta_capi_lead_birth_v1`.
--   A escrita segue dual (o jsonb continua gravado pela RPC de nascimento, por
--   compatibilidade); a leitura do despacho de LeadSubmitted vira tabela-primeira
--   com fallback no jsonb.

-- Por que existe: a atribuição do anúncio da Meta vivia partida em dois
-- lugares — o livro por clique (`meta_ctwa_click_dispatches`, já tabela
-- primeira, migration 0805) e a prova de nascimento (jsonb `source_metadata`
-- escrito atomicamente dentro da RPC `fn_nascer_lead_da_mensagem`). O jsonb é
-- a forma errada para um dado que se consulta por chave: quem responde
-- "este lead veio de qual clique?" paga uma leitura de jsonb inteiro e um
-- guard de gatilho só para proteger um campo. A linha o expõe com a mesma
-- forma das duas irmãs do eixo de anúncios: RLS ligada, zero policies,
-- privilégio nulo para anon e authenticated, quatro operações para
-- service_role.
--
-- A linha espelha o payload do jsonb (o `meta_capi_lead_birth_v1` que a RPC
-- grava): clique, mensagem, conversa, instante e o par lead+contato a quem o
-- clique provou a causa. `message_id` e `conversation_id` são sem FK de
-- propósito — o precedente é `meta_ctwa_click_dispatches.first_message_id`
-- ("preserva a prova até a exclusão LGPD do contato"): a prova de origem
-- sobrevive à remoção da conversa, e só some com o lead/contato dono.
--
-- Idempotente: `create table if not exists` + índice único. O mesmo clique
-- não atribui dois leads (o livro por clique já impõe isso); uma reexecução
-- do nascimento atualiza em vez de duplicar (`on conflict do nothing` na
-- escrita dual da RPC).

create table if not exists public.meta_ad_attributions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lead_id uuid not null references public.crm_leads(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  message_id uuid,
  conversation_id uuid,
  ctwa_clid text not null check (length(ctwa_clid) between 1 and 512),
  platform text not null default 'meta_ads' check (platform = 'meta_ads'),
  source_type text not null default 'ad' check (source_type in ('ad','site')),
  captured_at timestamptz,
  created_at timestamptz not null default now()
);

comment on table public.meta_ad_attributions is
  'Prova causal de que um negócio nasceu de um clique do anúncio da Meta (CTWA): o clique (ctwa_clid) ligado ao lead, ao contato, à mensagem e à conversa que o causaram. Tabela primeira da leitura do despacho de LeadSubmitted; o jsonb `source_metadata.meta_capi_lead_birth_v1` continua gravado em dupla por compatibilidade (migration 9720). Livro exclusivo do servidor: RLS ligada, zero policies, privilégio nulo para anon/authenticated.';
comment on column public.meta_ad_attributions.message_id is
  'Mensagem inbound que carrega o clique (o mesmo id do jsonb). Sem FK de propósito — a prova sobrevive à exclusão da conversa (LGPD), igual a `meta_ctwa_click_dispatches.first_message_id`.';
comment on column public.meta_ad_attributions.conversation_id is
  'Conversa da mensagem do clique. Sem FK, pelo mesmo motivo do message_id.';
comment on column public.meta_ad_attributions.captured_at is
  'Quando o clique foi capturado na mensagem (`messages.created_at` do inbound). `null` em linha reconstruída do jsonb legado que não tenha o instante.';

create unique index if not exists meta_ad_attributions_org_clique_uk
  on public.meta_ad_attributions (organization_id, ctwa_clid);
create index if not exists meta_ad_attributions_org_lead_idx
  on public.meta_ad_attributions (organization_id, lead_id);
create index if not exists meta_ad_attributions_org_contact_idx
  on public.meta_ad_attributions (organization_id, contact_id);

alter table public.meta_ad_attributions enable row level security;
revoke all on public.meta_ad_attributions from anon, authenticated;
grant select, insert, update, delete on public.meta_ad_attributions to service_role;

-- ── A escrita dual: a RPC de nascimento grava a linha junto com o jsonb ─────
--
-- A prova causal nasce num único lugar — `fn_nascer_lead_da_mensagem` — que
-- já grava o jsonb `meta_capi_lead_birth_v1` atomicamente. A tabela primeira
-- nasce no MESMO bloco `if`, com `on conflict do nothing` (o clique que já
-- atribuiu um lead anterior não duplica a linha — o livro por clique impõe a
-- mesma regra). O jsonb continua gravado por compatibilidade (o guard de
-- gatilho e a leitura legada dependem dele); a leitura do despacho vira
-- tabela-primeira em `lib/conversoes`. Idempotente: `create or replace`.
create or replace function public.fn_nascer_lead_da_mensagem(
  p_org uuid, p_contact uuid, p_pipeline uuid, p_stage uuid, p_title text,
  p_source text, p_source_metadata jsonb, p_tags text[],
  p_message uuid, p_conversation uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.messages%rowtype;
  v_lead uuid;
  v_click text;
  v_channel text;
begin
  select * into v_msg from public.messages
    where id = p_message and organization_id = p_org
      and contact_id = p_contact and conversation_id = p_conversation
      and direction = 'inbound';
  if not found then
    raise exception 'causal_message_mismatch';
  end if;
  select c.channel into v_channel from public.conversations c
    where c.id = p_conversation and c.organization_id = p_org
      and c.contact_id = p_contact;
  if not found then raise exception 'causal_conversation_mismatch'; end if;
  if not exists (
    select 1 from public.crm_stages s
    where s.id=p_stage and s.organization_id=p_org and s.pipeline_id=p_pipeline
  ) then raise exception 'causal_stage_mismatch'; end if;

  v_lead := public.fn_nascer_lead_da_conversa(
    p_org, p_contact, p_pipeline, p_stage, p_title, p_source,
    coalesce(p_source_metadata, '{}'::jsonb) - 'meta_capi_lead_birth_v1', p_tags);
  if v_lead is null then return null; end if;

  v_click := v_msg.metadata->'meta_ctwa_message_v1'->>'ctwa_clid';
  if v_channel = 'whatsapp'
     and v_msg.metadata->'meta_ctwa_message_v1'->>'platform' = 'meta_ads'
     and v_msg.metadata->'meta_ctwa_message_v1'->>'source_type' = 'ad'
     and nullif(btrim(v_click), '') is not null
     and length(v_click) <= 512
     and p_source is distinct from 'campanha'
     and not exists (
       select 1 from public.campaign_recipients cr
       where cr.organization_id = p_org and cr.conversation_id = p_conversation
     ) then
    -- A prova vira linha PRIMEIRA (9720): o clique é imputado a UM lead
    -- (o livro por clique já impõe o único), `on conflict` preserva o
    -- primeiro. A escrita roda como o dono da função, fora de RLS.
    insert into public.meta_ad_attributions
      (organization_id, lead_id, contact_id, message_id, conversation_id,
       ctwa_clid, platform, source_type, captured_at)
    values
      (p_org, v_lead, p_contact, p_message, p_conversation,
       v_click, 'meta_ads', 'ad', v_msg.created_at)
    on conflict (organization_id, ctwa_clid) do nothing;
    -- O gatilho exige simultaneamente o owner da RPC e este ID temporário.
    -- Mesmo service_role/postgres fora deste nascimento não pode forjar a prova.
    perform set_config('deskcomm.meta_capi_birth_lead_id', v_lead::text, true);
    update public.crm_leads set source_metadata =
      coalesce(source_metadata, '{}'::jsonb) ||
      jsonb_build_object('meta_capi_lead_birth_v1',
        jsonb_build_object('platform','meta_ads','source_type','ad',
          'ctwa_clid',v_click,'message_id',p_message,
          'conversation_id',p_conversation,'captured_at',v_msg.created_at))
      where organization_id = p_org and id = v_lead;
    perform set_config('deskcomm.meta_capi_birth_lead_id', '', true);
  end if;

  perform public.emit_event('lead.created','crm_lead',v_lead,
    jsonb_build_object('pipeline_id',p_pipeline,'stage_id',p_stage,
      'conversation_id',p_conversation),
    jsonb_build_object('source','nascimento-da-conversa'),p_org);
  return v_lead;
end;
$$;
revoke execute on function public.fn_nascer_lead_da_mensagem(uuid,uuid,uuid,uuid,text,text,jsonb,text[],uuid,uuid) from public, anon, authenticated;
grant execute on function public.fn_nascer_lead_da_mensagem(uuid,uuid,uuid,uuid,text,text,jsonb,text[],uuid,uuid) to service_role;

-- ── LGPD: a tabela tem FK para contacts ─────────────────────────────────────
--
-- A prova de atribuição guarda o `ctwa_clid` que liga a PESSOA ao anúncio em
-- que clicou — dado pessoal, no mesmo sentido do livro por clique (0805). A
-- anonimização não exclui o contato, então o `on delete cascade` do `contact_id`
-- nunca dispara num pedido do titular (idêntico ao registro de clique, doc 199
-- pergunta 2 = A). Estende-se a MESMA porta (o gatilho `trg_contacts_anonimizado_apaga_cliques_ctwa`,
-- migration 0806) para apagar também a linha de atribuição na virada de
-- `is_anonymized`. `create or replace` com a mesma assinatura (trigger fun sem
-- parâmetro): o gatilho já criado em 0806 continua válido, e a redefinição
-- mais nova no baseline é a que vale.
create or replace function public.fn_apaga_cliques_ctwa_de_contato_anonimizado()
  returns trigger
  language plpgsql
  security definer
  set search_path to ''
as $$
begin
  delete from public.meta_ctwa_click_dispatches
   where organization_id = new.organization_id and contact_id = new.id;
  delete from public.meta_ad_attributions
   where organization_id = new.organization_id and contact_id = new.id;
  return new;
end$$;
revoke execute on function public.fn_apaga_cliques_ctwa_de_contato_anonimizado() from public, anon, authenticated;

-- ── LGPD: a redact do titular completa em lead nascido do clique ───────────
--
-- A redact LGPD (`fn_lgpd_cascade_redact_contact`, security definer) limpa
-- `crm_leads.source_metadata` para `{}` — mas o guard `trg_guard_meta_capi_lead_birth_v1`
-- (migration 0803) reserva a chave `meta_capi_lead_birth_v1` à RPC de
-- nascimento, então apagar a prova num lead nascido do anúncio erguia
-- `meta_capi_lead_birth_v1_reserved` e ABORTAVA a anonimização: um pedido do
-- titular não completava num lead de anúncio. A obrigação legal não pode
-- perder para o guard de marketing.
--
-- A emenda preserva a intenção anti-forja: ESCRER a prova continua reservado
-- ao dono da RPC de nascimento (com o ID do lead em curso, via GUC). A
-- remoção apenas DESTRÓI a prova, não forja — então o dono do sistema (o papel
-- em que roda a redact, security definer do mesmo dono da RPC) pode limpá-la;
-- todo papel de tenant segue bloqueado dos dois lados. `create or replace`: a
-- definição mais nova no baseline é a que vale.
create or replace function public.fn_guard_meta_capi_lead_birth_v1()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_owner text := pg_get_userbyid((select proowner from pg_catalog.pg_proc
    where oid = 'public.fn_nascer_lead_da_mensagem(uuid,uuid,uuid,uuid,text,text,jsonb,text[],uuid,uuid)'::regprocedure));
begin
  if (case when tg_op = 'INSERT' then new.source_metadata ? 'meta_capi_lead_birth_v1'
           else (new.source_metadata->'meta_capi_lead_birth_v1') is distinct from
                (old.source_metadata->'meta_capi_lead_birth_v1')
                or ((new.source_metadata ? 'meta_capi_lead_birth_v1' or old.source_metadata ? 'meta_capi_lead_birth_v1')
                    and (new.organization_id,new.contact_id,new.created_at) is distinct from
                        (old.organization_id,old.contact_id,old.created_at)) end) then
    if new.source_metadata ? 'meta_capi_lead_birth_v1' then
      if current_user <> v_owner
         or current_setting('deskcomm.meta_capi_birth_lead_id', true) is distinct from new.id::text then
        raise exception 'meta_capi_lead_birth_v1_reserved';
      end if;
    elsif current_user <> v_owner then
      raise exception 'meta_capi_lead_birth_v1_reserved';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_guard_meta_capi_lead_birth_v1() from public, anon, authenticated;
grant execute on function public.fn_guard_meta_capi_lead_birth_v1() to service_role;

notify pgrst, 'reload schema';
