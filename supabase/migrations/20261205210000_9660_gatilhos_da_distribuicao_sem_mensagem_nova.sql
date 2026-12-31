-- manifest: **A distribuição acorda sem mensagem nova do cliente (#5684).** Depois do teto do #5683, a conversa sem atendente elegível para de ser retentada; ela só volta à distribuição quando um evento emite pedido novo. Faltavam dois: (1) a passagem para humano que não nasce de mensagem do cliente — a IA passa (`performHumanHandoff`) e o caso volta a pedir pessoa (`agent_cases` em `awaiting_human`/`escalated`); (2) a vaga liberada ao FECHAR uma conversa. Os dois agora pedem pela porta única, `fn_request_channel_routing`, e só onde a distribuição automática vale (destino padrão do número, ou modo efetivo rodízio/menor carga) — a mesma régua do gatilho da mensagem nova (9347). Funções novas nascem fechadas (revoke das DUAS origens de execute); espelho em `supabase/baseline.sql`.
--
-- #5684 — A DISTRIBUIÇÃO ACORDA SEM MENSAGEM NOVA DO CLIENTE.
--
-- ─── O que o teto do #5683 deixou de fora ───────────────────────────────────
--
-- O #5683 fez `max_retries` virar teto de PARADA: a conversa que ninguém pode
-- atender para de ser retentada e fica aberta e sem dono no Inbox. Ela volta à
-- distribuição quando um evento emite um pedido novo. Até aqui, os eventos
-- eram: mensagem nova do cliente (9347), abertura da jornada (#4874),
-- disponibilidade/capacidade/horário do atendente, reabertura da conversa e
-- regra do número.
--
-- Ficaram de fora exatamente os dois que esta migration cobre:
--
--   1. A PASSAGEM PARA HUMANO que não nasce de mensagem do cliente. A passagem
--      da IA (`lib/agent-engine/agent/human-handoff.ts`) não chamava
--      `fn_request_channel_routing`; quem pedia era o ramo de `last_handoff_at`
--      do `trg_routing_assignment_changed`, e só no número que ligou
--      `channel_routing_policies.ai_wait_minutes` (#3966). No número em rodízio
--      ou menor carga, sem a espera pela IA, a passagem técnica/de segurança
--      deixava a conversa parada. O caso que volta a pedir pessoa
--      (`agent_cases` em `awaiting_human`/`escalated`) também não pedia nada.
--   2. A VAGA LIBERADA AO FECHAR UMA CONVERSA. Fechar libera capacidade, mas
--      não reemite pedido para as conversas que esperam — em `load` a conta de
--      carga de cada atendente muda, e ninguém era avisado. Este caso nunca
--      teve gatilho próprio; antes do #5683 era coberto pelo laço que tentava
--      para sempre.
--
-- ─── Uma régua só, a do worker ─────────────────────────────────────────────
--
-- `fn_roteamento_automatico_vale` responde a MESMA pergunta do gatilho da
-- mensagem nova (9347) e de `resolverRoteamentoPorNumero`: o destino padrão do
-- número entrega em qualquer modo; sem ele, vale o modo do número e, se o
-- número não tem modo próprio, o da organização — cujo padrão é manual. Fora
-- do rodízio e da menor carga o worker fecharia o pedido sem entregar, então
-- ele não nasce. Condição nova de "não pedir" entra AQUI, e os três gatilhos a
-- herdam.
--
-- ─── As três portas ────────────────────────────────────────────────────────
--
--   * `fn_pedir_roteamento_da_conversa` — a conversa do evento (passagem e
--     caso). Pula dono, grupo e status terminal; é a que o código da passagem
--     chama (depois de entregar ao dono: quem já foi atribuído não pede).
--   * `fn_pedir_roteamento_das_sem_dono` — todas as conversas sem dono do
--     número (vaga liberada). Quem fechou não entra: o status dela é terminal.
--     O gatilho só dispara quando a conversa fechada TINHA dono: sem dono ela
--     não ocupava a capacidade de ninguém, e fechar em lote (arquivar) não vira
--     uma rajada de pedidos.
--   * `fn_request_channel_routing` continua sendo a ÚNICA que grava o pedido,
--     e o índice único parcial deduplica: dois gatilhos no mesmo evento viram
--     um pedido.
--
-- ─── O que NÃO muda ────────────────────────────────────────────────────────
--
-- O ramo de `last_handoff_at` do `trg_routing_assignment_changed` fica como
-- está: número com espera pela IA segue pedindo por lá. A passagem passa a
-- pedir também por aqui, e o pedido é o mesmo (deduplicado). Nada é pedido
-- para conversa com dono, grupo, conversa fechada, número manual sem destino
-- padrão ou organização manual — os testes negativos cobrem cada um.
--
-- Idempotente: só `create or replace function` + `drop trigger if exists` /
-- `create trigger`.

-- ── 1. A régua: este número distribui sozinho? ─────────────────────────────
create or replace function public.fn_roteamento_automatico_vale(p_org uuid,p_channel_session uuid)
returns boolean language sql stable security definer set search_path=public as $$
  select coalesce((
    select p.default_assignee_user_id is not null
        or coalesce(p.distribution_mode,o.settings->'routing'->>'mode','manual') in('round_robin','load')
      from public.organizations o
      left join public.channel_routing_policies p
        on p.organization_id=o.id and p.channel_session_id=p_channel_session
     where o.id=p_org),false);
$$;
revoke all on function public.fn_roteamento_automatico_vale(uuid,uuid) from public,anon,authenticated;

-- ── 2. O pedido da CONVERSA do evento (passagem para humano, caso) ─────────
create or replace function public.fn_pedir_roteamento_da_conversa(p_org uuid,p_conversation uuid)
returns boolean language plpgsql security definer set search_path=public as $$
declare c public.conversations;
begin
  select * into c from public.conversations where organization_id=p_org and id=p_conversation;
  if not found then return false; end if;
  if c.assigned_to_user_id is not null or c.is_group
     or c.status not in('open','pending','claimed','ai_handling') then return false; end if;
  if not public.fn_roteamento_automatico_vale(c.organization_id,c.channel_session_id) then return false; end if;
  perform public.fn_request_channel_routing(c.organization_id,c.id);
  return true;
end;
$$;
revoke all on function public.fn_pedir_roteamento_da_conversa(uuid,uuid) from public,anon,authenticated;
grant execute on function public.fn_pedir_roteamento_da_conversa(uuid,uuid) to service_role;

-- ── 3. O pedido das SEM DONO do número (vaga liberada ao fechar) ───────────
create or replace function public.fn_pedir_roteamento_das_sem_dono(p_org uuid,p_channel_session uuid)
returns integer language plpgsql security definer set search_path=public as $$
declare r record; pedidos integer := 0;
begin
  if not public.fn_roteamento_automatico_vale(p_org,p_channel_session) then return 0; end if;
  for r in select c.id from public.conversations c
            where c.organization_id=p_org and c.channel_session_id=p_channel_session
              and c.assigned_to_user_id is null and c.is_group=false
              and c.status in('open','pending','claimed','ai_handling')
  loop
    perform public.fn_request_channel_routing(p_org,r.id);
    pedidos := pedidos + 1;
  end loop;
  return pedidos;
end;
$$;
revoke all on function public.fn_pedir_roteamento_das_sem_dono(uuid,uuid) from public,anon,authenticated;

-- ── 4. Gatilho: o caso que volta a pedir pessoa ────────────────────────────
-- Nasce em `awaiting_human` (a IA abriu) ou é escalado por uma pessoa; voltar
-- de `awaiting_lead` para `awaiting_human` é o cliente responder e o caso
-- precisar de gente de novo. Os três fatos são "alguém precisa de uma pessoa
-- nesta conversa" e os três pedem. `resolved`/`cancelled` não pedem: o caso
-- saiu do trabalho humano.
create or replace function public.fn_pedir_roteamento_no_caso()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  perform public.fn_pedir_roteamento_da_conversa(new.organization_id,new.conversation_id);
  return null;
end;
$$;
revoke all on function public.fn_pedir_roteamento_no_caso() from public,anon,authenticated;

drop trigger if exists trg_routing_caso_pede_pessoa on public.agent_cases;
create trigger trg_routing_caso_pede_pessoa
  after update of status on public.agent_cases
  for each row
  when (old.status is distinct from new.status and new.status in('awaiting_human','escalated'))
  execute function public.fn_pedir_roteamento_no_caso();

drop trigger if exists trg_routing_caso_aberto_pede_pessoa on public.agent_cases;
create trigger trg_routing_caso_aberto_pede_pessoa
  after insert on public.agent_cases
  for each row
  when (new.status in('awaiting_human','escalated'))
  execute function public.fn_pedir_roteamento_no_caso();

-- ── 5. Gatilho: fechar a conversa libera a vaga ────────────────────────────
-- Fechar devolve capacidade ao atendente; o pedido vai para as conversas que
-- esperam no MESMO número, não para a que fechou (status terminal, pulada).
create or replace function public.fn_vaga_liberada_pede_roteamento()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  perform public.fn_pedir_roteamento_das_sem_dono(new.organization_id,new.channel_session_id);
  return null;
end;
$$;
revoke all on function public.fn_vaga_liberada_pede_roteamento() from public,anon,authenticated;

drop trigger if exists trg_routing_vaga_liberada on public.conversations;
create trigger trg_routing_vaga_liberada
  after update of status on public.conversations
  for each row
  -- Só a conversa COM DONO libera vaga: sem dono ela não ocupava a capacidade
  -- de ninguém, e fechar em lote (arquivar) não vira uma rajada de pedidos.
  when (new.status='closed' and old.status is distinct from 'closed'
        and old.assigned_to_user_id is not null)
  execute function public.fn_vaga_liberada_pede_roteamento();
