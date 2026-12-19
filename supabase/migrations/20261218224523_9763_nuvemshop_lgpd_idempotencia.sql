-- 9763 — A REENTREGA DO WEBHOOK LGPD DO NUVEMSHOP CRIA PEDIDO LGPD DUPLICADO
-- manifest: **Idempotência dos webhooks LGPD do Nuvemshop (issue #6446).** Dedupe das linhas históricas de `webhook_events_log` do provedor (fica a mais antiga por `(organization_id, provider, event_type, external_id)`) e índice único parcial `uniq_webhook_events_log_nuvemshop` nessas mesmas colunas, `where provider = 'nuvemshop'` — as três rotas LGPD passam a tratar o `23505` (linha `processed` na janela de reentrega responde 200 sem refazer; linha `received` com a entrega anterior em curso responde 503; fora disso, refaz o trabalho na MESMA linha). Renumerada de 9742 (colidia com outro PR aberto). Gates: `app/api/v1/webhooks/nuvemshop/*/route.test.ts` e `tests/invariants/lgpd-webhook-nuvemshop-idempotente.test.ts`.
--
-- ── A causa ───────────────────────────────────────────────────────────────────
-- O Nuvemshop exige 200 em até 3s e reentrega por até 48h — e os corpos LGPD
-- (`customer/redact`, `store/redact`, `customer/data_request`) não trazem
-- `event_id`. As rotas gravavam o ponteiro em `webhook_events_log` com status
-- `received` e NUNCA o fechavam, e nenhuma restrição única impedia a segunda
-- linha: cada reentrega inseria um ponteiro novo e criava um `lgpd_requests`
-- novo para o mesmo titular (ou, no `store/redact`, outro pedido `tenant`)
-- além de reemitir `lgpd.redact_received` — o evento de apagar dados, duas
-- vezes. No `customer/data_request` a chave derivada só misturava
-- `store_id + customer.id`, então um pedido LEGÍTIMO novo do mesmo titular,
-- meses depois, era tratado como repetição do primeiro.
--
-- ─── Por que deduplicar ANTES de criar o índice ─────────────────────────────
-- O índice não nasce sobre linhas que já o violam. Linhas de reentrega já
-- gravadas são exatamente o bug: apagá-las aqui é corrigir o arquivo, e fica
-- a mais antiga (a primeira entrega — a que o pedido LGPD real seguiu).
-- Linhas sem `organization_id`, `event_type` ou `external_id` ficam de fora:
-- NULL não conflita em índice único, então não participam nem do dedupe nem
-- da restrição.

with duplicatas as (
  select id,
         row_number() over (
           partition by organization_id, provider, event_type, external_id
           order by received_at asc, id asc
         ) as entrega
  from public.webhook_events_log
  where provider = 'nuvemshop'
    and organization_id is not null
    and event_type is not null
    and external_id is not null
)
delete from public.webhook_events_log
where id in (select id from duplicatas where entrega > 1);

-- O mesmo predicado das rotas: o par (org, provedor) + tipo + chave externa.
-- Parcial em `provider = 'nuvemshop'` porque o formato da chave externa é por
-- provedor — a da cobrança (`uniq_webhook_events_log_cobranca`, migration
-- 0601) vive no mesmo contrato e não pode colidir.
create unique index if not exists uniq_webhook_events_log_nuvemshop
  on public.webhook_events_log (organization_id, provider, event_type, external_id)
  where provider = 'nuvemshop';

comment on index uniq_webhook_events_log_nuvemshop is
  'Idempotência dos webhooks LGPD do Nuvemshop (#6446): a reentrega de linha `processed` na janela é ack (200); com a entrega anterior em curso, 503; fora disso refaz o trabalho na mesma linha.';
