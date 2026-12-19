-- manifest: **Pedido de exclusão concluído guarda só o id do titular na loja.** A rota `customer-redact` da Nuvemshop gravava em `lgpd_requests.request_payload.customer` o objeto do cliente como veio (e-mail, telefone, documento), e nada o limpava depois: o registro do pedido de exclusão retinha o dado que mandou apagar. A rota passa a gravar só `{ id }` quando acha o contato; sem contato, guarda `{ id, email, phone }` para o worker tentar de novo, e o worker reduz a `{ id }` ao fechar o pedido (`completed`/`failed`). Documento nunca é gravado. Esta migration reduz `customer` a `{ id }` nos pedidos `redact` JÁ concluídos (`status = 'completed'`); pedidos em curso ficam como estão e são alcançados pela reaplicação do baseline no próximo `update.sh` depois de concluírem. Idempotente.
-- ============================================================================
-- 9768 — MINIMIZAÇÃO: o pedido de exclusão concluído não guarda o contato do titular.
--
-- Leitores de `request_payload.customer`, conferidos com `git grep -n request_payload`:
-- o worker `workers/lgpd-redact-worker.ts` lê só `email` e `phone` (para achar
-- o contato que a rota não achou), e só enquanto o pedido está aberto; a rota
-- de detalhe lê `customer.name`, que o corpo do `customers/redact` da Nuvemshop
-- não traz. Pedido concluído não volta ao worker, então nada mais lê o resto.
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
   -- CASE, não AND: o SQL não garante a ordem do AND, e `- 'id'` num
   -- `customer` nulo (o que a própria limpeza grava) é erro.
   and case when jsonb_typeof(request_payload->'customer') = 'object'
            then (request_payload->'customer') - 'id' <> '{}'::jsonb
            else false end;
