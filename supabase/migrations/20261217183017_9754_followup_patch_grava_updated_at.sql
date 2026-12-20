-- manifest: **`fn_followup_patch` passa a gravar o `updated_at` que o motor envia no patch (#6507).** O `applyResult` do motor monta TODO patch de inscrição com `updated_at: clock().toISOString()` (lib/followup/engine.ts), mas o UPDATE da função SQL listava só status, nó, relógios de fila, tentativas, erro, passos, desfecho, motivo, conclusão e plano de tempo — `updated_at` era descartado sem erro. Com a coluna parada no instante da criação, a guarda de piso da reatividade (`acordarPorInbound`, lib/followup/reactivity.ts, compara o `sent_at` do inbound com `e.updated_at`) deixava uma mensagem ANTERIOR à espera acordá-la: inscrição criada 13:48:23, mensagem 13:48:37, `wait_started` 13:48:39 (updated_at continua 13:48:23), retry do `message.received` 13:48:56 grava `inbound_woke` e a espera de 3h termina em 18 s. Agora o UPDATE inclui `updated_at=patched.updated_at`: patch que traz a chave grava o instante enviado pelo motor, e patch sem a chave herda `current.updated_at` pelo `jsonb_populate_record` (o wake que de propósito não toca o campo segue igual). Corpo idêntico à última definição vigente (migration 0245), assinatura, `search_path`, `security definer` e grants inalterados. Idempotente (`create or replace`); espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon. Prova em `tests/invariants/followup-patch-grava-updated-at.test.ts`. Refs #6507.
--
-- O DEFEITO, MEDIDO NA MAIN @ 96e34905da
--
-- 1. `lib/followup/engine.ts:1716-1722` (createSupabaseAdminClient.updateEnrollment)
--    chama `fn_followup_patch` com `p_patch`, e `applyResult` monta o patch com
--    `updated_at: clock().toISOString()` (ex.: :922, :961). O mesmo vale para o
--    adapter pg puro (`createPgAdminClient`, lib/followup/turn-bridge.ts:476-486).
-- 2. A última definição da função na main (migration 0245) atualizava
--    `status, current_node_id, next_eval_at, claimed_until, attempts, last_error,
--    steps_taken, outcome, cancel_reason, completed_at, timing_plan` — e NENHUMA
--    linha com `updated_at`. O valor chegava em `patched.updated_at` e era jogado
--    fora sem erro.
-- 3. `acordarPorInbound` (lib/followup/reactivity.ts:605-616) usa `e.updated_at`
--    como piso: `inboundEhDestaPergunta(enviadaEm, e.updated_at)` = `enviadaEm >=
--    update_at` (lib/followup/aplicar-inbound.ts). Com a coluna velha, a mensagem
--    anterior à espera passa na guarda e grava `inbound_woke`.
--
-- A ESCOLHA DO CONSERTO
--
-- Só o UPDATE muda: `updated_at=patched.updated_at` entra na lista de colunas.
-- `jsonb_populate_record(current, p_patch)` já preenche `patched.updated_at` com
-- `current.updated_at` quando a chave não vem no patch, então o comportamento de
-- quem NÃO envia o campo (o wake de `acordarPorInbound`, que de propósito não
-- toca `updated_at` para não fazer a mensagem que acordou a espera parecer
-- anterior à pergunta) fica exatamente o de antes.
--
-- Fica de fora desta fatia o ponto 2 do corpo da issue (o piso do nó `wait` em
-- `pisoDoInboundDaEspera`, lib/followup/node-handlers.ts:510): o nó `wait` não
-- tem `match_reply`, e o teste de regressão desta migration não o exige — a
-- guarda do wake já usa `e.updated_at`, que agora é gravado.

create or replace function public.fn_followup_patch(p_org uuid,p_id uuid,p_revision bigint,p_patch jsonb)
returns bigint language plpgsql security definer set search_path=public as $$
declare current public.followup_enrollments; patched public.followup_enrollments; contact uuid;
begin
 select contact_id into contact from public.followup_enrollments where id=p_id and organization_id=p_org;
 if not found then raise exception 'followup_stale' using errcode='P0001'; end if;
 perform public.fn_service_lock(p_org,contact);
 select * into current from public.followup_enrollments where id=p_id and organization_id=p_org for update;
 if current.contact_id is distinct from contact or current.revision is distinct from p_revision then raise exception 'followup_stale' using errcode='P0001'; end if;
 if p_patch->>'status' in ('active','waiting_reply') and current.appointment_revision is not null and not public.fn_appointment_enrollment_current(p_org,p_id,current.current_node_id) then raise exception 'followup_stale' using errcode='P0001'; end if;
 select * into patched from jsonb_populate_record(current,p_patch);
 update public.followup_enrollments set status=patched.status,current_node_id=patched.current_node_id,next_eval_at=patched.next_eval_at,
  claimed_until=patched.claimed_until,attempts=patched.attempts,last_error=patched.last_error,steps_taken=patched.steps_taken,
  outcome=patched.outcome,cancel_reason=patched.cancel_reason,completed_at=patched.completed_at,timing_plan=patched.timing_plan,
  updated_at=patched.updated_at
 where organization_id=p_org and id=p_id returning revision into p_revision;
 return p_revision;
end; $$;
revoke all on function public.fn_followup_patch(uuid,uuid,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.fn_followup_patch(uuid,uuid,bigint,jsonb) to service_role;
