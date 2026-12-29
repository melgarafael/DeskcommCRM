-- manifest: **Nasce a base do módulo opcional `trabalhadores`: as nove tabelas do trabalhador de IA que lê conversas e entrega relatório** (equipe, rotinas, tarefas, execuções, leituras, relatórios, achados, provas e correções). Só existem depois de `fn_trabalhadores_provisionar()` (ADR-0002); quem não instala não ganha tabela nenhuma. A sessão não lê nem grava em nenhuma delas: o acesso é do servidor. O texto de achados e correções é redigido quando a pessoa é anonimizada, excluída, marcada como contato pessoal ou fundida numa ficha pessoal; as contagens ficam. A tarefa vencida (365 dias por padrão, nunca menos de 90) sai com tudo que pende dela. O módulo ainda não está no catálogo.
create or replace function public.fn_trabalhadores_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  create table if not exists public.trabalhadores_equipe (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    nome text not null,
    papel text not null
      constraint trabalhadores_equipe_papel_check check (papel in ('analista')),
    situacao text not null default 'ativo'
      constraint trabalhadores_equipe_situacao_check check (situacao in ('ativo', 'pausado')),
    created_at timestamptz not null default now(),
    primary key (organization_id, id)
  );
  create table if not exists public.trabalhadores_rotinas (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    trabalhador_id uuid not null,
    pedido text not null,
    periodicidade text not null
      constraint trabalhadores_rotinas_periodicidade_check check (periodicidade in ('diaria', 'semanal')),
    dia_semana smallint
      constraint trabalhadores_rotinas_dia_semana_check check (dia_semana between 0 and 6),
    hora time not null,
    fuso text not null,
    proxima_em timestamptz,
    situacao text not null default 'ativa'
      constraint trabalhadores_rotinas_situacao_check check (situacao in ('ativa', 'pausada')),
    criada_por uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, trabalhador_id)
      references public.trabalhadores_equipe(organization_id, id) on delete cascade,
    constraint trabalhadores_rotinas_dia_da_semanal_check
      check ((periodicidade = 'semanal') = (dia_semana is not null))
  );
  create table if not exists public.trabalhadores_tarefas (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    trabalhador_id uuid not null,
    rotina_id uuid,
    pedido text not null,
    periodo_inicio timestamptz not null,
    periodo_fim timestamptz not null,
    situacao text not null default 'aberta'
      constraint trabalhadores_tarefas_situacao_check check (situacao in ('aberta', 'concluida', 'falhou', 'cancelada')),
    criada_por uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, trabalhador_id)
      references public.trabalhadores_equipe(organization_id, id) on delete cascade,
    -- Só a rotina: sem a lista de colunas, o `set null` alcançaria a empresa também.
    foreign key (organization_id, rotina_id)
      references public.trabalhadores_rotinas(organization_id, id) on delete set null (rotina_id),
    constraint trabalhadores_tarefas_periodo_check check (periodo_fim > periodo_inicio)
  );
  create index if not exists trabalhadores_tarefas_por_data
    on public.trabalhadores_tarefas (created_at);
  create table if not exists public.trabalhadores_execucoes (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    tentativa smallint not null default 1,
    situacao text not null default 'na_fila'
      constraint trabalhadores_execucoes_situacao_check check (situacao in ('na_fila', 'rodando', 'parando', 'concluida', 'falhou', 'cancelada')),
    iniciada_em timestamptz,
    terminada_em timestamptz,
    -- Código, nunca frase: frase poderia citar a conversa.
    motivo_falha text
      constraint trabalhadores_execucoes_motivo_falha_check check (motivo_falha ~ '^[a-z0-9_]{1,60}$'),
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    unique (organization_id, tarefa_id, tentativa)
  );
  create table if not exists public.trabalhadores_leituras (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    execucao_id uuid not null,
    conversation_id uuid not null references public.conversations(id) on delete cascade,
    inteira boolean not null,
    lida_em timestamptz not null default now(),
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, execucao_id)
      references public.trabalhadores_execucoes(organization_id, id) on delete cascade,
    unique (organization_id, execucao_id, conversation_id)
  );
  create index if not exists trabalhadores_leituras_por_conversa
    on public.trabalhadores_leituras (conversation_id);
  create table if not exists public.trabalhadores_relatorios (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    execucao_id uuid not null,
    periodo_inicio timestamptz not null,
    periodo_fim timestamptz not null,
    conversas_no_periodo integer not null,
    conversas_lidas integer not null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, execucao_id)
      references public.trabalhadores_execucoes(organization_id, id) on delete cascade,
    unique (organization_id, execucao_id),
    constraint trabalhadores_relatorios_conversas_lidas_check
      check (conversas_lidas between 0 and conversas_no_periodo)
  );
  create table if not exists public.trabalhadores_achados (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    relatorio_id uuid not null,
    ordem smallint not null,
    categoria text not null
      constraint trabalhadores_achados_categoria_check check (categoria in (
        'pergunta_sem_resposta', 'cliente_esperando', 'motivo_de_perda', 'resposta_ao_pedido'
      )),
    titulo text not null,
    explicacao text not null,
    redigido_em timestamptz,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, relatorio_id)
      references public.trabalhadores_relatorios(organization_id, id) on delete cascade,
    unique (organization_id, relatorio_id, ordem)
  );
  create table if not exists public.trabalhadores_provas (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    achado_id uuid not null,
    -- Apagada a conversa, a prova fica sem ela: a contagem do achado não muda.
    conversation_id uuid references public.conversations(id) on delete set null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, achado_id)
      references public.trabalhadores_achados(organization_id, id) on delete cascade
  );
  create index if not exists trabalhadores_provas_por_conversa
    on public.trabalhadores_provas (conversation_id);
  create unique index if not exists trabalhadores_provas_conversa_uma_vez
    on public.trabalhadores_provas (organization_id, achado_id, conversation_id)
    where conversation_id is not null;
  create index if not exists trabalhadores_provas_por_achado
    on public.trabalhadores_provas (organization_id, achado_id);
  create table if not exists public.trabalhadores_correcoes (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    achado_id uuid not null,
    confere boolean not null,
    texto text,
    redigida_em timestamptz,
    autor uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, achado_id)
      references public.trabalhadores_achados(organization_id, id) on delete cascade,
    unique (organization_id, achado_id, autor),
    constraint trabalhadores_correcoes_texto_check check (confere or texto is not null)
  );

  drop trigger if exists trg_trabalhadores_conferir_conversa on public.trabalhadores_leituras;
  create trigger trg_trabalhadores_conferir_conversa
    before insert or update of organization_id, conversation_id on public.trabalhadores_leituras
    for each row execute function public.fn_trabalhadores_conferir_conversa();
  drop trigger if exists trg_trabalhadores_conferir_conversa on public.trabalhadores_provas;
  create trigger trg_trabalhadores_conferir_conversa
    before insert or update of organization_id, conversation_id on public.trabalhadores_provas
    for each row execute function public.fn_trabalhadores_conferir_conversa();
  drop trigger if exists trg_trabalhadores_prova_sem_conversa on public.trabalhadores_provas;
  create trigger trg_trabalhadores_prova_sem_conversa
    after update of conversation_id on public.trabalhadores_provas
    for each row when (old.conversation_id is not null and new.conversation_id is null)
    execute function public.fn_trabalhadores_prova_sem_conversa();

  -- Relatório sobre conversas é da gestão: a leitura passa pela aplicação, que confere o papel.
  alter table public.trabalhadores_equipe enable row level security;
  revoke all on public.trabalhadores_equipe from public, anon, authenticated;
  grant select, insert, update, delete on public.trabalhadores_equipe to service_role;
  drop policy if exists trabalhadores_equipe_sem_acesso_de_sessao on public.trabalhadores_equipe;
  create policy trabalhadores_equipe_sem_acesso_de_sessao
    on public.trabalhadores_equipe as restrictive for all to authenticated using (false) with check (false);
  alter table public.trabalhadores_rotinas enable row level security;
  revoke all on public.trabalhadores_rotinas from public, anon, authenticated;
  grant select, insert, update, delete on public.trabalhadores_rotinas to service_role;
  drop policy if exists trabalhadores_rotinas_sem_acesso_de_sessao on public.trabalhadores_rotinas;
  create policy trabalhadores_rotinas_sem_acesso_de_sessao
    on public.trabalhadores_rotinas as restrictive for all to authenticated using (false) with check (false);
  alter table public.trabalhadores_tarefas enable row level security;
  revoke all on public.trabalhadores_tarefas from public, anon, authenticated;
  grant select, insert, update, delete on public.trabalhadores_tarefas to service_role;
  drop policy if exists trabalhadores_tarefas_sem_acesso_de_sessao on public.trabalhadores_tarefas;
  create policy trabalhadores_tarefas_sem_acesso_de_sessao
    on public.trabalhadores_tarefas as restrictive for all to authenticated using (false) with check (false);
  alter table public.trabalhadores_execucoes enable row level security;
  revoke all on public.trabalhadores_execucoes from public, anon, authenticated;
  grant select, insert, update, delete on public.trabalhadores_execucoes to service_role;
  drop policy if exists trabalhadores_execucoes_sem_acesso_de_sessao on public.trabalhadores_execucoes;
  create policy trabalhadores_execucoes_sem_acesso_de_sessao
    on public.trabalhadores_execucoes as restrictive for all to authenticated using (false) with check (false);
  alter table public.trabalhadores_leituras enable row level security;
  revoke all on public.trabalhadores_leituras from public, anon, authenticated;
  grant select, insert, update, delete on public.trabalhadores_leituras to service_role;
  drop policy if exists trabalhadores_leituras_sem_acesso_de_sessao on public.trabalhadores_leituras;
  create policy trabalhadores_leituras_sem_acesso_de_sessao
    on public.trabalhadores_leituras as restrictive for all to authenticated using (false) with check (false);
  alter table public.trabalhadores_relatorios enable row level security;
  revoke all on public.trabalhadores_relatorios from public, anon, authenticated;
  grant select, insert, update, delete on public.trabalhadores_relatorios to service_role;
  drop policy if exists trabalhadores_relatorios_sem_acesso_de_sessao on public.trabalhadores_relatorios;
  create policy trabalhadores_relatorios_sem_acesso_de_sessao
    on public.trabalhadores_relatorios as restrictive for all to authenticated using (false) with check (false);
  alter table public.trabalhadores_achados enable row level security;
  revoke all on public.trabalhadores_achados from public, anon, authenticated;
  grant select, insert, update, delete on public.trabalhadores_achados to service_role;
  drop policy if exists trabalhadores_achados_sem_acesso_de_sessao on public.trabalhadores_achados;
  create policy trabalhadores_achados_sem_acesso_de_sessao
    on public.trabalhadores_achados as restrictive for all to authenticated using (false) with check (false);
  alter table public.trabalhadores_provas enable row level security;
  revoke all on public.trabalhadores_provas from public, anon, authenticated;
  grant select, insert, update, delete on public.trabalhadores_provas to service_role;
  drop policy if exists trabalhadores_provas_sem_acesso_de_sessao on public.trabalhadores_provas;
  create policy trabalhadores_provas_sem_acesso_de_sessao
    on public.trabalhadores_provas as restrictive for all to authenticated using (false) with check (false);
  alter table public.trabalhadores_correcoes enable row level security;
  revoke all on public.trabalhadores_correcoes from public, anon, authenticated;
  grant select, insert, update, delete on public.trabalhadores_correcoes to service_role;
  drop policy if exists trabalhadores_correcoes_sem_acesso_de_sessao on public.trabalhadores_correcoes;
  create policy trabalhadores_correcoes_sem_acesso_de_sessao
    on public.trabalhadores_correcoes as restrictive for all to authenticated using (false) with check (false);

  perform public.fn_proteger_modulo_provisionado();
  perform public.fn_trabalhadores_declarar_secoes_lgpd();
end;
$f$;
revoke execute on function public.fn_trabalhadores_provisionar() from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_provisionar() to service_role;

-- `conversations` não tem chave (organization_id, id) para uma FK composta: a
-- igualdade de empresa é conferida aqui, com a recusa que as rotas já traduzem (23503).
create or replace function public.fn_trabalhadores_conferir_conversa()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  -- O `on delete set null` da prova passa por aqui: apagar a conversa não pode ser barrado.
  if new.conversation_id is null then return new; end if;
  if not exists (
    select 1 from public.conversations
     where id = new.conversation_id and organization_id = new.organization_id
  ) then
    raise exception 'trabalhadores_conversa_de_outra_empresa' using errcode = '23503';
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_conferir_conversa() from public, anon, authenticated, service_role;

-- O texto obedece à pessoa. Anonimizar: estas duas seções, lidas por
-- `trg_lgpd_secoes_de_modulo`. O achado chega à pessoa pela conversa da prova.
create or replace function public.fn_trabalhadores_declarar_secoes_lgpd()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_achados_da_pessoa constant text := '(
    select p.achado_id from public.trabalhadores_provas p
      join public.conversations c on c.id = p.conversation_id and c.organization_id = $1
     where p.organization_id = $1 and c.contact_id = $2)';
begin
  if to_regclass('public.trabalhadores_achados') is null
     or to_regclass('public.trabalhadores_provas') is null
     or to_regclass('public.trabalhadores_correcoes') is null then
    return;
  end if;
  -- `is null`: a data que fica é a da primeira redação.
  insert into public.modulo_secoes_lgpd (modulo, tabela, ligacao, colunas_redigidas, colunas_agora) values
    ('trabalhadores', 'trabalhadores_achados',
     'organization_id = $1 and redigido_em is null and id in ' || v_achados_da_pessoa,
     array['titulo', 'explicacao'], array['redigido_em']),
    ('trabalhadores', 'trabalhadores_correcoes',
     'organization_id = $1 and redigida_em is null and achado_id in ' || v_achados_da_pessoa,
     array['texto'], array['redigida_em'])
  on conflict (modulo, tabela) do update
    set ligacao = excluded.ligacao,
        colunas = excluded.colunas,
        colunas_rotulo = excluded.colunas_rotulo,
        colunas_redigidas = excluded.colunas_redigidas,
        colunas_agora = excluded.colunas_agora;
end;
$f$;
revoke execute on function public.fn_trabalhadores_declarar_secoes_lgpd() from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_declarar_secoes_lgpd() to service_role;

-- O mesmo efeito das seções, para os caminhos que não anonimizam. Devolve
-- quantos achados redigiu agora.
create or replace function public.fn_trabalhadores_redigir_achados(p_org uuid, p_achados uuid[])
returns integer language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_redigidos integer;
begin
  update public.trabalhadores_achados
     set titulo = '[redigido]', explicacao = '[redigido]', redigido_em = now()
   where organization_id = p_org and id = any(p_achados) and redigido_em is null;
  get diagnostics v_redigidos = row_count;
  update public.trabalhadores_correcoes
     set texto = case when texto is null then null else '[redigido]' end, redigida_em = now()
   where organization_id = p_org and achado_id = any(p_achados) and redigida_em is null;
  return v_redigidos;
end;
$f$;
revoke execute on function public.fn_trabalhadores_redigir_achados(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_redigir_achados(uuid, uuid[]) to service_role;

-- Excluir o contato ou a conversa: a chave estrangeira solta a prova, e o texto sai.
create or replace function public.fn_trabalhadores_prova_sem_conversa()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  perform public.fn_trabalhadores_redigir_achados(new.organization_id, array[new.achado_id]);
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_prova_sem_conversa() from public, anon, authenticated, service_role;

-- Marcar como pessoal, ou fundir numa ficha pessoal: vale para a ficha pessoal e para
-- todas as absorvidas por ela. `fn_mesclar_contatos` grava `is_merged_into` antes de mover
-- as conversas. As leituras ficam: são o registro que a cópia do titular promete.
create or replace function public.fn_trabalhadores_contato_pessoal()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  -- O gatilho existe também em quem não instalou o módulo.
  if to_regclass('public.trabalhadores_provas') is null then return null; end if;
  perform public.fn_trabalhadores_redigir_achados(new.organization_id, array(
    -- `union`, sem `all`: encerra ponteiro em círculo.
    with recursive acima(id) as (
      select new.id
      union
      select k.is_merged_into from public.contacts k join acima a on k.id = a.id
       where k.organization_id = new.organization_id and k.is_merged_into is not null
    ), fichas(id) as (
      select k.id from public.contacts k join acima a on k.id = a.id
       where k.organization_id = new.organization_id and k.is_personal
      union
      select k.id from public.contacts k join fichas f on k.is_merged_into = f.id
       where k.organization_id = new.organization_id
    )
    select p.achado_id from public.trabalhadores_provas p
      join public.conversations c on c.id = p.conversation_id and c.organization_id = p.organization_id
      join fichas f on f.id = c.contact_id
     where p.organization_id = new.organization_id));
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_contato_pessoal() from public, anon, authenticated, service_role;
drop trigger if exists trg_trabalhadores_contato_pessoal on public.contacts;
create trigger trg_trabalhadores_contato_pessoal
  after update of is_personal, is_merged_into on public.contacts
  for each row when (
    (new.is_personal and not old.is_personal)
    or (new.is_merged_into is not null and new.is_merged_into is distinct from old.is_merged_into))
  execute function public.fn_trabalhadores_contato_pessoal();

-- Prazo de guarda: a tarefa vencida sai com tudo que pende dela (execuções, leituras,
-- relatório, achados, provas e correções), pelas chaves em cascata. O piso mora aqui, para
-- valer contra qualquer chamador; tarefa com trabalho em andamento espera terminar.
create or replace function public.fn_expurgar_trabalhadores_vencidos(p_retencao_dias integer, p_limite integer)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_dias integer := greatest(coalesce(p_retencao_dias, 365), 90);
  v_limite integer := least(greatest(coalesce(p_limite, 1000), 1), 10000);
  v_apagadas integer;
begin
  if to_regclass('public.trabalhadores_tarefas') is null then return 0; end if;
  with vencidas as (
    select t.organization_id, t.id from public.trabalhadores_tarefas t
     where t.created_at < now() - make_interval(days => v_dias)
       and not exists (
         select 1 from public.trabalhadores_execucoes e
          where e.organization_id = t.organization_id and e.tarefa_id = t.id
            and e.situacao in ('rodando', 'parando'))
     order by t.created_at
     limit v_limite
  )
  delete from public.trabalhadores_tarefas t using vencidas v
   where t.organization_id = v.organization_id and t.id = v.id;
  get diagnostics v_apagadas = row_count;
  return v_apagadas;
end;
$$;
revoke execute on function public.fn_expurgar_trabalhadores_vencidos(integer, integer) from public, anon, authenticated;
grant execute on function public.fn_expurgar_trabalhadores_vencidos(integer, integer) to service_role;

do $reaplicar$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'trabalhadores') then
    perform public.fn_trabalhadores_provisionar();
  end if;
end $reaplicar$;

notify pgrst, 'reload schema';
