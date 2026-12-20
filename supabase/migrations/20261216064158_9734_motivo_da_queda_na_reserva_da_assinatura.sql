-- manifest: Grava em `llm_calls.motivo_da_queda` por que a chamada caiu na reserva da assinatura (#6304). Coluna opcional `text`, aditiva e idempotente (`add column if not exists`), sem backfill: nula em toda linha fora da queda. Valores escritos pelo seam (`limite_de_uso`, `token_expirado`, `sem_autorizacao`, `falha_do_provedor`, `erro_de_pedido`, `rede`); a frase de gente fica na aplicação. Espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon; nenhuma linha nova no MANIFEST.md — a descrição mora aqui.
-- A linha de sucesso de quem caiu da assinatura trocava `provider` mas mantinha a
-- origem da escolha original, então a aba Execuções e GET /api/v1/ai/runs não
-- conseguiam mostrar que a chamada foi para a reserva nem por quê. A origem
-- própria (`reserva_da_assinatura`) entra no mesmo PR; esta coluna guarda o motivo
-- classificado por `decidirQuedaDoProvedor`.
alter table public.llm_calls
  add column if not exists motivo_da_queda text;

comment on column public.llm_calls.motivo_da_queda is
  'Por que a chamada caiu na reserva da assinatura (limite_de_uso, token_expirado, sem_autorizacao, falha_do_provedor, erro_de_pedido, rede); nulo quando não houve queda.';

notify pgrst, 'reload schema';
