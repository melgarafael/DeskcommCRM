-- manifest: **A mesma entrega LGPD da Nuvemshop não cria mais dois pedidos de titular (#6446).** `webhook_events_log` ganha o índice único parcial `uniq_webhook_events_log_nuvemshop` em `(organization_id, provider, event_type, external_id)` com `where provider = 'nuvemshop'`; as três rotas LGPD passam a consultar a chave antes de gravar e a gravar o log depois do pedido. Sem coluna, função ou policy nova; espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon, e nenhuma linha nova no MANIFEST.md.
--
-- As três rotas LGPD da Nuvemshop (`customer/redact`, `customer/data_request`
-- e `store/redact`) confiavam no `23505` do insert em `webhook_events_log`,
-- mas o único índice único da tabela (`uniq_webhook_events_log_cobranca`)
-- cobria só os provedores de cobrança. O `external_id` derivado por HMAC de
-- `store_id` + `customer.id` (e `data_request.id` no pedido de dados) já é
-- igual nas duas entregas; faltava o índice que fizesse a chave valer para a
-- Nuvemshop. Sem ele, repetir o mesmo POST criava duas linhas no log, dois
-- pedidos em `lgpd_requests` e — nas rotas que emitem — dois eventos
-- `lgpd.redact_received` para o worker.
--
-- O índice é parcial de propósito: os demais provedores preservam o índice
-- de cobrança e o `idx_webhook_events_external_id` não único. A chave é a
-- mesma que as rotas LGPD usam na consulta de duplicidade antes de gravar.
create unique index if not exists uniq_webhook_events_log_nuvemshop
  on public.webhook_events_log (organization_id, provider, event_type, external_id)
  where provider = 'nuvemshop';

notify pgrst, 'reload schema';
