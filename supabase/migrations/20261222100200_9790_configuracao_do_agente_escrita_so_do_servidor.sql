-- manifest: **A configuração do agente é escrita só pelo servidor, e o endereço de recebimento dos canais não sai para a sessão.** As tabelas que `fn_proteger_tabelas_de_organizacao()` protege nascem e ficam com leitura pela sessão e escrita só do servidor; modelos de mensagem e números de telefone são escritos com o papel da rota (`admin` e `manager`); o arquivo de recebimentos (`webhook_events_log`) é lido só pelo servidor; `channel_sessions` e `tenant_integrations` são lidas coluna a coluna, sem endereço de recebimento nem segredo; `webhook_sources` é lida de `manager` para cima.
--
-- A regra é a das telas: a sessão lê a própria organização, e a rota confere o papel e
-- grava pelo cliente de serviço. Tabela nova que passe pela função nasce assim.
create or replace function public.fn_proteger_tabelas_de_organizacao()
returns void
language plpgsql
set search_path = public
as $f$
declare r record;
begin
 for r in
   select c.relname
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and not c.relrowsecurity
      and exists (
        select 1 from pg_attribute a
         where a.attrelid = c.oid
           and a.attname = 'organization_id'
           and a.attnum > 0
           and not a.attisdropped)
    order by c.relname
 loop
   execute format('alter table public.%I enable row level security', r.relname);
   -- A sessão no máximo lê a própria organização; quem escreve é o servidor. A tabela que
   -- uma pessoa grava pela sessão liga a RLS e declara policy por comando com papel e o
   -- `grant` do tamanho do uso no mesmo bloco que a cria.
   execute format('revoke all on public.%I from anon', r.relname);
   execute format('revoke insert, update, delete, truncate, references, trigger on public.%I from authenticated', r.relname);
   execute format('drop policy if exists tenant_isolation_%s_all on public.%I', r.relname, r.relname);
   execute format(
     'create policy tenant_isolation_%s_all on public.%I for all
        using (organization_id in (select * from public.fn_user_org_ids()))
        with check (organization_id in (select * from public.fn_user_org_ids()))',
     r.relname, r.relname);
 end loop;
end $f$;
revoke execute on function public.fn_proteger_tabelas_de_organizacao() from public, anon, authenticated, service_role;

drop policy if exists "webhook_sources_select" on public.webhook_sources;
-- A linha traz o endereço de recebimento da fonte: lê quem a tela atende, `manager` acima.
create policy "webhook_sources_select" on public.webhook_sources
  for select using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'))
    or public.fn_is_platform_admin()
  );

-- A sessão lê; quem escreve é o servidor. A lista é a das tabelas que
-- `fn_proteger_tabelas_de_organizacao()` protege, mais `ai_agent_runs` e
-- `knowledge_searches`, da mesma classe: configuração do agente, memória, estado do
-- negócio para o motor, filas, medição e avisos. As rotas conferem o papel e gravam
-- pelo cliente de serviço. A policy `_all` fica e decide a leitura.
do $so_o_servidor_escreve$
declare
  v_tabela text;
begin
  foreach v_tabela in array array[
    'agent_inbox_items', 'ai_agent_runs', 'before_send_traces', 'channel_knobs',
    'channel_session_health', 'cron_jobs', 'disclosure_template_pointers',
    'disclosure_template_versions', 'flywheel_distiller_proposals',
    'flywheel_judge_verdicts', 'judge_alignment_pool', 'knowledge_searches',
    'lead_checkpoints', 'lead_notes', 'lead_state', 'lead_state_transitions', 'llm_calls',
    'metrics', 'org_memory_entries', 'org_memory_pointers', 'org_memory_versions',
    'outbound_copies', 'pacing_ledger', 'playbook_pointers', 'playbook_versions',
    'promise_table_pointers', 'promise_table_versions', 'reentry_knob_pointers',
    'reentry_knob_versions', 'reentry_template_pointers', 'reentry_template_versions',
    'send_ledger', 'skill_activations', 'skill_pointers', 'skill_versions'
  ] loop
    execute format('revoke all on table public.%I from public, anon, authenticated', v_tabela);
    execute format('grant select on table public.%I to authenticated', v_tabela);
    execute format('grant select, insert, update, delete on table public.%I to service_role', v_tabela);
  end loop;
end
$so_o_servidor_escreve$;

-- Escrita pela sessão com o papel que a rota já pede: modelos de mensagem, `admin`;
-- números de telefone, `manager`. Restritivas por comando, ao lado das `support_write_*`.
do $papel_da_rota$
declare
  v_tabela text;
  v_papel text;
  v_regra text;
begin
  for v_tabela, v_papel in values ('meta_templates', 'admin'), ('phone_numbers', 'manager') loop
    v_regra := format('(public.fn_role_at_least(organization_id, %L) or (select public.fn_is_platform_admin_full()))', v_papel);
    execute format('drop policy if exists papel_da_rota_insert on public.%I', v_tabela);
    execute format('create policy papel_da_rota_insert on public.%I as restrictive for insert to authenticated with check %s', v_tabela, v_regra);
    execute format('drop policy if exists papel_da_rota_update on public.%I', v_tabela);
    execute format('create policy papel_da_rota_update on public.%I as restrictive for update to authenticated using %s with check %s', v_tabela, v_regra, v_regra);
    execute format('drop policy if exists papel_da_rota_delete on public.%I', v_tabela);
    execute format('create policy papel_da_rota_delete on public.%I as restrictive for delete to authenticated using %s', v_tabela, v_regra);
  end loop;
end
$papel_da_rota$;

-- O arquivo de recebimentos guarda endereço, cabeçalhos e corpo de cada entrega: lê e
-- escreve só o servidor. A tela dos recebimentos lê pela rota, que pede `manager`.
revoke all on table public.webhook_events_log from public, anon, authenticated;

-- Conexões e integrações: a sessão lê coluna a coluna, menos o endereço de recebimento e
-- os segredos. Revogar só a coluna não basta enquanto houver SELECT na tabela, e o
-- REVOKE da tabela leva junto os SELECT por coluna — por isso revoga e concede.
--
-- ⚠️ REGRA PARA QUEM VEM DEPOIS: coluna nova nestas tabelas leva, na mesma migration e no
-- mesmo bloco do baseline, `grant select (<coluna>) on public.<tabela> to authenticated`.
-- Segredo fica SEM o grant: termina em `_encrypted` ou entra na lista abaixo, porque
-- este bloco roda a cada atualização e concede todo o resto.
do $sem_endereco_nem_segredo$
declare
  v_tabela text;
  v_colunas text;
begin
  foreach v_tabela in array array['channel_sessions', 'tenant_integrations'] loop
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum)
      into v_colunas
      from pg_attribute a
     where a.attrelid = format('public.%I', v_tabela)::regclass
       and a.attnum > 0
       and not a.attisdropped
       and a.attname !~ '_encrypted$'
       and a.attname <> all (array['webhook_path_token', 'meta_webhook_override_uri']);
    execute format('revoke all on table public.%I from public, anon', v_tabela);
    execute format('revoke select, truncate, references, trigger on table public.%I from authenticated', v_tabela);
    execute format('grant select (%s) on public.%I to authenticated', v_colunas, v_tabela);
  end loop;
end
$sem_endereco_nem_segredo$;

-- As travas do suporte acompanham o privilégio: tabela sem escrita da sessão não as leva.
do $travas$ begin perform public.fn_aplicar_travas_de_suporte(); end $travas$;

notify pgrst, 'reload schema';
