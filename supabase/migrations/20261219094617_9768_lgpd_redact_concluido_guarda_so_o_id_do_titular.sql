-- manifest: **Pedido de exclusão concluído guarda só o id do titular na loja.** A rota `customer-redact` da Nuvemshop gravava em `lgpd_requests.request_payload.customer` o objeto do cliente como veio (e-mail, telefone, documento), e nada o limpava depois: o registro do pedido de exclusão retinha o dado que mandou apagar. A rota passa a gravar só `{ id }` (o worker acha o contato por `contact_id`/`external_customer_id` e nunca leu o resto). Esta migration reduz `customer` a `{ id }` nos pedidos `redact` JÁ concluídos (`status = 'completed'`); pedidos em curso ficam como estão e são alcançados pela reaplicação do baseline no próximo `update.sh` depois de concluírem. Idempotente.
-- ============================================================================
-- 9768 — MINIMIZAÇÃO: o pedido de exclusão concluído não guarda o contato do titular.
--
-- Leitores de `request_payload.customer`, conferidos com `git grep -n request_payload`:
-- o worker `workers/lgpd-redact-worker.ts` não lê `customer` (usa `contact_id`,
-- `external_customer_id`, `orders_to_redact`, `store_id`, `progress`, `email` de
-- topo e `execucao`); a rota de detalhe lê só `customer.name`, que o corpo do
-- `customers/redact` da Nuvemshop não traz. Nenhum leitor perde dado.
--
-- Só `request_type = 'redact'` e só `status = 'completed'`: pedido de dados
-- (`data_request`) e pedido ainda em processamento ficam intocados.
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
   and status = 'completed'
   and jsonb_typeof(request_payload->'customer') = 'object'
   and (request_payload->'customer') - 'id' <> '{}'::jsonb;
