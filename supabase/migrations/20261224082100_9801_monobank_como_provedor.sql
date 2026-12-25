-- manifest: **Ucrânia: conta monobank da empresa.** `tenant_integrations.provider` passa a aceitar `monobank` (token cifrado do link de pagamento). Só alarga o CHECK. Idempotente; espelho no `baseline.sql`.

-- 9801 — monobank como provedor de integração.

alter table public.tenant_integrations
  drop constraint if exists tenant_integrations_provider_check;

alter table public.tenant_integrations
  add constraint tenant_integrations_provider_check check (provider in (
    'nuvemshop', 'vtex', 'shopify', 'loja_integrada', 'yampi', 'monobank'
  ));
