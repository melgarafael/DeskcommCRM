-- manifest: a Loja Integrada entra como PROVEDOR PRÓPRIO (issue #5315), no mesmo molde da Nuvemshop (#5439). Duas listas fechadas precisam conhecê-la, e as duas são de vocabulário FECHADO com check: `tenant_integrations_provider_check` (a integração da loja não pode existir como 'nuvemshop'/'vtex'/'shopify' — o webhook procura por provider = 'loja_integrada') e `webhook_events_log_provider_check` (a trilha do aviso recebido, cujo provider também é fechado; sem 'loja_integrada' o INSERT da trilha recebe 23514 e o aviso entra sem registro). `orders_external_provider_check` NÃO entra: a doutrina da #2442 é não crescer a lista de provedores nativos de `orders` a cada plataforma — o pedido da Loja Integrada grava como `external`, com `payload.platform = 'loja_integrada'` e `external_id` prefixado, e a chave natural `(organization_id, external_provider, external_id)` continua única. BLOCOS SEPARADOS de propósito: cada `add` recria uma constraint diferente, e um drop+add do mesmo nome em bloco único é o padrão do repo quando UM passo pode falhar e deixar a tabela sem guarda — aqui os quatro valores anteriores de `webhook_events_log` e os três de `tenant_integrations` são preservados, só acrescentando o novo. Idempotente: `drop constraint if exists` antes do `add`.
alter table public.tenant_integrations
  drop constraint if exists tenant_integrations_provider_check;
alter table public.tenant_integrations
  add constraint tenant_integrations_provider_check check (provider in (
    'nuvemshop', 'vtex', 'shopify', 'loja_integrada'
  ));

alter table public.webhook_events_log
  drop constraint if exists webhook_events_log_provider_check;
alter table public.webhook_events_log
  add constraint webhook_events_log_provider_check check (provider in (
    'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy', 'stripe', 'asaas', 'efi',
    'telegram', 'loja_integrada'
  ));
