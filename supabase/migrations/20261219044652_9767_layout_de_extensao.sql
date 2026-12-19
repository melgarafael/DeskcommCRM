-- manifest: **Layout de extensão (issue #5977) — disposição de tela vinda de manifesto, sem fork.** O pacote passa a declarar `contributions.layout = { id }` com a disposição escolhida de uma lista FECHADA do host (`inbox-em-trilho`, a ficha do contato como trilho na Inbox) e a permissão `layout.apply` entra no vocabulário (`fn_extensions_permissoes_validas`, 30 → 31). A escolha da organização mora em `organization_extensions.configuration.layout` — a mesma casa do `theme` —, com CHECK e `fn_extensions_configure` revalidando o valor fechado; `fn_extensions_finish_install` recusa layout no perfil `connected`. Nenhuma cor é tocada: o gancho (`lib/extensions/layout.ts`) só decide disposição e a Inbox lê a escolha ativa no servidor. Corpos copiados das ÚLTIMAS definições do baseline; ACL preservada; espelho idempotente no lugar. Renumerada de 9742 (colidia com outros PRs abertos).
-- ============================================================================
-- 9767 — LAYOUT DE EXTENSÃO: disposição de tela sem fork (issue #5977).
--
-- O circunflexo que a issue descreve: a equipe vive no WhatsApp Web e um cliente
-- mantém fork só para trocar a disposição da Inbox e do menu. Layout pronto de
-- terceiro aqui é contrato, não código do pacote: o manifesto nomeia UMA
-- disposição de uma lista fechada do host, a organização escolhe pelo
-- `configuration` do vínculo, e a tela escolhida aplica SÓ a disposição. Cores
-- continuam no tema (`theme.apply`) e na marca.
--
-- 1. `layout.apply` entra no vocabulário fechado (31 permissões) — espelho de
--    `lib/extensions/capacidades.ts`.
-- 2. `organization_extensions.configuration` ganha a chave opcional `layout`,
--    restrita a `inbox-em-trilho`; `fn_extensions_configure` revalida a mesma forma.
-- 3. `fn_extensions_finish_install` recusa `contributions.layout` no perfil
--    `connected`, como já recusa card e tema.
--
-- Idempotente. Espelho NO LUGAR nos blocos da 9436 e da 9441 do baseline e no
-- bloco único de `organization_extensions_configuration_check`.
-- ============================================================================

create or replace function public.fn_extensions_permissoes_validas(p_permissions jsonb)
returns boolean language sql immutable set search_path = public, pg_temp as $$
  select p_permissions is not null
    and jsonb_typeof(p_permissions) = 'array'
    and jsonb_array_length(p_permissions) between 1 and 31
    and not exists (
      select 1 from jsonb_array_elements(p_permissions) e
      where jsonb_typeof(e.value) <> 'string'
         or e.value #>> '{}' not in (
              'navigation.tasks', 'navigation.inbox', 'navigation.kanban',
              'navigation.contacts', 'navigation.agenda', 'navigation.radar',
              'theme.apply', 'layout.apply', 'dados.proprios',
              'area.contatos.leitura', 'area.contatos.escrita',
              'area.negocios.leitura', 'area.negocios.escrita',
              'area.conversas.leitura', 'area.conversas.escrita',
              'area.agenda.leitura', 'area.agenda.escrita',
              'area.funis.leitura', 'area.funis.escrita',
              'area.agentes_ia.leitura', 'area.agentes_ia.escrita',
              'area.catalogo.leitura', 'area.catalogo.escrita',
              'area.configuracao.leitura', 'area.configuracao.escrita',
              'area.analise.leitura', 'area.analise.escrita',
              'area.tarefas.leitura', 'area.tarefas.escrita',
              'area.financeiro.leitura', 'area.financeiro.escrita')
    )
    and (select count(distinct e.value) from jsonb_array_elements(p_permissions) e)
        = jsonb_array_length(p_permissions);
$$;

create or replace function public.fn_extensions_finish_install(p_actor uuid, p_operation uuid, p_manifest jsonb, p_sha256 text, p_byte_length integer, p_document text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_op public.extension_operations; v_catalog public.extension_catalogs;
  v_artifact public.extension_artifacts; v_install public.extension_installations; v_current public.extension_artifacts;
  v_previous public.extension_artifacts; v_document_json jsonb; v_active integer := 0;
begin
  perform public.fn_extensions_assert_actor(p_actor);
  perform pg_advisory_xact_lock(255,1);
  perform public.fn_extensions_assert_actor(p_actor);
  select * into v_op from public.extension_operations where id=p_operation for update;
  if not found then raise exception using errcode='P0001',message='extension_operation_not_found'; end if;
  if v_op.kind not in ('install','update') or v_op.actor_id is distinct from p_actor then
    raise exception using errcode='P0001',message='extension_operation_conflict';
  end if;
  -- Sem autoridade após cancel/fail. Resposta perdida de completed segue verificando payload.
  if v_op.status in ('cancelled','failed') then return to_jsonb(v_op) || jsonb_build_object('applied_now', false); end if;
  if p_document is null or octet_length(p_document) not between 1 and 65536
    or octet_length(p_document) is distinct from p_byte_length
    or encode(sha256(convert_to(p_document,'UTF8')),'hex') is distinct from p_sha256 then
    raise exception using errcode='P0001',message='extension_artifact_mismatch';
  end if;
  begin
    v_document_json := p_document::jsonb;
  exception when invalid_text_representation or untranslatable_character or program_limit_exceeded then
    raise exception using errcode='P0001',message='extension_artifact_mismatch';
  end;
  if v_document_json is distinct from p_manifest then
    raise exception using errcode='P0001',message='extension_artifact_mismatch';
  end if;
  if p_sha256 is distinct from v_op.entry->>'sha256' or p_byte_length is distinct from (v_op.entry->>'byte_length')::integer
    or p_manifest is null or jsonb_typeof(p_manifest) <> 'object'
    or not (p_manifest ?& array['format_version','profile','publisher','name','version','license','host_api','permissions','dependencies','data','display','configuration','contributions'])
    or p_manifest - array['format_version','profile','publisher','name','version','license','host_api','permissions','dependencies','data','display','configuration','contributions'] <> '{}'::jsonb
    or exists (select 1 from jsonb_each(p_manifest) e where e.value='null'::jsonb)
    or p_manifest->'format_version' is distinct from '1'::jsonb -- 0611: dois perfis. `declarative` segue igual; `data` declara objetos na chave `data`.
    or p_manifest->>'profile' not in ('declarative','data','connected')
    or jsonb_typeof(p_manifest->'configuration') is distinct from 'object'
    or jsonb_typeof(p_manifest->'contributions') is distinct from 'object'
    or p_manifest->>'publisher' is distinct from v_op.publisher or p_manifest->>'name' is distinct from v_op.name
    or p_manifest->>'version' is distinct from v_op.version
    or p_manifest->'dependencies' <> '[]'::jsonb
    or (p_manifest->>'profile' = 'declarative' and p_manifest->'data' <> '{"mode":"none"}'::jsonb)
    or (p_manifest->>'profile' = 'data' and (
         p_manifest->'data'->>'mode' is distinct from 'declarado'
         or jsonb_typeof(p_manifest->'data'->'objetos') is distinct from 'array'
         or jsonb_array_length(p_manifest->'data'->'objetos') < 1))
    -- 0511: projeta os dois lados sobre as chaves que a ENTRADA do catálogo anuncia. Comparar os
    -- complementos fazia todo campo de vitrine da 0282 (publisher_label, homepage, repository,
    -- tags, published_at) divergir, e nenhuma entrada do catálogo oficial instalava.
    or exists (
      select 1 from unnest(array['publisher','name','version','license','host_api','display','permissions']) k
      where p_manifest->k is distinct from v_op.entry->k
    ) then
    raise exception using errcode='P0001',message='extension_artifact_mismatch';
  end if;
  -- 9436 — perfil `connected` (spec 33). Segundo `if` e não mais uma linha do primeiro: aqui a forma do
  -- manifesto já foi provada (`permissions` é igual ao da entrada, que a admissão validou como array),
  -- então `jsonb_array_elements_text` não corre o risco de errar por tipo antes da recusa.
  -- As mesmas regras de `lib/extensions/manifest.ts`: `connected` só declara permissão de área, não
  -- declara dados, não tem configuração de card nem contribui card ou tema; permissão de área nos
  -- outros perfis é recusada; e a entrada do catálogo tem `service_origin` se, e somente se, o
  -- pacote é `connected` (o endereço do serviço não pode pegar carona em pacote que não é conectado).
  if (p_manifest->>'profile' = 'connected') is distinct from (v_op.entry ? 'service_origin')
    or (p_manifest->>'profile' = 'connected' and (
         exists (select 1 from jsonb_array_elements_text(p_manifest->'permissions') perm where perm not like 'area.%')
         or p_manifest->'data' is distinct from '{"mode":"none"}'::jsonb
         or p_manifest->'configuration' ? 'density'
         or p_manifest->'contributions' ? 'crm_cards'
         or p_manifest->'contributions' ? 'theme'
         or p_manifest->'contributions' ? 'layout'))
    or (p_manifest->>'profile' <> 'connected'
         and exists (select 1 from jsonb_array_elements_text(p_manifest->'permissions') perm where perm like 'area.%')) then
    raise exception using errcode='P0001',message='extension_artifact_mismatch';
  end if;
  if v_op.status='completed' then
    -- Compara com o artefato que ESTA conclusão publicou, não com o ponteiro de agora: um
    -- "desfazer" posterior não pode fazer a repetição acusar pacote adulterado.
    select * into v_artifact from public.extension_artifacts
      where id=coalesce(v_op.result->>'to_artifact_id', v_op.result->'installation'->>'artifact_id')::uuid;
    if not found or v_artifact.manifest is distinct from p_manifest or v_artifact.document is distinct from p_document then
      raise exception using errcode='P0001',message='extension_artifact_mismatch';
    end if;
    return to_jsonb(v_op) || jsonb_build_object('applied_now', false);
  end if;
  if public.fn_extensions_core_update_in_progress() then
    raise exception using errcode='P0001',message='extension_core_update_in_progress';
  end if;
  select * into v_catalog from public.extension_catalogs where id=v_op.catalog_id;
  if v_catalog.revision is distinct from v_op.admission_revision or v_catalog.digest is distinct from v_op.admission_digest then
    raise exception using errcode='P0001',message='extension_catalog_stale';
  end if;
  select * into v_install from public.extension_installations
    where catalog_id=v_op.catalog_id and publisher=v_op.publisher and name=v_op.name for update;
  -- Defesa estrutural: a linha tem de estar na revisão que a preparação viu.
  if v_install.revision is distinct from (v_op.result->>'from_revision')::integer
    or (v_op.kind='update' and v_install.removed_at is not null)
    or (v_op.kind='install' and v_install.id is not null and v_install.removed_at is null) then
    raise exception using errcode='P0001',message='extension_version_changed';
  end if;
  if v_install.id is not null then
    select * into v_current from public.extension_artifacts where id=v_install.artifact_id;
    -- A recusa que a spec v1 prometeu para "quando o contrato admitir outra permissão".
    -- Sem ela, 1.0 -> 1.1 acrescentaria uma porta sem ninguém na organização rever a lista
    -- que a tela existe para mostrar: o furo entra pela porta lateral da própria propriedade
    -- que a lista de permissões garante. Mudar o conjunto de portas é outra extensão.
    if v_op.kind='update' and v_current.id is not null
      and v_current.manifest->'permissions' is distinct from p_manifest->'permissions' then
      raise exception using errcode='P0001',message='extension_permissions_changed';
    end if;
    select * into v_previous from public.extension_artifacts where id=v_install.previous_artifact_id;
    if (v_install.version = v_op.version and v_current.sha256 <> p_sha256)
      or (v_previous.id is not null and v_previous.manifest->>'version' = v_op.version and v_previous.sha256 <> p_sha256) then
      raise exception using errcode='P0001',message='extension_version_conflict';
    end if;
  end if;
  select * into v_artifact from public.extension_artifacts where sha256=p_sha256;
  if found then
    if v_artifact.manifest is distinct from p_manifest or v_artifact.document is distinct from p_document or v_artifact.byte_length <> p_byte_length then
      raise exception using errcode='P0001',message='extension_artifact_mismatch';
    end if;
  else
    insert into public.extension_artifacts(sha256,byte_length,manifest,document) values(p_sha256,p_byte_length,p_manifest,p_document) returning * into v_artifact;
  end if;
  if v_install.id is null then
    insert into public.extension_installations(catalog_id,artifact_id,publisher,name,version,installed_by)
      values(v_op.catalog_id,v_artifact.id,v_op.publisher,v_op.name,v_op.version,p_actor) returning * into v_install;
  elsif v_op.kind='install' then
    -- Reinstalação de uma linha removida: os vínculos NÃO voltam ativos; cada organização decide.
    update public.extension_installations set artifact_id=v_artifact.id, version=v_op.version, previous_artifact_id=null,
      removed_at=null, removed_by=null, installed_by=p_actor, installed_at=now(), revision=revision+1
      where id=v_install.id returning * into v_install;
  else
    update public.extension_installations set previous_artifact_id=artifact_id, artifact_id=v_artifact.id,
      version=v_op.version, revision=revision+1 where id=v_install.id returning * into v_install;
    select count(*)::integer into v_active from public.organization_extensions where installation_id=v_install.id and enabled;
  end if;
  -- 0611 — O EFEITO do perfil `data`, na MESMA transação do recibo.
  if p_manifest->>'profile' = 'data' then
    perform public.fn_modulo_dados_compilar(v_artifact.id);
  end if;
  update public.extension_operations set status='completed',installation_id=v_install.id,
    result=coalesce(v_op.result,'{}'::jsonb) || jsonb_build_object('installation',to_jsonb(v_install),
      'to_artifact_id',v_artifact.id,'to_version',v_op.version,'organizations_active',v_active),
    updated_at=now() where id=p_operation returning * into v_op;
  return to_jsonb(v_op) || jsonb_build_object('applied_now', true);
end $$;

create or replace function public.fn_extensions_configure(p_actor uuid, p_organization uuid, p_installation uuid, p_operation uuid,
  p_expected_revision integer, p_enabled boolean, p_configuration jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_request jsonb := jsonb_build_object('kind','configure','actor',p_actor,'organization',p_organization,
    'installation',p_installation,'expected_revision',p_expected_revision,'enabled',p_enabled,'configuration',p_configuration);
  v_op public.extension_operations; v_link public.organization_extensions; v_config jsonb; v_manifest jsonb;
  v_removed_at timestamptz;
begin
  if p_organization is null or p_operation is null or p_installation is null or p_expected_revision is null
    or p_expected_revision < 0 or p_enabled is null then
    raise exception using errcode='P0001',message='extension_invalid_input';
  end if;
  perform public.fn_extensions_assert_actor(p_actor,p_organization);
  perform pg_advisory_xact_lock(hashtextextended(p_operation::text,255));
  perform public.fn_extensions_assert_actor(p_actor,p_organization);
  select * into v_op from public.extension_operations where id=p_operation;
  if found then
    if v_op.request_fingerprint <> public.fn_extensions_fingerprint(v_request) then
      raise exception using errcode='P0001',message='extension_idempotency_conflict';
    end if;
    return to_jsonb(v_op) || jsonb_build_object('applied_now', false);
  end if;
  perform 1 from public.organizations where id=p_organization for update;
  perform public.fn_extensions_assert_actor(p_actor,p_organization);
  -- FOR SHARE na instalação serializa a ativação com toda troca de ponteiro e com a remoção
  -- (que faz UPDATE na instalação antes dos vínculos). Sem isso, configurar e remover ao mesmo
  -- tempo deixava um vínculo ativo numa extensão removida, que nenhuma tela desativava.
  select i.removed_at, a.manifest into v_removed_at, v_manifest
    from public.extension_installations i join public.extension_artifacts a on a.id=i.artifact_id
    where i.id=p_installation for share of i;
  if not found then raise exception using errcode='P0001',message='extension_installation_not_found'; end if;
  if v_removed_at is not null then raise exception using errcode='P0001',message='extension_removed'; end if;
  select * into v_link from public.organization_extensions where organization_id=p_organization and installation_id=p_installation;
  if coalesce(v_link.revision,0) <> p_expected_revision then
    raise exception using errcode='P0001',message='extension_revision_conflict';
  end if;
  v_config := coalesce(p_configuration,v_link.configuration,v_manifest->'configuration');
  if v_config is null or jsonb_typeof(v_config) <> 'object'
    or not (v_config ?& array['density','show_description']) or v_config - array['density','show_description','theme','layout'] <> '{}'::jsonb
    or v_config->>'density' is null or v_config->>'density' not in ('comfortable','compact')
    or jsonb_typeof(v_config->'show_description') is distinct from 'boolean'
    or (v_config ? 'theme' and (v_config->>'theme' is null or v_config->>'theme' not in ('sage','clay','mist','plum','olive')))
    or (v_config ? 'layout' and (v_config->>'layout' is null or v_config->>'layout' not in ('inbox-em-trilho'))) then
    raise exception using errcode='P0001',message='extension_invalid_input';
  end if;
  if p_enabled and not coalesce(v_link.enabled,false) and
    (select count(*) from public.organization_extensions where organization_id=p_organization and enabled) >= 8 then
    raise exception using errcode='P0001',message='extension_active_limit';
  end if;
  insert into public.organization_extensions(organization_id,installation_id,enabled,configuration,revision,updated_by)
    values(p_organization,p_installation,p_enabled,v_config,p_expected_revision+1,p_actor)
    on conflict (organization_id,installation_id) do update set enabled=excluded.enabled,configuration=excluded.configuration,
      revision=excluded.revision,updated_by=excluded.updated_by,updated_at=now(),
      -- Ativar apaga a marca da remoção; desativar ou mudar a densidade a preserva.
      deactivated_by_removal_at=case when excluded.enabled then null else organization_extensions.deactivated_by_removal_at end
    returning * into v_link;
  -- Módulo conectado (spec 33, F2): só o perfil `connected` tem token. Ativar reserva a vaga (dispara o teto de
  -- 50 por organização: a exceção PT409 sobe e desfaz a ativação inteira); desativar revoga o token do par.
  if v_manifest->>'profile' = 'connected' then
    if p_enabled then
      perform public.fn_extensions_module_token_reserve(p_organization, p_installation);
    else
      perform public.fn_extensions_module_token_revoke(p_organization, p_installation, p_actor);
    end if;
  end if;
  insert into public.extension_operations(id,kind,status,actor_id,organization_id,installation_id,request,request_fingerprint,result)
    values(p_operation,'configure','completed',p_actor,p_organization,p_installation,v_request,
      public.fn_extensions_fingerprint(v_request),jsonb_build_object('organization_extension',to_jsonb(v_link))) returning * into v_op;
  return to_jsonb(v_op) || jsonb_build_object('applied_now', true);
end $$;


alter table public.organization_extensions
  drop constraint if exists organization_extensions_configuration_check;

alter table public.organization_extensions
  add constraint organization_extensions_configuration_check
  check (
    jsonb_typeof(configuration) = 'object'
    and configuration ?& array['density','show_description']
    and configuration - array['density','show_description','theme','layout'] = '{}'::jsonb
    and configuration->>'density' is not null
    and configuration->>'density' in ('comfortable','compact')
    and jsonb_typeof(configuration->'show_description') = 'boolean'
    and (
      not (configuration ? 'theme')
      or configuration->>'theme' in ('sage','clay','mist','plum','olive')
    )
    and (
      not (configuration ? 'layout')
      or configuration->>'layout' in ('inbox-em-trilho')
    )
  );

revoke execute on function public.fn_extensions_permissoes_validas(jsonb) from public, anon, authenticated;
grant execute on function public.fn_extensions_permissoes_validas(jsonb) to service_role;
revoke execute on function public.fn_extensions_finish_install(uuid,uuid,jsonb,text,integer,text) from public, anon, authenticated;
grant execute on function public.fn_extensions_finish_install(uuid,uuid,jsonb,text,integer,text) to service_role;
revoke execute on function public.fn_extensions_configure(uuid,uuid,uuid,uuid,integer,boolean,jsonb) from public, anon, authenticated;
grant execute on function public.fn_extensions_configure(uuid,uuid,uuid,uuid,integer,boolean,jsonb) to service_role;

notify pgrst, 'reload schema';
