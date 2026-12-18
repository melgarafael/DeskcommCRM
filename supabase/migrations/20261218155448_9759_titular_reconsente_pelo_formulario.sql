-- manifest: **Só o titular desfaz a recusa do atendimento automatizado, por um envio novo do formulário (doc 539, opção A).** Função nova `fn_reconsentir_atendimento_automatizado` (security invoker, só `service_role`), chamada pela rota de captação depois de conferir a assinatura: um envio NOVO da fonte com autorização de IA ligada, completo, com versão do texto, `external_id`, `ai_service_consent: true`, o MESMO telefone que o contato tinha quando recusou (`automated_service.declined_phone`, que `fn_authorize_ai_form_capture` passa a gravar na recusa; recusa sem ele, inclusive toda recusa anterior a esta migration, não é desfeita) e a hora do aceite assinada no corpo (`ai_service_consent_at`, recente e POSTERIOR à `declined_at` da recusa), troca `consent.automated_service` pela concessão e guarda a recusa desfeita em `recusa_anterior`. Recusa sem hora utilizável (`{ granted: false }`, data ilegível) não é desfeita: falha fechada. Não toca `force_human` nem a autorização de IA: a conversa volta ao agente pela devolução de sempre, que deixa de encontrar a recusa. Sem dado reescrito, sem constraint. Idempotente (`create or replace`); espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon.
--
-- A RECUSA GUARDA O TELEFONE QUE O CONTATO TINHA AO RECUSAR (`declined_phone`).
-- Corpo da 0577 com o registro da recusa refeito: o telefone é o da PRIMEIRA
-- recusa e não muda depois. É contra esse telefone que o reaceite do titular
-- pelo formulário é conferido
-- (`fn_reconsentir_atendimento_automatizado`, logo abaixo): recusa sem ele não
-- é desfeita pelo formulário.
create or replace function public.fn_authorize_ai_form_capture(
  p_organization_id uuid, p_source_id uuid, p_lead_id uuid,
  p_contact_id uuid, p_request_id uuid, p_ttl_ms bigint
) returns boolean
language sql security invoker set search_path = ''
as $function$
  with capture as (
        select w.fields, l.external_id from public.webhook_sources s
        join public.crm_leads l on l.organization_id = s.organization_id
          and l.id = p_lead_id and l.contact_id = p_contact_id
          and l.pipeline_id = s.default_pipeline_id and l.source = 'webhook'
          and l.source_metadata ->> 'webhook_source_id' = s.id::text
        join public.crm_pipelines p on p.id = s.default_pipeline_id
          and p.organization_id = s.organization_id
        join public.webhook_lead_captures w on w.organization_id = s.organization_id
          and w.webhook_source_id = s.id and w.lead_id = l.id and w.contact_id = p_contact_id
        where s.id = p_source_id and s.organization_id = p_organization_id
          and s.is_active and s.kind = 'lead_capture' and s.authorize_ai_on_capture
          and s.secret_encrypted is not null
          and w.outcome = 'criado' and w.request_id = p_request_id
          and w.received_at > now() - interval '5 minutes'
          and w.fields ->> 'submission_status' = 'completed'
          and jsonb_typeof(w.fields -> 'ai_service_consent_version') = 'string'
          and length(trim(w.fields ->> 'ai_service_consent_version')) between 1 and 120
  ), revoked as (
    -- A RECUSA explícita NÃO exige external_id: revogar e travar para humano é o
    -- lado seguro, e vale mesmo num envio sem identidade estável.
    update public.contacts c
    set ai_authorized_at = null, ai_authorized_reason = null, force_human = true,
        -- (9759) `declined_phone` é da PRIMEIRA recusa e não muda depois (nem quando
        -- era nulo ou ausente); `declined_at` só avança se a recusa anterior tinha
        -- hora utilizável. A régua da recusa anterior é a de
        -- `recusouAtendimentoAutomatizado` (lib/lgpd/recusa-registrada.ts).
        consent = jsonb_set(
          case when jsonb_typeof(c.consent) = 'object' then c.consent else '{}'::jsonb end,
          '{automated_service}',
          case when jsonb_typeof(c.consent -> 'automated_service') = 'object'
               then c.consent -> 'automated_service' else '{}'::jsonb end
          || jsonb_build_object('source', 'formulario:' || p_source_id::text)
          || case
               when jsonb_typeof(c.consent) is distinct from 'object'
                 or coalesce(jsonb_typeof(c.consent -> 'automated_service'), 'null') = 'null'
                 or (jsonb_typeof(c.consent -> 'automated_service') = 'object'
                     and c.consent -> 'automated_service' -> 'granted' is not distinct from 'true'::jsonb
                     and coalesce(c.consent -> 'automated_service' -> 'declined_at', 'null'::jsonb)
                           in ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb))
                 then jsonb_build_object('declined_at', now(), 'declined_phone', c.phone_number)
               when jsonb_typeof(c.consent #> '{automated_service,declined_at}') = 'string'
                and c.consent #>> '{automated_service,declined_at}'
                      ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$'
                 then jsonb_build_object('declined_at', now())
               else '{}'::jsonb
             end)
    where c.id = p_contact_id and c.organization_id = p_organization_id
      and exists (select 1 from capture where fields -> 'ai_service_consent' = 'false'::jsonb)
    returning c.id
  ), authorized as (
    update public.contacts c
    set ai_authorized_at = now(),
        ai_authorized_reason = 'formulario:' || p_source_id::text || ':' || p_lead_id::text
    where c.id = p_contact_id and c.organization_id = p_organization_id
      -- Concede a quem nunca foi autorizado e RENOVA só autorização VENCIDA.
      -- Autorização vigente não é regravada.
      and (c.ai_authorized_at is null
        or (p_ttl_ms > 0 and c.ai_authorized_at < now() - p_ttl_ms * interval '1 millisecond'))
      and not c.force_human and not c.is_blocked and not c.is_anonymized and not c.is_personal
      and c.blocked_at is null and c.anonymized_at is null
      and c.is_merged_into is null and c.merged_at is null
      and c.phone_number ~ '^\+[1-9][0-9]{7,14}$'
      and nullif(c.consent #>> '{marketing,declined_at}', '') is null
      and nullif(c.consent #>> '{automated_service,declined_at}', '') is null
      and not exists (
        select 1 from public.conversations v
        where v.organization_id = c.organization_id and v.contact_id = c.id
          and v.status <> 'closed'
          and (v.assigned_to_user_id is not null or v.assignee_kind = 'human'
            or v.last_handoff_at is not null or v.bot_silenced_until > now())
      )
      -- Conceder ou renovar exige external_id. O HMAC prova a assinatura do corpo;
      -- quem barra a repetição é a idempotência por external_id (o reenvio vira
      -- captação 'duplicado', não 'criado'), e não a idade do corpo.
      and exists (select 1 from capture where fields -> 'ai_service_consent' = 'true'::jsonb
        and length(btrim(external_id)) > 0)
    returning c.id
  ) select exists(select 1 from authorized);
$function$;
revoke execute on function public.fn_authorize_ai_form_capture(uuid, uuid, uuid, uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.fn_authorize_ai_form_capture(uuid, uuid, uuid, uuid, uuid, bigint) to service_role;

-- Doc de decisão 539, opção A: a recusa do atendimento automatizado é um ato do
-- titular, e quem a desfaz é ele, respondendo SIM à mesma pergunta num envio NOVO
-- do formulário de captação. A equipe não tem porta para isso: a função é só do
-- servidor (a rota de captação a chama depois de conferir a assinatura do envio).
--
-- A régua do envio é a da CONCESSÃO de `fn_authorize_ai_form_capture` (fonte
-- ativa com a opção ligada e segredo, captação `criado` deste pedido há menos de
-- 5 minutos, envio completo com versão do texto, `external_id` não vazio), mais:
--
-- 1. O TELEFONE do envio (`captured_phone`) é o telefone que o contato tinha
--    QUANDO RECUSOU (`automated_service.declined_phone`, gravado por todo
--    escritor de recusa) e é o telefone de hoje. Recusa sem telefone gravado —
--    quem recusou sem ter telefone na ficha, e toda recusa anterior a esta
--    versão — não é desfeita pelo formulário. Isto garante que o envio fala do
--    MESMO número com que a pessoa recusou, não que quem preencheu é o dono dele.
-- 2. A HORA DO ACEITE vem no corpo assinado (`ai_service_consent_at`, data e
--    hora com fuso): recente (5 minutos para trás, 1 para a frente, folga de
--    relógio) e POSTERIOR à recusa. A ordem entre aceite e recusa é a das horas
--    que o formulário assinou, nunca a da chegada.
-- 3. A recusa precisa ter hora utilizável (`declined_at` em texto de data e hora
--    com fuso). Sem ela — `{ granted: false }` da edição do contato, data
--    ilegível — falha fechado: a recusa fica.
--
-- A régua da recusa é a de `recusouAtendimentoAutomatizado`
-- (lib/lgpd/recusa-registrada.ts): com a finalidade presente, só a concessão
-- explícita (`granted: true`, sem `declined_at`) não é recusa.
--
-- O efeito é SÓ o registro: `automated_service` vira a concessão, e a recusa
-- desfeita fica guardada em `recusa_anterior`. A trava de atendimento humano
-- (`force_human`) e a autorização de IA não são tocadas: a conversa volta ao
-- agente pela devolução de sempre (botão, encerramento, prazo), que deixa de
-- encontrar a recusa. `ai_opt_out` (sempre atendimento humano) segue mandando.
create or replace function public.fn_reconsentir_atendimento_automatizado(
  p_organization_id uuid, p_source_id uuid, p_lead_id uuid,
  p_contact_id uuid, p_request_id uuid
) returns boolean
language sql security invoker set search_path = ''
as $function$
  -- MATERIALIZED: a conversão da hora do aceite roda só na linha que passou
  -- pelo filtro (formato conferido), nunca numa captação qualquer da organização.
  with capture as materialized (
        select w.captured_phone, (w.fields ->> 'ai_service_consent_at')::timestamptz as aceite_em
        from public.webhook_sources s
        join public.crm_leads l on l.organization_id = s.organization_id
          and l.id = p_lead_id and l.contact_id = p_contact_id
          and l.pipeline_id = s.default_pipeline_id and l.source = 'webhook'
          and l.source_metadata ->> 'webhook_source_id' = s.id::text
          and length(btrim(l.external_id)) > 0
        join public.crm_pipelines p on p.id = s.default_pipeline_id
          and p.organization_id = s.organization_id
        join public.webhook_lead_captures w on w.organization_id = s.organization_id
          and w.webhook_source_id = s.id and w.lead_id = l.id and w.contact_id = p_contact_id
        where s.id = p_source_id and s.organization_id = p_organization_id
          and s.is_active and s.kind = 'lead_capture' and s.authorize_ai_on_capture
          and s.secret_encrypted is not null
          and w.outcome = 'criado' and w.request_id = p_request_id
          and w.received_at > now() - interval '5 minutes'
          and w.fields ->> 'submission_status' = 'completed'
          and jsonb_typeof(w.fields -> 'ai_service_consent_version') = 'string'
          and length(trim(w.fields ->> 'ai_service_consent_version')) between 1 and 120
          and w.fields -> 'ai_service_consent' = 'true'::jsonb
          and jsonb_typeof(w.fields -> 'ai_service_consent_at') = 'string'
          and w.fields ->> 'ai_service_consent_at'
                ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$'
  ), reconsented as (
    update public.contacts c
    set consent = jsonb_set(c.consent, '{automated_service}', jsonb_build_object(
          'granted', true, 'granted_at', now(),
          'source', 'formulario:' || p_source_id::text,
          'recusa_anterior', c.consent -> 'automated_service'))
    from capture
    where c.id = p_contact_id and c.organization_id = p_organization_id
      and not c.is_anonymized and c.anonymized_at is null
      and c.is_merged_into is null and c.merged_at is null
      and jsonb_typeof(c.consent) = 'object'
      and coalesce(jsonb_typeof(c.consent -> 'automated_service'), 'null') <> 'null'
      and not (
        jsonb_typeof(c.consent -> 'automated_service') = 'object'
        and c.consent -> 'automated_service' -> 'granted' is not distinct from 'true'::jsonb
        and coalesce(c.consent -> 'automated_service' -> 'declined_at', 'null'::jsonb)
              in ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
      )
      and capture.captured_phone = c.phone_number
      and jsonb_typeof(c.consent #> '{automated_service,declined_phone}') = 'string'
      and capture.captured_phone = c.consent #>> '{automated_service,declined_phone}'
      and capture.aceite_em between now() - interval '5 minutes' and now() + interval '1 minute'
      and capture.aceite_em > case
        when jsonb_typeof(c.consent #> '{automated_service,declined_at}') = 'string'
         and c.consent #>> '{automated_service,declined_at}'
               ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$'
          then (c.consent #>> '{automated_service,declined_at}')::timestamptz
        end
    returning c.id
  ) select exists(select 1 from reconsented);
$function$;
revoke execute on function public.fn_reconsentir_atendimento_automatizado(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_reconsentir_atendimento_automatizado(uuid, uuid, uuid, uuid, uuid) to service_role;
