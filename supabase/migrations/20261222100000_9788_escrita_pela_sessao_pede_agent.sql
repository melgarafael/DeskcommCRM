-- manifest: **A escrita pela sessão segue o papel, como nas rotas.** Mensagens, contatos, propostas de dado, retomadas, demandas, pontuação, risco e modelos de mensagem ganham piso `agent` em policies restritivas por comando (`papel_minimo_*`); a mensagem criada pela sessão é de saída, de quem está logado e sem mídia (o servidor grava a mídia); um gatilho reserva ao servidor a autoria e a mídia, e ao autor o texto. O pacote LGPD passa a ser lido só pelo link assinado do servidor.
--
-- A regra é a que as rotas já seguem: quem é `viewer` só lê. A escrita da sessão em
-- mensagens, contatos, demandas, propostas de dado, retomadas, pontuação, risco e
-- modelos de mensagem pede `agent` ou acima, na própria organização. As policies
-- permissivas não mudam de nome nem de texto: o piso vem em policies restritivas por
-- comando, no molde das `support_write_*`, e por isso a leitura não paga a regra de
-- escrita e a reaplicação do baseline nunca passa por um estado sem o piso.
--
-- O servidor (service role e funções `security definer`) não passa por aqui: as
-- policies são `to authenticated` e o gatilho olha o papel que executa o comando.
do $piso$
declare
  v_tabela text;
begin
  foreach v_tabela in array array[
    'contacts', 'contact_field_proposals', 'crm_lead_reactivations', 'demandas',
    'demanda_conversas', 'crm_lead_scores', 'crm_lead_risk_states', 'meta_templates'
  ] loop
    execute format('drop policy if exists papel_minimo_insert on public.%I', v_tabela);
    execute format('create policy papel_minimo_insert on public.%I as restrictive for insert to authenticated with check (public.fn_role_at_least(organization_id, ''agent'') or (select public.fn_is_platform_admin_full()))', v_tabela);
    execute format('drop policy if exists papel_minimo_update on public.%I', v_tabela);
    execute format('create policy papel_minimo_update on public.%I as restrictive for update to authenticated using (public.fn_role_at_least(organization_id, ''agent'') or (select public.fn_is_platform_admin_full())) with check (public.fn_role_at_least(organization_id, ''agent'') or (select public.fn_is_platform_admin_full()))', v_tabela);
    execute format('drop policy if exists papel_minimo_delete on public.%I', v_tabela);
    execute format('create policy papel_minimo_delete on public.%I as restrictive for delete to authenticated using (public.fn_role_at_least(organization_id, ''agent'') or (select public.fn_is_platform_admin_full()))', v_tabela);
  end loop;

  -- `messages`: além do papel, a mensagem que a sessão cria é de SAÍDA e de quem está
  -- logado. Recebida, automática, de IA ou em nome de outra pessoa nasce no servidor,
  -- e o endereço da mídia também (`sendMessageHandler` confere antes de gravar).
  drop policy if exists papel_minimo_insert on public.messages;
  create policy papel_minimo_insert on public.messages
    as restrictive for insert to authenticated
    with check (
      (public.fn_role_at_least(organization_id, 'agent')
        or (select public.fn_is_platform_admin_full()))
      and direction = 'outbound'
      and sent_via in ('user', 'crm')
      and sent_by_user_id = (select auth.uid())
      and sent_on_behalf_of_user_id is null
      and media_url is null
      and media_storage_path is null
    );
  drop policy if exists papel_minimo_update on public.messages;
  create policy papel_minimo_update on public.messages
    as restrictive for update to authenticated
    using (
      public.fn_role_at_least(organization_id, 'agent')
        or (select public.fn_is_platform_admin_full())
    ) with check (
      public.fn_role_at_least(organization_id, 'agent')
        or (select public.fn_is_platform_admin_full())
    );
  drop policy if exists papel_minimo_delete on public.messages;
  create policy papel_minimo_delete on public.messages
    as restrictive for delete to authenticated
    using (
      public.fn_role_at_least(organization_id, 'agent')
        or (select public.fn_is_platform_admin_full())
    );
end
$piso$;

-- O que a sessão pode MUDAR numa mensagem que já existe. A RLS decide a linha; aqui se
-- decide a coluna, e as três réguas são as das rotas:
--   · autoria, endereço e mídia: nunca pela sessão;
--   · texto, edição e apagamento: só quem escreveu (`messages/[id]`);
--   · situação do envio: quem escreveu, ou `manager` acima, e só no que uma pessoa
--     escreveu (`messages/[id]/retry`); os metadados, quem escreveu ou `manager`
--     acima (`messages/[id]/hide`).
create or replace function public.fn_messages_sessao_so_altera_o_que_e_seu()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_de_pessoa boolean := old.direction = 'outbound' and old.sent_via in ('user', 'crm');
  v_propria boolean := coalesce(v_de_pessoa and old.sent_by_user_id = auth.uid(), false);
begin
  if old.id is distinct from new.id
     or old.organization_id is distinct from new.organization_id
     or old.conversation_id is distinct from new.conversation_id
     or old.channel_session_id is distinct from new.channel_session_id
     or old.contact_id is distinct from new.contact_id
     or old.type is distinct from new.type
     or old.direction is distinct from new.direction
     or old.sent_via is distinct from new.sent_via
     or old.sent_by_user_id is distinct from new.sent_by_user_id
     or old.sent_on_behalf_of_user_id is distinct from new.sent_on_behalf_of_user_id
     or old.created_at is distinct from new.created_at
     or old.media_url is distinct from new.media_url
     or old.media_storage_path is distinct from new.media_storage_path then
    raise exception 'messages_autoria_e_midia_so_pelo_servidor' using errcode = '42501';
  end if;

  if v_propria or public.fn_is_platform_admin_full() then
    return new;
  end if;

  if old.body is distinct from new.body
     or old.media_derived_text is distinct from new.media_derived_text
     or old.edited_at is distinct from new.edited_at
     or old.revoked_at is distinct from new.revoked_at then
    raise exception 'messages_texto_so_de_quem_escreveu' using errcode = '42501';
  end if;

  if (old.status is distinct from new.status
      or old.external_id is distinct from new.external_id
      or old.sent_at is distinct from new.sent_at)
     and not (v_de_pessoa and public.fn_role_at_least(old.organization_id, 'manager')) then
    raise exception 'messages_envio_so_de_quem_escreveu' using errcode = '42501';
  end if;

  if old.metadata is distinct from new.metadata
     and not public.fn_role_at_least(old.organization_id, 'manager') then
    raise exception 'messages_metadados_so_de_quem_escreveu' using errcode = '42501';
  end if;

  return new;
end $$;
revoke execute on function public.fn_messages_sessao_so_altera_o_que_e_seu() from public, anon, authenticated, service_role;

-- A `when` mantém o caminho do servidor (ingestão, motor, workers) sem custo.
drop trigger if exists trg_messages_sessao_so_altera_o_que_e_seu on public.messages;
create trigger trg_messages_sessao_so_altera_o_que_e_seu
  before update on public.messages
  for each row
  when (current_user in ('authenticated', 'anon'))
  execute function public.fn_messages_sessao_so_altera_o_que_e_seu();

-- O pacote de dados do titular é entregue por link assinado, que o servidor gera depois
-- de conferir o papel de administrador. Nenhuma tela lê o bucket direto.
do $pacote$
begin
  if to_regclass('storage.objects') is not null then
    execute 'drop policy if exists "tenant_read_lgpd_exports" on storage.objects';
  end if;
end
$pacote$;

notify pgrst, 'reload schema';
