-- manifest: **Pedido de exclusão fechado guarda só o id do titular na loja.** A rota `customer-redact` da Nuvemshop gravava em `lgpd_requests.request_payload.customer` o objeto do cliente como veio (e-mail, telefone, documento), e nada o limpava depois: o registro do pedido de exclusão retinha o dado que mandou apagar. A rota passa a gravar só `{ id }` quando acha o contato; sem contato, guarda `{ id, email, phone }` para o worker tentar de novo, e o worker reduz a `{ id }` ao fechar o pedido (`completed`/`failed`). Documento nunca é gravado. Esta migration reduz `customer` a `{ id }` nos pedidos `redact` JÁ fechados (`status in ('completed','failed')`); pedidos abertos (em curso ou `pending_review`) ficam como estão. Idempotente.
-- ============================================================================
-- 9768 — MINIMIZAÇÃO: o pedido de exclusão fechado não guarda o contato do titular.
--
-- Leitores de `request_payload.customer`, conferidos com `git grep -n request_payload`:
-- o worker `workers/lgpd-redact-worker.ts` não lê `customer` (acha o contato por
-- `contact_id`/`external_customer_id`) e não reabre pedido `completed` nem
-- `failed`; a rota de detalhe lê `customer.name`, que o corpo do
-- `customers/redact` da Nuvemshop não traz. Nenhum leitor perde dado.
--
-- Só `request_type = 'redact'` e só os estados terminais (`completed`, `failed`):
-- pedido de dados (`data_request`) e pedido aberto ficam intocados.
-- `customer` sem `id` vira `null` (a rota grava `null` nesse caso).
-- Reaplicável: a linha já reduzida não casa o filtro.
-- ============================================================================

update public.lgpd_requests
   set request_payload = jsonb_set(
         request_payload,
         '{customer}',
         case when request_payload->'customer' ? 'id'
              then jsonb_build_object('id', request_payload->'customer'->'id')
              else 'null'::jsonb end)
 where request_type = 'redact'
   and status in ('completed', 'failed')
   -- CASE, não AND: o SQL não garante a ordem do AND, e `- 'id'` num
   -- `customer` nulo (o que a própria limpeza grava) é erro.
   and case when jsonb_typeof(request_payload->'customer') = 'object'
            then (request_payload->'customer') - 'id' <> '{}'::jsonb
            else false end;
