-- manifest: **Pedido de exclusão guarda só o id do titular na loja.** A rota `customer-redact` da Nuvemshop gravava em `lgpd_requests.request_payload.customer` o objeto do cliente como veio (e-mail, telefone, documento), e nada o limpava depois: o registro do pedido de exclusão retinha o dado que mandou apagar. A rota passa a gravar só `{ id }` (ou `null` sem id); o worker, que nunca leu e-mail/telefone/documento, reduz `customer` a `{ id }` no update que fecha o pedido; e esta migration reduz `customer` a `{ id }` em TODO pedido `redact` já gravado, em qualquer estado. Idempotente.
-- ============================================================================
-- 9768 — MINIMIZAÇÃO: o pedido de exclusão não guarda o contato do titular.
--
-- Leitores de `request_payload.customer`, conferidos com `git grep -n request_payload`:
-- o worker `workers/lgpd-redact-worker.ts` não lê `customer` (acha o contato
-- por `contact_id`/`external_customer_id`); a rota de detalhe lê `customer.name`,
-- que o corpo do `customers/redact` da Nuvemshop não traz e que tem o contato
-- como primeira fonte. Nenhum leitor perde dado, então vale para pedido aberto
-- também.
--
-- Só `request_type = 'redact'`: o pedido de dados (`data_request`) fica intocado.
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
   -- CASE, não AND: o SQL não garante a ordem do AND, e `- 'id'` num
   -- `customer` nulo (o que a própria limpeza grava) é erro.
   and case when jsonb_typeof(request_payload->'customer') = 'object'
            then (request_payload->'customer') - 'id' <> '{}'::jsonb
            else false end;
