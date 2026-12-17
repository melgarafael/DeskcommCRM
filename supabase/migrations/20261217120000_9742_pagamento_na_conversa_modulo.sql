-- manifest: **Pagamento na conversa vira módulo de TABELA (ADR-0002) e ganha as tabelas do envio e do comprovante (issue #4058, fatia 2).** `link_de_pagamento` sai da lista de módulos por flag e entra para `modulos_instalados`: sem instalar em `/admin/modulos`, as tabelas `pagamento_envios` e `pagamento_comprovantes` não existem. A cobrança usa `cobrancas_avulsas` (migration 9345) estendida com provedor, id da cobrança no provedor, link e valor pago. Cada empresa ainda precisa ligar o uso em `settings.pagamento_na_conversa.ativa`. Prova nas cercas da provisão e nos testes de envio/confirmação.

-- ─── 1. O registro da cobrança ganha os campos do gateway ────────────────────
-- A cobrança continua sendo UMA linha em `cobrancas_avulsas`: o gateway só
-- acrescenta onde ela foi emitida, qual id voltou do provedor, o link que foi
-- para a conversa e quanto foi pago.
alter table public.cobrancas_avulsas
  add column if not exists provedor text
    check (provedor is null or provedor in ('stripe', 'asaas')),
  add column if not exists provedor_cobranca_id text
    check (provedor_cobranca_id is null or char_length(provedor_cobranca_id) between 1 and 200),
  add column if not exists link_url text
    check (link_url is null or (link_url ~ '^https?://' and char_length(link_url) <= 2048)),
  add column if not exists valor_pago_cents bigint
    check (valor_pago_cents is null or valor_pago_cents > 0);

create unique index if not exists cobrancas_avulsas_org_provedor_cobranca_uq
  on public.cobrancas_avulsas (organization_id, provedor, provedor_cobranca_id)
  where provedor_cobranca_id is not null;

comment on column public.cobrancas_avulsas.provedor is
  'Gateway da ORGANIZAÇÃO que emitiu esta cobrança (stripe|asaas). Nulo = cobrança criada sem gateway (migration 9345).';
comment on column public.cobrancas_avulsas.provedor_cobranca_id is
  'Id da cobrança no provedor (ex.: payment do Asaas, checkout session do Stripe). Único por organização e provedor; é por ele que o aviso chega.';
comment on column public.cobrancas_avulsas.link_url is
  'Endereço de pagamento que foi enviado na conversa.';
comment on column public.cobrancas_avulsas.valor_pago_cents is
  'Quanto o provedor confirmou ter recebido, em centavos. Gravado junto com estado = paga pelo serviço.';

-- ─── 2. As tabelas do módulo (ADR-0002) ─────────────────────────────────────
-- Nascem SÓ quando quem administra a instalação instala `link_de_pagamento` em
-- `/admin/modulos`. Nenhuma linha de `create table` fora da provisionadora: é
-- o contrato do `moldeDeProvisionadora` (tests/invariants/provisionadora-de-modulo.test.ts).
create or replace function public.fn_link_de_pagamento_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  create table if not exists public.pagamento_comprovantes (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    -- A cobrança é a dona do comprovante: uma cobrança paga tem um comprovante
    -- anexado pelo aviso do provedor (ou por quem recebeu fora do gateway).
    cobranca_id uuid not null references public.cobrancas_avulsas(id) on delete cascade,
    url text,
    origem text not null default 'gateway',
    created_at timestamptz not null default now(),
    constraint pagamento_comprovantes_origem_valida
      check (origem in ('gateway', 'manual')),
    constraint pagamento_comprovantes_url_valida
      check (url is null or (url ~ '^https?://' and char_length(url) <= 2048)),
    unique (cobranca_id)
  );
  create index if not exists pagamento_comprovantes_org_idx
    on public.pagamento_comprovantes (organization_id);

  create table if not exists public.pagamento_envios (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    cobranca_id uuid not null references public.cobrancas_avulsas(id) on delete cascade,
    conversation_id uuid references public.conversations(id) on delete set null,
    mensagem_id uuid,
    autor_user_id uuid references auth.users(id) on delete set null,
    enviado_em timestamptz not null default now()
  );
  create index if not exists pagamento_envios_org_cobranca_idx
    on public.pagamento_envios (organization_id, cobranca_id);

  -- As duas tabelas são SERVER-ONLY: só o servidor (service_role) lê e escreve;
  -- a sessão não tem privilégio nenhum (envio e comprovante guardam dado de
  -- cobrança e de pagador). RLS ligada com policy restritiva para a sessão,
  -- como no módulo feegow (migration 9725).
  alter table public.pagamento_comprovantes enable row level security;
  alter table public.pagamento_envios enable row level security;
  revoke all on public.pagamento_comprovantes, public.pagamento_envios
    from public, anon, authenticated;
  grant select, insert, update, delete on public.pagamento_comprovantes, public.pagamento_envios
    to service_role;

  -- `create policy <nome>` e `on public.<tabela>` em LINHAS SEPARADAS, de
  -- propósito: o update.sh até a v1.63.0 lê do TEXTO do baseline toda
  -- `create policy … on public.…` de uma linha e cobra que exista no banco —
  -- e estas só existem onde o módulo foi instalado (#1909).
  drop policy if exists pagamento_comprovantes_sem_acesso_de_sessao on public.pagamento_comprovantes;
  create policy pagamento_comprovantes_sem_acesso_de_sessao
    on public.pagamento_comprovantes as restrictive for all to authenticated using (false) with check (false);
  drop policy if exists pagamento_envios_sem_acesso_de_sessao on public.pagamento_envios;
  create policy pagamento_envios_sem_acesso_de_sessao
    on public.pagamento_envios as restrictive for all to authenticated using (false) with check (false);

  perform public.fn_proteger_modulo_provisionado();
end
$f$;

revoke execute on function public.fn_link_de_pagamento_provisionar() from public, anon, authenticated;
grant execute on function public.fn_link_de_pagamento_provisionar() to service_role;

do $reaplicar$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'link_de_pagamento') then
    perform public.fn_link_de_pagamento_provisionar();
  end if;
end $reaplicar$;

-- ─── 3. Quem já tinha a chave da instalação ligada continua ligado ───────────
-- O módulo era por flag (`MODULO_LINK_DE_PAGAMENTO`). A chave deixa de ser lida
-- (MODULOS_OPCIONAIS_POR_FLAG não a contém mais); quem a tinha `ligado` passa
-- para `modulos_instalados` e recebe as tabelas do módulo.
do $migra_chave$
begin
  -- `platform_config` é mais nova que esta migration na cadeia e pode não
  -- existir ainda num banco em install do zero: sem a tabela, ninguém podia ter
  -- ligado a chave por flag, então não há nada a migrar. O `if` é NESTRADO e não
  -- um `and`: o plpgsql prepara a expressão inteira de uma vez, e um `and`
  -- parsearia o `exists` contra tabela que ainda não existe.
  if to_regclass('public.platform_config') is not null then
    if exists (
      select 1 from public.platform_config
      where chave = 'MODULO_LINK_DE_PAGAMENTO' and valor = 'ligado'
    ) then
      insert into public.modulos_instalados (modulo, estado)
      values ('link_de_pagamento', 'ativo')
      on conflict (modulo) do update set estado = 'ativo';
      perform public.fn_link_de_pagamento_provisionar();
    end if;
  end if;
end
$migra_chave$;
