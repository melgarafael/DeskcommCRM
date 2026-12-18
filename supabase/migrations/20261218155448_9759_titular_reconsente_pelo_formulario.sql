-- manifest: **Só o titular desfaz a recusa do atendimento automatizado, por um envio novo do formulário (doc 539, opção A).** Função nova `fn_reconsentir_atendimento_automatizado` (security invoker, só `service_role`), chamada pela rota de captação depois de conferir a assinatura: um envio NOVO da fonte com autorização de IA ligada, completo, com versão do texto, `external_id`, `ai_service_consent: true`, o MESMO telefone que o contato já tinha (a rota o casou por esse telefone, `p_casou_pelo_telefone`) e a hora do aceite assinada no corpo (`ai_service_consent_at`, recente e POSTERIOR à `declined_at` da recusa), troca `consent.automated_service` pela concessão e guarda a recusa desfeita em `recusa_anterior`. Recusa sem hora utilizável (`{ granted: false }`, data ilegível) não é desfeita: falha fechada. Não toca `force_human` nem a autorização de IA: a conversa volta ao agente pela devolução de sempre, que deixa de encontrar a recusa. Sem dado reescrito, sem constraint. Idempotente (`create or replace`); espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon.
--
-- Doc de decisão 539, opção A: a recusa do atendimento automatizado é um ato do
-- titular, e quem a desfaz é ele, respondendo SIM à mesma pergunta num envio NOVO
-- do formulário de captação. A equipe não tem porta para isso: a função é só do
-- servidor (a rota de captação a chama depois de conferir a assinatura do envio).
--
-- A régua do envio é a da CONCESSÃO de `fn_authorize_ai_form_capture` (fonte
-- ativa com a opção ligada e segredo, captação `criado` deste pedido há menos de
-- 5 minutos, envio completo com versão do texto, `external_id` não vazio), mais:
--
-- 1. O TELEFONE do envio (`captured_phone`) é o telefone cadastrado do contato,
--    e a rota casou o contato POR ESSE TELEFONE, que ele já tinha antes do envio
--    (`p_casou_pelo_telefone`). Casado pelo e-mail — inclusive quando o envio
--    acabou de gravar o telefone na ficha — não desfaz. Isto garante que o envio
--    fala do MESMO número, não que quem preencheu é o dono do número.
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
  p_contact_id uuid, p_request_id uuid, p_casou_pelo_telefone boolean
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
      and p_casou_pelo_telefone is true
      and capture.captured_phone = c.phone_number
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
revoke execute on function public.fn_reconsentir_atendimento_automatizado(uuid, uuid, uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.fn_reconsentir_atendimento_automatizado(uuid, uuid, uuid, uuid, uuid, boolean) to service_role;
