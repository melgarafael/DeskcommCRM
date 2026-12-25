-- manifest: comando_da_conversa pergunta pelo número uma vez por consulta (Inbox: contagem da Fila de 546 ms para poucas dezenas); regra igual, guardada só durante a consulta.
-- Migration 9797. Idempotente: só create or replace, comment, revoke/grant e notify.

-- ─── a pergunta pelo NÚMERO, uma vez por consulta ──────────────────────────
-- `comando_da_conversa` é campo calculado: a PostgREST o avalia UMA VEZ POR
-- CONVERSA. Para cada uma que sairia `automatico`, ele perguntava de novo se a
-- organização tem agente no ar e se o número tem quem atenda — perguntas cuja
-- resposta é a mesma para todas as conversas do mesmo número. Medido numa
-- instalação com 1.252 conversas: a contagem da Fila custava 546 ms com a função
-- e 29 ms sem ela; o Inbox pagava isso a cada abertura.
--
-- A regra NÃO muda e continua num lugar só. O que muda é quantas vezes ela é
-- calculada: `fn_automatico_do_numero` guarda a resposta do número durante a
-- consulta em curso, numa variável local da transação cuja marca é o
-- `statement_timestamp()`. A consulta seguinte, mesmo na mesma transação, tem
-- outra marca e pergunta de novo — quem pausa um agente e consulta logo depois
-- vê a resposta nova. O contato só é lido onde a resposta depende dele: canal em
-- pré-go-live com lista de teste preenchida.
--
-- LIMITE: a marca é a da instrução que o CLIENTE mandou. Dentro de uma mesma
-- função plpgsql, `statement_timestamp()` não avança: uma função que alterasse
-- agente, roteador ou canal e depois lesse o comando na mesma chamada veria a
-- resposta guardada. Nenhuma faz isso hoje (quem lê o comando no banco:
-- fn_conversation_assign, fn_definir_carteira_do_cliente e fn_inbox_contagens);
-- quem passar a fazer precisa chamar fn_automatico_do_numero_calcular.
--
-- Respostas de `fn_automatico_do_numero`:
--   sem_agente — a organização não tem agente no ar (o comando diz `ninguem`);
--   nao        — o número não tem quem atenda, ou está em pré-go-live sem lista;
--   sim        — o número tem quem atenda e não há lista de teste a conferir;
--   lista      — pré-go-live com lista: decide o contato (`fn_automatico_da_conversa`).
--
-- `sem_agente` implica `nao` para `fn_automatico_da_conversa`: sem agente no ar na
-- organização, nenhum agente ou roteador do bloco (a) pode atender o número.

create or replace function public.fn_automatico_do_numero_calcular(
  p_organization_id    uuid,
  p_channel_session_id uuid
) returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $numero_calcular$
declare
  v_quem        boolean;
  v_metadata    jsonb;
  v_numeros     jsonb;
  v_identidades jsonb;
begin
  if not public.fn_org_tem_automatico(p_organization_id) then
    return 'sem_agente';
  end if;

  -- (a) HÁ QUEM ATENDA ESTE NÚMERO? O mesmo texto de `fn_automatico_da_conversa`
  -- até a migration 9797.
  select
    exists (
      select 1
        from public.ai_agents a
        join public.ai_agent_versions v on v.id = a.published_version_id
       where a.organization_id = p_organization_id
         and a.archived_at is null
         and a.paused_at is null
         and v.status = 'published'
         and v.channel_session_id = p_channel_session_id
    )
    or exists (
      select 1
        from public.ai_routers r
       where r.organization_id = p_organization_id
         and r.is_active
         and r.channel_session_id = p_channel_session_id
         and (
           exists (
             select 1
               from public.ai_agents fa
               join public.ai_agent_versions fv on fv.id = fa.published_version_id
              where fa.id = r.fallback_agent_id
                and fa.organization_id = p_organization_id
                and fa.archived_at is null
                and fa.paused_at is null
                and fv.status = 'published'
           )
           or exists (
             select 1
               from public.ai_router_members m
               join public.ai_agents ma on ma.id = m.agent_id
               join public.ai_agent_versions mv on mv.id = ma.published_version_id
              where m.router_id = r.id
                and ma.organization_id = p_organization_id
                and ma.archived_at is null
                and ma.paused_at is null
                and mv.status = 'published'
           )
         )
    )
  into v_quem;

  if v_quem is not true then
    return 'nao';
  end if;

  -- (b) O CANAL ESTÁ EM PRÉ-GO-LIVE?
  select s.metadata
    into v_metadata
    from public.channel_sessions s
   where s.id = p_channel_session_id
     and s.organization_id = p_organization_id;

  if v_metadata is null then
    return 'sim';
  end if;
  if coalesce(v_metadata ->> 'ai_gate', '') <> 'allowlist' then
    return 'sim';
  end if;
  if coalesce(v_metadata ->> 'ai_gate_mode', '') <> 'pre_go_live' then
    return 'sim';
  end if;

  v_numeros := v_metadata -> 'ai_test_phone_numbers';
  if v_numeros is null or jsonb_typeof(v_numeros) <> 'array' or jsonb_array_length(v_numeros) = 0 then
    v_numeros := null;
  end if;
  v_identidades := v_metadata -> 'ai_test_social_identities';
  if v_identidades is null or jsonb_typeof(v_identidades) <> 'array' or jsonb_array_length(v_identidades) = 0 then
    v_identidades := null;
  end if;
  if v_numeros is null and v_identidades is null then
    return 'nao';
  end if;
  return 'lista';
end;
$numero_calcular$;

comment on function public.fn_automatico_do_numero_calcular(uuid, uuid)
  is 'A resposta do NÚMERO, calculada: sem_agente | nao | sim | lista. Não chame direto: use fn_automatico_do_numero, que guarda a resposta durante a consulta. Migration 9797.';

revoke execute on function public.fn_automatico_do_numero_calcular(uuid, uuid) from public, anon, authenticated;
grant  execute on function public.fn_automatico_do_numero_calcular(uuid, uuid) to service_role;

create or replace function public.fn_automatico_do_numero(
  p_organization_id    uuid,
  p_channel_session_id uuid
) returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $numero$
declare
  -- Nome válido de variável: prefixo, ponto e um trecho que começa por letra.
  v_chave    text := 'deskcomm_cache.numero_'
                     || replace(coalesce(p_organization_id::text, 'nulo'), '-', '')
                     || '_'
                     || replace(coalesce(p_channel_session_id::text, 'nulo'), '-', '');
  v_marca    text := statement_timestamp()::text || '|';
  v_guardada text := current_setting(v_chave, true);
  v_resposta text;
begin
  if v_guardada is not null and starts_with(v_guardada, v_marca) then
    return substr(v_guardada, length(v_marca) + 1);
  end if;
  v_resposta := public.fn_automatico_do_numero_calcular(p_organization_id, p_channel_session_id);
  -- `true` = local à transação. A marca prende o valor à consulta em curso.
  perform set_config(v_chave, v_marca || v_resposta, true);
  return v_resposta;
end;
$numero$;

comment on function public.fn_automatico_do_numero(uuid, uuid)
  is 'Este número tem quem atenda? sem_agente | nao | sim | lista. Calcula uma vez por número em cada consulta e guarda a resposta numa variável local da transação marcada com statement_timestamp(); a consulta seguinte pergunta de novo. Limite: dentro de uma mesma função plpgsql a marca não avança, e quem alterar agente, roteador ou canal e ler o comando na mesma chamada vê a resposta guardada. Migration 9797.';

revoke execute on function public.fn_automatico_do_numero(uuid, uuid) from public, anon, authenticated;
grant  execute on function public.fn_automatico_do_numero(uuid, uuid) to service_role;

create or replace function public.fn_automatico_da_conversa(
  p_organization_id    uuid,
  p_channel_session_id uuid,
  p_contato_id         uuid
) returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $automatico$
declare
  v_resposta    text;
  v_metadata    jsonb;
  v_numeros     jsonb;
  v_variantes   text[];
  v_numero      text;
  v_telefone    text;
  v_identidades jsonb;
  v_identidade  text;
begin
  -- (a) e o portão do canal: uma vez por número na consulta (migration 9797).
  v_resposta := public.fn_automatico_do_numero(p_organization_id, p_channel_session_id);
  if v_resposta = 'sim' then
    return true;
  end if;
  if v_resposta is distinct from 'lista' then
    return false;
  end if;

  -- (b) pré-go-live com lista: as listas do canal e o contato decidem.
  select s.metadata
    into v_metadata
    from public.channel_sessions s
   where s.id = p_channel_session_id
     and s.organization_id = p_organization_id;

  v_numeros := v_metadata -> 'ai_test_phone_numbers';
  if v_numeros is null or jsonb_typeof(v_numeros) <> 'array' or jsonb_array_length(v_numeros) = 0 then
    v_numeros := null;
  end if;
  v_identidades := v_metadata -> 'ai_test_social_identities';
  if v_identidades is null or jsonb_typeof(v_identidades) <> 'array' or jsonb_array_length(v_identidades) = 0 then
    v_identidades := null;
  end if;
  -- O contato é resolvido AQUI DENTRO, e não no wrapper: `comando_da_conversa`
  -- é campo calculado de conversa e a issue #2739 proíbe subconsulta a
  -- `contacts` por linha (o invariante `o-comando-da-conversa-le-o-bit-do-contato`
  -- mede). E só NESTE ponto: quem chega aqui é a conversa de um canal em
  -- pré-go-live com alguma lista de teste preenchida.
  select ct.phone_number, ct.social_identity
    into v_telefone, v_identidade
    from public.contacts ct
   where ct.id = p_contato_id
     and ct.organization_id = p_organization_id;

  -- Identidade social: igualdade exata, item fora da forma IGNORADO — a mesma
  -- regra de `lerIdentidadesSociaisDeTeste` (zod).
  if v_identidades is not null and v_identidade is not null and btrim(v_identidade) <> '' then
    if exists (
      select 1
        from jsonb_array_elements(v_identidades) as e(item)
       where jsonb_typeof(e.item) = 'string'
         and (e.item #>> '{}') ~ '^(instagram|facebook):[0-9a-fA-F]{24}:[A-Za-z0-9_.-]{1,128}$'
         and (e.item #>> '{}') = btrim(v_identidade)
    ) then
      return true;
    end if;
  end if;

  if v_numeros is null or v_telefone is null or btrim(v_telefone) = '' then
    return false;
  end if;

  v_variantes := public.fn_telefone_variantes(v_telefone);
  if coalesce(array_length(v_variantes, 1), 0) = 0 then
    return false;
  end if;

  for v_numero in select jsonb_array_elements_text(v_numeros) loop
    -- Item inválido é IGNORADO, nunca vira match permissivo — a mesma regra de
    -- `lerNumerosDeTeste` (zod): só telefone com DDI e ao menos 8 dígitos.
    if v_numero ~ '^\+[1-9][0-9 ()-]*$'
       and length(regexp_replace(v_numero, '\D', '', 'g')) >= 8
       and public.fn_telefone_variantes(v_numero) && v_variantes
    then
      return true;
    end if;
  end loop;

  return false;
end;
$automatico$;

comment on function public.fn_automatico_da_conversa(uuid, uuid, uuid)
  is 'Há agente que vai responder ESTA conversa? Espelho SQL do portão do dreno (haQuemAtendaASessao) + pré-go-live (contatoPodeTestar: telefone OU identidade social). A parte do NÚMERO vem de fn_automatico_do_numero, uma vez por consulta (migration 9797); o contato só é lido em canal de pré-go-live com lista. Issues #4012, #2739 e testadores sociais.';

revoke execute on function public.fn_automatico_da_conversa(uuid, uuid, uuid) from public, anon, authenticated;
grant  execute on function public.fn_automatico_da_conversa(uuid, uuid, uuid) to service_role;

create or replace function public.comando_da_conversa(public.conversations)
returns text
language sql
stable
security definer
set search_path = public
as $comando$
  select case
    -- Dono, fim e trava decidem ANTES (`fn_comando_da_conversa`); só o
    -- `automatico` pergunta pelo número, e a pergunta sai uma vez por número
    -- em cada consulta (migration 9797).
    when base.comando <> 'automatico' then base.comando
    else (
      select case numero.resposta
               when 'sem_agente' then 'ninguem'
               when 'sim' then 'automatico'
               when 'lista' then
                 case
                   when public.fn_automatico_da_conversa(
                          $1.organization_id,
                          $1.channel_session_id,
                          $1.contact_id
                        )
                   then 'automatico'
                   else 'aguardando'
                 end
               else 'aguardando'
             end
        from (
          select public.fn_automatico_do_numero(
                   $1.organization_id,
                   $1.channel_session_id
                 ) as resposta
        ) as numero
    )
  end
  from (
    select
      public.fn_comando_da_conversa(
        $1.status,
        $1.assigned_to_user_id,
        $1.bot_silenced_until,
        -- O bit da LINHA (contato_trava_humano), não subconsulta a contacts
        -- (issue #2739).
        $1.contato_trava_humano,
        false,
        now(),
        coalesce($1.is_group, false)
      ) as comando
  ) as base;
$comando$;

comment on function public.comando_da_conversa(public.conversations)
  is 'Campo calculado exposto pelo PostgREST: ?select=comando_da_conversa e ?comando_da_conversa=in.(...). A regra é fn_comando_da_conversa; `automatico` vira `ninguem` sem agente no ar na organização e `aguardando` quando nenhum agente vai responder o número. A pergunta pelo número sai uma vez por número em cada consulta (fn_automatico_do_numero, migration 9797). SECURITY DEFINER desde a 0404 (issue #1571); parâmetro SEM NOME de propósito.';

revoke execute on function public.comando_da_conversa(public.conversations) from public, anon;
grant  execute on function public.comando_da_conversa(public.conversations) to authenticated, service_role;

notify pgrst, 'reload schema';
