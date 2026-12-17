-- manifest: a Loja Integrada entra como PROVEDOR PRÓPRIO (issue #5315, PR #5458 de @webtecnica), no mesmo molde da Nuvemshop (#5439). (1) `tenant_integrations_provider_check` passa a aceitar 'loja_integrada' — o webhook procura a integração por provider = 'loja_integrada'. A troca da constraint vai num bloco `do`: o drop e o add acontecem juntos ou nenhum acontece, e o `update.sh` (sem ON_ERROR_STOP) nunca deixa a tabela sem guarda entre os dois. (2) `webhook_events_log_provider_check` ganha 'loja_integrada' no BLOCO ÚNICO dela no baseline (regra da #159), não aqui embaixo de novo: a migration repete o alargamento para quem aplica a cadeia. (3) A chave da loja é única na instalação: o webhook acha a empresa pelo número da loja (`store_metadata->>'store_id'`), então um número aponta para uma integração só — índice único parcial, com as repetidas desfeitas ANTES (a mais antiga fica; as outras perdem a chave e ficam 'disconnected'). `orders_external_provider_check` NÃO entra: a doutrina da #2442 é não crescer a lista de provedores nativos de `orders` — o pedido grava como `external`, com `payload.platform = 'loja_integrada'` e `external_id` prefixado. Idempotente.
do $migration_9714$
begin
  alter table public.tenant_integrations
    drop constraint if exists tenant_integrations_provider_check;
  alter table public.tenant_integrations
    add constraint tenant_integrations_provider_check check (provider in (
      'nuvemshop', 'vtex', 'shopify', 'loja_integrada'
    ));
end
$migration_9714$;

do $migration_9714_wel$
begin
  alter table public.webhook_events_log
    drop constraint if exists webhook_events_log_provider_check;
  alter table public.webhook_events_log
    add constraint webhook_events_log_provider_check check (provider in (
      'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy', 'stripe', 'asaas', 'efi',
      'telegram', 'loja_integrada'
    ));
end
$migration_9714_wel$;

do $migration_9714_loja$
begin
  with repetidas as (
    select id,
           row_number() over (
             partition by store_metadata->>'store_id'
             order by created_at, id
           ) as ordem
      from public.tenant_integrations
     where provider = 'loja_integrada'
       and store_metadata->>'store_id' is not null
  )
  update public.tenant_integrations t
     set store_metadata = t.store_metadata - 'store_id',
         status = 'disconnected',
         status_reason = 'loja_ja_conectada_em_outra_empresa',
         updated_at = now()
    from repetidas r
   where r.id = t.id
     and r.ordem > 1;

  create unique index if not exists tenant_integrations_loja_integrada_store_key
    on public.tenant_integrations ((store_metadata->>'store_id'))
    where provider = 'loja_integrada';
end
$migration_9714_loja$;
