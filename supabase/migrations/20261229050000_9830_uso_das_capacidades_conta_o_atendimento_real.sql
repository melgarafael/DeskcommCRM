-- manifest: **O uso das capacidades do agente passa a contar os atendimentos reais (#484).** `fn_agent_tool_usage` e `fn_agent_tool_usage_por_termo` ligavam a chamada ao agente só por `api_audit_log.request_id = ai_agent_runs.id`, e o turno do WhatsApp registra com o id do job e não cria linha em `ai_agent_runs`: o painel contava apenas os testes. O elo passa a ser `metadata.actor_id`, que o registro já guarda; o elo antigo continua valendo para os registros que só têm ele. Assinatura e colunas não mudam.
--
-- QUEM ESCREVE `metadata.actor_id` (lib/mcp/audit.ts)
-- ---------------------------------------------------
-- Atendimento, Operador e teste da versão montam o contexto no mesmo lugar
-- (`buildMcpTurnTools`), com `actor.id` = id do agente. A ligação de voz faz
-- igual. O runtime anterior gravava ali o id do RUN: essas linhas continuam
-- entrando pelo elo por `request_id`, e a chamada que casa pelos dois conta uma
-- vez só (`ai_agent_runs.id` é chave primária, o join não multiplica linha).
--
-- CUSTO
-- -----
-- O audit continua cortado por organização, ação e janela, com os índices que já
-- existem (`idx_audit_action_time`, `idx_audit_org_time`). O lado dos runs segue
-- restrito ao agente e à janela (`ai_agent_runs_agent_idx`). Sem índice novo, pela
-- razão medida na 0103: `api_audit_log` recebe escrita de toda mutação da API.
--
-- A janela vale pela data da CHAMADA. A folga de 1 hora no run só impede que um
-- teste iniciado na fronteira seja contado como atendimento real.

create or replace function public.fn_agent_tool_usage(
  p_organization_id uuid,
  p_agent_id        uuid,
  p_since           timestamptz
)
returns table (
  tool_name  text,
  total      bigint,
  falhas     bigint,
  em_teste   bigint,
  ultima_vez timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    a.metadata->>'tool_name'                                         as tool_name,
    count(*)::bigint                                                 as total,
    count(*) filter (where a.metadata->>'success' = 'false')::bigint as falhas,
    count(*) filter (where r.is_dry_run)::bigint                     as em_teste,
    max(a.created_at)                                                as ultima_vez
  from public.api_audit_log a
  left join public.ai_agent_runs r
    on  a.request_id      = r.id::text
    and r.organization_id = p_organization_id
    and r.agent_id        = p_agent_id
    and r.started_at     >= p_since - interval '1 hour'
  where a.organization_id = p_organization_id
    and a.action          = 'mcp.tool_called'
    and a.created_at     >= p_since
    and a.metadata->>'tool_name' is not null
    and (
      r.id is not null
      or (a.metadata->>'actor_type' = 'ai_agent' and a.metadata->>'actor_id' = p_agent_id::text)
    )
  group by 1
$$;

revoke execute on function public.fn_agent_tool_usage(uuid, uuid, timestamptz)
  from public, anon;
grant execute on function public.fn_agent_tool_usage(uuid, uuid, timestamptz)
  to authenticated, service_role;

comment on function public.fn_agent_tool_usage(uuid, uuid, timestamptz) is
  'Uso das capacidades (tools MCP) de um agente: total, falhas, quantos vieram de execução de teste e a última vez. A chamada é do agente por metadata.actor_id (atendimento, teste e ligação) ou por request_id = ai_agent_runs.id (registros antigos); em_teste vem de ai_agent_runs.is_dry_run.';

create or replace function public.fn_agent_tool_usage_por_termo(
  p_organization_id uuid,
  p_agent_id        uuid,
  p_since           timestamptz
)
returns table (
  tool_name  text,
  termo      text,
  total      bigint,
  falhas     bigint,
  ultima_vez timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    a.metadata->>'tool_name'                                         as tool_name,
    a.metadata->>'termo'                                             as termo,
    count(*)::bigint                                                 as total,
    count(*) filter (where a.metadata->>'success' = 'false')::bigint as falhas,
    max(a.created_at)                                                as ultima_vez
  from public.api_audit_log a
  left join public.ai_agent_runs r
    on  a.request_id      = r.id::text
    and r.organization_id = p_organization_id
    and r.agent_id        = p_agent_id
    and r.started_at     >= p_since - interval '1 hour'
  where a.organization_id = p_organization_id
    and a.action          = 'mcp.tool_called'
    and a.created_at     >= p_since
    and a.metadata->>'tool_name' is not null
    and a.metadata->>'termo'     is not null
    and (
      r.id is not null
      or (a.metadata->>'actor_type' = 'ai_agent' and a.metadata->>'actor_id' = p_agent_id::text)
    )
  group by 1, 2
$$;

revoke execute on function public.fn_agent_tool_usage_por_termo(uuid, uuid, timestamptz)
  from public, anon;
grant execute on function public.fn_agent_tool_usage_por_termo(uuid, uuid, timestamptz)
  to authenticated, service_role;

comment on function public.fn_agent_tool_usage_por_termo(uuid, uuid, timestamptz) is
  'Uso das capacidades (tools MCP) de um agente agrupado POR TERMO declarado pela tool (metadata.termo): total, falhas e a última vez. Mesmo elo com o agente de fn_agent_tool_usage.';

notify pgrst, 'reload schema';
