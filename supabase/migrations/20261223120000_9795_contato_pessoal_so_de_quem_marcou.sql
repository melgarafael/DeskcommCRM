-- manifest: **Conversa e ficha pessoais são lidas só por quem as marcou.** `fn_contatos_pessoais_de_outras_pessoas()` leva a régua de `podeVerPessoal` (lib/inbox/pessoal.ts) ao banco: papel não é exceção, plataforma inclusive, e a marca sem dono não casa ninguém. Policies restritivas em `conversations`, `contacts`, `contact_phones`, `contact_identities`, `contact_field_proposals`, `crm_proposals` e `event_log`; mensagens, notas, rascunhos, casos e histórico de atribuição herdam pela conversa, e os avisos da Central pela ficha apontada. A ficha pessoal sem dono é lida por manager ou acima, que a adota ou desmarca. Quem sai da equipe deixa sem dono os contatos pessoais que marcou naquela organização. A mesma régua vale nas funções que leem fora da RLS (buscas do Inbox, CPF, prévia da transferência) e na junção de fichas. A marca e o dono (`is_personal`, `personal_owner_user_id`) são gravados só pelo servidor.
--
-- As funções existentes vão inteiras: são `create or replace` com a mesma assinatura.

-- Os contatos pessoais que NÃO são de quem está na sessão: a régua de `podeVerPessoal`
-- (lib/inbox/pessoal.ts) no banco. Só quem marcou alcança; papel não é exceção, plataforma
-- inclusive, e a marca sem dono não casa ninguém. Devolve o conjunto, e não uma resposta por
-- linha, porque as policies o avaliam uma vez por consulta. `conversation_participants` entra
-- para a régua valer também para o convidado. Sem pessoa na sessão (service role) é vazio.
create or replace function public.fn_contatos_pessoais_de_outras_pessoas()
returns setof uuid
language sql
stable
security definer
rows 50
set search_path = public
as $$
  select k.id
    from public.contacts k
   where k.is_personal
     and auth.uid() is not null
     and k.personal_owner_user_id is distinct from auth.uid()
     and ((select public.fn_is_platform_admin())
          or k.organization_id in (select public.fn_user_org_ids())
          or k.organization_id in (
            select cp.organization_id from public.conversation_participants cp
             where cp.user_id = auth.uid()))
$$;
revoke execute on function public.fn_contatos_pessoais_de_outras_pessoas() from public, anon;
grant  execute on function public.fn_contatos_pessoais_de_outras_pessoas() to authenticated, service_role;

-- As conversas desses contatos, para o que aponta só para a conversa (`event_log`).
create or replace function public.fn_conversas_pessoais_de_outras_pessoas()
returns setof uuid
language sql
stable
security definer
rows 50
set search_path = public
as $$
  select c.id
    from public.conversations c
   where c.contact_id in (select public.fn_contatos_pessoais_de_outras_pessoas())
$$;
revoke execute on function public.fn_conversas_pessoais_de_outras_pessoas() from public, anon;
grant  execute on function public.fn_conversas_pessoais_de_outras_pessoas() to authenticated, service_role;

-- O aviso da Central aponta para contato pessoal de outra pessoa? Conversa, caso e proposta
-- não passam por aqui: a RLS da ficha apontada já responde.
create or replace function public.fn_aviso_de_contato_pessoal(
  p_org uuid,
  p_ref_kind text,
  p_ref_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_contato uuid;
begin
  if p_ref_kind = 'lead' then
    select l.contact_id into v_contato
      from public.crm_leads l where l.id = p_ref_id and l.organization_id = p_org;
  elsif p_ref_kind = 'appointment' then
    select a.contact_id into v_contato
      from public.calendar_appointments a where a.id = p_ref_id and a.organization_id = p_org;
  elsif p_ref_kind = 'task' then
    select coalesce(t.contact_id, l.contact_id) into v_contato
      from public.crm_tasks t
      left join public.crm_leads l on l.id = t.lead_id and l.organization_id = t.organization_id
     where t.id = p_ref_id and t.organization_id = p_org;
  elsif p_ref_kind = 'followup_enrollment' then
    select e.contact_id into v_contato
      from public.followup_enrollments e where e.id = p_ref_id and e.organization_id = p_org;
  elsif p_ref_kind in ('contact', 'jailbreak_escalation', 'lgpd_escalation') then
    v_contato := p_ref_id;
  end if;
  if v_contato is null then
    return false;
  end if;
  return exists (
    select 1 from public.contacts k
     where k.id = v_contato
       and k.is_personal
       and k.id in (select public.fn_contatos_pessoais_de_outras_pessoas()));
end
$$;
revoke execute on function public.fn_aviso_de_contato_pessoal(uuid, text, uuid) from public, anon;
grant  execute on function public.fn_aviso_de_contato_pessoal(uuid, text, uuid) to authenticated, service_role;

-- A ficha pessoal só entra numa junção por quem a marcou, seja a que fica, seja a absorvida.
-- As mensagens são as de `fn_mesclar_contatos` para ficha indisponível.
create or replace function public.fn_ficha_pessoal_so_o_dono_junta()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if exists (
    select 1 from public.contacts k
     where k.id = new.is_merged_into
       and k.is_personal
       and k.personal_owner_user_id is distinct from auth.uid()) then
    raise exception using errcode = 'P0002', message = 'contato_principal_indisponivel';
  end if;
  if old.is_personal and old.personal_owner_user_id is distinct from auth.uid() then
    raise exception using errcode = 'P0002', message = 'contato_secundario_indisponivel';
  end if;
  return new;
end
$$;
revoke execute on function public.fn_ficha_pessoal_so_o_dono_junta() from public, anon, authenticated;
drop trigger if exists trg_ficha_pessoal_so_o_dono_junta on public.contacts;
create trigger trg_ficha_pessoal_so_o_dono_junta
  before update of is_merged_into on public.contacts
  for each row
  when (old.is_merged_into is null and new.is_merged_into is not null)
  execute function public.fn_ficha_pessoal_so_o_dono_junta();

-- A marca de pessoal e o dono dela são gravados pelo servidor (a rota `contacts/[id]/personal`,
-- que confere papel e posse). Como em `fn_contacts_carteira_so_pelo_servidor`: o alvo é o papel
-- da sessão.
create or replace function public.fn_contacts_pessoal_so_pelo_servidor()
returns trigger language plpgsql
set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    raise exception 'contacts_pessoal_so_pelo_servidor'
      using errcode = '42501',
            detail = 'A marca de contato pessoal é gravada pela rota do contato, nunca pela sessão.';
  end if;
  return new;
end $$;
revoke execute on function public.fn_contacts_pessoal_so_pelo_servidor() from public, anon, authenticated, service_role;

drop trigger if exists trg_contacts_pessoal_so_pelo_servidor on public.contacts;
create trigger trg_contacts_pessoal_so_pelo_servidor
  before update on public.contacts
  for each row
  when (old.is_personal is distinct from new.is_personal
     or old.personal_owner_user_id is distinct from new.personal_owner_user_id)
  execute function public.fn_contacts_pessoal_so_pelo_servidor();

drop trigger if exists trg_contacts_pessoal_so_pelo_servidor_ao_criar on public.contacts;
create trigger trg_contacts_pessoal_so_pelo_servidor_ao_criar
  before insert on public.contacts
  for each row
  when (new.is_personal or new.personal_owner_user_id is not null)
  execute function public.fn_contacts_pessoal_so_pelo_servidor();

-- A conversa decide também para a plataforma: `conversations_select` já lhe dá as demais.
do $$
begin
  drop policy if exists "messages_select" on public.messages;
  create policy "messages_select" on public.messages
    for select using (
      exists (
        select 1 from public.conversations c
        where c.id = messages.conversation_id
      )
    );

  drop policy if exists cae_select on public.conversation_assignment_events;
  create policy cae_select on public.conversation_assignment_events
    for select using (
      -- Duas perguntas: a linha é da sua organização, e a conversa apontada está ao seu
      -- alcance (o `exists` herda a RLS de `conversations`).
      (public.fn_is_platform_admin() or organization_id in (select public.fn_user_org_ids()))
      and exists (
        select 1
          from public.conversations c
         where c.id = conversation_assignment_events.conversation_id
      )
    );

  drop policy if exists "conversation_notes_select_platform_admin" on public.conversation_notes;
  create policy "conversation_notes_select_platform_admin" on public.conversation_notes
    for select using (
      public.fn_is_platform_admin()
      and exists (select 1 from public.conversations c where c.id = conversation_notes.conversation_id)
    );
end
$$;

-- Policies RESTRITIVAS: somam às de organização, papel e visibilidade que cada tabela já tem.
-- Mensagens, notas, rascunhos, casos e histórico de atribuição herdam pelo `exists` na conversa.
do $$
begin
  drop policy if exists conversations_pessoal_so_de_quem_marcou on public.conversations;
  create policy conversations_pessoal_so_de_quem_marcou on public.conversations
    as restrictive for all to authenticated
    using (contact_id is null
           or contact_id not in (select public.fn_contatos_pessoais_de_outras_pessoas()));

  -- A ficha decide pelas próprias colunas. A pessoal sem dono é lida por manager ou acima,
  -- que é quem a adota ou desmarca na rota `contacts/[id]/personal`.
  -- Uma policy por comando, e não `for all`: a leitura não paga regra de escrita (9614).
  drop policy if exists contacts_pessoal_so_de_quem_marcou_select on public.contacts;
  create policy contacts_pessoal_so_de_quem_marcou_select on public.contacts
    as restrictive for select to authenticated
    using (not is_personal
           or personal_owner_user_id = (select auth.uid())
           or (personal_owner_user_id is null and organization_id in (
                 select o from public.fn_user_org_ids() o
                  where public.fn_user_role_in_org(o) in ('manager', 'admin'))));
  drop policy if exists contacts_pessoal_so_de_quem_marcou_update on public.contacts;
  create policy contacts_pessoal_so_de_quem_marcou_update on public.contacts
    as restrictive for update to authenticated
    using (not is_personal
           or personal_owner_user_id = (select auth.uid())
           or (personal_owner_user_id is null and organization_id in (
                 select o from public.fn_user_org_ids() o
                  where public.fn_user_role_in_org(o) in ('manager', 'admin'))));
  drop policy if exists contacts_pessoal_so_de_quem_marcou_delete on public.contacts;
  create policy contacts_pessoal_so_de_quem_marcou_delete on public.contacts
    as restrictive for delete to authenticated
    using (not is_personal
           or personal_owner_user_id = (select auth.uid())
           or (personal_owner_user_id is null and organization_id in (
                 select o from public.fn_user_org_ids() o
                  where public.fn_user_role_in_org(o) in ('manager', 'admin'))));

  drop policy if exists contact_phones_pessoal_so_de_quem_marcou on public.contact_phones;
  create policy contact_phones_pessoal_so_de_quem_marcou on public.contact_phones
    as restrictive for all to authenticated
    using (contact_id not in (select public.fn_contatos_pessoais_de_outras_pessoas()));

  drop policy if exists contact_identities_pessoal_so_de_quem_marcou on public.contact_identities;
  create policy contact_identities_pessoal_so_de_quem_marcou on public.contact_identities
    as restrictive for all to authenticated
    using (contact_id not in (select public.fn_contatos_pessoais_de_outras_pessoas()));

  drop policy if exists contact_field_proposals_pessoal_so_de_quem_marcou on public.contact_field_proposals;
  create policy contact_field_proposals_pessoal_so_de_quem_marcou on public.contact_field_proposals
    as restrictive for all to authenticated
    using (contact_id not in (select public.fn_contatos_pessoais_de_outras_pessoas()));

  drop policy if exists crm_proposals_pessoal_so_de_quem_marcou on public.crm_proposals;
  create policy crm_proposals_pessoal_so_de_quem_marcou on public.crm_proposals
    as restrictive for all to authenticated
    using (contact_id is null
           or contact_id not in (select public.fn_contatos_pessoais_de_outras_pessoas()));

  -- O evento cita o contato ou a conversa no payload ou como entidade; o da mensagem leva o
  -- começo do texto. A comparação é em texto: payload fora do formato não derruba a leitura.
  drop policy if exists event_log_pessoal_so_de_quem_marcou on public.event_log;
  create policy event_log_pessoal_so_de_quem_marcou on public.event_log
    as restrictive for select to authenticated
    using (
      coalesce(payload ->> 'contact_id', '') not in (
        select x::text from public.fn_contatos_pessoais_de_outras_pessoas() x)
      and coalesce(payload ->> 'conversation_id', '') not in (
        select x::text from public.fn_conversas_pessoais_de_outras_pessoas() x)
      and coalesce(entity_id::text, '') not in (
        select x::text from public.fn_contatos_pessoais_de_outras_pessoas() x
        union all
        select x::text from public.fn_conversas_pessoais_de_outras_pessoas() x));
end
$$;

-- Quem sai da equipe deixa sem dono os contatos pessoais que marcou naquela organização: a marca
-- continua, e gerente e administrador leem a ficha e podem desmarcá-la. Vale para o acesso
-- retirado e para o vínculo apagado. `security definer` porque a retirada vem da sessão do
-- administrador, e a posse é gravada só pelo servidor. Devolver o acesso não devolve a posse.
create or replace function public.fn_contato_pessoal_de_quem_sai_fica_sem_dono()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and (old.revoked_at is not null or new.revoked_at is null) then
    return null;
  end if;
  update public.contacts
     set personal_owner_user_id = null
   where organization_id = old.organization_id
     and personal_owner_user_id = old.user_id
     and is_personal;
  return null;
end
$$;
revoke execute on function public.fn_contato_pessoal_de_quem_sai_fica_sem_dono() from public, anon, authenticated;
drop trigger if exists trg_contato_pessoal_de_quem_sai_fica_sem_dono on public.user_organizations;
create trigger trg_contato_pessoal_de_quem_sai_fica_sem_dono
  after update of revoked_at or delete on public.user_organizations
  for each row execute function public.fn_contato_pessoal_de_quem_sai_fica_sem_dono();

-- A mesma regra para quem está com o acesso retirado. Dono sem vínculo na organização fica como
-- está: pode ser administrador da plataforma.
update public.contacts c
   set personal_owner_user_id = null
  from public.user_organizations uo
 where c.is_personal
   and uo.organization_id = c.organization_id
   and uo.user_id = c.personal_owner_user_id
   and uo.revoked_at is not null;

comment on column public.contacts.personal_owner_user_id is
  'Dono da marca pessoal: quem marcou o contato, e só essa pessoa lê e responde a conversa; papel não é exceção. Nulo = sem dono (marcado sem uma pessoa, usuário removido ou dono que saiu da equipe): a conversa não é de ninguém, e gerente e administrador leem a ficha, que podem adotar ou desmarcar. Zera ao desmarcar e quando o dono sai da equipe; quem e quando ficam em auditoria e linha do tempo.';

create or replace function public.fn_aviso_ao_alcance(
  p_org uuid,
  p_ref_kind text,
  p_ref_id uuid,
  p_para uuid
)
returns boolean
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_contato uuid;
begin
  if p_ref_kind is null or p_ref_kind in (
    'organization', 'plano', 'ai_budget', 'ai_agent', 'ai_provider_credential',
    'ai_knowledge_source', 'cache_hit_ratio', 'followup_flow', 'automation_rule_run',
    'job_queue', 'cron_jobs', 'channel_session', 'number_health', 'numero_mudo',
    'janela_de_envio_fechada', 'agenda_reminder_sender', 'catalog_feed_source',
    'hotelaria_propriedade') then
    return true;
  end if;
  if public.fn_aviso_de_contato_pessoal(p_org, p_ref_kind, p_ref_id) then
    return false;
  end if;
  if p_para = auth.uid() and p_ref_kind not in ('conversation', 'agent_case', 'proposal') then
    return true;
  end if;

  if p_ref_kind = 'conversation' then
    if exists (select 1 from public.conversations c where c.id = p_ref_id and c.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'agent_case' then
    if exists (select 1 from public.agent_cases k where k.id = p_ref_id and k.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'proposal' then
    if exists (select 1 from public.crm_proposals p where p.id = p_ref_id and p.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'lead' then
    if exists (select 1 from public.crm_leads l where l.id = p_ref_id and l.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'appointment' then
    if exists (select 1 from public.calendar_appointments a where a.id = p_ref_id and a.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'task' then
    if exists (select 1 from public.crm_tasks t where t.id = p_ref_id and t.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind in ('contact', 'jailbreak_escalation', 'lgpd_escalation', 'followup_enrollment') then
    if p_ref_kind = 'followup_enrollment' then
      select e.contact_id into v_contato
        from public.followup_enrollments e where e.id = p_ref_id and e.organization_id = p_org;
    else
      select k.id into v_contato
        from public.contacts k where k.id = p_ref_id and k.organization_id = p_org;
    end if;
    if v_contato is not null then
      if exists (select 1 from public.crm_leads l where l.contact_id = v_contato and l.organization_id = p_org) then
        return true;
      end if;
      if exists (select 1 from public.conversations c where c.contact_id = v_contato and c.organization_id = p_org) then
        return true;
      end if;
      return not public.fn_aviso_aponta_para_algo_que_existe(p_org, 'ficha_do_contato', v_contato);
    end if;
  else
    -- `hotelaria_reserva` (o texto leva o nome do hóspede) e tipo ainda não classificado.
    return public.fn_is_platform_admin() or public.fn_role_at_least(p_org, 'manager');
  end if;

  return not public.fn_aviso_aponta_para_algo_que_existe(p_org, p_ref_kind, p_ref_id);
end
$$;
revoke execute on function public.fn_aviso_ao_alcance(uuid, text, uuid, uuid) from public, anon;
grant  execute on function public.fn_aviso_ao_alcance(uuid, text, uuid, uuid) to authenticated, service_role;

create or replace function public.fn_previa_do_negocio_na_transferencia(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_to_user_id uuid
)
returns table (tem_negocio boolean, leva boolean, dono_user_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_dono_da_conversa uuid;
  v_negocios integer;
  v_negocio public.crm_leads%rowtype;
begin
  if p_to_user_id is null then
    return;
  end if;

  -- A conversa tem de existir e estar na visibilidade de quem pergunta: a
  -- mesma conta da leitura da `fn_conversation_assign`. Sem isto, a prévia
  -- responderia sobre conversa de colega a quem não a enxerga.
  select c.assigned_to_user_id into v_dono_da_conversa
    from public.conversations c
   where c.id = p_conversation_id
     and c.organization_id = p_organization_id
     and (c.contact_id is null
          or c.contact_id not in (select public.fn_contatos_pessoais_de_outras_pessoas()));
  if not found then
    return;
  end if;
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'caller must be an active agent+ member of the organization';
  end if;
  if auth.uid() is not null
     and not public.fn_can_view_conversation(p_organization_id, v_dono_da_conversa) then
    return;
  end if;

  select count(*) into v_negocios
    from public.crm_leads l
    join public.conversations c
      on c.organization_id = l.organization_id and c.contact_id = l.contact_id
   where c.id = p_conversation_id
     and c.organization_id = p_organization_id
     and l.status = 'open';

  tem_negocio := v_negocios = 1;
  if not tem_negocio then
    leva := false;
    dono_user_id := null;
    return next;
    return;
  end if;

  select l.* into v_negocio
    from public.crm_leads l
    join public.conversations c
      on c.organization_id = l.organization_id and c.contact_id = l.contact_id
   where c.id = p_conversation_id
     and c.organization_id = p_organization_id
     and l.status = 'open';

  dono_user_id := v_negocio.owner_user_id;
  -- A conta do portão da escrita da `fn_conversation_assign` com p_reason =
  -- 'transfer', termo por termo: já é o dono novo (nada a escrever); servidor
  -- (sem sessão); o DONO ATUAL do card entregando o que é dele (#4312); ou a
  -- permissão de quem clicou sobre o responsável atual E o novo.
  --
  -- Card SEM responsável não é termo à parte: na escrita, essa condição só
  -- afrouxa o `v_so_sem_dono` (claim/routing/handoff), que a transferência não
  -- usa. Tratá-lo aqui como "a transferência preenche" fazia o diálogo avisar
  -- "vai junto" para o agente em `own` cujo card sem dono a escrita pula (prova
  -- de tela do #4530, item 2c): o aviso e o efeito divergiam.
  -- `coalesce(..., false)`: com o card sem dono, `owner_user_id = auth.uid()`
  -- é NULL, e `false or NULL` também é NULL. A prévia responderia "não sei"
  -- onde a escrita responde "não".
  leva := coalesce(
            v_negocio.owner_user_id is distinct from p_to_user_id
            and (
              auth.uid() is null
              or v_negocio.owner_user_id = auth.uid()
              or (public.fn_can_view_lead(p_organization_id, v_negocio.owner_user_id)
                  and public.fn_can_view_lead(p_organization_id, p_to_user_id))
            ),
            false
          );
  return next;
end;
$$;
revoke execute on function public.fn_previa_do_negocio_na_transferencia(uuid, uuid, uuid) from public, anon;
grant  execute on function public.fn_previa_do_negocio_na_transferencia(uuid, uuid, uuid) to authenticated, service_role;

create or replace function public.fn_contatos_da_busca(
  p_org uuid,
  p_termo text default null,
  p_digitos text[] default null,
  p_limite integer default 120,
  -- #4434: pessoal não é achado FORA da aba dele, e DENTRO da aba o sinal
  -- inverte pelo MESMO booleano da lista. `p_dono` acompanha para o pessoal do
  -- colega não entrar — sem ele, `p_pessoal = true` abriria a ficha de todo
  -- mundo. Os dois ficam como PARÂMETRO, e não como constante: era o
  -- `.eq("is_personal", querPessoal)` + o filtro de dono que a consulta do
  -- PostgREST fazia antes desta fatia, e a regra não pode morar em dois lugares.
  p_pessoal boolean default false,
  p_dono uuid default null
) returns table (contact_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_digitos text[] := coalesce(p_digitos, '{}'::text[]);
  v_variante text;
  v_limite integer := greatest(1, least(coalesce(p_limite, 120), 500));
  v_achados uuid[] := '{}'::uuid[];
  v_ids uuid[];
  v_pessoal boolean := coalesce(p_pessoal, false);
begin
  if p_org is null then
    return;
  end if;
  -- Pertencer à organização é condição de ENTRADA, não filtro de saída: quem
  -- tem sessão e não é membro não recebe linha nenhuma (fail closed). A
  -- visibilidade fina (setor, responsável, plataforma) continua sendo a da
  -- política, na leitura final do handler. Sem `auth.uid()` a chamada vem do
  -- servidor (service role, worker, turno do agente), que já bypassa RLS em
  -- todo o schema — é a régua de `fn_conversation_assign`, e gatear aqui
  -- quebraria o MCP sem fechar nada que já não estivesse aberto.
  if auth.uid() is not null and p_org not in (select public.fn_user_org_ids()) then
    return;
  end if;
  if coalesce(p_termo, '') = '' and cardinality(v_digitos) = 0 then
    return;
  end if;
  -- Para uma pessoa, o dono do pessoal é sempre ela mesma, seja qual for o parâmetro.
  if v_pessoal and auth.uid() is not null then
    p_dono := auth.uid();
  end if;

  -- ─── 1. NOME E TELEFONE PRINCIPAL, NUM `or` SÓ ────────────────────────────
  --
  -- Os dois braços têm índice de trigrama (busca_sem_acento desde a 9098,
  -- phone_number nesta migration), e é isso que transforma o `or` num
  -- `BitmapOr`. Um braço sem índice derrubaria o plano inteiro de volta para a
  -- varredura da organização — foi o que aconteceu com a primeira versão desta
  -- função, que testava as variantes de telefone com `exists (select … unnest)`
  -- (medido: `Rows Removed by Filter: 40000` mesmo com os índices no lugar).
  -- Por isso cada variante de telefone virou um comando PRÓPRIO, abaixo.
  if coalesce(p_termo, '') <> '' then
    v_ids := array(
      select c.id
        from public.contacts c
       where c.organization_id = p_org
         and c.is_anonymized = false
         and c.is_personal = v_pessoal
         and (p_dono is null or c.personal_owner_user_id = p_dono)
         and (
           c.busca_sem_acento like '%' || p_termo || '%'
           or c.phone_number ilike '%' || p_termo || '%'
         )
       limit v_limite
    );
    v_achados := v_ids;
  end if;

  -- ─── 2. VARIANTES DE TELEFONE, UMA CONSULTA POR VARIANTE ──────────────────
  --
  -- O handler manda uma variante por vez (`p_digitos`), mas o formato admite
  -- mais de uma. Elas são alternativas na MESMA coluna, então viram comandos
  -- separados em vez de um `or` com um braço que o índice não alcança.
  for v_variante in select distinct x from unnest(v_digitos) as d(x) where x <> '' loop
    v_achados := v_achados || array(
      select c.id
        from public.contacts c
       where c.organization_id = p_org
         and c.is_anonymized = false
         and c.is_personal = v_pessoal
         and (p_dono is null or c.personal_owner_user_id = p_dono)
         and c.phone_number like '%' || v_variante || '%'
       limit v_limite
    );
    v_achados := v_achados || array(
      select c.id
        from public.contact_phones cp
        join public.contacts c on c.id = cp.contact_id
       where cp.organization_id = p_org
         and c.organization_id = p_org
         and c.is_anonymized = false
         and c.is_personal = v_pessoal
         and (p_dono is null or c.personal_owner_user_id = p_dono)
         and c.is_merged_into is null
         and cp.phone_number like '%' || v_variante || '%'
       limit v_limite
    );
  end loop;

  return query select distinct a.id from unnest(v_achados) as a(id) limit v_limite;
end;
$$;
revoke execute on function public.fn_contatos_da_busca(uuid, text, text[], integer, boolean, uuid) from public, anon;
grant  execute on function public.fn_contatos_da_busca(uuid, text, text[], integer, boolean, uuid) to authenticated, service_role;

create or replace function public.fn_mensagens_da_busca(
  p_org uuid,
  p_termo text default null,
  p_limite integer default 200
) returns table (message_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limite integer := greatest(1, least(coalesce(p_limite, 200), 1000));
  v_padrao text;
begin
  if p_org is null or coalesce(p_termo, '') = '' then
    return;
  end if;
  if auth.uid() is not null and p_org not in (select public.fn_user_org_ids()) then
    return;
  end if;
  v_padrao := '%' || p_termo || '%';
  return query
    select m.id
      from public.messages m
     where m.organization_id = p_org
       and m.body ilike v_padrao
       and m.revoked_at is null
       and m.metadata->>'crm_hidden_at' is null
       and (
         auth.uid() is null
         or exists (
           select 1
             from public.conversations c
            where c.id = m.conversation_id
              and c.organization_id = p_org
              and (c.contact_id is null
                   or c.contact_id not in (select public.fn_contatos_pessoais_de_outras_pessoas()))
              and (
                public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)
                or (
                  c.sector_id is not null
                  and (c.organization_id, c.sector_id) in (
                       select s.organization_id, s.sector_id
                         from public.fn_conversation_sector_scope() s
                     )
                  and not exists (
                       select 1 from public.contacts pc
                        where pc.id = c.contact_id
                          and pc.organization_id = c.organization_id
                          and pc.is_personal
                     )
                )
                or exists (
                  select 1
                    from public.conversation_participants cp
                   where cp.conversation_id = c.id
                     and cp.organization_id = c.organization_id
                     and cp.user_id = auth.uid()
                     and cp.left_at is null
                     and not exists (
                       select 1 from public.contacts pc
                        where pc.id = c.contact_id
                          and pc.organization_id = c.organization_id
                          and pc.is_personal
                     )
                )
              )
         )
       )
     order by m.sent_at desc
     limit v_limite;
end;
$$;
revoke execute on function public.fn_mensagens_da_busca(uuid, text, integer) from public, anon;
grant  execute on function public.fn_mensagens_da_busca(uuid, text, integer) to authenticated, service_role;

create or replace function public.decrypt_cpf(p_contact_id uuid) returns text
    language plpgsql security definer
    set search_path to 'public', 'private', 'extensions', 'pg_temp'
    as $$
declare
  v_cipher bytea;
  v_org    uuid;
begin
  select cpf_encrypted, organization_id into v_cipher, v_org
    from public.contacts where id = p_contact_id;

  -- Guardas na MESMA ordem da 0240 (#754): null, depois o piso medido, depois a
  -- cara de pacote PGP, e só então decifra — `get_byte` em bytea vazio estoura.
  -- `contacts.cpf_encrypted` é nullable (não há linha de enfeite), mas cifra nova
  -- carrega guarda nova: é o que a catraca `credencial-de-enfeite` cobra.
  if v_cipher is null then return null; end if;
  if octet_length(v_cipher) < 66 then
    raise exception 'cpf_ciphertext_invalido';
  end if;
  if get_byte(v_cipher, 0) < 128 then
    raise exception 'cpf_ciphertext_invalido';
  end if;

  -- Tenancy: só quem pertence à organização do contato (ou o poder de
  -- plataforma com `scope = 'full'` e a sessão confirmada — ver a 0762).
  -- `fn_user_org_ids()` devolve SETOF uuid — a spec 02 escrevia
  -- `x.organization_id`, que não compila contra a assinatura real.
  if not exists (
    select 1 from public.fn_user_org_ids() o where o = v_org
  ) and not public.fn_is_platform_admin_full() then
    raise exception 'forbidden_org';
  end if;

  -- Contato pessoal: só quem o marcou, em qualquer papel.
  if p_contact_id in (select public.fn_contatos_pessoais_de_outras_pessoas()) then
    raise exception 'forbidden_contact';
  end if;

  -- Papel: a mesma régua de getContactHandler (manager+), conferida também
  -- dentro da função, como fazem as funções irmãs.
  if not public.fn_role_at_least(v_org, 'manager') and not public.fn_is_platform_admin_full() then
    raise exception 'forbidden_role';
  end if;

  -- Audit antes do plaintext: decrypt sem rastro é decrypt que a LGPD não vê.
  insert into public.api_audit_log
    (organization_id, actor_user_id, action, resource_type, resource_id, metadata)
  values
    (v_org, auth.uid(), 'contact.cpf_decrypted', 'contact', p_contact_id,
     jsonb_build_object('purpose', current_setting('app.decrypt_purpose', true)));

  return pgp_sym_decrypt(v_cipher, private.fn_cpf_key());
end$$;
revoke execute on function public.decrypt_cpf(uuid) from public, anon;
grant  execute on function public.decrypt_cpf(uuid) to authenticated, service_role;

create or replace function public.decrypt_cpf(p_contact_id uuid, p_purpose text) returns text
    language plpgsql security definer
    set search_path to 'public', 'private', 'extensions', 'pg_temp'
    as $$
declare
  v_cipher bytea;
  v_org    uuid;
begin
  select cpf_encrypted, organization_id into v_cipher, v_org
    from public.contacts where id = p_contact_id;

  -- Guardas na MESMA ordem da 0240 (#754): null, depois o piso medido, depois a
  -- cara de pacote PGP, e só então decifra — `get_byte` em bytea vazio estoura.
  -- `contacts.cpf_encrypted` é nullable (não há linha de enfeite), mas cifra nova
  -- carrega guarda nova: é o que a catraca `credencial-de-enfeite` cobra.
  if v_cipher is null then return null; end if;
  if octet_length(v_cipher) < 66 then
    raise exception 'cpf_ciphertext_invalido';
  end if;
  if get_byte(v_cipher, 0) < 128 then
    raise exception 'cpf_ciphertext_invalido';
  end if;

  -- Tenancy: só quem pertence à organização do contato (ou o poder de
  -- plataforma com `scope = 'full'` e a sessão confirmada — ver a 0762).
  -- `fn_user_org_ids()` devolve SETOF uuid — a spec 02 escrevia
  -- `x.organization_id`, que não compila contra a assinatura real.
  if not exists (
    select 1 from public.fn_user_org_ids() o where o = v_org
  ) and not public.fn_is_platform_admin_full() then
    raise exception 'forbidden_org';
  end if;

  -- Contato pessoal: só quem o marcou, em qualquer papel.
  if p_contact_id in (select public.fn_contatos_pessoais_de_outras_pessoas()) then
    raise exception 'forbidden_contact';
  end if;

  -- Papel: a mesma régua de getContactHandler (manager+), conferida também
  -- dentro da função, como fazem as funções irmãs.
  if not public.fn_role_at_least(v_org, 'manager') and not public.fn_is_platform_admin_full() then
    raise exception 'forbidden_role';
  end if;

  -- Audit antes do plaintext: decrypt sem rastro é decrypt que a LGPD não vê.
  -- (9423) O parâmetro VENCE o GUC: quem chama pelo PostgREST não tem como fixar
  -- `app.decrypt_purpose` na transação da chamada.
  insert into public.api_audit_log
    (organization_id, actor_user_id, action, resource_type, resource_id, metadata)
  values
    (v_org, auth.uid(), 'contact.cpf_decrypted', 'contact', p_contact_id,
     jsonb_build_object('purpose', coalesce(p_purpose, current_setting('app.decrypt_purpose', true))));

  return pgp_sym_decrypt(v_cipher, private.fn_cpf_key());
end$$;
revoke execute on function public.decrypt_cpf(uuid, text) from public, anon;
grant  execute on function public.decrypt_cpf(uuid, text) to authenticated, service_role;

notify pgrst, 'reload schema';
