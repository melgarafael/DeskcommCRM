-- manifest: **A capacidade de conversas abertas do atendente pode ser "sem limite" (`attendant_availability.capacity_unlimited`, default false).** O Deskcomm nasceu para atendimento de ciclo curto (clínica) e a capacidade (padrão 5) trava quem carrega clientes por meses, como venda de imóveis, consultoria e advocacia. Coluna aditiva: ninguém vê mudança até ligar. `fn_channel_routing_claim` (a conferência atômica do rodízio e do handoff) pula a conta de folga quando a coluna é true; o resto da função é idêntico ao da 9593. Espelho no baseline: coluna no bloco desta migration, função editada na ÚLTIMA definição. Gate: tests/invariants/channel-routing.test.ts.

alter table public.attendant_availability
  add column if not exists capacity_unlimited boolean not null default false;

comment on column public.attendant_availability.capacity_unlimited is
  'true = o atendente não tem limite de conversas abertas ao mesmo tempo: o roteamento ignora `capacity` para ele. false (padrão) = vale `capacity` (A29).';

create or replace function public.fn_channel_routing_claim(p_org uuid,p_conversation uuid,p_channel uuid,p_user uuid,p_schedule jsonb default null,p_reason text default 'routing')
returns text language plpgsql security definer set search_path=public as $$
declare c public.conversations; pre_contact uuid; member_id uuid; v_policy_id uuid; v_default uuid; v_manager_rule boolean; availability public.attendant_availability; current_load integer;
begin
 if p_reason not in('routing','handoff') then raise exception 'routing_reason_invalid' using errcode='22023';end if;
 select contact_id into pre_contact from public.conversations where organization_id=p_org and id=p_conversation;
 if not found then return 'conversation_changed';end if;
 perform public.fn_service_lock(p_org,pre_contact);
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||':'||p_user::text,228));
 -- Task9: o trigger de status do canal toca conversas; ordem comum channel -> conversation.
 perform 1 from public.channel_sessions where organization_id=p_org and id=p_channel for share;
 if not found then return 'conversation_changed';end if;
 select * into c from public.conversations where organization_id=p_org and id=p_conversation for no key update;
 if not found or c.contact_id is distinct from pre_contact or c.channel_session_id is distinct from p_channel
  or c.status not in('open','pending','claimed','ai_handling') then return 'conversation_changed';end if;
 if c.assigned_to_user_id is not null then return 'already_assigned';end if;
 select id into member_id from public.user_organizations where organization_id=p_org and user_id=p_user
  and revoked_at is null and role in('agent','manager','admin') for share;
 if not found then return 'candidate_revoked';end if;
 -- (migration 0663, issue #2331) O destino padrão do número é aceito mesmo que
 -- não esteja na lista de responsáveis: são ajustes distintos (responsáveis
 -- restringem o rodízio; o destino padrão é entrega direta).
 -- (#5381) A restrição só existe quando a linha carrega REGRA DE GESTOR: a
 -- linha que sobrou do reset do gestor guarda ai_wait/fila de admin e não é
 -- lista de ninguém — sem esta guarda o número resetado ficaria travado.
 select id,default_assignee_user_id,has_manager_rule into v_policy_id,v_default,v_manager_rule from public.channel_routing_policies where organization_id=p_org and channel_session_id=p_channel;
 if found and v_manager_rule and p_user is distinct from v_default
  and not exists(select 1 from public.channel_routing_responsibles r where r.organization_id=p_org and r.policy_id=v_policy_id and r.user_id=p_user)
 then return 'candidate_not_allowed';end if;
 -- (migration 9062) FILA É DESTINO: com fila na conversa, a distribuição
 -- automática não sai dela. Vale para o worker de rodízio e para o handoff da IA,
 -- que entram por esta função; a atribuição MANUAL não passa aqui de propósito.
 -- Módulo `setores` desligado ⇒ a fila não manda (mesma leitura de
 -- lib/instalacao/modulos.ts: só `ligado` liga). Quem liga, usa e desliga não
 -- fica com a fila velha gravada restringindo o rodízio sem tela que a mostre.
 if c.sector_id is not null
  and exists(select 1 from public.platform_config pc where pc.chave='MODULO_SETORES' and pc.valor='ligado')
  and not exists(select 1 from public.attendant_sector_members m where m.organization_id=p_org
                  and m.sector_id=c.sector_id and m.user_id=p_user)
 then return 'candidate_not_in_sector';end if;
 select * into availability from public.attendant_availability where organization_id=p_org and user_id=p_user for share;
 if not found or not availability.is_available or (p_schedule is not null and availability.schedule is distinct from p_schedule)
 then return 'capacity_changed';end if;
 select count(*) into current_load from public.conversations where organization_id=p_org and assigned_to_user_id=p_user and status in('open','pending','claimed','ai_handling');
 -- (9629) `capacity_unlimited` = sem limite de conversas abertas: a conta de folga não vale.
 if not availability.capacity_unlimited and current_load>=availability.capacity then return 'capacity_changed';end if;
 perform public.fn_conversation_assign(p_org,p_conversation,p_user,p_reason,null,true);
 return 'assigned';
end;
$$;
revoke all on function public.fn_channel_routing_claim(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.fn_channel_routing_claim(uuid,uuid,uuid,uuid,jsonb,text) to service_role;

-- Ligar ou desligar "Sem limite" muda quem pode receber, como mudar `capacity`:
-- a chave acorda o rodízio (sem isto, a conversa que voltou à fila esperava o
-- backoff de até 15 min).
drop trigger if exists trg_routing_availability_changed on public.attendant_availability;
create trigger trg_routing_availability_changed after insert or update of is_available,capacity,capacity_unlimited,schedule on public.attendant_availability
 for each row execute function public.fn_routing_availability_changed();
