-- manifest: Direciona negócios ganhos à ação de venda da conta Google do clique, mantendo a conexão global e uma única conversão Purchase por negócio.
-- 9518 — destinos explícitos da venda. A configuração global existente continua
-- sendo a alternativa legada; nenhuma linha é copiada ou ativada na atualização.
-- IDs do Google são identidades externas: autorizar relatório não autoriza envio.

create table if not exists public.google_ads_purchase_destinations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  google_customer_id text not null,
  google_login_customer_id text,
  google_action_id text not null,
  enabled boolean not null default true,
  configured_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint google_ads_purchase_destinations_customer_check
    check (google_customer_id ~ '^[0-9]{10}$'),
  constraint google_ads_purchase_destinations_login_customer_check
    check (google_login_customer_id is null or google_login_customer_id ~ '^[0-9]{10}$'),
  constraint google_ads_purchase_destinations_action_check
    check (google_action_id ~ '^[0-9]{1,32}$')
);

create unique index if not exists google_ads_purchase_destinations_org_customer_uk
  on public.google_ads_purchase_destinations (organization_id, google_customer_id);

comment on table public.google_ads_purchase_destinations is
  'Destinos de Purchase por conta Google do clique. A autorização de conversões é global; cada negócio conserva um único recibo Purchase. Server-side only: RLS sem policy e sem grants de browser.';
comment on column public.google_ads_purchase_destinations.configured_at is
  'Trava de retroatividade para novos envios: muda ao trocar conta, MCC, ação ou reativar o destino. Não modifica o retrato de um envio já iniciado.';
comment on column public.google_ads_purchase_destinations.enabled is
  'Desligado impede novos envios para esta conta, mas conserva a identidade na identificação de múltiplas contas; não habilita fallback para outro destino.';

alter table public.google_ads_purchase_destinations enable row level security;
revoke all on public.google_ads_purchase_destinations from anon, authenticated;
grant select, insert, update, delete on public.google_ads_purchase_destinations to service_role;

drop trigger if exists trg_google_ads_purchase_destinations_updated_at on public.google_ads_purchase_destinations;
create trigger trg_google_ads_purchase_destinations_updated_at
  before update on public.google_ads_purchase_destinations
  for each row execute function public.fn_set_updated_at();

create or replace function public.fn_marcar_configuracao_destino_venda_google()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.configured_at := coalesce(new.configured_at, now());
  elsif new.google_customer_id is distinct from old.google_customer_id
     or new.google_login_customer_id is distinct from old.google_login_customer_id
     or new.google_action_id is distinct from old.google_action_id
     or (new.enabled and not old.enabled) then
    new.configured_at := now();
  else
    new.configured_at := old.configured_at;
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_marcar_configuracao_destino_venda_google() from public, anon, authenticated;
grant execute on function public.fn_marcar_configuracao_destino_venda_google() to service_role;

drop trigger if exists trg_marcar_configuracao_destino_venda_google on public.google_ads_purchase_destinations;
create trigger trg_marcar_configuracao_destino_venda_google
  before insert or update on public.google_ads_purchase_destinations
  for each row execute function public.fn_marcar_configuracao_destino_venda_google();

-- A gravação de pré-envio pode concorrer com outra execução que já recebeu
-- protocolo. Além do destino imutável da 9509, a consulta desse protocolo
-- precisa conservar o valor e a moeda aceitos, nunca os do pré-envio atrasado.
create or replace function public.fn_preservar_conversao_enviada()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.status = 'sent' and new.status <> 'sent' then return old; end if;
  new.event_occurred_at := coalesce(old.event_occurred_at, new.event_occurred_at);
  new.google_action_id := coalesce(old.google_action_id, new.google_action_id);
  if old.google_customer_id is not null then
    new.google_customer_id := old.google_customer_id;
    new.google_login_customer_id := old.google_login_customer_id;
    new.google_api := coalesce(old.google_api, new.google_api);
    new.google_destination_explicit := old.google_destination_explicit;
  elsif old.remote_request_id is not null then
    new.google_customer_id := old.google_customer_id;
    new.google_login_customer_id := old.google_login_customer_id;
    new.google_api := old.google_api;
    new.google_destination_explicit := old.google_destination_explicit;
  end if;
  if old.remote_request_id is not null then
    new.value_cents := old.value_cents;
    new.currency := old.currency;
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_preservar_conversao_enviada() from public, anon, authenticated;
grant execute on function public.fn_preservar_conversao_enviada() to service_role;

notify pgrst, 'reload schema';
