-- manifest: **Caso, proposta e aviso da Central seguem a visibilidade da conversa e do negócio.** Policies restritivas em `agent_cases`, `agent_case_events`, `crm_proposals`, `crm_proposal_items` e `agent_inbox_items`: o caso segue a conversa; a proposta segue o negócio ou a conversa (sem nenhum dos dois, é da organização); o aviso com destinatário é só dele, e o que aponta para um cliente (conversa, caso, proposta, negócio, contato, acompanhamento, compromisso, tarefa) segue o que aponta — o que aponta para algo apagado continua na lista, e o de tipo que a policy não conhece é de manager ou acima. O PDF da proposta (bucket `propostas`) não tem policy de leitura: sai pelo servidor, que assina a URL. Índice por estado e data para a leitura da Central. `fn_conversation_assign`: a exceção da conversa sem dono vale para a conversa nova, sem mensagem recebida, e para a que quem chama enxerga pelo setor ou como participante; a conversa de contato pessoal é só de quem o marcou.
--
-- `fn_conversation_assign` vai inteira: é `create or replace` com a mesma assinatura.
create or replace function public.fn_conversation_assign(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_to_user_id uuid,
  p_reason text,
  p_expected_assignee uuid default null,
  p_enforce_expected boolean default false,
  p_source_job_id uuid default null,
  -- #4019: com `true`, o negócio aberto só ganha dono se estiver SEM dono,
  -- qualquer que seja o motivo. Fora de `'transfer'` essa já é a régua.
  p_negocio_so_sem_dono boolean default false
)
 RETURNS SETOF conversations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from uuid;
  v_conv public.conversations%rowtype;
  v_numero uuid;
  v_trocou_de_numero boolean := false;
  v_continua uuid;
  -- #4019 — o negócio ABERTO do contato que acompanha o dono novo.
  v_negocios integer;
  v_negocio public.crm_leads%rowtype;
  -- Doc 178 (B) / doc 267 (A): só a transferência tira o negócio de alguém.
  v_so_sem_dono boolean := p_negocio_so_sem_dono or p_reason is distinct from 'transfer';
begin
  if not public.fn_support_write_allowed(p_organization_id) then raise exception 'support_readonly' using errcode='42501'; end if;
  -- #3926 — `p_source_job_id` é do RUNTIME (o turno que está executando),
  -- nunca de uma sessão de pessoa: recusar em vez de ignorar, porque ignorar
  -- em silêncio deixaria a atribuição de uma pessoa passando com o turno
  -- revogado sem ninguém saber por quê.
  if p_source_job_id is not null and auth.uid() is not null then
    raise exception 'source_job_requires_runtime_caller'
      using hint = 'p_source_job_id is set by the agent runtime, never by a user session';
  end if;
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'caller must be an active agent+ member of the organization';
  end if;

  if p_to_user_id is not null then
    if coalesce(public.fn_member_role_in_org(p_to_user_id, p_organization_id), 'none')
         not in ('agent','manager','admin') then
      raise exception 'assignee_not_eligible_member'
        using hint = 'target must be an active agent+ member of the organization';
    end if;
  end if;

  -- Conversa fora da visibilidade de quem chama responde como conversa
  -- inexistente (zero linhas). A regra fica no WHERE, com o dono da própria
  -- linha (reavaliado na versão nova se houver espera), nunca um valor do
  -- corpo. Service role (sem auth.uid) segue.
  --
  -- A EXCEÇÃO DA #3479: conversa SEM dono pode ser assumida por quem assume
  -- para si. Sem ela o modo "Só os seus" se morde: a conversa que nasceu do
  -- cadastro do contato tem dono nulo, o predicado do modo responde "não vejo"
  -- para dono nulo, e o claim — a operação que daria dono a ela — era recusado,
  -- com a tela dizendo "está com outro atendente" sobre uma conversa de
  -- ninguém. O termo se limita sozinho: exige dono nulo E dono novo =
  -- chamador, então conversa de colega (o caso que a 0685 protege), a
  -- transferência para terceiro e o release continuam respondendo zero linhas
  -- exatamente como antes.
  select * into v_conv
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and (
       auth.uid() is null
       or public.fn_can_view_conversation(organization_id, assigned_to_user_id)
       or (assigned_to_user_id is null and p_to_user_id = auth.uid()
           and p_reason = 'claim' and p_enforce_expected
           -- A conversa NOVA, aberta pela equipe, ou a que quem chama enxerga
           -- pelo setor ou como participante — os dois termos de
           -- `conversations_select` que `fn_can_view_conversation` não conhece.
           -- A que já recebeu mensagem do cliente e está fora da vista de quem
           -- chama é da fila.
           and (
             not exists (
               select 1 from public.messages m
                where m.organization_id = conversations.organization_id
                  and m.conversation_id = conversations.id
                  and m.direction = 'inbound')
             or (organization_id, sector_id) in (
               select s.organization_id, s.sector_id
                 from public.fn_conversation_sector_scope() s)
             or exists (
               select 1 from public.conversation_participants cp
                where cp.organization_id = conversations.organization_id
                  and cp.conversation_id = conversations.id
                  and cp.user_id = auth.uid()
                  and cp.left_at is null)))
     )
     -- Contato pessoal: só quem o marcou mexe na conversa dele. Service role segue.
     and (
       auth.uid() is null
       or not exists (
         select 1 from public.contacts k
          where k.organization_id = conversations.organization_id
            and k.id = conversations.contact_id
            and k.is_personal
            and k.personal_owner_user_id is distinct from auth.uid())
     )
   for no key update;

  if not found then
    return;
  end if;

  v_from := v_conv.assigned_to_user_id;

  if p_enforce_expected and v_from is distinct from p_expected_assignee then
    return;
  end if;

  -- ─── #3642: o número segue o vendedor ──────────────────────────────────────
  -- Numa empresa com um número por vendedor (`channel_routing_policies` +
  -- `channel_routing_responsibles`), a troca de dono mudava só o dono: a
  -- conversa continuava no `channel_session_id` do vendedor ANTERIOR e o envio
  -- (que sai pela sessão da conversa) fazia o vendedor novo responder pelo
  -- WhatsApp do colega. Aqui a conversa passa para o número conectado do dono
  -- novo, na MESMA transação — e como esta é a porta única da atribuição, a
  -- regra vale para Transferir (um e em lote), Assumir, MCP, automação e a
  -- passagem de carteira sem nenhum deles precisar conhecê-la.
  --
  -- QUAL número é a `fn_numero_da_transferencia` — a mesma que o diálogo de
  -- Transferir consulta para avisar antes de confirmar, então o aviso e o efeito
  -- não divergem. Nulo = o número fica (número compartilhado, número sem dono,
  -- dono novo sem número conectado do mesmo canal, grupo, ou o contato já tem
  -- conversa no número novo). A transferência nunca falha por causa do número.
  v_numero := public.fn_numero_da_transferencia(p_organization_id, p_conversation_id, p_to_user_id);
  v_trocou_de_numero := v_numero is not null;

  -- ─── #3732: e quando o número NÃO pode seguir ──────────────────────────────
  -- O caso que a 9039 deixou em pé: o contato já tem conversa no número do dono
  -- novo, então o número fica, e a conversa ficava presa com o dono novo num
  -- número que não é dele (envio em 409, "transfira para você" — já feito).
  --
  -- A conversa que está NESSE número passa para o dono novo quando estava sem
  -- dono ou com o dono ANTERIOR: é a metade que faltava para ele ter onde
  -- responder. Conversa que já é de uma TERCEIRA pessoa não é tomada — quem a
  -- assumiu no meio continua com ela, e o aviso do envio diz o nome dele. A
  -- adoção passa por esta mesma função, então o evento da linha do tempo e o
  -- resto vão junto.
  if not v_trocou_de_numero and p_to_user_id is not null then
    select o.id into v_continua
      from public.conversations o
     where o.id = public.fn_conversa_que_continua(
             p_organization_id, p_conversation_id, p_to_user_id)
       and (o.assigned_to_user_id is null
            or o.assigned_to_user_id is not distinct from v_from)
       and o.assigned_to_user_id is distinct from p_to_user_id
       -- Doc 237, escolha 3-B: a conversa que a IA está atendendo fica com a
       -- IA. Sem esta condição, conversa sem dono e com a IA ativa era adotada
       -- e calada sem prazo (`bot_silenced_until = 'infinity'`), inclusive por
       -- tabela numa troca de carteira, que pula essa conversa de propósito.
       and public.comando_da_conversa(o) <> 'automatico';
  end if;

  update public.conversations
     set assigned_to_user_id = p_to_user_id,
         -- Desnormalizado JUNTO com o dono, na mesma transação: nunca existe
         -- uma janela em que id e nome discordam. NULL junto com o id quando
         -- a atribuição é removida (release) — nunca sobra um nome órfão de
         -- dono nenhum. Lido de auth.users porque quem chama esta função
         -- (RPC) não necessariamente tem acesso ao Admin API — a definer
         -- resolve por dentro.
         assigned_to_user_name = case
           when p_to_user_id is null then null
           else (select raw_user_meta_data ->> 'full_name' from auth.users where id = p_to_user_id)
         end,
         assigned_at = case when p_to_user_id is null then null else now() end,
         assignee_kind = case when p_to_user_id is null then null else 'user' end,
         status = case when p_to_user_id is null then 'open' else 'claimed' end,
         status_changed_at = now(),
         unread_count_for_assignee = 0,
         bot_silenced_until = case
           when p_reason = 'routing'  then bot_silenced_until
           when p_to_user_id is null  then (case when last_handoff_at is null
                                                 then null
                                                 else bot_silenced_until end)
           else 'infinity'::timestamptz
         end,
         -- #3642: o número acompanha o dono, e a thread do provider ANTERIOR não
         -- viaja — ela pertence ao número antigo.
         channel_session_id = case when v_trocou_de_numero then v_numero
                                   else channel_session_id end,
         provider_conversation_id = case when v_trocou_de_numero then null
                                         else provider_conversation_id end,
         updated_at = now()
   where id = p_conversation_id
   returning * into v_conv;

  insert into public.conversation_assignment_events
    (organization_id, conversation_id, from_user_id, to_user_id, changed_by, reason, source_job_id)
  values
    (p_organization_id, p_conversation_id, v_from, p_to_user_id, auth.uid(), p_reason, p_source_job_id);

  -- #3732: a conversa que continua no número do dono novo vai junto (depois do
  -- evento da conversa transferida, para a linha do tempo contar na ordem).
  if v_continua is not null then
    perform public.fn_conversation_assign(
      p_organization_id, v_continua, p_to_user_id, 'transfer', null, false, p_source_job_id,
      v_so_sem_dono);
  end if;

  -- ─── #4019: o NEGÓCIO ABERTO do contato acompanha o dono novo ──────────────
  --
  -- Porta única: Transferir (um e em lote), Assumir, MCP, automação, fila e
  -- carteira entram todos por aqui. A régua:
  --   · só status = 'open'; zero aberto = nada criado; mais de um = nada tocado
  --     (caminho 4 da issue, decisão de produto);
  --   · já é o dono novo: não escreve (o gatilho de crm_leads emite
  --     `lead.assigned` a cada UPDATE);
  --   · v_so_sem_dono (todo motivo que não é 'transfer'): só card SEM
  --     responsável — nunca tira o card de um colega;
  --   · com sessão, a escrita é a que a RLS de crm_leads_update já daria a quem
  --     clicou: enxergar o responsável atual E o novo (fn_can_view_lead) — mais
  --     a exceção do #4312, o dono do card entregando o próprio negócio.
  if p_to_user_id is not null then
    select count(*) into v_negocios
      from public.crm_leads l
     where l.organization_id = p_organization_id
       and l.contact_id = v_conv.contact_id
       and l.status = 'open';

    if v_negocios = 1 then
      -- Sem `for update`: o UPDATE abaixo repete `status = 'open'`, então uma
      -- corrida que feche o card entre a leitura e a escrita não é vencida por
      -- engano. Travar a linha aqui só acrescentaria, no caminho mais quente da
      -- atribuição, um lock de crm_leads DEPOIS do lock de conversations — a
      -- ordem inversa da automação que cria card e mexe na conversa.
      select * into v_negocio
        from public.crm_leads l
       where l.organization_id = p_organization_id
         and l.contact_id = v_conv.contact_id
         and l.status = 'open';

      if found
         and v_negocio.owner_user_id is distinct from p_to_user_id
         and (not v_so_sem_dono
              or (v_negocio.owner_user_id is null and v_negocio.owner_agent_id is null))
         -- A permissão é a de quem clicou: a mesma conta de crm_leads_update
         -- (USING sobre o responsável atual, WITH CHECK sobre o novo) — com a
         -- exceção do DONO do card, que entrega o que é dele (#4312).
         and (auth.uid() is null
              -- #4312: quando quem transfere é o DONO ATUAL do card, o destino
              -- não precisa ser visível a ele. Sem este termo, em `own`/
              -- `own_and_unassigned` o `fn_can_view_lead(A → B)` é falso, a
              -- escrita é pulada em SILÊNCIO e o negócio fica com quem saiu (o
              -- defeito da issue). Estreito de propósito: exige `'transfer'` —
              -- claim/routing/handoff entram com `v_so_sem_dono = true` e não
              -- passam por aqui — e exige que o card seja DELE.
              or (p_reason = 'transfer' and v_negocio.owner_user_id = auth.uid())
              or (public.fn_can_view_lead(p_organization_id, v_negocio.owner_user_id)
                  and public.fn_can_view_lead(p_organization_id, p_to_user_id)))
      then
        -- O trio dono/kind é o da migration 0070: owner_user_id sozinho produz
        -- card com dono e sem kind, que some do filtro e das métricas sem erro.
        update public.crm_leads
           set owner_user_id = p_to_user_id,
               owner_agent_id = null,
               owner_kind = 'user',
               assigned_at = now()
         where id = v_negocio.id
           and organization_id = p_organization_id
           and status = 'open'
           -- Sem lock na leitura: o responsável lido é a condição da escrita.
           -- Se alguém trocou o card no meio, a escrita não acontece.
           and owner_user_id is not distinct from v_negocio.owner_user_id
           and owner_agent_id is not distinct from v_negocio.owner_agent_id;
      end if;
    end if;
  end if;

  return next v_conv;
end;
$function$;
revoke all     on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean, uuid, boolean) from public;
revoke execute on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean, uuid, boolean) from anon;
grant  execute on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean, uuid, boolean)
  to authenticated, service_role;

-- O PDF da proposta sai pelo servidor, que assina a URL com a service role
-- (`lib/propostas/storage.ts`): o bucket não tem policy de leitura.
drop policy if exists "propostas: leitura por organizacao" on storage.objects;

-- ── Casos, propostas e avisos seguem a conversa e o negócio (migration 9793) ──
-- Policies RESTRITIVAS: somam às de organização e papel que cada tabela já tem, sem as
-- reescrever. Os `exists` rodam sob a RLS da tabela de dentro — o `visibility_mode`, a
-- fila e a participação são decididos num lugar só. O service role não passa por aqui.

-- Diz SÓ se o que o aviso aponta ainda existe na organização. Existe porque a policy do
-- aviso precisa separar "não está à vista de quem lê" de "já foi apagado": o aviso do que
-- foi apagado continua na lista, para alguém poder resolvê-lo. Quem não é da organização
-- recebe `true`, que não abre nada. A organização de quem chama fica por último, porque é a
-- parte cara e só decide quando o alvo não existe.
--
-- `ficha_do_contato` não é um tipo de aviso: pergunta se o contato tem negócio ou conversa.
-- O contato que não tem nenhum dos dois não tem dono a seguir.
create or replace function public.fn_aviso_aponta_para_algo_que_existe(
  p_org uuid,
  p_ref_kind text,
  p_ref_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_ref_kind = 'conversation' and exists (
      select 1 from public.conversations c where c.id = p_ref_id and c.organization_id = p_org) then true
    when p_ref_kind = 'agent_case' and exists (
      select 1 from public.agent_cases k where k.id = p_ref_id and k.organization_id = p_org) then true
    when p_ref_kind = 'proposal' and exists (
      select 1 from public.crm_proposals p where p.id = p_ref_id and p.organization_id = p_org) then true
    when p_ref_kind = 'lead' and exists (
      select 1 from public.crm_leads l where l.id = p_ref_id and l.organization_id = p_org) then true
    when p_ref_kind in ('contact', 'jailbreak_escalation', 'lgpd_escalation') and exists (
      select 1 from public.contacts k where k.id = p_ref_id and k.organization_id = p_org) then true
    when p_ref_kind = 'followup_enrollment' and exists (
      select 1 from public.followup_enrollments e where e.id = p_ref_id and e.organization_id = p_org) then true
    when p_ref_kind = 'appointment' and exists (
      select 1 from public.calendar_appointments a where a.id = p_ref_id and a.organization_id = p_org) then true
    when p_ref_kind = 'task' and exists (
      select 1 from public.crm_tasks t where t.id = p_ref_id and t.organization_id = p_org) then true
    when p_ref_kind = 'ficha_do_contato' and (
      exists (select 1 from public.crm_leads l where l.contact_id = p_ref_id and l.organization_id = p_org)
      or exists (select 1 from public.conversations c where c.contact_id = p_ref_id and c.organization_id = p_org)) then true
    else p_org not in (select public.fn_user_org_ids())
  end
$$;
revoke execute on function public.fn_aviso_aponta_para_algo_que_existe(uuid, text, uuid) from public, anon;
grant  execute on function public.fn_aviso_aponta_para_algo_que_existe(uuid, text, uuid) to authenticated, service_role;

-- Este aviso está ao alcance de quem lê? Por tipo do que ele aponta:
--   · os da EMPRESA (conexão, agente, fluxo, orçamento, plano, filas...) são de toda a
--     organização. Lista explícita, a mesma vigiada pelo invariante desta migration;
--   · os de um CLIENTE seguem a ficha apontada, com a RLS dela: conversa, caso, proposta,
--     negócio, compromisso e tarefa. O contato e o acompanhamento seguem o negócio ou a
--     conversa do contato; sem nenhum dos dois, basta o contato;
--   · o destinatário recebe o aviso dele mesmo quando a ficha não está à sua vista. Conversa,
--     caso e proposta ficam de fora: ali a ficha manda também sobre ele;
--   · o que aponta para algo apagado continua na lista, para ser resolvido;
--   · o da reserva de hotel leva o nome do hóspede: é de manager ou acima;
--   · tipo que esta lista não conhece é de manager ou acima, até ser classificado.
-- `jailbreak_escalation` e `lgpd_escalation` guardam o id do CONTATO.
--
-- SECURITY INVOKER de propósito: quem decide é a RLS de cada tabela, com a sessão de quem lê.
-- É plpgsql, e não `exists` na policy, pelo custo: cada linha roda só a consulta do seu tipo,
-- com plano guardado, em vez de a Central inteira carregar a RLS de todas as tabelas num plano.
-- ponytail: uma consulta por aviso de cliente; a contagem dos abertos cresce com eles.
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

-- A Central lê por estado, do mais recente para o mais antigo: com este índice só os avisos
-- da janela pedida passam pela policy de leitura.
create index if not exists idx_agent_inbox_items_por_estado
  on public.agent_inbox_items (organization_id, status, created_at desc);

do $$
begin
  -- Caso: `conversation_id` é obrigatório, então não há caso sem conversa.
  drop policy if exists agent_cases_segue_a_conversa on public.agent_cases;
  create policy agent_cases_segue_a_conversa on public.agent_cases
    as restrictive for select to authenticated
    using (exists (
      select 1 from public.conversations c
       where c.id = agent_cases.conversation_id
         and c.organization_id = agent_cases.organization_id));

  drop policy if exists agent_case_events_segue_o_caso on public.agent_case_events;
  create policy agent_case_events_segue_o_caso on public.agent_case_events
    as restrictive for select to authenticated
    using (exists (
      select 1 from public.agent_cases k
       where k.id = agent_case_events.case_id
         and k.organization_id = agent_case_events.organization_id));

  -- Proposta: basta enxergar o negócio OU a conversa. A que não tem nenhum dos dois
  -- (o negócio e a conversa foram apagados; o documento fica) é da organização.
  drop policy if exists crm_proposals_segue_o_negocio_ou_a_conversa on public.crm_proposals;
  create policy crm_proposals_segue_o_negocio_ou_a_conversa on public.crm_proposals
    as restrictive for all to authenticated
    using (
      (lead_id is null and conversation_id is null)
      or exists (
        select 1 from public.crm_leads l
         where l.id = crm_proposals.lead_id
           and l.organization_id = crm_proposals.organization_id)
      or exists (
        select 1 from public.conversations c
         where c.id = crm_proposals.conversation_id
           and c.organization_id = crm_proposals.organization_id))
    with check (
      (lead_id is null and conversation_id is null)
      or exists (
        select 1 from public.crm_leads l
         where l.id = crm_proposals.lead_id
           and l.organization_id = crm_proposals.organization_id)
      or exists (
        select 1 from public.conversations c
         where c.id = crm_proposals.conversation_id
           and c.organization_id = crm_proposals.organization_id));

  drop policy if exists crm_proposal_items_segue_a_proposta on public.crm_proposal_items;
  create policy crm_proposal_items_segue_a_proposta on public.crm_proposal_items
    as restrictive for select to authenticated
    using (exists (
      select 1 from public.crm_proposals p
       where p.id = crm_proposal_items.proposal_id
         and p.organization_id = crm_proposal_items.organization_id));

  -- Aviso da Central: o que tem destinatário é só dele; o resto, `fn_aviso_ao_alcance`.
  drop policy if exists agent_inbox_items_segue_o_que_aponta on public.agent_inbox_items;
  create policy agent_inbox_items_segue_o_que_aponta on public.agent_inbox_items
    as restrictive for select to authenticated
    using (
      (para_user_id is null or para_user_id = (select auth.uid()))
      and public.fn_aviso_ao_alcance(organization_id, ref_kind, ref_id, para_user_id));
end
$$;
