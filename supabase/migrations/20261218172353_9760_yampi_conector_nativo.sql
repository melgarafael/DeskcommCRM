-- manifest: Conector nativo da Yampi (#5853, de @DevZcastle) — aceita 'yampi' em orders, tenant_integrations e webhook_events_log e cria índice único parcial por organização para a idempotência do receptor. As listas são as finais da cadeia mais 'yampi' (a de orders vem da 0623; a de tenant_integrations, da 9714; a de webhook_events_log, da 9732): o carimbo fica acima delas para que nenhuma reconstrua a constraint depois sem o valor. Cada troca vai num bloco `do`: o drop e o add acontecem juntos ou nenhum acontece. Alargamento puro, sem backfill. Idempotente; no baseline, o valor entra nos blocos únicos 0151, 0623 e 9714 e só o índice ganha bloco próprio.

do $yampi_conector_nativo$
begin
  alter table public.orders
    drop constraint if exists orders_external_provider_check,
    add constraint orders_external_provider_check check (external_provider in (
      'nuvemshop', 'vtex', 'shopify', 'yampi', 'external'
    ));

  alter table public.tenant_integrations
    drop constraint if exists tenant_integrations_provider_check,
    add constraint tenant_integrations_provider_check check (provider in (
      'nuvemshop', 'vtex', 'shopify', 'loja_integrada', 'yampi'
    ));

  alter table public.webhook_events_log
    drop constraint if exists webhook_events_log_provider_check,
    add constraint webhook_events_log_provider_check check (provider in (
      'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy', 'telegram', 'twilio',
      'stripe', 'asaas', 'efi', 'loja_integrada', 'yampi'
    ));
end
$yampi_conector_nativo$;

create unique index if not exists uniq_webhook_events_log_yampi
  on public.webhook_events_log (organization_id, external_id)
  where provider = 'yampi' and external_id is not null;
