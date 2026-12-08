-- manifest: Conector nativo da Yampi — aceita 'yampi' em orders, tenant_integrations e webhook_events_log e cria índice único parcial por organização para idempotência do receptor.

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
      'nuvemshop', 'vtex', 'shopify', 'yampi'
    ));

  alter table public.webhook_events_log
    drop constraint if exists webhook_events_log_provider_check,
    add constraint webhook_events_log_provider_check check (provider in (
      'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy',
      'stripe', 'asaas', 'efi', 'telegram', 'yampi'
    ));
end
$yampi_conector_nativo$;

create unique index if not exists uniq_webhook_events_log_yampi
  on public.webhook_events_log (organization_id, external_id)
  where provider = 'yampi' and external_id is not null;
