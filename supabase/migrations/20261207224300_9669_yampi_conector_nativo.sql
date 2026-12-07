-- Conector nativo da Yampi (e checkouts BR): aceita 'yampi' em
-- `orders.external_provider`, `tenant_integrations.provider` e
-- `webhook_events_log.provider`.
--
-- Idempotente: drop + add dentro de bloco DO único, preservando 'external' e os
-- demais provedores já existentes.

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
      'waha', 'nuvemshop', 'yampi', 'generic'
    ));
end
$yampi_conector_nativo$;
