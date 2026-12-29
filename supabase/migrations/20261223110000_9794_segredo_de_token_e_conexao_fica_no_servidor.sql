-- manifest: **O token de API é escrito só pelo servidor, e o segredo de token e de conexão não sai para a sessão.** `api_tokens` fica com leitura coluna a coluna pela sessão, sem `token_hash`, e sem escrita: as rotas conferem o papel de administrador e gravam pelo cliente de serviço. `calendar_connections`, `external_db_connections`, `voip_trunk_settings` e `webhook_sources` são lidas pela sessão coluna a coluna, menos o que está cifrado. `fn_hotelaria_provisionar()` não concede à sessão o endereço de recebimento do hotel. Escrita das quatro conexões, policies e views `_safe` seguem como estão.

-- O token de API é criado e revogado pelas rotas, que conferem o papel de administrador
-- e gravam pelo cliente de serviço. A sessão lê coluna a coluna, menos o que é segredo.
-- As policies ficam: a de leitura decide a linha.
--
-- ⚠️ REGRA PARA QUEM VEM DEPOIS: coluna nova nestas tabelas leva, na mesma migration e no
-- mesmo bloco do baseline, `grant select (<coluna>) on public.<tabela> to authenticated`.
-- Segredo fica SEM o grant: o nome termina em `_encrypted`, `_iv`, `_tag` ou `_hash`,
-- porque este bloco roda a cada atualização e concede todo o resto.
do $segredo_no_servidor$
declare
  v_tabela text;
  v_sessao_escreve boolean;
  v_colunas text;
begin
  for v_tabela, v_sessao_escreve in values
    ('api_tokens', false), ('calendar_connections', false),
    ('external_db_connections', true), ('voip_trunk_settings', true), ('webhook_sources', true)
  loop
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum)
      into v_colunas
      from pg_attribute a
     where a.attrelid = format('public.%I', v_tabela)::regclass
       and a.attnum > 0
       and not a.attisdropped
       and a.attname !~ '_(encrypted|iv|tag|hash)$';
    execute format('revoke all on table public.%I from public, anon, authenticated', v_tabela);
    execute format('grant select (%s) on public.%I to authenticated', v_colunas, v_tabela);
    if v_sessao_escreve then
      execute format('grant insert, update, delete on table public.%I to authenticated', v_tabela);
    end if;
  end loop;

  revoke all on table public.api_tokens, public.calendar_connections, public.external_db_connections,
    public.voip_trunk_settings, public.webhook_sources from service_role;
  grant select, insert, update, delete on table public.api_tokens, public.calendar_connections,
    public.external_db_connections, public.voip_trunk_settings, public.webhook_sources to service_role;
end
$segredo_no_servidor$;

-- As travas do suporte acompanham o privilégio: tabela sem escrita da sessão não as leva.
do $travas$ begin perform public.fn_aplicar_travas_de_suporte(); end $travas$;

-- Hotelaria: o endereço de recebimento é lido pela rota, que pede `manager`. O corpo é o da
-- provisionadora da 9636, com a lista de colunas da sessão sem `path_token`.
create or replace function public.fn_hotelaria_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  create table if not exists public.hotelaria_propriedades (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    nome text not null check (char_length(nome) between 1 and 120),
    fuso text not null default 'America/Sao_Paulo' check (char_length(fuso) between 1 and 64),
    horario_checkin time,
    horario_checkout time,
    link_de_avaliacao text check (link_de_avaliacao is null
      or (link_de_avaliacao ~ '^https?://' and char_length(link_de_avaliacao) <= 2048)),
    -- O número de WhatsApp que atende este hotel; nulo = escolher ao criar a jornada.
    channel_session_id uuid references public.channel_sessions(id) on delete set null,
    -- O vocabulário dos adaptadores vive no registro TS (lib/hotelaria/adaptadores).
    adaptador text not null default 'universal' check (adaptador ~ '^[a-z][a-z0-9_]{1,40}$'),
    credenciais_cifradas text,
    path_token text not null unique check (char_length(path_token) >= 32),
    segredo_cifrado text not null check (char_length(segredo_cifrado) > 0),
    mapeamento jsonb not null default '{}'::jsonb,
    etapa_por_status jsonb not null default '{}'::jsonb,
    capturando_amostra boolean not null default false,
    amostra jsonb,
    amostra_em timestamptz,
    funil_id uuid references public.crm_pipelines(id) on delete set null,
    ativa boolean not null default true,
    falhas_seguidas integer not null default 0 check (falhas_seguidas >= 0),
    ultimo_recebimento_em timestamptz,
    ultimo_erro text,
    ultimo_erro_em timestamptz,
    ultima_sincronizacao_em timestamptz,
    created_by uuid,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (organization_id, id),
    -- A amostra não sobrevive ao fim da captura (minimiza dado pessoal em repouso).
    constraint hotelaria_propriedades_amostra_so_capturando check (amostra is null or capturando_amostra)
  );
  create index if not exists hotelaria_propriedades_channel_session_idx
    on public.hotelaria_propriedades (channel_session_id) where channel_session_id is not null;
  create index if not exists hotelaria_propriedades_funil_idx
    on public.hotelaria_propriedades (funil_id) where funil_id is not null;

  create table if not exists public.hotelaria_reservas (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    propriedade_id uuid not null,
    external_id text not null check (char_length(external_id) between 1 and 200),
    contact_id uuid,
    lead_id uuid references public.crm_leads(id) on delete set null,
    status text not null check (status in
      ('pendente', 'confirmada', 'hospedada', 'finalizada', 'cancelada', 'nao_compareceu')),
    chegada date not null,
    saida date not null,
    adultos smallint check (adultos >= 0),
    criancas smallint check (criancas >= 0),
    quarto text check (char_length(quarto) <= 200),
    tipo_de_quarto text check (char_length(tipo_de_quarto) <= 200),
    valor_total_cents bigint check (valor_total_cents >= 0),
    -- O valor em aberto que o PMS informa (retrato, não saldo derivado de
    -- lançamentos daqui). Negativo é crédito do hóspede, comum em PMS (decisão L9
    -- do plano). Não se chama `saldo_*`: a cerca de comanda-invariantes-no-schema
    -- recusa coluna de saldo gravado no baseline.
    valor_em_aberto_cents bigint,
    currency char(3) not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
    canal text check (char_length(canal) <= 200),
    observacoes text check (char_length(observacoes) <= 5000),
    versao_externa timestamptz,
    checkin_em timestamptz,
    checkout_em timestamptz,
    cancelada_em timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default clock_timestamp(),
    unique (organization_id, id),
    unique (organization_id, propriedade_id, external_id),
    constraint hotelaria_reservas_saida_depois_da_chegada check (saida >= chegada),
    foreign key (organization_id, propriedade_id)
      references public.hotelaria_propriedades (organization_id, id) on delete cascade,
    foreign key (organization_id, contact_id)
      references public.contacts (organization_id, id) on delete set null (contact_id)
  );
  create index if not exists hotelaria_reservas_chegada_idx
    on public.hotelaria_reservas (organization_id, chegada);
  create index if not exists hotelaria_reservas_saida_idx
    on public.hotelaria_reservas (organization_id, saida);
  create index if not exists hotelaria_reservas_contact_idx
    on public.hotelaria_reservas (organization_id, contact_id);
  create index if not exists hotelaria_reservas_status_idx
    on public.hotelaria_reservas (organization_id, status);
  create index if not exists hotelaria_reservas_lead_idx
    on public.hotelaria_reservas (lead_id) where lead_id is not null;

  -- O recibo de cada entrega, SEM o payload. `chave` (hash da reserva traduzida)
  -- é nula só no recusado: não há reserva traduzida para hashear.
  create table if not exists public.hotelaria_recebimentos (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    propriedade_id uuid not null,
    origem text not null check (origem in ('webhook', 'api', 'sincronizacao', 'teste')),
    chave text check (chave is null or char_length(chave) between 1 and 200),
    estado text not null check (estado in ('processado', 'repetido', 'desatualizado', 'recusado')),
    erro text check (char_length(erro) <= 4000),
    external_id text check (char_length(external_id) <= 200),
    reserva_id uuid,
    recebido_em timestamptz not null default now(),
    constraint hotelaria_recebimentos_chave_so_sem_recusa check ((estado = 'recusado') = (chave is null)),
    foreign key (organization_id, propriedade_id)
      references public.hotelaria_propriedades (organization_id, id) on delete cascade,
    foreign key (organization_id, reserva_id)
      references public.hotelaria_reservas (organization_id, id) on delete set null (reserva_id)
  );
  create unique index if not exists hotelaria_recebimentos_processado_uq
    on public.hotelaria_recebimentos (organization_id, propriedade_id, chave) where estado = 'processado';
  create index if not exists hotelaria_recebimentos_ultimos_idx
    on public.hotelaria_recebimentos (organization_id, propriedade_id, recebido_em desc);
  create index if not exists hotelaria_recebimentos_reserva_idx
    on public.hotelaria_recebimentos (organization_id, reserva_id) where reserva_id is not null;

  alter table public.hotelaria_propriedades enable row level security;
  alter table public.hotelaria_reservas enable row level security;
  alter table public.hotelaria_recebimentos enable row level security;

  -- Tira inclusive o TRUNCATE do default ACL. Só o servidor escreve; a sessão lê
  -- a própria organização. Da propriedade, só as colunas abaixo: segredo,
  -- credencial e amostra (que pode trazer o hóspede) nunca chegam à sessão.
  -- `create policy <nome>` e `on public.<tabela>` em LINHAS SEPARADAS, de
  -- propósito, como em amigo e cadências: o update.sh até a v1.63.0 lê do TEXTO
  -- do baseline toda `create policy … on public.…` de uma linha e cobra que
  -- exista no banco — e estas só existem onde o módulo foi instalado (#1909).
  revoke all on public.hotelaria_propriedades, public.hotelaria_reservas, public.hotelaria_recebimentos
    from public, anon, authenticated, service_role;
  grant select, insert, update, delete on public.hotelaria_propriedades, public.hotelaria_reservas,
    public.hotelaria_recebimentos to service_role;
  grant select on public.hotelaria_reservas, public.hotelaria_recebimentos to authenticated;
  grant select (id, organization_id, nome, fuso, horario_checkin, horario_checkout, link_de_avaliacao,
    channel_session_id, adaptador, mapeamento, etapa_por_status, capturando_amostra,
    amostra_em, funil_id, ativa, falhas_seguidas, ultimo_recebimento_em, ultimo_erro, ultimo_erro_em,
    ultima_sincronizacao_em, created_by, created_at, updated_at)
    on public.hotelaria_propriedades to authenticated;

  drop policy if exists tenant_isolation_hotelaria_propriedades_all on public.hotelaria_propriedades;
  create policy tenant_isolation_hotelaria_propriedades_all
    on public.hotelaria_propriedades
    for all to authenticated using (organization_id in (select public.fn_user_org_ids()));
  drop policy if exists tenant_isolation_hotelaria_reservas_all on public.hotelaria_reservas;
  create policy tenant_isolation_hotelaria_reservas_all
    on public.hotelaria_reservas
    for all to authenticated using (organization_id in (select public.fn_user_org_ids()));
  drop policy if exists tenant_isolation_hotelaria_recebimentos_all on public.hotelaria_recebimentos;
  create policy tenant_isolation_hotelaria_recebimentos_all
    on public.hotelaria_recebimentos
    for all to authenticated using (organization_id in (select public.fn_user_org_ids()));

  perform public.fn_proteger_modulo_provisionado();
end;
$f$;
revoke execute on function public.fn_hotelaria_provisionar() from public, anon, authenticated;
grant execute on function public.fn_hotelaria_provisionar() to service_role;

do $reaplica_hotelaria$
begin
  if exists (select 1 from public.modulos_instalados where modulo = 'hotelaria') then
    perform public.fn_hotelaria_provisionar();
  end if;
end
$reaplica_hotelaria$;

notify pgrst, 'reload schema';
