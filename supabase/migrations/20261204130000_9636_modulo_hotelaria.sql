-- manifest: **Hotelaria vira MÓDULO OPCIONAL `hotelaria` (doc 450, plano 2026-12-03-hotelaria): hotéis, resorts e pousadas recebem reservas de qualquer PMS.** Nenhuma tabela nasce aqui: as três tabelas (`hotelaria_propriedades`, `hotelaria_reservas`, `hotelaria_recebimentos`) nascem só em `fn_hotelaria_provisionar()`, quando o administrador da instalação instala o módulo em Administração › Módulos (ADR-0002). RLS ligada, a sessão lê só a própria organização e nunca o segredo, a credencial nem a amostra do webhook; só o servidor escreve. LGPD: anonimizar um contato apaga as observações das reservas dele e a amostra capturada da organização (gatilho `trg_hotelaria_redigir_titular`). A gravação da reserva e a emissão dos eventos de automação acontecem numa transação só (`fn_hotelaria_gravar_reserva`, com troca condicionada pela `updated_at`), para o hóspede nunca receber mensagem em dobro nem perder a que lhe cabe. Sem o módulo instalado, nada disto existe e nada roda.
--
-- Desenho: docs/superpowers/specs/2026-12-03-hotelaria-design.md. Plano: T1 de
-- docs/superpowers/plans/2026-12-03-hotelaria.md.
--
-- Por que a sessão lê a propriedade por COLUNA, e não por tabela: no Postgres o
-- privilégio de tabela vence o de coluna — `grant select on <tabela>` seguido de
-- `revoke select (segredo_cifrado) on <tabela>` NÃO esconde a coluna. Por isso a
-- sessão recebe `select` só nas colunas listadas abaixo. Coluna nova nesta
-- tabela precisa entrar na lista, senão a tela não a lê (falha fechada).
--
-- Por que o contato e a reserva do recibo são FK COMPOSTA e o negócio, o funil e
-- o número são FK simples: `contacts` já tem `uq_contacts_org_id` e a reserva é
-- do módulo; `crm_leads`, `crm_pipelines` e `channel_sessions` não têm chave
-- (organization_id, id), e criá-la aqui seria a provisionadora mexendo no núcleo
-- (ADR-0002 D4). Quem grava o negócio é `fn_hotelaria_gravar_reserva`, que
-- confere a organização dele; funil e número são conferidos pela rota da tela.
--
-- `fn_hotelaria_gravar_reserva(p_org, p_propriedade, p_reserva, p_esperado, p_eventos)`:
--   * `p_reserva` é a LINHA INTEIRA da reserva, com os nomes das colunas
--     (external_id, contact_id, lead_id, status, chegada, saida, adultos,
--     criancas, quarto, tipo_de_quarto, valor_total_cents, valor_em_aberto_cents, currency,
--     canal, observacoes, versao_externa, checkin_em, checkout_em, cancelada_em);
--     chave ausente grava nulo (ou o padrão da coluna);
--   * `p_esperado` nulo = só insere; não nulo = só atualiza se a `updated_at`
--     gravada for exatamente essa. Perdeu a troca → `{"conflito": true}` e nenhum
--     evento sai;
--   * `p_eventos` é uma lista de `{tipo, contact_id, payload}`; `tipo` só no
--     vocabulário `hotelaria.*` e `contact_id` só da própria organização —
--     a função não é uma porta para emitir evento qualquer do núcleo. O
--     `payload.reserva_id` de cada evento é sempre o id da linha gravada.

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
    channel_session_id, adaptador, path_token, mapeamento, etapa_por_status, capturando_amostra,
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

-- Gravação atômica da reserva + eventos de automação (decisão L10 do plano).
-- `record`/jsonb, nunca `%rowtype`: compila sem as tabelas (ADR-0002 D7).
create or replace function public.fn_hotelaria_gravar_reserva(
  p_org uuid, p_propriedade uuid, p_reserva jsonb, p_esperado timestamptz, p_eventos jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_id uuid;
  v_updated timestamptz;
  v_evento jsonb;
  v_eventos jsonb := coalesce(p_eventos, '[]'::jsonb);
begin
  if to_regclass('public.hotelaria_reservas') is null then
    raise exception using errcode = '22023', message = 'hotelaria_nao_instalada';
  end if;
  if p_org is null or p_propriedade is null or p_reserva is null
     or jsonb_typeof(p_reserva) <> 'object' or jsonb_typeof(v_eventos) <> 'array' then
    raise exception using errcode = '22023', message = 'hotelaria_entrada_invalida';
  end if;
  if (p_reserva->>'lead_id') is not null and not exists (
       select 1 from public.crm_leads l
        where l.id = (p_reserva->>'lead_id')::uuid and l.organization_id = p_org) then
    raise exception using errcode = '23503', message = 'hotelaria_lead_de_outra_organizacao';
  end if;
  for v_evento in select e from jsonb_array_elements(v_eventos) as t(e) loop
    if coalesce(v_evento->>'tipo', '') !~ '^hotelaria\.[a-z_]{1,60}$' then
      raise exception using errcode = '22023', message = 'hotelaria_evento_fora_do_vocabulario';
    end if;
    if not exists (select 1 from public.contacts c
                    where c.id = (v_evento->>'contact_id')::uuid and c.organization_id = p_org) then
      raise exception using errcode = '23503', message = 'hotelaria_contato_de_outra_organizacao';
    end if;
  end loop;

  if p_esperado is null then
    insert into public.hotelaria_reservas (
      organization_id, propriedade_id, external_id, contact_id, lead_id, status, chegada, saida,
      adultos, criancas, quarto, tipo_de_quarto, valor_total_cents, valor_em_aberto_cents, currency, canal,
      observacoes, versao_externa, checkin_em, checkout_em, cancelada_em
    ) values (
      p_org, p_propriedade, p_reserva->>'external_id', (p_reserva->>'contact_id')::uuid,
      (p_reserva->>'lead_id')::uuid, p_reserva->>'status', (p_reserva->>'chegada')::date,
      (p_reserva->>'saida')::date, (p_reserva->>'adultos')::smallint, (p_reserva->>'criancas')::smallint,
      p_reserva->>'quarto', p_reserva->>'tipo_de_quarto', (p_reserva->>'valor_total_cents')::bigint,
      (p_reserva->>'valor_em_aberto_cents')::bigint, coalesce(p_reserva->>'currency', 'BRL'), p_reserva->>'canal',
      p_reserva->>'observacoes', (p_reserva->>'versao_externa')::timestamptz,
      (p_reserva->>'checkin_em')::timestamptz, (p_reserva->>'checkout_em')::timestamptz,
      (p_reserva->>'cancelada_em')::timestamptz
    )
    on conflict (organization_id, propriedade_id, external_id) do nothing
    returning id, updated_at into v_id, v_updated;
  else
    update public.hotelaria_reservas set
      contact_id = (p_reserva->>'contact_id')::uuid,
      lead_id = (p_reserva->>'lead_id')::uuid,
      status = p_reserva->>'status',
      chegada = (p_reserva->>'chegada')::date,
      saida = (p_reserva->>'saida')::date,
      adultos = (p_reserva->>'adultos')::smallint,
      criancas = (p_reserva->>'criancas')::smallint,
      quarto = p_reserva->>'quarto',
      tipo_de_quarto = p_reserva->>'tipo_de_quarto',
      valor_total_cents = (p_reserva->>'valor_total_cents')::bigint,
      valor_em_aberto_cents = (p_reserva->>'valor_em_aberto_cents')::bigint,
      currency = coalesce(p_reserva->>'currency', 'BRL'),
      canal = p_reserva->>'canal',
      observacoes = p_reserva->>'observacoes',
      versao_externa = (p_reserva->>'versao_externa')::timestamptz,
      checkin_em = (p_reserva->>'checkin_em')::timestamptz,
      checkout_em = (p_reserva->>'checkout_em')::timestamptz,
      cancelada_em = (p_reserva->>'cancelada_em')::timestamptz,
      updated_at = clock_timestamp()
     where organization_id = p_org and propriedade_id = p_propriedade
       and external_id = p_reserva->>'external_id' and updated_at = p_esperado
    returning id, updated_at into v_id, v_updated;
  end if;

  if v_id is null then
    return jsonb_build_object('conflito', true);
  end if;

  for v_evento in select e from jsonb_array_elements(v_eventos) as t(e) loop
    -- O `reserva_id` do evento é sempre o da linha gravada AQUI: a reserva nova
    -- só ganha id nesta transação, e quem chama não tem como sabê-lo antes.
    perform public.emit_event(v_evento->>'tipo', 'contact', (v_evento->>'contact_id')::uuid,
      (case when jsonb_typeof(v_evento->'payload') = 'object' then v_evento->'payload' else '{}'::jsonb end)
        || jsonb_build_object('reserva_id', v_id), '{}'::jsonb, p_org);
  end loop;

  return jsonb_build_object('reserva_id', v_id, 'updated_at', v_updated);
end;
$fn$;
revoke execute on function public.fn_hotelaria_gravar_reserva(uuid, uuid, jsonb, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.fn_hotelaria_gravar_reserva(uuid, uuid, jsonb, timestamptz, jsonb)
  to service_role;

-- LGPD: anonimizar o contato apaga as observações das reservas dele (texto livre
-- que o PMS manda) e a amostra capturada da organização (pode conter o titular e
-- é transitória). O vínculo `contact_id` fica: o contato anonimizado continua
-- existindo como "Cliente Anonimizado #N", e a estadia sem dado pessoal é dado
-- do negócio (datas, quarto, valores).
create or replace function public.fn_hotelaria_redigir_titular()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if not (new.is_anonymized and not old.is_anonymized)
     or to_regclass('public.hotelaria_reservas') is null then
    return new;
  end if;
  update public.hotelaria_reservas set observacoes = null
    where organization_id = new.organization_id and contact_id = new.id and observacoes is not null;
  update public.hotelaria_propriedades set amostra = null, amostra_em = null, capturando_amostra = false
    where organization_id = new.organization_id and amostra is not null;
  return new;
end;
$f$;
revoke execute on function public.fn_hotelaria_redigir_titular() from public, anon, authenticated, service_role;
drop trigger if exists trg_hotelaria_redigir_titular on public.contacts;
create trigger trg_hotelaria_redigir_titular after update of is_anonymized on public.contacts
  for each row execute function public.fn_hotelaria_redigir_titular();

do $reaplicar$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'hotelaria') then
    perform public.fn_hotelaria_provisionar();
  end if;
end $reaplicar$;

notify pgrst, 'reload schema';
