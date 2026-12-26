-- manifest: **Tarefa, ficha, conversa e mensagem ficam na própria organização.** `fn_vinculos_da_organizacao_da_linha` confere que negócio, contato, conversa, demanda, mensagem e série da linha são da organização dela: em `crm_tasks` para todo escritor, em outras 18 tabelas para o que a sessão grava, com o 23503 que as rotas já traduzem; tarefa com vínculo de fora fica sem o vínculo. A organização de `contacts`, `conversations`, `crm_leads` e `demandas` não muda pela sessão. `papel_minimo_insert` de `messages` pede o contato e o canal da própria conversa.
--
-- ─── 1. Os vínculos da linha são da organização dela ───────────────────────
--
-- Uma função para todas as tabelas, pelo nome da coluna. Só o vínculo que muda é
-- conferido: apagar o negócio ou o contato (`on delete set null`) e editar o resto da
-- linha seguem livres. `security definer`: a ficha ou o negócio pode estar fora do
-- recorte de quem grava, e a pergunta aqui é só de quem ele é. Id que não existe e id de
-- outra organização têm a MESMA recusa, 23503, que as rotas já traduzem.
create or replace function public.fn_vinculos_da_organizacao_da_linha()
returns trigger language plpgsql security definer
set search_path = '' as $$
declare
  v_linha jsonb := to_jsonb(new);
  v_antes jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_coluna text;
  v_tabela text;
  v_achou boolean;
begin
  for v_coluna, v_tabela in values
    ('lead_id', 'crm_leads'), ('crm_lead_id', 'crm_leads'), ('contact_id', 'contacts'),
    ('conversation_id', 'conversations'), ('demanda_id', 'demandas'),
    ('message_id', 'messages'), ('recurrence_source_id', 'crm_tasks')
  loop
    continue when v_linha ->> v_coluna is null
      or (v_antes ->> v_coluna = v_linha ->> v_coluna
          and v_antes ->> 'organization_id' = v_linha ->> 'organization_id');
    execute format('select exists (select 1 from public.%I where id = $1 and organization_id = $2)', v_tabela)
      into v_achou
      using (v_linha ->> v_coluna)::uuid, (v_linha ->> 'organization_id')::uuid;
    if not v_achou then
      raise exception 'vinculos_da_organizacao_da_linha' using errcode = '23503';
    end if;
  end loop;
  return null;
end $$;
revoke execute on function public.fn_vinculos_da_organizacao_da_linha() from public, anon, authenticated, service_role;

-- ─── 2. A organização da ficha, da conversa, do negócio e da demanda é fixa ─
--
-- São as linhas para as quais os vínculos apontam. O alvo é o papel da sessão, como em
-- `fn_contacts_foto_so_pelo_servidor`.
create or replace function public.fn_organizacao_da_linha_so_pelo_servidor()
returns trigger language plpgsql
set search_path = '' as $$
begin
  raise exception 'organizacao_da_linha_so_pelo_servidor' using errcode = '42501';
end $$;
revoke execute on function public.fn_organizacao_da_linha_so_pelo_servidor() from public, anon, authenticated, service_role;

-- `after`: a RLS decide a linha primeiro. O nome começa por `0` porque os gatilhos de
-- mesma hora rodam em ordem alfabética, e este vem antes do da chave estrangeira
-- (`RI_ConstraintTrigger_…`): é o que deixa a recusa igual nos dois casos.
-- Em `crm_tasks` vale para todo escritor; nas demais, para o que a sessão grava (a
-- `when` é avaliada com o papel de quem grava, e o caminho do servidor segue sem custo).
do $gatilhos$
declare
  v_tabela text;
begin
  foreach v_tabela in array array[
    'crm_tasks', 'ai_invocations', 'calendar_appointments', 'contact_field_proposals',
    'contact_identities', 'contact_phones', 'crm_lead_activities', 'crm_lead_links',
    'crm_lead_reactivations', 'crm_lead_risk_states', 'crm_lead_scores', 'demanda_conversas',
    'demandas', 'followup_enrollments', 'import_rows', 'lead_field_proposals', 'orders',
    'recurring_entries', 'voice_calls'
  ] loop
    execute format('drop trigger if exists "0_vinculos_da_organizacao_da_linha" on public.%I', v_tabela);
    execute format(
      'create trigger "0_vinculos_da_organizacao_da_linha" after insert or update on public.%I for each row %s execute function public.fn_vinculos_da_organizacao_da_linha()',
      v_tabela,
      case when v_tabela <> 'crm_tasks' then 'when (current_user in (''authenticated'', ''anon''))' end);
  end loop;

  foreach v_tabela in array array['contacts', 'conversations', 'crm_leads', 'demandas'] loop
    execute format('drop trigger if exists trg_organizacao_da_linha_so_pelo_servidor on public.%I', v_tabela);
    execute format(
      'create trigger trg_organizacao_da_linha_so_pelo_servidor before update on public.%I for each row when (current_user in (''authenticated'', ''anon'') and old.organization_id is distinct from new.organization_id) execute function public.fn_organizacao_da_linha_so_pelo_servidor()',
      v_tabela);
  end loop;
end
$gatilhos$;

-- Tarefa com vínculo que não é da organização dela fica sem o vínculo, como no
-- `on delete set null`; a tarefa continua na lista. Depois do gatilho, para nenhuma
-- gravação entrar no meio.
do $vinculos$
declare
  v_coluna text;
  v_tabela text;
begin
  for v_coluna, v_tabela in values
    ('lead_id', 'crm_leads'), ('contact_id', 'contacts'), ('demanda_id', 'demandas'),
    ('recurrence_source_id', 'crm_tasks')
  loop
    execute format(
      'update public.crm_tasks t set %1$I = null where t.%1$I is not null and not exists (select 1 from public.%2$I r where r.id = t.%1$I and r.organization_id = t.organization_id)',
      v_coluna, v_tabela);
  end loop;
end
$vinculos$;

-- ─── 3. A mensagem da sessão usa o contato e o canal da própria conversa ────
--
-- As condições anteriores são as da 9792; as duas últimas da subconsulta são desta.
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
         and c.contact_id = messages.contact_id
         and c.channel_session_id = messages.channel_session_id
    )
  );

notify pgrst, 'reload schema';
