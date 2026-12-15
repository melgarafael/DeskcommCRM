-- manifest: Provisiona configuração cifrada e recibos do módulo opcional Feegow (#4783).
create or replace function public.fn_feegow_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  create table if not exists public.feegow_conexoes (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    ativa boolean not null default true,
    segredo_cifrado text not null,
    agenda jsonb not null,
    agente_pode_agendar boolean not null default false,
    primary key (organization_id, id)
  );
  create unique index if not exists feegow_conexoes_ativa_por_org
    on public.feegow_conexoes (organization_id) where ativa;
  create table if not exists public.feegow_recibos (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    connection_id uuid not null,
    contact_id uuid not null,
    profissional_id bigint not null,
    dia date not null,
    horario time not null,
    protocolo bigint,
    selecao jsonb,
    fuso text,
    estado text not null default 'enviando' check (estado in ('enviando', 'incerto', 'confirmado')),
    criado_em timestamptz not null default now(),
    foreign key (organization_id, connection_id) references public.feegow_conexoes(organization_id, id),
    foreign key (organization_id, contact_id) references public.contacts(organization_id, id) on delete cascade,
    unique (organization_id, profissional_id, dia, horario)
  );
  create unique index if not exists feegow_recibos_em_revisao
    on public.feegow_recibos (organization_id, connection_id, contact_id)
    where estado in ('enviando', 'incerto');
  create table if not exists public.feegow_cadastros (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    connection_id uuid not null,
    contact_id uuid not null,
    paciente_id bigint,
    primary key (organization_id, connection_id, contact_id),
    foreign key (organization_id, connection_id) references public.feegow_conexoes(organization_id, id),
    foreign key (organization_id, contact_id) references public.contacts(organization_id, id) on delete cascade
  );
  alter table public.feegow_cadastros enable row level security;
  revoke all on public.feegow_cadastros from public, anon, authenticated;
  grant select, insert, update, delete on public.feegow_cadastros to service_role;
  alter table public.feegow_conexoes enable row level security;
  alter table public.feegow_recibos enable row level security;
  revoke all on public.feegow_conexoes, public.feegow_recibos from public, anon, authenticated;
  grant select, insert, update, delete on public.feegow_conexoes, public.feegow_recibos to service_role;

  -- Recibos contêm dados de atendimento. A leitura passa pela aplicação.
  drop policy if exists feegow_recibos_sem_acesso_de_sessao on public.feegow_recibos;
  create policy feegow_recibos_sem_acesso_de_sessao
    on public.feegow_recibos as restrictive for all to authenticated using (false) with check (false);

  perform public.fn_proteger_modulo_provisionado();
end;
$f$;
revoke execute on function public.fn_feegow_provisionar() from public, anon, authenticated;
grant execute on function public.fn_feegow_provisionar() to service_role;

-- A rotação guarda a identidade antiga para os recibos e não conserva a credencial antiga.
create or replace function public.fn_feegow_rotacionar_conexao(
  p_organization_id uuid, p_id_atual uuid, p_agenda jsonb,
  p_segredo_cifrado text, p_agente_pode_agendar boolean
) returns void language plpgsql security invoker set search_path = public, pg_temp as $f$
begin
  if p_id_atual is not null then
    update public.feegow_conexoes
      set ativa = false, segredo_cifrado = '', agenda = '{}'::jsonb, agente_pode_agendar = false
      where organization_id = p_organization_id and id = p_id_atual and ativa;
    if not found then
      raise exception 'A conexão mudou durante a edição' using errcode = 'PT409';
    end if;
  end if;
  insert into public.feegow_conexoes (organization_id, agenda, segredo_cifrado, agente_pode_agendar)
    values (p_organization_id, p_agenda, p_segredo_cifrado, p_agente_pode_agendar);
end;
$f$;
revoke execute on function public.fn_feegow_rotacionar_conexao(uuid, uuid, jsonb, text, boolean) from public, anon, authenticated;
grant execute on function public.fn_feegow_rotacionar_conexao(uuid, uuid, jsonb, text, boolean) to service_role;

create or replace function public.fn_feegow_redigir()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if to_regclass('public.feegow_recibos') is not null then
    delete from public.feegow_recibos where organization_id = new.organization_id and contact_id = new.id;
  end if;
  if to_regclass('public.feegow_cadastros') is not null then
    delete from public.feegow_cadastros where organization_id = new.organization_id and contact_id = new.id;
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_feegow_redigir() from public, anon, authenticated, service_role;
drop trigger if exists trg_feegow_redigir on public.contacts;
create trigger trg_feegow_redigir after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_feegow_redigir();
