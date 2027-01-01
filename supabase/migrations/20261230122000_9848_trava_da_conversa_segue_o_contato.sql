-- manifest: **A trava de atendimento humano da conversa é sempre recalculada a partir do contato.** O gatilho `trg_conversa_calcula_trava_do_contato` passa a disparar em `before insert or update of contact_id, contato_trava_humano`: qualquer edição que cite `conversations.contato_trava_humano` tem o valor recalculado de `contacts.force_human or contacts.is_blocked`, e nenhuma edição o desliga (ou liga) por fora do contato. O escritor legítimo (`fn_contato_atualiza_trava_nas_conversas`) continua ligando e desligando o bit, porque grava o mesmo valor que o recálculo lê. Prova em `tests/invariants/trava-da-conversa-segue-o-contato.test.ts`.
--
-- Idempotente: `drop trigger if exists` + `create trigger`. A função não muda
-- (a última definição é a da 0658, com o `set plan_cache_mode` da 9680). Sem id
-- de tenant. Espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon.

drop trigger if exists trg_conversa_calcula_trava_do_contato on public.conversations;
create trigger trg_conversa_calcula_trava_do_contato
  before insert or update of contact_id, contato_trava_humano on public.conversations
  for each row execute function public.fn_conversa_calcula_trava_do_contato();
