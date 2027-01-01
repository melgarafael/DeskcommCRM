-- manifest: **O Polar entra como quarto provedor de cobrança, no encaixe que já existe.** `cobranca_assinaturas.provedor` e `webhook_events_log_provider_check` ganham `'polar'`, e o índice único `uniq_webhook_events_log_cobranca` passa a cobrir o provedor novo (o `23505` dele é a idempotência do aviso). Alargamento puro de vocabulário: nenhuma linha que passava deixa de passar, nenhum backfill, nenhuma função e nenhuma policy tocadas.
--
-- ── Por que o banco muda ─────────────────────────────────────────────────────
--
-- O adaptador (`lib/cobranca/provedores/polar.ts`) implementa `AdaptadorDeCobranca`
-- e é registrado no ponto único (`lib/cobranca/provedores/index.ts`). O checkout
-- grava `provedor = 'polar'` em `cobranca_assinaturas` e a rota do aviso grava
-- `provider = 'polar'` em `webhook_events_log`: sem os dois CHECKs alargados, os
-- dois INSERTs morrem com 23514. O Polar cobra em dólar e repassa a contas de
-- fora do Brasil, onde Asaas e Efi não chegam.
--
-- ── O que NÃO muda ───────────────────────────────────────────────────────────
--
-- O índice parcial é recriado com a MESMA definição mais `'polar'`; as linhas
-- dos outros provedores continuam cobertas pelo mesmo predicado. `provedor` segue
-- anulável. Nada de coluna nova: `provedor_cliente_id` guarda o id do cliente no
-- Polar (texto, como já era), e o token mora em `platform_config`, cifrado, como
-- o dos outros provedores.
--
-- No `supabase/baseline.sql`, os dois blocos de CHECK e o índice são os MESMOS
-- de sempre, editados no lugar (regra do #159: um bloco por constraint, nunca um
-- bloco novo no fim). Idempotente: `drop constraint if exists` + `add`,
-- `drop index if exists` + `create`. A lista do bloco B é a COMPLETA de hoje
-- (inclusive `'twilio'` da 9732 e `'yampi'` da 9760): uma lista menor apagaria o
-- vocabulário de quem grava depois.
--
-- Gates: tests/invariants/vocabulario-banco-x-typescript.test.ts,
-- tests/invariants/cobranca-webhook-e-avisos.test.ts,
-- tests/unit/baseline-constraint-reconstruida.test.ts.

-- ── A. a assinatura pode ser do Polar ───────────────────────────────────────
alter table public.cobranca_assinaturas
  drop constraint if exists cobranca_assinaturas_provedor_check;
alter table public.cobranca_assinaturas
  add constraint cobranca_assinaturas_provedor_check check (provedor in ('stripe', 'asaas', 'efi', 'polar'));

-- ── B. o arquivo do webhook aceita o aviso do Polar ──────────────────────────
alter table public.webhook_events_log
  drop constraint if exists webhook_events_log_provider_check;
alter table public.webhook_events_log
  add constraint webhook_events_log_provider_check check (provider in (
    'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy',
    'stripe', 'asaas', 'efi', 'polar',
    'telegram', 'twilio',
    'loja_integrada', 'yampi'
  ));

-- ── C. um evento de cobrança, uma linha — inclusive o do Polar ──────────────
-- O id do evento do Polar é o `webhook-id` (Standard Webhooks): a reentrega do
-- mesmo aviso leva o MESMO id e cai neste 23505.
drop index if exists public.uniq_webhook_events_log_cobranca;
create unique index uniq_webhook_events_log_cobranca
  on public.webhook_events_log (provider, external_id)
  where provider in ('stripe', 'asaas', 'efi', 'polar');
