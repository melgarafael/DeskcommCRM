-- manifest: **A mensagem criada pela sessão é da conversa que a pessoa vê, e a exclusão de histórico é do servidor.** `papel_minimo_insert` de `messages` confere que a conversa é da organização da linha e visível para quem escreve, participante incluído; `fn_contato_e_canal_da_organizacao_da_linha` confere que o contato e o canal de `conversations` e de `messages` gravados pela sessão são da organização da linha; mensagens e conversas são apagadas só pelo servidor; `fn_apagar_contato_com_historico` é `security definer` e confere papel, suporte, segundo fator e visibilidade; o caminho da foto do contato é gravado pelo servidor.
--
-- ─── 1. A mensagem nasce na conversa que a pessoa vê ────────────────────────
--
-- A subconsulta em `conversations` roda com a RLS de quem escreve: a regra de
-- visibilidade é a `conversations_select`, a mesma da tela, e já traz o dono, o
-- modo da empresa, o setor e a participação no atendimento conjunto.
-- O contato e o canal são conferidos pelo gatilho da seção 4.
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
    and exists (
      select 1 from public.conversations c
       where c.id = messages.conversation_id
         and c.organization_id = messages.organization_id
    )
  );

-- ─── 2. O histórico é apagado só pelo servidor ──────────────────────────────
--
-- Apagar a conversa leva as mensagens dela em cascata, então a regra é uma só para
-- as duas tabelas. "Apagar mensagem" na tela marca `revoked_at`; a exclusão de
-- verdade é a do contato, pela função abaixo.
do $exclusao$
declare
  v_tabela text;
begin
  foreach v_tabela in array array['messages', 'conversations'] loop
    execute format('drop policy if exists exclusao_so_do_servidor on public.%I', v_tabela);
    execute format('create policy exclusao_so_do_servidor on public.%I as restrictive for delete to authenticated using (false)', v_tabela);
  end loop;
end
$exclusao$;

-- `security definer`: a função confere tudo o que a exclusão pede de quem chama.
-- O servidor (sem `auth.uid()`) não tem recorte de pessoa.
create or replace function public.fn_apagar_contato_com_historico(
  p_contact_id uuid,
  p_organization_id uuid
)
returns boolean
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_pessoa boolean := auth.uid() is not null;
begin
  if v_pessoa then
    -- Papel da rota, na organização pedida, e suporte com escrita.
    if not (public.fn_role_at_least(p_organization_id, 'agent')
            or public.fn_is_platform_admin_full())
       or not public.fn_support_write_allowed(p_organization_id) then
      return false;
    end if;
    if not public.fn_session_mfa_proven() then
      raise exception 'contact_delete_mfa_required' using errcode = '42501';
    end if;
    -- A ficha é visível para quem chama: a regra de `tenant_isolation_contacts_read`.
    if not exists (
      select 1 from public.contacts c
       where c.id = p_contact_id
         and c.organization_id = p_organization_id
         and case
               when public.fn_is_platform_admin() then true
               when p_organization_id in (
                 select s.organization_id from public.fn_contact_scope() s where s.org_wide_read) then true
               when c.created_by_user_id = auth.uid() then true
               else public.fn_contact_visivel_por_dono(c.organization_id, c.id, c.created_by_user_id)
             end
    ) then
      return false;
    end if;
  end if;

  -- 9405: compromisso CANCELADO não segura a ficha. Ele fica na agenda, sem
  -- o contato. Reserva de serviço fica de fora (ver cabeçalho da 9405).
  -- Para uma pessoa, só o que ela pode mudar na agenda (`calendar_appointments_write`).
  update public.calendar_appointments a
     set contact_id = null,
         conversation_id = null
   where a.contact_id = p_contact_id
     and a.organization_id = p_organization_id
     and a.status = 'cancelled'
     and a.service_occurrence_id is null
     and (not v_pessoa
          or public.fn_is_platform_admin_full()
          or public.fn_role_at_least(a.organization_id, 'manager')
          or public.fn_can_view_appointment(a.organization_id, a.owner_user_id)
          or public.fn_colegas_podem_mexer_na_agenda(a.organization_id));

  -- RESTRICT da #752: o histórico sai antes da ficha, na mesma transação. Para uma
  -- pessoa, só as conversas que ela vê; havendo outra, a chave estrangeira recusa a
  -- ficha (23503) e nada sai.
  delete from public.messages m
   where m.contact_id = p_contact_id
     and m.organization_id = p_organization_id
     and (not v_pessoa or exists (
       select 1 from public.conversations c
        where c.id = m.conversation_id
          and c.organization_id = m.organization_id
          and public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)));

  delete from public.conversations c
   where c.contact_id = p_contact_id
     and c.organization_id = p_organization_id
     and (not v_pessoa
          or public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id));

  delete from public.contacts
   where id = p_contact_id
     and organization_id = p_organization_id;

  -- `found` é do DELETE da ficha: false = a ficha não estava acessível para quem
  -- chamou (outra organização, papel, corrida) — a rota devolve 404 nesse caso.
  return found;
end;
$$;

revoke execute on function public.fn_apagar_contato_com_historico(uuid, uuid) from public, anon;
grant  execute on function public.fn_apagar_contato_com_historico(uuid, uuid) to authenticated, service_role;

-- ─── 3. O caminho da foto do contato é gravado pelo servidor ────────────────
--
-- Quem grava é a rota da foto e o cron, sempre em `{organização}/avatars/…`. Como em
-- `fn_contacts_carteira_so_pelo_servidor`: o alvo é o papel da sessão.
create or replace function public.fn_contacts_foto_so_pelo_servidor()
returns trigger language plpgsql
set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    raise exception 'contacts_foto_so_pelo_servidor' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.fn_contacts_foto_so_pelo_servidor() from public, anon, authenticated, service_role;

drop trigger if exists trg_contacts_foto_so_pelo_servidor on public.contacts;
create trigger trg_contacts_foto_so_pelo_servidor
  before update on public.contacts
  for each row
  when (old.avatar_storage_path is distinct from new.avatar_storage_path)
  execute function public.fn_contacts_foto_so_pelo_servidor();

drop trigger if exists trg_contacts_foto_so_pelo_servidor_ao_criar on public.contacts;
create trigger trg_contacts_foto_so_pelo_servidor_ao_criar
  before insert on public.contacts
  for each row
  when (new.avatar_storage_path is not null)
  execute function public.fn_contacts_foto_so_pelo_servidor();

-- ─── 4. O contato e o canal são da organização da linha ─────────────────────
--
-- Vale para a conversa e para a mensagem que a sessão grava. `security definer`: a
-- ficha pode estar fora do recorte de quem só participa da conversa, e a pergunta aqui
-- é só de quem ela é. `after`: a RLS decide a linha primeiro. Na conversa, só quando
-- uma das três colunas muda; na mensagem existente elas são do servidor
-- (`fn_messages_sessao_so_altera_o_que_e_seu`).
create or replace function public.fn_contato_e_canal_da_organizacao_da_linha()
returns trigger language plpgsql security definer
set search_path = '' as $$
begin
  if not exists (
    select 1 from public.contacts ct
     where ct.id = new.contact_id and ct.organization_id = new.organization_id
  ) or not exists (
    select 1 from public.channel_sessions cs
     where cs.id = new.channel_session_id and cs.organization_id = new.organization_id
  ) then
    raise exception 'contato_e_canal_da_organizacao_da_linha' using errcode = '42501';
  end if;
  return null;
end $$;
revoke execute on function public.fn_contato_e_canal_da_organizacao_da_linha() from public, anon, authenticated, service_role;

-- A `when` é avaliada com o papel de quem grava: o caminho do servidor segue sem custo.
drop trigger if exists trg_conversations_contato_e_canal_ao_criar on public.conversations;
create trigger trg_conversations_contato_e_canal_ao_criar
  after insert on public.conversations
  for each row
  when (current_user in ('authenticated', 'anon'))
  execute function public.fn_contato_e_canal_da_organizacao_da_linha();

drop trigger if exists trg_conversations_contato_e_canal on public.conversations;
create trigger trg_conversations_contato_e_canal
  after update on public.conversations
  for each row
  when (current_user in ('authenticated', 'anon')
    and (old.organization_id, old.contact_id, old.channel_session_id)
      is distinct from (new.organization_id, new.contact_id, new.channel_session_id))
  execute function public.fn_contato_e_canal_da_organizacao_da_linha();

drop trigger if exists trg_messages_contato_e_canal_ao_criar on public.messages;
create trigger trg_messages_contato_e_canal_ao_criar
  after insert on public.messages
  for each row
  when (current_user in ('authenticated', 'anon'))
  execute function public.fn_contato_e_canal_da_organizacao_da_linha();

notify pgrst, 'reload schema';
