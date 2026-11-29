-- manifest: Motivo de encerramento da conversa (modelo do Umbler Talk). `conversation_close_reasons`: catálogo da organização (nome único por organização, ativo/inativo, ordem), escrita só pela rota manager+. `conversation_close_records`: o motivo de CADA encerramento, um por episódio (organização + conversa + `service_revision`) — a reabertura sobe a revisão e o motivo antigo deixa de ser o atual sozinho, sem tocar em `fn_service_inbound`, e o histórico fica para métrica. Zero motivos ativos = encerrar como hoje. Leitura pela RLS da organização; o registro só é visível a quem vê a conversa. Sem função nova.
create table if not exists public.conversation_close_reasons (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name            text not null check (char_length(btrim(name)) between 1 and 60),
  is_active       boolean not null default true,
  sort_order      integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);

create unique index if not exists conversation_close_reasons_org_name_unique
  on public.conversation_close_reasons (organization_id, lower(btrim(name)));

create table if not exists public.conversation_close_records (
  organization_id   uuid not null references public.organizations(id) on delete cascade,
  conversation_id   uuid not null references public.conversations(id) on delete cascade,
  service_revision  bigint not null,
  reason_id         uuid not null,
  closed_by_user_id uuid references auth.users(id) on delete set null,
  created_at        timestamptz not null default now(),
  primary key (organization_id, conversation_id, service_revision),
  -- Motivo não se apaga: desativa. A FK sem cascata impede que o histórico
  -- perca a explicação de um encerramento.
  foreign key (organization_id, reason_id)
    references public.conversation_close_reasons (organization_id, id)
);

create index if not exists conversation_close_records_reason
  on public.conversation_close_records (organization_id, reason_id, created_at desc);

alter table public.conversation_close_reasons enable row level security;
alter table public.conversation_close_records enable row level security;

revoke all on public.conversation_close_reasons, public.conversation_close_records
  from public, anon, authenticated, service_role;
grant select on public.conversation_close_reasons, public.conversation_close_records to authenticated;
grant select, insert, update, delete
  on public.conversation_close_reasons, public.conversation_close_records to service_role;

drop policy if exists tenant_isolation_conversation_close_reasons_select on public.conversation_close_reasons;
create policy tenant_isolation_conversation_close_reasons_select on public.conversation_close_reasons
  for select to authenticated
  using (organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin());

-- O registro só aparece a quem VÊ a conversa: o `exists` roda sob a RLS de
-- `conversations`, então o modo de visibilidade da organização vale aqui também.
drop policy if exists tenant_isolation_conversation_close_records_select on public.conversation_close_records;
create policy tenant_isolation_conversation_close_records_select on public.conversation_close_records
  for select to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and exists (
      select 1 from public.conversations c
       where c.id = conversation_close_records.conversation_id
         and c.organization_id = conversation_close_records.organization_id
    )
  );

comment on table public.conversation_close_reasons is
  'Motivos de encerramento da organização (migration 9591). Nome único por organização (lower/btrim). Escrita só pelas rotas /api/v1/settings/close-reasons (manager+). Com motivo ativo, encerrar pela tela exige escolher um.';
comment on table public.conversation_close_records is
  'O motivo de cada encerramento (migration 9591): um por episódio (organization_id, conversation_id, service_revision). Escrito pelo servidor depois do encerramento.';

notify pgrst, 'reload schema';
