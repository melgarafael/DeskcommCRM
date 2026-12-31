-- manifest: **O módulo opcional `trabalhadores` ganha a fila, a equipe configurável, as rotinas, as propostas e as avaliações.** `fn_trabalhadores_provisionar()` passa a criar vinte e nove tabelas (eram nove) e a completar as nove da 9842 em quem já as tem, sem perder linha: a função do trabalhador vira lista, a tarefa ganha árvore, prazo, verba e mandato, e a execução ganha posse e prazo do servidor. As funções de fila, comentário, rotina, proposta e item são o único caminho das mudanças de estado, só do servidor. O texto de tudo que pode citar uma pessoa sai quando ela é anonimizada, excluída, marcada como contato pessoal ou fundida numa ficha pessoal. Quem não instala o módulo não ganha tabela nenhuma.
create or replace function public.fn_trabalhadores_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_tabela text;
begin
  -- ── As nove da 9842: a forma antiga primeiro, o que mudou logo depois. É o mesmo
  -- caminho para quem instala agora e para quem já tinha as tabelas com linhas.
  create table if not exists public.trabalhadores_equipe (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    nome text not null,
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
    periodicidade text
      constraint trabalhadores_rotinas_periodicidade_check check (periodicidade in ('diaria', 'semanal')),
    dia_semana smallint
      constraint trabalhadores_rotinas_dia_semana_check check (dia_semana between 0 and 6),
    hora time,
    fuso text,
    proxima_em timestamptz,
    situacao text not null default 'ativa'
      constraint trabalhadores_rotinas_situacao_check check (situacao in ('ativa', 'pausada')),
    criada_por uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, trabalhador_id)
      references public.trabalhadores_equipe(organization_id, id) on delete cascade
  );
  create table if not exists public.trabalhadores_tarefas (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    trabalhador_id uuid,
    rotina_id uuid,
    pedido text not null,
    periodo_inicio timestamptz,
    periodo_fim timestamptz,
    situacao text not null default 'na_fila',
    criada_por uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, trabalhador_id)
      references public.trabalhadores_equipe(organization_id, id) on delete cascade,
    -- Só a rotina: sem a lista de colunas, o `set null` alcançaria a empresa também.
    foreign key (organization_id, rotina_id)
      references public.trabalhadores_rotinas(organization_id, id) on delete set null (rotina_id)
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
    motivo_falha text,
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
    categoria text not null,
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

  -- ── Contas e equipe
  create table if not exists public.trabalhadores_contas (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    titular uuid not null references auth.users(id) on delete cascade,
    programa text not null
      constraint trabalhadores_contas_programa_check check (programa in ('claude_code', 'codex', 'simulado')),
    modalidade text not null
      constraint trabalhadores_contas_modalidade_check check (modalidade in ('conta', 'chave', 'simulada')),
    credential_id uuid references public.ai_provider_credentials(id) on delete set null,
    situacao text not null default 'desconectada'
      constraint trabalhadores_contas_situacao_check check (situacao in ('conectada', 'desconectada', 'vencida', 'limite_atingido')),
    resumo text,
    conectada_em timestamptz,
    valida_ate timestamptz,
    situacao_em timestamptz not null default now(),
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    unique (organization_id, titular, programa, modalidade)
  );
  -- O login mora no executor da instalação: um por programa, de uma empresa só.
  create unique index if not exists trabalhadores_contas_um_login_por_programa
    on public.trabalhadores_contas (programa) where modalidade = 'conta' and situacao <> 'desconectada';
  -- De qual entrada na conta, no servidor, esta ligação nasceu. Entrou alguém de novo: a marca é outra, e a ligação espera o código.
  alter table public.trabalhadores_contas add column if not exists sessao text;

  alter table public.trabalhadores_equipe
    drop constraint if exists trabalhadores_equipe_papel_check,
    drop column if exists papel,
    add column if not exists funcoes text[],
    add column if not exists missao text,
    add column if not exists instrucoes text,
    add column if not exists ferramentas text[],
    add column if not exists autonomia smallint not null default 2
      constraint trabalhadores_equipe_autonomia_check check (autonomia between 1 and 4),
    add column if not exists programa text not null default 'claude_code',
    add column if not exists modalidade text not null default 'conta',
    add column if not exists modelo text,
    add column if not exists conta_id uuid,
    add column if not exists limite_por_dia smallint not null default 6
      constraint trabalhadores_equipe_limite_por_dia_check check (limite_por_dia between 1 and 24),
    add column if not exists minutos_por_execucao smallint not null default 20
      constraint trabalhadores_equipe_minutos_check check (minutos_por_execucao between 5 and 60),
    add column if not exists chamadas_por_execucao integer not null default 400
      constraint trabalhadores_equipe_chamadas_check check (chamadas_por_execucao between 20 and 2000),
    add column if not exists custo_por_execucao_centavos integer not null default 100
      constraint trabalhadores_equipe_custo_execucao_check check (custo_por_execucao_centavos between 10 and 2000),
    add column if not exists custo_por_mes_centavos integer not null default 1000
      constraint trabalhadores_equipe_custo_mes_check check (custo_por_mes_centavos between 100 and 100000),
    add column if not exists revisao integer not null default 1,
    add column if not exists modelo_de_origem text,
    add column if not exists arquivado_em timestamptz,
    add column if not exists criada_por uuid references auth.users(id) on delete set null,
    add column if not exists alterada_por uuid references auth.users(id) on delete set null,
    add column if not exists updated_at timestamptz not null default now();
  -- A 9842 só conhecia o analista.
  update public.trabalhadores_equipe set funcoes = array['analista'] where funcoes is null;
  alter table public.trabalhadores_equipe
    alter column funcoes set not null,
    drop constraint if exists trabalhadores_equipe_funcoes_check,
    add constraint trabalhadores_equipe_funcoes_check check (cardinality(funcoes) >= 1 and array_position(funcoes, null) is null
      and funcoes <@ array['coordenador', 'analista', 'treinador', 'operador', 'testador', 'contribuidor']::text[]),
    drop constraint if exists trabalhadores_equipe_programa_check,
    add constraint trabalhadores_equipe_programa_check check (programa in ('claude_code', 'codex', 'simulado')),
    drop constraint if exists trabalhadores_equipe_modalidade_check,
    add constraint trabalhadores_equipe_modalidade_check check (modalidade in ('conta', 'chave', 'simulada')),
    drop constraint if exists trabalhadores_equipe_conta_fk,
    add constraint trabalhadores_equipe_conta_fk foreign key (organization_id, conta_id)
      references public.trabalhadores_contas(organization_id, id) on delete set null (conta_id);
  create table if not exists public.trabalhadores_equipe_revisoes (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    trabalhador_id uuid not null,
    numero integer not null,
    conteudo jsonb not null,
    autor uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, trabalhador_id)
      references public.trabalhadores_equipe(organization_id, id) on delete cascade,
    unique (organization_id, trabalhador_id, numero)
  );
  create table if not exists public.trabalhadores_executores (
    programa text not null
      constraint trabalhadores_executores_programa_check check (programa in ('claude_code', 'codex', 'simulado')),
    modalidade text not null
      constraint trabalhadores_executores_modalidade_check check (modalidade in ('conta', 'chave', 'simulada')),
    versao_do_programa text,
    versao_do_executor text,
    saudavel boolean not null default false,
    conta text
      constraint trabalhadores_executores_conta_check check (conta in ('conectada', 'desconectada', 'vencida', 'limite_atingido')),
    conta_valida_ate timestamptz,
    conta_resumo text,
    visto_em timestamptz,
    created_at timestamptz not null default now(),
    primary key (programa, modalidade)
  );
  -- `conta_dono`: a primeira pessoa que ligou a entrada de agora. Fica depois que a ligação acaba, mesmo se a pessoa for
  -- excluída (por isso sem chave estrangeira): a conta dela não passa para quem ficou.
  alter table public.trabalhadores_executores
    add column if not exists conta_sessao text,
    add column if not exists conta_dono uuid;

  -- ── Rotinas
  alter table public.trabalhadores_rotinas
    alter column periodicidade drop not null,
    alter column hora drop not null,
    alter column fuso drop not null,
    add column if not exists titulo text,
    add column if not exists tipo text not null default 'investigar',
    add column if not exists gatilho text not null default 'horario',
    add column if not exists evento text,
    add column if not exists parametros jsonb not null default '{}'::jsonb,
    add column if not exists modo_de_leitura text,
    add column if not exists max_alvos integer not null default 50
      constraint trabalhadores_rotinas_max_alvos_check check (max_alvos between 1 and 200),
    add column if not exists autonomia smallint
      constraint trabalhadores_rotinas_autonomia_check check (autonomia between 1 and 4),
    add column if not exists falhas_seguidas integer not null default 0
      constraint trabalhadores_rotinas_falhas_check check (falhas_seguidas >= 0),
    add column if not exists motivo_pausa text
      constraint trabalhadores_rotinas_motivo_pausa_check check (motivo_pausa ~ '^[a-z0-9_]{1,60}$'),
    add column if not exists ultima_tarefa_id uuid,
    -- De que tarefa o pedido foi copiado: é por ela que a redação alcança o texto da rotina.
    add column if not exists tarefa_de_origem_id uuid,
    -- O pedido foi escrito por um trabalhador, e não por uma pessoa. Só o banco preenche; vale sem a tarefa de origem.
    add column if not exists pedido_de_trabalhador boolean not null default false,
    -- Anda quando muda algo que uma pessoa edita: quem salva grava só por cima da que leu.
    add column if not exists revisao integer not null default 1;
  alter table public.trabalhadores_rotinas
    drop constraint if exists trabalhadores_rotinas_tipo_check,
    add constraint trabalhadores_rotinas_tipo_check check (tipo in ('investigar', 'preparar', 'executar', 'testar', 'contribuir')),
    drop constraint if exists trabalhadores_rotinas_gatilho_check,
    add constraint trabalhadores_rotinas_gatilho_check check (gatilho in ('horario', 'evento')),
    drop constraint if exists trabalhadores_rotinas_evento_check,
    add constraint trabalhadores_rotinas_evento_check check (evento in (
      'negocio_parado', 'cliente_aguardando', 'resposta_fora_do_conhecimento', 'aumento_de_transferencias',
      'queda_de_conversao', 'versao_publicada', 'orcamento_sem_resposta', 'falta_na_agenda'
    )),
    drop constraint if exists trabalhadores_rotinas_modo_check,
    add constraint trabalhadores_rotinas_modo_check check (modo_de_leitura in ('rapida', 'completa', 'continua')),
    drop constraint if exists trabalhadores_rotinas_dia_da_semanal_check,
    add constraint trabalhadores_rotinas_dia_da_semanal_check
      check ((periodicidade is not distinct from 'semanal') = (dia_semana is not null)),
    drop constraint if exists trabalhadores_rotinas_forma_do_gatilho_check,
    add constraint trabalhadores_rotinas_forma_do_gatilho_check check (case gatilho
      when 'horario' then periodicidade is not null and hora is not null and fuso is not null and evento is null
      else evento is not null and periodicidade is null and hora is null end);

  -- ── Tarefas
  alter table public.trabalhadores_tarefas
    alter column trabalhador_id drop not null,
    alter column periodo_inicio drop not null,
    alter column periodo_fim drop not null,
    add column if not exists titulo text,
    add column if not exists tipo text not null default 'investigar',
    add column if not exists objetivo text,
    add column if not exists criterio text,
    add column if not exists prioridade text not null default 'normal',
    add column if not exists prazo_em timestamptz,
    add column if not exists tarefa_mae_id uuid,
    add column if not exists raiz_id uuid,
    add column if not exists profundidade smallint not null default 0
      constraint trabalhadores_tarefas_profundidade_check check (profundidade between 0 and 3),
    add column if not exists modo_de_leitura text,
    add column if not exists canal_id uuid references public.channel_sessions(id) on delete set null,
    add column if not exists pipeline_id uuid references public.crm_pipelines(id) on delete set null,
    -- Nasceu olhando um canal ou um funil só. Apagado o alvo, a coluna dele fica nula e a marca diz que o limite existia.
    add column if not exists limitada_a_canal boolean not null default false,
    add column if not exists limitada_a_funil boolean not null default false,
    -- De que tarefa este pedido foi copiado, pela rotina. Fica aqui também: a rotina pode ser excluída.
    add column if not exists pedido_de_id uuid,
    -- Como na rotina. Nunca muda.
    add column if not exists pedido_de_trabalhador boolean not null default false,
    add column if not exists autonomia smallint
      constraint trabalhadores_tarefas_autonomia_check check (autonomia between 1 and 4),
    add column if not exists verba_centavos integer
      constraint trabalhadores_tarefas_verba_check check (verba_centavos between 0 and 100000),
    add column if not exists gasto_microdolares bigint not null default 0,
    add column if not exists ferramentas text[],
    add column if not exists mandato jsonb,
    add column if not exists origem text not null default 'pessoa',
    add column if not exists origem_id uuid,
    add column if not exists assistente_conversa jsonb,
    add column if not exists motivo text,
    add column if not exists resumo_final text,
    add column if not exists redigido_em timestamptz,
    add column if not exists corte_em timestamptz,
    -- Só na leitura contínua: desde quando se procurou conversa e até onde foi a leitura de que ela recomeçou.
    -- O período da tarefa é o dos números, e não muda com isso.
    add column if not exists procurou_desde timestamptz,
    add column if not exists leitura_anterior_em timestamptz,
    add column if not exists atualizada_em timestamptz not null default now(),
    add column if not exists encerrada_em timestamptz,
    add column if not exists evento_seq bigint not null default 0;
  alter table public.trabalhadores_tarefas
    alter column situacao set default 'na_fila',
    drop constraint if exists trabalhadores_tarefas_situacao_check;
  update public.trabalhadores_tarefas set situacao = 'na_fila' where situacao = 'aberta';
  update public.trabalhadores_tarefas
     set titulo = coalesce(titulo, left(pedido, 140)), raiz_id = coalesce(raiz_id, id),
         encerrada_em = coalesce(encerrada_em, case when situacao in ('concluida', 'falhou', 'cancelada') then created_at end)
   where titulo is null or raiz_id is null;
  alter table public.trabalhadores_tarefas
    alter column titulo set not null,
    alter column raiz_id set not null,
    add constraint trabalhadores_tarefas_situacao_check check (situacao in (
      'na_fila', 'em_execucao', 'aguardando_resposta', 'em_revisao', 'bloqueada', 'pausada', 'acompanhando',
      'concluida', 'falhou', 'cancelada'
    )),
    drop constraint if exists trabalhadores_tarefas_periodo_check,
    add constraint trabalhadores_tarefas_periodo_check check (case
      when periodo_inicio is null then periodo_fim is null
      else periodo_fim is not null and periodo_fim > periodo_inicio end),
    drop constraint if exists trabalhadores_tarefas_tipo_check,
    add constraint trabalhadores_tarefas_tipo_check check (tipo in ('investigar', 'preparar', 'executar', 'testar', 'contribuir')),
    drop constraint if exists trabalhadores_tarefas_prioridade_check,
    add constraint trabalhadores_tarefas_prioridade_check check (prioridade in ('baixa', 'normal', 'alta', 'urgente')),
    drop constraint if exists trabalhadores_tarefas_modo_check,
    add constraint trabalhadores_tarefas_modo_check check (modo_de_leitura in ('rapida', 'completa', 'continua')),
    drop constraint if exists trabalhadores_tarefas_origem_check,
    add constraint trabalhadores_tarefas_origem_check check (origem in (
      'pessoa', 'rotina', 'trabalhador', 'assistente', 'relatorio_do_dia', 'melhoria_da_ia', 'achado', 'api'
    )),
    drop constraint if exists trabalhadores_tarefas_motivo_check,
    add constraint trabalhadores_tarefas_motivo_check check (motivo in (
      'fornecedor_fora', 'executor_caiu', 'sem_login', 'login_vencido', 'conta_trocada', 'limite_do_plano', 'sem_chave',
      'sem_saldo', 'sem_permissao', 'erro_do_programa', 'prazo_esgotado', 'sem_entrega', 'esperou_demais',
      'autor_sem_acesso', 'horario_perdido', 'anterior_em_andamento', 'limite_de_chamadas', 'limite_de_verba',
      'limite_do_dia', 'limite_do_mes', 'atendimento_primeiro', 'conta_de_outra_pessoa', 'cancelada_pela_pessoa',
      'tarefa_mae_cancelada', 'empresa_desligada', 'dependencia_falhou', 'texto_redigido', 'teto_de_acessos', 'limite_apagado'
    )),
    drop constraint if exists trabalhadores_tarefas_mae_fk,
    add constraint trabalhadores_tarefas_mae_fk foreign key (organization_id, tarefa_mae_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    drop constraint if exists trabalhadores_tarefas_pedido_de_fk,
    add constraint trabalhadores_tarefas_pedido_de_fk foreign key (organization_id, pedido_de_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete set null (pedido_de_id);
  create index if not exists trabalhadores_tarefas_por_pedido_de
    on public.trabalhadores_tarefas (organization_id, pedido_de_id) where pedido_de_id is not null;
  create index if not exists trabalhadores_tarefas_por_situacao
    on public.trabalhadores_tarefas (organization_id, situacao, created_at desc);
  create index if not exists trabalhadores_tarefas_por_mae
    on public.trabalhadores_tarefas (organization_id, tarefa_mae_id) where tarefa_mae_id is not null;
  create index if not exists trabalhadores_tarefas_por_raiz
    on public.trabalhadores_tarefas (organization_id, raiz_id);
  alter table public.trabalhadores_rotinas
    drop constraint if exists trabalhadores_rotinas_ultima_tarefa_fk,
    add constraint trabalhadores_rotinas_ultima_tarefa_fk foreign key (organization_id, ultima_tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete set null (ultima_tarefa_id),
    drop constraint if exists trabalhadores_rotinas_tarefa_de_origem_fk,
    add constraint trabalhadores_rotinas_tarefa_de_origem_fk foreign key (organization_id, tarefa_de_origem_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete set null (tarefa_de_origem_id);
  create index if not exists trabalhadores_rotinas_por_origem
    on public.trabalhadores_rotinas (organization_id, tarefa_de_origem_id) where tarefa_de_origem_id is not null;
  create index if not exists trabalhadores_tarefas_por_rotina
    on public.trabalhadores_tarefas (organization_id, rotina_id) where rotina_id is not null;

  -- ── Execuções
  alter table public.trabalhadores_execucoes
    add column if not exists posse_id uuid,
    add column if not exists prazo_em timestamptz,
    add column if not exists ultimo_sinal_em timestamptz,
    add column if not exists autor uuid references auth.users(id) on delete set null,
    add column if not exists revisao integer,
    add column if not exists programa text,
    add column if not exists modalidade text,
    add column if not exists modelo text,
    add column if not exists conta_id uuid,
    add column if not exists api_token_id uuid references public.api_tokens(id) on delete set null,
    add column if not exists ferramentas text[],
    add column if not exists chamadas integer not null default 0,
    add column if not exists teto_de_chamadas integer,
    add column if not exists ponto jsonb,
    add column if not exists entrada bigint not null default 0,
    add column if not exists entrada_em_cache bigint not null default 0,
    add column if not exists saida bigint not null default 0,
    -- Nulo é "desconhecido", nunca zero.
    add column if not exists custo_microdolares bigint,
    -- A parte do custo que é só reserva de uma chamada em andamento. Passada a hora, vale como gasto.
    add column if not exists reservado_microdolares bigint not null default 0,
    add column if not exists reserva_ate timestamptz,
    add column if not exists continua_de uuid,
    -- A redação passou por aqui: nada que esta execução ainda tenha para gravar entra.
    add column if not exists redigido_em timestamptz;
  update public.trabalhadores_execucoes e set autor = t.criada_por from public.trabalhadores_tarefas t
   where t.organization_id = e.organization_id and t.id = e.tarefa_id and e.autor is null and e.situacao = 'na_fila';
  -- Quem rodava sem posse não tem executor que o encerre; e só a última aberta de cada tarefa continua valendo.
  update public.trabalhadores_execucoes
     set situacao = 'falhou', motivo_falha = 'executor_caiu', terminada_em = now()
   where situacao in ('rodando', 'parando') and (posse_id is null or prazo_em is null or iniciada_em is null);
  update public.trabalhadores_execucoes e
     set situacao = 'cancelada', terminada_em = now()
   where e.situacao = 'na_fila' and exists (
     select 1 from public.trabalhadores_execucoes n
      where n.organization_id = e.organization_id and n.tarefa_id = e.tarefa_id
        and n.situacao in ('na_fila', 'rodando', 'parando') and n.tentativa > e.tentativa);
  -- Tarefa na fila sem execução aberta não rodaria nunca: ganha a próxima tentativa.
  insert into public.trabalhadores_execucoes (organization_id, tarefa_id, tentativa, autor, ponto, continua_de)
    select t.organization_id, t.id, coalesce(u.tentativa, 0) + 1, t.criada_por, u.ponto, u.id
      from public.trabalhadores_tarefas t
      left join lateral (select x.id, x.tentativa, x.ponto from public.trabalhadores_execucoes x
                          where x.organization_id = t.organization_id and x.tarefa_id = t.id order by x.tentativa desc limit 1) u on true
     where t.situacao = 'na_fila' and t.tipo <> 'contribuir' and not exists (
       select 1 from public.trabalhadores_execucoes a
        where a.organization_id = t.organization_id and a.tarefa_id = t.id and a.situacao in ('na_fila', 'rodando', 'parando'));
  alter table public.trabalhadores_execucoes
    drop constraint if exists trabalhadores_execucoes_motivo_falha_check;
  update public.trabalhadores_execucoes set motivo_falha = 'erro_do_programa'
   where motivo_falha not in (
      'fornecedor_fora', 'executor_caiu', 'sem_login', 'login_vencido', 'conta_trocada', 'limite_do_plano', 'sem_chave',
      'sem_saldo', 'sem_permissao', 'erro_do_programa', 'prazo_esgotado', 'sem_entrega', 'esperou_demais',
      'autor_sem_acesso', 'horario_perdido', 'anterior_em_andamento', 'limite_de_chamadas', 'limite_de_verba',
      'limite_do_dia', 'limite_do_mes', 'atendimento_primeiro', 'conta_de_outra_pessoa', 'cancelada_pela_pessoa',
      'tarefa_mae_cancelada', 'empresa_desligada', 'dependencia_falhou', 'texto_redigido', 'teto_de_acessos', 'limite_apagado'
   );
  alter table public.trabalhadores_execucoes
    add constraint trabalhadores_execucoes_motivo_falha_check check (motivo_falha in (
      'fornecedor_fora', 'executor_caiu', 'sem_login', 'login_vencido', 'conta_trocada', 'limite_do_plano', 'sem_chave',
      'sem_saldo', 'sem_permissao', 'erro_do_programa', 'prazo_esgotado', 'sem_entrega', 'esperou_demais',
      'autor_sem_acesso', 'horario_perdido', 'anterior_em_andamento', 'limite_de_chamadas', 'limite_de_verba',
      'limite_do_dia', 'limite_do_mes', 'atendimento_primeiro', 'conta_de_outra_pessoa', 'cancelada_pela_pessoa',
      'tarefa_mae_cancelada', 'empresa_desligada', 'dependencia_falhou', 'texto_redigido', 'teto_de_acessos', 'limite_apagado'
    )),
    drop constraint if exists trabalhadores_execucoes_posse_check,
    add constraint trabalhadores_execucoes_posse_check check (situacao not in ('rodando', 'parando')
      or (posse_id is not null and prazo_em is not null and iniciada_em is not null)),
    drop constraint if exists trabalhadores_execucoes_programa_check,
    add constraint trabalhadores_execucoes_programa_check check (programa in ('claude_code', 'codex', 'simulado')),
    drop constraint if exists trabalhadores_execucoes_modalidade_check,
    add constraint trabalhadores_execucoes_modalidade_check check (modalidade in ('conta', 'chave', 'simulada')),
    drop constraint if exists trabalhadores_execucoes_conta_fk,
    add constraint trabalhadores_execucoes_conta_fk foreign key (organization_id, conta_id)
      references public.trabalhadores_contas(organization_id, id) on delete set null (conta_id),
    drop constraint if exists trabalhadores_execucoes_continua_fk,
    add constraint trabalhadores_execucoes_continua_fk foreign key (organization_id, continua_de)
      references public.trabalhadores_execucoes(organization_id, id) on delete set null (continua_de);
  create unique index if not exists trabalhadores_execucoes_uma_por_vez
    on public.trabalhadores_execucoes ((true)) where situacao in ('rodando', 'parando');
  create unique index if not exists trabalhadores_execucoes_uma_aberta_por_tarefa
    on public.trabalhadores_execucoes (organization_id, tarefa_id) where situacao in ('na_fila', 'rodando', 'parando');
  -- Sinal e encerramento chegam só com o id.
  create index if not exists trabalhadores_execucoes_por_id on public.trabalhadores_execucoes (id);
  create index if not exists trabalhadores_execucoes_na_fila
    on public.trabalhadores_execucoes (created_at) where situacao = 'na_fila';
  create index if not exists trabalhadores_execucoes_por_inicio
    on public.trabalhadores_execucoes (organization_id, iniciada_em desc);

  -- ── O que pende da tarefa
  create table if not exists public.trabalhadores_vinculos (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    tipo text not null
      constraint trabalhadores_vinculos_tipo_check check (tipo in (
        'conversa', 'negocio', 'contato', 'agente', 'versao_de_agente', 'funil', 'fluxo_de_retorno', 'tipo_de_agendamento',
        'tarefa_humana', 'relatorio_do_dia', 'melhoria_da_ia'
      )),
    alvo_id uuid not null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    unique (organization_id, tarefa_id, tipo, alvo_id)
  );
  create index if not exists trabalhadores_vinculos_por_alvo
    on public.trabalhadores_vinculos (organization_id, alvo_id);
  -- De quem o negócio era, uma linha por saída: `created_at` é quando ele deixou de ser dela, e o que foi escrito até ali
  -- continua falando dela. Sem chave para contato, negócio ou tarefa: quem mexe no CRM não espera ninguém do módulo.
  create table if not exists public.trabalhadores_negocios_anteriores (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    lead_id uuid not null,
    contact_id uuid not null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id)
  );
  create index if not exists trabalhadores_negocios_anteriores_por_pessoa
    on public.trabalhadores_negocios_anteriores (organization_id, contact_id);
  create index if not exists trabalhadores_negocios_anteriores_por_negocio
    on public.trabalhadores_negocios_anteriores (organization_id, lead_id, created_at);
  create table if not exists public.trabalhadores_dependencias (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    depende_de_id uuid not null,
    -- Falhou, e uma pessoa mandou seguir sem ela.
    dispensada_em timestamptz,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    foreign key (organization_id, depende_de_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    unique (organization_id, tarefa_id, depende_de_id)
  );
  create index if not exists trabalhadores_dependencias_por_origem
    on public.trabalhadores_dependencias (organization_id, depende_de_id);
  create table if not exists public.trabalhadores_comentarios (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    tipo text not null
      constraint trabalhadores_comentarios_tipo_check check (tipo in ('comentario', 'pergunta', 'resposta', 'pedido_de_ajuste')),
    texto text not null,
    autor uuid references auth.users(id) on delete set null,
    trabalhador_id uuid,
    execucao_id uuid,
    responde_a uuid,
    redigido_em timestamptz,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    foreign key (organization_id, trabalhador_id)
      references public.trabalhadores_equipe(organization_id, id) on delete set null (trabalhador_id),
    foreign key (organization_id, execucao_id)
      references public.trabalhadores_execucoes(organization_id, id) on delete set null (execucao_id),
    foreign key (organization_id, responde_a)
      references public.trabalhadores_comentarios(organization_id, id) on delete set null (responde_a)
  );
  create index if not exists trabalhadores_comentarios_por_tarefa
    on public.trabalhadores_comentarios (organization_id, tarefa_id, created_at);
  create table if not exists public.trabalhadores_eventos (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    execucao_id uuid,
    seq bigint not null,
    tipo text not null
      constraint trabalhadores_eventos_tipo_check check (tipo in (
        'tarefa_criada', 'tarefa_atribuida', 'tarefa_delegada', 'tarefa_bloqueada', 'tarefa_liberada', 'tarefa_pausada',
        'tarefa_retomada', 'tarefa_cancelada', 'tarefa_encerrada', 'execucao_iniciada', 'execucao_retomada',
        'execucao_encerrada', 'ferramenta_chamada', 'ferramenta_recusada', 'lote_entregue', 'lote_lido', 'ponto_guardado',
        'metrica_consultada', 'pergunta_feita', 'resposta_dada', 'comentario_feito', 'entrega_criada', 'proposta_criada',
        'proposta_decidida', 'item_aplicado', 'item_pulado', 'item_recusado', 'item_incerto', 'item_revertido',
        'ensaio_iniciado', 'ensaio_concluido', 'avaliacao_agendada', 'avaliacao_medida', 'consumo_atualizado', 'aviso'
      )),
    ator text not null
      constraint trabalhadores_eventos_ator_check check (ator in ('pessoa', 'trabalhador', 'servidor')),
    ator_id uuid,
    -- Só código, id e contagem: a redação não passa por aqui, então texto não entra.
    dados jsonb not null default '{}'::jsonb
      constraint trabalhadores_eventos_sem_texto_check check (not jsonb_path_exists(dados,
        '$.** ? (@.type() == "string" && !(@ like_regex "^[A-Za-z0-9_.:+/-]{0,100}$"))')),
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    foreign key (organization_id, execucao_id)
      references public.trabalhadores_execucoes(organization_id, id) on delete set null (execucao_id),
    unique (organization_id, tarefa_id, seq)
  );

  -- ── Leitura e análise
  create table if not exists public.trabalhadores_selecao (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    conversation_id uuid not null references public.conversations(id) on delete cascade,
    ordem integer not null,
    situacao text not null default 'pendente'
      constraint trabalhadores_selecao_situacao_check check (situacao in ('pendente', 'entregue', 'inteira', 'parcial', 'fora')),
    lida_ate_criada_em timestamptz,
    lida_ate_id uuid,
    mensagens_lidas integer not null default 0,
    anexos_nao_lidos integer not null default 0,
    motivo_fora text
      constraint trabalhadores_selecao_motivo_fora_check check (motivo_fora ~ '^[a-z0-9_]{1,60}$'),
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    unique (organization_id, tarefa_id, conversation_id)
  );
  create index if not exists trabalhadores_selecao_por_ordem
    on public.trabalhadores_selecao (organization_id, tarefa_id, ordem);
  create index if not exists trabalhadores_selecao_por_conversa
    on public.trabalhadores_selecao (conversation_id);
  -- Até onde cada conversa já foi lida, por quem lê: a rotina, ou o trabalhador quando a tarefa não veio de rotina. Um não
  -- anda com o ponto do outro. Não pende da tarefa: sobrevive ao prazo de guarda dela, e sai com a rotina ou o trabalhador.
  create table if not exists public.trabalhadores_marcos (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    conversation_id uuid not null references public.conversations(id) on delete cascade,
    criada_em timestamptz not null,
    mensagem_id uuid not null,
    impressao text,
    rotina_id uuid,
    trabalhador_id uuid,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    constraint trabalhadores_marcos_quem_le_check check (num_nonnulls(rotina_id, trabalhador_id) = 1),
    foreign key (organization_id, rotina_id)
      references public.trabalhadores_rotinas(organization_id, id) on delete cascade,
    foreign key (organization_id, trabalhador_id)
      references public.trabalhadores_equipe(organization_id, id) on delete cascade,
    unique nulls not distinct (organization_id, conversation_id, rotina_id, trabalhador_id)
  );
  create index if not exists trabalhadores_marcos_por_conversa
    on public.trabalhadores_marcos (conversation_id);
  create index if not exists trabalhadores_marcos_por_rotina
    on public.trabalhadores_marcos (organization_id, rotina_id) where rotina_id is not null;
  create index if not exists trabalhadores_marcos_por_trabalhador
    on public.trabalhadores_marcos (organization_id, trabalhador_id) where trabalhador_id is not null;
  alter table public.trabalhadores_leituras
    add column if not exists mensagens integer,
    add column if not exists primeira_id uuid,
    add column if not exists ultima_id uuid;
  alter table public.trabalhadores_relatorios
    add column if not exists cobertura jsonb,
    add column if not exists resumo text,
    add column if not exists redigido_em timestamptz;
  alter table public.trabalhadores_achados
    add column if not exists situacao text not null default 'novo',
    add column if not exists motivo_ignorado text,
    add column if not exists tarefa_id uuid,
    add column if not exists versao_do_agente uuid references public.ai_agent_versions(id) on delete set null;
  alter table public.trabalhadores_achados
    drop constraint if exists trabalhadores_achados_categoria_check,
    add constraint trabalhadores_achados_categoria_check check (categoria in (
      'pergunta_sem_resposta', 'resposta_fora_do_ensinado', 'cliente_esperando', 'motivo_de_perda', 'sem_proximo_passo',
      'transferencia_evitavel', 'oportunidade', 'resposta_ao_pedido'
    )),
    drop constraint if exists trabalhadores_achados_situacao_check,
    add constraint trabalhadores_achados_situacao_check check (situacao in ('novo', 'em_correcao', 'monitorando', 'ignorado', 'resolvido')),
    drop constraint if exists trabalhadores_achados_tarefa_fk,
    add constraint trabalhadores_achados_tarefa_fk foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete set null (tarefa_id);
  -- Um achado cita várias mensagens da mesma conversa: a unicidade passa a ser da mensagem.
  -- O nome do índice antigo fica num índice comum: ao voltar para a versão anterior, o `if not exists` dela o encontra e não
  -- tenta criar o único, que as provas novas recusariam.
  if exists (select 1 from pg_index where indexrelid = to_regclass('public.trabalhadores_provas_conversa_uma_vez') and indisunique) then
    drop index public.trabalhadores_provas_conversa_uma_vez;
  end if;
  create index if not exists trabalhadores_provas_conversa_uma_vez
    on public.trabalhadores_provas (organization_id, achado_id, conversation_id) where conversation_id is not null;
  alter table public.trabalhadores_provas
    add column if not exists message_id uuid references public.messages(id) on delete set null;
  create unique index if not exists trabalhadores_provas_mensagem_uma_vez
    on public.trabalhadores_provas (organization_id, achado_id, message_id) where message_id is not null;
  create index if not exists trabalhadores_provas_por_mensagem
    on public.trabalhadores_provas (message_id) where message_id is not null;

  -- ── Entregas e propostas
  create table if not exists public.trabalhadores_entregas (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    execucao_id uuid,
    tipo text not null
      constraint trabalhadores_entregas_tipo_check check (tipo in ('analise', 'proposta', 'ensaio', 'avaliacao', 'contribuicao', 'texto')),
    titulo text not null,
    resumo text,
    ref_id uuid,
    conteudo jsonb,
    redigido_em timestamptz,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    foreign key (organization_id, execucao_id)
      references public.trabalhadores_execucoes(organization_id, id) on delete set null (execucao_id)
  );
  create index if not exists trabalhadores_entregas_por_tarefa
    on public.trabalhadores_entregas (organization_id, tarefa_id);
  create table if not exists public.trabalhadores_propostas (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    execucao_id uuid,
    operacao text not null
      constraint trabalhadores_propostas_operacao_check check (operacao in (
        'operacao.montar', 'agente.criar', 'agente.alterar', 'agente.reverter', 'funil.criar', 'funil.etapas',
        'agenda.tipo', 'agenda.jornada', 'retorno.fluxo', 'retorno.reverter', 'negocios.mover', 'negocios.tarefa',
        'negocios.inscrever', 'memoria.anotar'
      )),
    titulo text not null,
    justificativa text,
    conteudo jsonb,
    base jsonb not null default '{}'::jsonb,
    efeitos jsonb not null default '[]'::jsonb,
    impressao text not null,
    situacao text not null default 'em_revisao'
      constraint trabalhadores_propostas_situacao_check check (situacao in (
        'em_revisao', 'ajuste_pedido', 'aprovada', 'rejeitada', 'vencida', 'substituida', 'aplicando', 'aplicada',
        'aplicada_em_parte', 'revertida'
      )),
    reversivel boolean not null default false,
    valida_ate timestamptz not null default now() + interval '72 hours',
    versao_da_operacao integer not null default 1,
    substitui_id uuid,
    achado_id uuid,
    melhoria_id uuid references public.flywheel_distiller_proposals(id) on delete set null,
    -- Algo foi aplicado e as medições ainda não foram agendadas: até lá a tarefa não conclui.
    medicao_pendente_desde timestamptz,
    redigido_em timestamptz,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    foreign key (organization_id, execucao_id)
      references public.trabalhadores_execucoes(organization_id, id) on delete set null (execucao_id),
    foreign key (organization_id, substitui_id)
      references public.trabalhadores_propostas(organization_id, id) on delete set null (substitui_id),
    foreign key (organization_id, achado_id)
      references public.trabalhadores_achados(organization_id, id) on delete set null (achado_id),
    constraint trabalhadores_propostas_conteudo_check check (conteudo is not null or redigido_em is not null)
  );
  create index if not exists trabalhadores_propostas_por_tarefa
    on public.trabalhadores_propostas (organization_id, tarefa_id);
  create index if not exists trabalhadores_propostas_por_situacao
    on public.trabalhadores_propostas (organization_id, situacao, created_at desc);
  create table if not exists public.trabalhadores_itens (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    proposta_id uuid not null,
    ordem integer not null,
    alvo_tipo text not null
      constraint trabalhadores_itens_alvo_tipo_check check (alvo_tipo in (
        'conversa', 'negocio', 'contato', 'agente', 'versao_de_agente', 'funil', 'fluxo_de_retorno', 'tipo_de_agendamento',
        'tarefa_humana', 'relatorio_do_dia', 'melhoria_da_ia', 'etapa', 'jornada', 'inscricao', 'anotacao'
      )),
    alvo_id uuid,
    acao text not null,
    antes jsonb,
    depois jsonb,
    efeitos jsonb not null default '[]'::jsonb,
    situacao text not null default 'pendente'
      constraint trabalhadores_itens_situacao_check check (situacao in (
        'pendente', 'excluido', 'pulado', 'aplicando', 'aplicado', 'recusado', 'incerto', 'revertendo', 'revertido'
      )),
    motivo text
      constraint trabalhadores_itens_motivo_check check (motivo ~ '^[a-z0-9_]{1,60}$'),
    recibo jsonb,
    -- Do servidor e estável: é ela que reconhece o efeito depois de uma queda.
    chave uuid not null default gen_random_uuid() unique,
    aplicando_desde timestamptz,
    tentativas smallint not null default 0,
    aplicado_em timestamptz,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, proposta_id)
      references public.trabalhadores_propostas(organization_id, id) on delete cascade,
    unique (organization_id, proposta_id, ordem)
  );
  create index if not exists trabalhadores_itens_por_alvo
    on public.trabalhadores_itens (organization_id, alvo_id) where alvo_id is not null;
  create table if not exists public.trabalhadores_decisoes (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    proposta_id uuid not null,
    decisao text not null
      constraint trabalhadores_decisoes_decisao_check check (decisao in ('aprovar', 'rejeitar', 'pedir_ajuste')),
    impressao text not null,
    autor uuid references auth.users(id) on delete set null,
    papel text,
    por_mandato boolean not null default false,
    itens_excluidos uuid[] not null default '{}'::uuid[],
    comentario text,
    valida_ate timestamptz,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, proposta_id)
      references public.trabalhadores_propostas(organization_id, id) on delete cascade
  );
  create index if not exists trabalhadores_decisoes_por_proposta
    on public.trabalhadores_decisoes (organization_id, proposta_id);

  -- ── Ensaios, avaliações e métricas
  create table if not exists public.trabalhadores_ensaios (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid,
    proposta_id uuid,
    agent_id uuid not null references public.ai_agents(id) on delete cascade,
    versao_atual_id uuid references public.ai_agent_versions(id) on delete set null,
    versao_candidata_id uuid references public.ai_agent_versions(id) on delete set null,
    impressao_candidata text,
    situacao text not null default 'na_fila'
      constraint trabalhadores_ensaios_situacao_check check (situacao in ('na_fila', 'rodando', 'concluido', 'falhou')),
    placar jsonb,
    custo_microdolares bigint,
    -- A última vez que o custo mudou: é por ela que o teste entra na conta do mês.
    gasto_em timestamptz,
    -- A parte do custo que é só reserva de uma chamada em andamento. Passada a hora, vale como gasto.
    reservado_microdolares bigint not null default 0,
    reserva_ate timestamptz,
    -- A última vez que esperou por reserva de outra chamada: os que não esperam passam na frente.
    esperou_em timestamptz,
    autor uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    foreign key (organization_id, proposta_id)
      references public.trabalhadores_propostas(organization_id, id) on delete set null (proposta_id)
  );
  create table if not exists public.trabalhadores_ensaio_casos (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    ensaio_id uuid not null,
    ordem integer not null,
    origem_conversation_id uuid references public.conversations(id) on delete set null,
    contexto jsonb,
    pergunta text not null,
    reservado boolean not null default false,
    esperado text,
    atual jsonb,
    candidata jsonb,
    veredito jsonb,
    redigido_em timestamptz,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, ensaio_id)
      references public.trabalhadores_ensaios(organization_id, id) on delete cascade,
    unique (organization_id, ensaio_id, ordem)
  );
  create index if not exists trabalhadores_ensaio_casos_por_conversa
    on public.trabalhadores_ensaio_casos (origem_conversation_id) where origem_conversation_id is not null;
  create table if not exists public.trabalhadores_avaliacoes (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    proposta_id uuid,
    indicador text not null
      constraint trabalhadores_avaliacoes_indicador_check check (indicador in (
        'atendimentos', 'passados_para_pessoa', 'negocios_criados', 'ganhos_no_periodo', 'perdidos_no_periodo',
        'conversao_dos_criados', 'taxa_de_fechamento', 'espera_por_resposta_p90', 'clientes_aguardando',
        'negocios_sem_proximo_passo', 'faltas_na_agenda', 'responderam_no_grupo', 'agendaram_no_grupo',
        'descadastros_no_grupo'
      )),
    -- Congelado ao agendar: não encolhe quando uma pessoa do grupo sai do cadastro.
    grupo_total integer not null default 0,
    referencia jsonb,
    janela_inicio timestamptz not null,
    medir_em timestamptz not null,
    situacao text not null default 'agendada'
      constraint trabalhadores_avaliacoes_situacao_check check (situacao in ('agendada', 'medida', 'sem_dado', 'cancelada')),
    resultado jsonb,
    grau text
      constraint trabalhadores_avaliacoes_grau_check check (grau in ('observado', 'comparado', 'insuficiente')),
    recomendacao text
      constraint trabalhadores_avaliacoes_recomendacao_check check (recomendacao in ('manter', 'ajustar', 'reverter', 'esperar')),
    ressalvas jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    foreign key (organization_id, proposta_id)
      references public.trabalhadores_propostas(organization_id, id) on delete set null (proposta_id)
  );
  create index if not exists trabalhadores_avaliacoes_a_medir
    on public.trabalhadores_avaliacoes (medir_em) where situacao = 'agendada';
  -- Uma medição valendo por mudança e indicador. Ela nasce `cancelada` e só passa a valer com o grupo inteiro gravado.
  create unique index if not exists trabalhadores_avaliacoes_uma_por_proposta
    on public.trabalhadores_avaliacoes (organization_id, proposta_id, indicador) where proposta_id is not null and situacao <> 'cancelada';
  create table if not exists public.trabalhadores_avaliacao_alvos (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    avaliacao_id uuid not null,
    contact_id uuid not null,
    lead_id uuid references public.crm_leads(id) on delete set null,
    incluido_em timestamptz not null default now(),
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, avaliacao_id)
      references public.trabalhadores_avaliacoes(organization_id, id) on delete cascade,
    foreign key (organization_id, contact_id)
      references public.contacts(organization_id, id) on delete cascade,
    unique (organization_id, avaliacao_id, contact_id)
  );
  create index if not exists trabalhadores_avaliacao_alvos_por_contato
    on public.trabalhadores_avaliacao_alvos (contact_id);
  create index if not exists trabalhadores_avaliacao_alvos_por_negocio
    on public.trabalhadores_avaliacao_alvos (lead_id) where lead_id is not null;
  create table if not exists public.trabalhadores_metricas (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    tarefa_id uuid not null,
    execucao_id uuid,
    metrica text not null
      constraint trabalhadores_metricas_metrica_check check (metrica in (
        'atendimentos', 'passados_para_pessoa', 'negocios_criados', 'ganhos_no_periodo', 'perdidos_no_periodo',
        'conversao_dos_criados', 'taxa_de_fechamento', 'espera_por_resposta_p90', 'clientes_aguardando',
        'negocios_sem_proximo_passo', 'faltas_na_agenda', 'responderam_no_grupo', 'agendaram_no_grupo',
        'descadastros_no_grupo'
      )),
    -- Nulo é "não medido", nunca zero.
    valor numeric,
    numerador numeric,
    denominador numeric,
    unidade text not null
      constraint trabalhadores_metricas_unidade_check check (unidade in ('contagem', 'proporcao', 'segundos')),
    definicao text not null,
    de timestamptz not null,
    ate timestamptz not null,
    fuso text not null,
    calculado_em timestamptz not null default now(),
    ressalvas text[] not null default '{}'::text[],
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete cascade,
    foreign key (organization_id, execucao_id)
      references public.trabalhadores_execucoes(organization_id, id) on delete set null (execucao_id)
  );
  create index if not exists trabalhadores_metricas_por_tarefa
    on public.trabalhadores_metricas (organization_id, tarefa_id);
  create table if not exists public.trabalhadores_disparos (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    rotina_id uuid not null,
    chave text not null,
    situacao text not null
      constraint trabalhadores_disparos_situacao_check check (situacao in ('criou', 'juntou', 'pulou')),
    motivo text
      constraint trabalhadores_disparos_motivo_check check (motivo ~ '^[a-z0-9_]{1,60}$'),
    tarefa_id uuid,
    quantidade integer not null default 1,
    created_at timestamptz not null default now(),
    primary key (organization_id, id),
    foreign key (organization_id, rotina_id)
      references public.trabalhadores_rotinas(organization_id, id) on delete cascade,
    foreign key (organization_id, tarefa_id)
      references public.trabalhadores_tarefas(organization_id, id) on delete set null (tarefa_id),
    unique (organization_id, rotina_id, chave)
  );

  -- ── Gatilhos
  drop trigger if exists trg_trabalhadores_revisao_antes on public.trabalhadores_equipe;
  create trigger trg_trabalhadores_revisao_antes before insert or update on public.trabalhadores_equipe
    for each row execute function public.fn_trabalhadores_revisao_antes();
  drop trigger if exists trg_trabalhadores_revisao_depois on public.trabalhadores_equipe;
  create trigger trg_trabalhadores_revisao_depois after insert or update on public.trabalhadores_equipe
    for each row execute function public.fn_trabalhadores_revisao_depois();
  -- Quem veio da 9842 ganha a revisão 1.
  insert into public.trabalhadores_equipe_revisoes (organization_id, trabalhador_id, numero, conteudo, autor)
    select e.organization_id, e.id, e.revisao, public.fn_trabalhadores_conteudo_da_revisao(to_jsonb(e)), e.criada_por
      from public.trabalhadores_equipe e
     where not exists (select 1 from public.trabalhadores_equipe_revisoes r
                        where r.organization_id = e.organization_id and r.trabalhador_id = e.id)
  on conflict do nothing;
  drop trigger if exists trg_trabalhadores_rotina_proxima on public.trabalhadores_rotinas;
  create trigger trg_trabalhadores_rotina_proxima
    before insert or update of gatilho, periodicidade, dia_semana, hora, fuso, situacao on public.trabalhadores_rotinas
    for each row execute function public.fn_trabalhadores_rotina_proxima();
  update public.trabalhadores_rotinas set situacao = situacao
   where situacao = 'ativa' and gatilho = 'horario' and proxima_em is null;
  drop trigger if exists trg_trabalhadores_pedido_da_rotina on public.trabalhadores_rotinas;
  create trigger trg_trabalhadores_pedido_da_rotina before insert or update of pedido_de_trabalhador on public.trabalhadores_rotinas
    for each row execute function public.fn_trabalhadores_pedido_da_rotina();
  drop trigger if exists trg_trabalhadores_rotina_revisao on public.trabalhadores_rotinas;
  create trigger trg_trabalhadores_rotina_revisao before update on public.trabalhadores_rotinas
    for each row execute function public.fn_trabalhadores_rotina_revisao();
  drop trigger if exists trg_trabalhadores_rotina_avisa on public.trabalhadores_rotinas;
  create trigger trg_trabalhadores_rotina_avisa after update of situacao, motivo_pausa, falhas_seguidas or delete on public.trabalhadores_rotinas
    for each row execute function public.fn_trabalhadores_rotina_avisa();
  drop trigger if exists trg_trabalhadores_tarefa_antes on public.trabalhadores_tarefas;
  create trigger trg_trabalhadores_tarefa_antes before insert on public.trabalhadores_tarefas
    for each row execute function public.fn_trabalhadores_tarefa_antes();
  drop trigger if exists trg_trabalhadores_limite_fica on public.trabalhadores_tarefas;
  create trigger trg_trabalhadores_limite_fica
    before insert or update of canal_id, pipeline_id, limitada_a_canal, limitada_a_funil, pedido_de_trabalhador on public.trabalhadores_tarefas
    for each row execute function public.fn_trabalhadores_limite_fica();
  update public.trabalhadores_tarefas set canal_id = canal_id
   where (canal_id is not null and not limitada_a_canal) or (pipeline_id is not null and not limitada_a_funil);
  drop trigger if exists trg_trabalhadores_sem_ciclo on public.trabalhadores_dependencias;
  create trigger trg_trabalhadores_sem_ciclo before insert or update of tarefa_id, depende_de_id on public.trabalhadores_dependencias
    for each row execute function public.fn_trabalhadores_sem_ciclo();
  drop trigger if exists trg_trabalhadores_proposta_substitui on public.trabalhadores_propostas;
  create trigger trg_trabalhadores_proposta_substitui after insert on public.trabalhadores_propostas
    for each row when (new.substitui_id is not null) execute function public.fn_trabalhadores_proposta_substitui();
  drop trigger if exists trg_trabalhadores_decisao_so_insere on public.trabalhadores_decisoes;
  create trigger trg_trabalhadores_decisao_so_insere before update on public.trabalhadores_decisoes
    for each row execute function public.fn_trabalhadores_decisao_so_insere();

  -- Depois da redação, texto novo não entra. Os argumentos são as colunas de texto de cada tabela.
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_tarefas;
  create trigger trg_trabalhadores_texto_redigido before update of titulo, pedido, objetivo, criterio, resumo_final, assistente_conversa
    on public.trabalhadores_tarefas for each row when (old.redigido_em is not null)
    execute function public.fn_trabalhadores_texto_redigido('titulo', 'pedido', 'objetivo', 'criterio', 'resumo_final', 'assistente_conversa');
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_rotinas;
  create trigger trg_trabalhadores_texto_redigido before insert or update of tarefa_de_origem_id on public.trabalhadores_rotinas
    for each row when (new.tarefa_de_origem_id is not null) execute function public.fn_trabalhadores_texto_redigido('tarefa_de_origem_id');
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_comentarios;
  create trigger trg_trabalhadores_texto_redigido before insert or update of texto on public.trabalhadores_comentarios
    for each row execute function public.fn_trabalhadores_texto_redigido('texto');
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_entregas;
  create trigger trg_trabalhadores_texto_redigido before insert or update of titulo, resumo, conteudo on public.trabalhadores_entregas
    for each row execute function public.fn_trabalhadores_texto_redigido('titulo', 'resumo', 'conteudo');
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_propostas;
  create trigger trg_trabalhadores_texto_redigido before insert or update of titulo, justificativa, conteudo on public.trabalhadores_propostas
    for each row execute function public.fn_trabalhadores_texto_redigido('titulo', 'justificativa', 'conteudo');
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_itens;
  create trigger trg_trabalhadores_texto_redigido before insert or update of antes, depois, recibo on public.trabalhadores_itens
    for each row execute function public.fn_trabalhadores_texto_redigido('antes', 'depois', 'recibo');
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_relatorios;
  create trigger trg_trabalhadores_texto_redigido before insert or update of resumo on public.trabalhadores_relatorios
    for each row execute function public.fn_trabalhadores_texto_redigido('resumo');
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_achados;
  create trigger trg_trabalhadores_texto_redigido before insert or update of titulo, explicacao, motivo_ignorado on public.trabalhadores_achados
    for each row execute function public.fn_trabalhadores_texto_redigido('titulo', 'explicacao', 'motivo_ignorado');
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_provas;
  create trigger trg_trabalhadores_texto_redigido before insert on public.trabalhadores_provas
    for each row execute function public.fn_trabalhadores_texto_redigido();
  drop trigger if exists trg_trabalhadores_texto_redigido on public.trabalhadores_ensaio_casos;
  create trigger trg_trabalhadores_texto_redigido
    before insert or update of contexto, pergunta, esperado, atual, candidata, veredito on public.trabalhadores_ensaio_casos
    for each row execute function public.fn_trabalhadores_texto_redigido('contexto', 'pergunta', 'esperado', 'atual', 'candidata', 'veredito');

  -- A conversa é da empresa da linha.
  foreach v_tabela in array array['trabalhadores_leituras', 'trabalhadores_provas', 'trabalhadores_selecao', 'trabalhadores_marcos'] loop
    execute format('drop trigger if exists trg_trabalhadores_conferir_conversa on public.%I', v_tabela);
    execute format('create trigger trg_trabalhadores_conferir_conversa
      before insert or update of organization_id, conversation_id on public.%I
      for each row execute function public.fn_trabalhadores_conferir_conversa()', v_tabela);
  end loop;
  drop trigger if exists trg_trabalhadores_prova_da_leitura on public.trabalhadores_provas;
  create trigger trg_trabalhadores_prova_da_leitura
    before insert or update of message_id, achado_id on public.trabalhadores_provas
    for each row when (new.message_id is not null) execute function public.fn_trabalhadores_prova_da_leitura();
  drop trigger if exists trg_trabalhadores_prova_sem_conversa on public.trabalhadores_provas;
  create trigger trg_trabalhadores_prova_sem_conversa
    after update of conversation_id on public.trabalhadores_provas
    for each row when (old.conversation_id is not null and new.conversation_id is null)
    execute function public.fn_trabalhadores_prova_sem_conversa();
  -- Contato pessoal, anonimizado e grupo ficam de fora (o nome vem depois de `conferir_*`: a empresa é conferida antes).
  drop trigger if exists trg_trabalhadores_recusar_fora on public.trabalhadores_vinculos;
  create trigger trg_trabalhadores_recusar_fora before insert or update on public.trabalhadores_vinculos
    for each row execute function public.fn_trabalhadores_recusar_fora('', 'alvo_id');
  drop trigger if exists trg_trabalhadores_recusar_fora on public.trabalhadores_selecao;
  create trigger trg_trabalhadores_recusar_fora before insert on public.trabalhadores_selecao
    for each row when (new.situacao <> 'fora') execute function public.fn_trabalhadores_recusar_fora('conversa', 'conversation_id');
  drop trigger if exists trg_trabalhadores_recusar_fora on public.trabalhadores_leituras;
  create trigger trg_trabalhadores_recusar_fora before insert on public.trabalhadores_leituras
    for each row execute function public.fn_trabalhadores_recusar_fora('conversa', 'conversation_id');
  drop trigger if exists trg_trabalhadores_recusar_fora on public.trabalhadores_ensaio_casos;
  create trigger trg_trabalhadores_recusar_fora before insert on public.trabalhadores_ensaio_casos
    for each row execute function public.fn_trabalhadores_recusar_fora('conversa', 'origem_conversation_id');
  drop trigger if exists trg_trabalhadores_recusar_fora on public.trabalhadores_avaliacao_alvos;
  create trigger trg_trabalhadores_recusar_fora before insert on public.trabalhadores_avaliacao_alvos
    for each row execute function public.fn_trabalhadores_recusar_fora('contato', 'contact_id');
  drop trigger if exists trg_trabalhadores_recusar_fora on public.trabalhadores_itens;
  create trigger trg_trabalhadores_recusar_fora before insert or update of organization_id, alvo_tipo, alvo_id on public.trabalhadores_itens
    for each row execute function public.fn_trabalhadores_recusar_fora('qualquer', 'alvo_id');
  -- Chaves simples para tabelas do CRM: a igualdade de empresa é conferida por gatilho.
  drop trigger if exists trg_trabalhadores_conferir_referencias on public.trabalhadores_contas;
  create trigger trg_trabalhadores_conferir_referencias before insert or update on public.trabalhadores_contas
    for each row execute function public.fn_trabalhadores_conferir_referencias('credential_id', 'ai_provider_credentials');
  drop trigger if exists trg_trabalhadores_conferir_referencias on public.trabalhadores_tarefas;
  create trigger trg_trabalhadores_conferir_referencias before insert or update of organization_id, canal_id, pipeline_id on public.trabalhadores_tarefas
    for each row execute function public.fn_trabalhadores_conferir_referencias('canal_id', 'channel_sessions', 'pipeline_id', 'crm_pipelines');
  drop trigger if exists trg_trabalhadores_conferir_referencias on public.trabalhadores_execucoes;
  create trigger trg_trabalhadores_conferir_referencias before insert or update of organization_id, api_token_id on public.trabalhadores_execucoes
    for each row execute function public.fn_trabalhadores_conferir_referencias('api_token_id', 'api_tokens');
  drop trigger if exists trg_trabalhadores_conferir_referencias on public.trabalhadores_achados;
  create trigger trg_trabalhadores_conferir_referencias before insert or update of organization_id, versao_do_agente on public.trabalhadores_achados
    for each row execute function public.fn_trabalhadores_conferir_referencias('versao_do_agente', 'ai_agent_versions');
  drop trigger if exists trg_trabalhadores_conferir_referencias on public.trabalhadores_propostas;
  create trigger trg_trabalhadores_conferir_referencias before insert or update of organization_id, melhoria_id on public.trabalhadores_propostas
    for each row execute function public.fn_trabalhadores_conferir_referencias('melhoria_id', 'flywheel_distiller_proposals');
  drop trigger if exists trg_trabalhadores_conferir_referencias on public.trabalhadores_ensaios;
  create trigger trg_trabalhadores_conferir_referencias before insert or update on public.trabalhadores_ensaios
    for each row execute function public.fn_trabalhadores_conferir_referencias(
      'agent_id', 'ai_agents', 'versao_atual_id', 'ai_agent_versions', 'versao_candidata_id', 'ai_agent_versions');
  drop trigger if exists trg_trabalhadores_conferir_referencias on public.trabalhadores_ensaio_casos;
  create trigger trg_trabalhadores_conferir_referencias
    before insert or update of organization_id, origem_conversation_id on public.trabalhadores_ensaio_casos
    for each row execute function public.fn_trabalhadores_conferir_referencias('origem_conversation_id', 'conversations');
  drop trigger if exists trg_trabalhadores_conferir_referencias on public.trabalhadores_avaliacao_alvos;
  create trigger trg_trabalhadores_conferir_referencias before insert or update of organization_id, lead_id on public.trabalhadores_avaliacao_alvos
    for each row execute function public.fn_trabalhadores_conferir_referencias('lead_id', 'crm_leads');

  -- O que os trabalhadores fazem é da gestão: a leitura passa pela aplicação, que confere o papel.
  foreach v_tabela in array array[
    'trabalhadores_equipe', 'trabalhadores_equipe_revisoes', 'trabalhadores_contas', 'trabalhadores_executores',
    'trabalhadores_rotinas', 'trabalhadores_disparos', 'trabalhadores_tarefas', 'trabalhadores_vinculos',
    'trabalhadores_dependencias', 'trabalhadores_comentarios', 'trabalhadores_eventos', 'trabalhadores_execucoes',
    'trabalhadores_selecao', 'trabalhadores_marcos', 'trabalhadores_leituras', 'trabalhadores_relatorios',
    'trabalhadores_achados', 'trabalhadores_provas', 'trabalhadores_correcoes', 'trabalhadores_entregas',
    'trabalhadores_propostas', 'trabalhadores_itens', 'trabalhadores_decisoes', 'trabalhadores_ensaios',
    'trabalhadores_ensaio_casos', 'trabalhadores_avaliacoes', 'trabalhadores_avaliacao_alvos', 'trabalhadores_metricas',
    'trabalhadores_negocios_anteriores'
  ] loop
    execute format('alter table public.%I enable row level security', v_tabela);
    execute format('revoke all on public.%I from public, anon, authenticated', v_tabela);
    execute format('grant select, insert, update, delete on public.%I to service_role', v_tabela);
    execute format('drop policy if exists %I on public.%I', v_tabela || '_sem_acesso_de_sessao', v_tabela);
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (false) with check (false)',
      v_tabela || '_sem_acesso_de_sessao', v_tabela);
  end loop;

  -- Decisão só entra: nem o servidor a altera ou apaga.
  revoke all on public.trabalhadores_decisoes from service_role;
  grant select, insert on public.trabalhadores_decisoes to service_role;

  perform public.fn_proteger_modulo_provisionado();
  perform public.fn_trabalhadores_declarar_secoes_lgpd();
end;
$f$;
revoke execute on function public.fn_trabalhadores_provisionar() from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_provisionar() to service_role;

-- ── Regras comuns
create or replace function public.fn_trabalhadores_empresa_ligada(p_org uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $f$
  select exists (select 1 from public.modulos_instalados where modulo = 'trabalhadores' and estado = 'ativo')
     and public.fn_org_operante(p_org)
     and exists (select 1 from public.organizations
                  where id = p_org and settings -> 'trabalhadores' -> 'ativa' = 'true'::jsonb);
$f$;
revoke execute on function public.fn_trabalhadores_empresa_ligada(uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_empresa_ligada(uuid) to service_role;

-- Vínculo aceito, não revogado, de gerente ou administrador. Convite pendente não vale.
create or replace function public.fn_trabalhadores_autor_vale(p_org uuid, p_autor uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $f$
  select exists (select 1 from public.user_organizations
                  where organization_id = p_org and user_id = p_autor and accepted_at is not null
                    and revoked_at is null and role::text in ('manager', 'admin'));
$f$;
revoke execute on function public.fn_trabalhadores_autor_vale(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_autor_vale(uuid, uuid) to service_role;

create or replace function public.fn_trabalhadores_configurar(p_org uuid, p_ligar boolean, p_autor uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if p_ligar is null then raise exception 'trabalhadores_configuracao_invalida'; end if;
  -- Ligar e desligar é do administrador, como na rota. O gerente usa.
  if not exists (select 1 from public.user_organizations
                  where organization_id = p_org and user_id = p_autor and accepted_at is not null
                    and revoked_at is null and role::text = 'admin') then
    raise exception 'trabalhadores_autor_sem_acesso';
  end if;
  update public.organizations
     set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{trabalhadores}',
           coalesce(settings -> 'trabalhadores', '{}'::jsonb)
             || jsonb_build_object('ativa', p_ligar, 'alterado_por', p_autor, 'alterado_em', now()))
   where id = p_org;
end;
$f$;
revoke execute on function public.fn_trabalhadores_configurar(uuid, boolean, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_configurar(uuid, boolean, uuid) to service_role;

-- O número sai da própria linha da tarefa: dois eventos juntos esperam um pelo outro e não há buraco.
create or replace function public.fn_trabalhadores_evento(
  p_org uuid, p_tarefa uuid, p_execucao uuid, p_tipo text, p_ator text, p_ator_id uuid, p_dados jsonb default '{}'::jsonb)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_seq bigint;
begin
  perform 1 from public.organizations where id = p_org for key share;
  update public.trabalhadores_tarefas set evento_seq = evento_seq + 1, atualizada_em = now()
   where organization_id = p_org and id = p_tarefa returning evento_seq into v_seq;
  if v_seq is null then raise exception 'trabalhadores_tarefa_inexistente'; end if;
  insert into public.trabalhadores_eventos (organization_id, tarefa_id, execucao_id, seq, tipo, ator, ator_id, dados)
    values (p_org, p_tarefa, p_execucao, v_seq, p_tipo, p_ator, p_ator_id, jsonb_strip_nulls(coalesce(p_dados, '{}'::jsonb)));
  return v_seq;
end;
$f$;
revoke execute on function public.fn_trabalhadores_evento(uuid, uuid, uuid, text, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_evento(uuid, uuid, uuid, text, text, uuid, jsonb) to service_role;

-- ── Gatilhos das tabelas
create or replace function public.fn_trabalhadores_conteudo_da_revisao(p_linha jsonb)
returns jsonb language sql immutable security definer set search_path = public, pg_temp as $f$
  select jsonb_object_agg(k, p_linha -> k) from unnest(array[
    'nome', 'missao', 'instrucoes', 'funcoes', 'ferramentas', 'autonomia', 'programa', 'modalidade', 'modelo', 'limite_por_dia',
    'minutos_por_execucao', 'chamadas_por_execucao', 'custo_por_execucao_centavos', 'custo_por_mes_centavos']) k;
$f$;
revoke execute on function public.fn_trabalhadores_conteudo_da_revisao(jsonb) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_conteudo_da_revisao(jsonb) to service_role;

create or replace function public.fn_trabalhadores_revisao_antes()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if tg_op = 'INSERT' then
    new.revisao := 1;
  else
    new.revisao := old.revisao;
    if public.fn_trabalhadores_conteudo_da_revisao(to_jsonb(new)) - 'nome'
       is distinct from public.fn_trabalhadores_conteudo_da_revisao(to_jsonb(old)) - 'nome' then
      new.revisao := old.revisao + 1;
    end if;
    new.updated_at := now();
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_revisao_antes() from public, anon, authenticated, service_role;

create or replace function public.fn_trabalhadores_revisao_depois()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if tg_op = 'UPDATE' then
    if new.revisao = old.revisao then return null; end if;
  end if;
  insert into public.trabalhadores_equipe_revisoes (organization_id, trabalhador_id, numero, conteudo, autor)
    values (new.organization_id, new.id, new.revisao, public.fn_trabalhadores_conteudo_da_revisao(to_jsonb(new)),
            case tg_op when 'INSERT' then new.criada_por else new.alterada_por end);
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_revisao_depois() from public, anon, authenticated, service_role;

create or replace function public.fn_trabalhadores_tarefa_antes()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_mae record;
begin
  new.titulo := coalesce(new.titulo, left(new.pedido, 140));
  new.pedido_de_trabalhador := new.origem = 'trabalhador';
  if new.rotina_id is not null then
    select tarefa_de_origem_id, pedido_de_trabalhador or new.pedido_de_trabalhador into new.pedido_de_id, new.pedido_de_trabalhador from public.trabalhadores_rotinas
     where organization_id = new.organization_id and id = new.rotina_id;
  end if;
  if new.tarefa_mae_id is null then
    new.raiz_id := new.id;
    new.profundidade := 0;
    return new;
  end if;
  select raiz_id, profundidade into v_mae from public.trabalhadores_tarefas
   where organization_id = new.organization_id and id = new.tarefa_mae_id;
  if not found then raise exception 'trabalhadores_tarefa_inexistente'; end if;
  if v_mae.profundidade >= 3 then raise exception 'trabalhadores_profundidade_maxima'; end if;
  new.raiz_id := v_mae.raiz_id;
  new.profundidade := v_mae.profundidade + 1;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_tarefa_antes() from public, anon, authenticated, service_role;

-- A rotina herda da tarefa de que nasceu quem escreveu o pedido. Editar não muda a marca nem a tarefa de origem: o texto
-- corrigido ainda pode falar da mesma pessoa, e é pela origem que a redação o alcança.
create or replace function public.fn_trabalhadores_pedido_da_rotina()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if tg_op = 'INSERT' then
    new.pedido_de_trabalhador := coalesce((select pedido_de_trabalhador from public.trabalhadores_tarefas
                                            where organization_id = new.organization_id and id = new.tarefa_de_origem_id), false);
    return new;
  end if;
  new.pedido_de_trabalhador := old.pedido_de_trabalhador;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_pedido_da_rotina() from public, anon, authenticated, service_role;

-- Uma vez limitada, sempre limitada: nem apagar o canal ou o funil, nem quem grava depois, alarga a tarefa. Quem escreveu
-- o pedido também não muda.
create or replace function public.fn_trabalhadores_limite_fica()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  new.limitada_a_canal := coalesce(new.limitada_a_canal, false) or new.canal_id is not null;
  new.limitada_a_funil := coalesce(new.limitada_a_funil, false) or new.pipeline_id is not null;
  if tg_op = 'UPDATE' then
    new.limitada_a_canal := new.limitada_a_canal or old.limitada_a_canal;
    new.limitada_a_funil := new.limitada_a_funil or old.limitada_a_funil;
    new.pedido_de_trabalhador := old.pedido_de_trabalhador;
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_limite_fica() from public, anon, authenticated, service_role;

-- O canal ou o funil que limitava a tarefa foi apagado: sem ele, ela olharia a empresa inteira.
create or replace function public.fn_trabalhadores_limite_apagado(p_org uuid, p_tarefa uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return exists (select 1 from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa and tipo <> 'contribuir'
                    and ((limitada_a_canal and canal_id is null) or (limitada_a_funil and pipeline_id is null)));
end;
$f$;
revoke execute on function public.fn_trabalhadores_limite_apagado(uuid, uuid) from public, anon, authenticated, service_role;

-- ponytail: a trava da fila é uma só para a instalação, e quem a pega só escreve no banco, sem esperar rede. Com muitas
-- empresas movimentadas ao mesmo tempo, o caminho é uma trava por empresa.
-- Depender de si, em círculo, ou da mãe (que espera por ela) nunca terminaria.
create or replace function public.fn_trabalhadores_sem_ciclo()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  if exists (
    with recursive alcanca(id) as (
      select new.depende_de_id
      union
      -- Uma tarefa espera as que ela depende e as filhas dela.
      select x.id from alcanca a cross join lateral (
        select d.depende_de_id as id from public.trabalhadores_dependencias d
         where d.organization_id = new.organization_id and d.tarefa_id = a.id
        union all
        select t.id from public.trabalhadores_tarefas t
         where t.organization_id = new.organization_id and t.tarefa_mae_id = a.id) x
    ), maes(id) as (
      select new.tarefa_id
      union
      select t.tarefa_mae_id from public.trabalhadores_tarefas t join maes m on t.id = m.id
       where t.organization_id = new.organization_id and t.tarefa_mae_id is not null
    )
    select 1 from alcanca join maes using (id)
  ) then
    raise exception 'trabalhadores_dependencia_em_ciclo';
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_sem_ciclo() from public, anon, authenticated, service_role;

create or replace function public.fn_trabalhadores_proposta_substitui()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  update public.trabalhadores_propostas set situacao = 'substituida'
   where organization_id = new.organization_id and id = new.substitui_id and situacao in ('em_revisao', 'ajuste_pedido');
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_proposta_substitui() from public, anon, authenticated, service_role;

-- Passam só a saída do autor do cadastro e a redação do comentário.
create or replace function public.fn_trabalhadores_decisao_so_insere()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if to_jsonb(new) - array['autor', 'comentario'] is distinct from to_jsonb(old) - array['autor', 'comentario']
     or (new.autor is not null and new.autor is distinct from old.autor)
     or (new.comentario is distinct from old.comentario and new.comentario is distinct from '[redigido]') then
    raise exception 'trabalhadores_decisao_nao_muda';
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_decisao_so_insere() from public, anon, authenticated, service_role;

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

-- Argumentos em pares: coluna, tabela. A referência que não mudou não é conferida de novo: excluir um agente leva as versões
-- junto, e soltar uma delas não pode ser barrado porque o agente ou a outra versão já saiu.
create or replace function public.fn_trabalhadores_conferir_referencias()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_alvo uuid;
  v_existe boolean;
begin
  for i in 0 .. tg_nargs - 1 by 2 loop
    v_alvo := (to_jsonb(new) ->> tg_argv[i])::uuid;
    continue when v_alvo is null;
    if tg_op = 'UPDATE' then
      continue when new.organization_id = old.organization_id and v_alvo = (to_jsonb(old) ->> tg_argv[i])::uuid;
    end if;
    execute format('select exists (select 1 from public.%I where id = $1 and organization_id = $2)', tg_argv[i + 1])
      into v_existe using v_alvo, new.organization_id;
    if not v_existe then
      raise exception 'trabalhadores_referencia_de_outra_empresa' using errcode = '23503';
    end if;
  end loop;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_conferir_referencias() from public, anon, authenticated, service_role;

-- A mensagem citada é da conversa e foi lida nesta tarefa: a retomada entrega o que a tentativa anterior leu.
create or replace function public.fn_trabalhadores_prova_da_leitura()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if not exists (
    select 1
      from public.messages m
      join public.trabalhadores_achados a on a.organization_id = new.organization_id and a.id = new.achado_id
      join public.trabalhadores_relatorios r on r.organization_id = a.organization_id and r.id = a.relatorio_id
      join public.trabalhadores_execucoes atual on atual.organization_id = r.organization_id and atual.id = r.execucao_id
      join public.trabalhadores_execucoes e on e.organization_id = atual.organization_id and e.tarefa_id = atual.tarefa_id
      join public.trabalhadores_leituras l
        on l.organization_id = e.organization_id and l.execucao_id = e.id and l.conversation_id = m.conversation_id
      left join public.messages de on de.id = l.primeira_id
      left join public.messages ate on ate.id = l.ultima_id
     where m.id = new.message_id and m.organization_id = new.organization_id and m.conversation_id = new.conversation_id
       and (de.id is null or (m.created_at, m.id) >= (de.created_at, de.id))
       and (ate.id is null or (m.created_at, m.id) <= (ate.created_at, ate.id))
  ) then
    raise exception 'trabalhadores_prova_nao_lida';
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_prova_da_leitura() from public, anon, authenticated, service_role;

-- Por que um alvo não entra; nulo: entra. O único lugar que sabe em que tabela mora cada tipo.
create or replace function public.fn_trabalhadores_alvo_recusado(p_org uuid, p_tipo text, p_alvo uuid)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $f$
declare
  v_tabela text;
  v_contato uuid;
  v_grupo boolean := false;
  v_existe boolean;
begin
  if p_alvo is null then return null; end if;
  if p_tipo in ('contato', 'conversa', 'negocio') then
    if p_tipo = 'contato' then
      select id into v_contato from public.contacts where id = p_alvo and organization_id = p_org;
    elsif p_tipo = 'conversa' then
      select contact_id, is_group into v_contato, v_grupo from public.conversations where id = p_alvo and organization_id = p_org;
    else
      select contact_id into v_contato from public.crm_leads where id = p_alvo and organization_id = p_org;
    end if;
    if not found then return 'referencia_de_outra_empresa'; end if;
    if v_grupo or exists (select 1 from public.contacts
                           where id = v_contato and organization_id = p_org and (is_personal or is_anonymized)) then
      return 'alvo_fora';
    end if;
    return null;
  end if;
  if p_tipo = 'jornada' then
    -- A jornada é de uma pessoa da equipe: o alvo é o usuário.
    v_existe := exists (select 1 from public.user_organizations
                         where organization_id = p_org and user_id = p_alvo and revoked_at is null);
  else
    v_tabela := case p_tipo
      when 'agente' then 'ai_agents' when 'versao_de_agente' then 'ai_agent_versions' when 'funil' then 'crm_pipelines'
      when 'etapa' then 'crm_stages' when 'fluxo_de_retorno' then 'followup_flow_pointers' when 'inscricao' then 'followup_enrollments'
      when 'tipo_de_agendamento' then 'calendar_event_types' when 'tarefa_humana' then 'crm_tasks' when 'anotacao' then 'org_memory_entries'
      when 'relatorio_do_dia' then 'relatorios_operacao_diarios' when 'melhoria_da_ia' then 'flywheel_distiller_proposals' end;
    -- Tipo que ninguém sabe conferir não entra.
    if v_tabela is null then return 'referencia_de_outra_empresa'; end if;
    execute format('select exists (select 1 from public.%I where id = $1 and organization_id = $2)', v_tabela)
      into v_existe using p_alvo, p_org;
  end if;
  return case when v_existe then null else 'referencia_de_outra_empresa' end;
end;
$f$;
revoke execute on function public.fn_trabalhadores_alvo_recusado(uuid, text, uuid) from public, anon, authenticated, service_role;

-- Primeiro argumento: o tipo do alvo; vazio usa `tipo` e 'qualquer' usa `alvo_tipo` da linha. Segundo: a coluna do alvo.
-- De outra empresa, contato pessoal, anonimizado e grupo não entram.
create or replace function public.fn_trabalhadores_recusar_fora()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_linha jsonb := to_jsonb(new);
  v_motivo text;
begin
  -- Quem redige já segura o contato quando procura o que foi lido: a leitura que chega junto entra antes dessa procura
  -- ou espera a redação terminar, e então é recusada. Da conversa que sai, quem cuida é a chave estrangeira.
  if tg_table_name = 'trabalhadores_leituras' then
    perform 1 from public.contacts k join public.conversations c on c.contact_id = k.id and c.organization_id = k.organization_id
     where c.id = (v_linha ->> tg_argv[1])::uuid and c.organization_id = new.organization_id for share of k;
  end if;
  v_motivo := public.fn_trabalhadores_alvo_recusado(new.organization_id,
    case tg_argv[0] when '' then v_linha ->> 'tipo' when 'qualquer' then v_linha ->> 'alvo_tipo' else tg_argv[0] end,
    (v_linha ->> tg_argv[1])::uuid);
  if v_motivo = 'alvo_fora' then raise exception 'trabalhadores_alvo_fora'; end if;
  if v_motivo is not null then raise exception 'trabalhadores_referencia_de_outra_empresa' using errcode = '23503'; end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_recusar_fora() from public, anon, authenticated, service_role;

-- Tarefa redigida não recebe mais texto nenhum, de ninguém. E o que a análise grava não pode falar de quem ficou de fora
-- depois de lido, citado ou não: o resumo cobre tudo que foi lido.
-- `for key share`: a gravação que chega junto espera a redação terminar, e então é recusada.
create or replace function public.fn_trabalhadores_texto_redigido()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_nova jsonb := to_jsonb(new);
  v_antes jsonb := case tg_op when 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  v_execucao uuid;
  v_tarefa uuid;
  v_confere boolean := false;
  v_raizes uuid[];
  v_desde timestamptz[];
begin
  -- Do recibo, só o detalhe é texto: que o efeito aconteceu sempre pode ser registrado.
  if tg_table_name = 'trabalhadores_itens' then
    v_nova := v_nova || jsonb_build_object('recibo', v_nova #> '{recibo,detalhe}');
    v_antes := v_antes || jsonb_build_object('recibo', v_antes #> '{recibo,detalhe}');
  end if;
  if tg_op = 'UPDATE' then
    if not exists (select 1 from unnest(tg_argv) c
                    where v_nova ->> c is not null and v_nova ->> c <> '[redigido]' and v_nova -> c is distinct from v_antes -> c) then
      return new;
    end if;
    if v_antes ->> 'redigido_em' is not null then raise exception 'trabalhadores_tarefa_redigida'; end if;
    -- Por que a gestão ignorou um achado é texto dela, sobre aquele achado: a redação de outro cliente não o impede.
    if tg_table_name = 'trabalhadores_achados' and v_nova -> 'titulo' = v_antes -> 'titulo'
       and v_nova -> 'explicacao' = v_antes -> 'explicacao' then
      return new;
    end if;
  end if;
  if tg_table_name = 'trabalhadores_rotinas' then
    v_tarefa := (v_nova ->> 'tarefa_de_origem_id')::uuid;
  elsif tg_table_name = 'trabalhadores_ensaio_casos' then
    -- A resposta de um caso já criado, de outra pessoa, ainda pode entrar.
    if tg_op = 'UPDATE' then return new; end if;
    select tarefa_id into v_tarefa from public.trabalhadores_ensaios
     where organization_id = new.organization_id and id = (v_nova ->> 'ensaio_id')::uuid;
  elsif tg_table_name = 'trabalhadores_itens' then
    select tarefa_id, execucao_id is not null and (v_nova -> 'antes' is distinct from v_antes -> 'antes'
                                                  or v_nova -> 'depois' is distinct from v_antes -> 'depois')
      into v_tarefa, v_confere from public.trabalhadores_propostas
     where organization_id = new.organization_id and id = (v_nova ->> 'proposta_id')::uuid;
  elsif tg_table_name in ('trabalhadores_relatorios', 'trabalhadores_achados', 'trabalhadores_provas') then
    -- O `tarefa_id` do achado é o de quem o corrige: a tarefa que o escreveu é a da execução do relatório.
    v_execucao := (v_nova ->> 'execucao_id')::uuid;
    if v_execucao is null then
      select r.execucao_id into v_execucao from public.trabalhadores_relatorios r
       where r.organization_id = new.organization_id and r.id = coalesce((v_nova ->> 'relatorio_id')::uuid, (
         select a.relatorio_id from public.trabalhadores_achados a
          where a.organization_id = new.organization_id and a.id = (v_nova ->> 'achado_id')::uuid));
    end if;
    select tarefa_id into v_tarefa from public.trabalhadores_execucoes where organization_id = new.organization_id and id = v_execucao;
  else
    v_tarefa := (v_nova ->> 'tarefa_id')::uuid;
  end if;
  if v_tarefa is null then return new; end if;
  -- Só a linha nova espera a redação. A que já existe está travada por quem a altera, e a redação passa por ela depois da
  -- tarefa: esperar pela tarefa aqui travaria as duas. Uma vê a outra pela própria linha.
  if tg_op = 'INSERT' then
    perform 1 from public.organizations where id = new.organization_id for key share;
    perform 1 from public.trabalhadores_tarefas where organization_id = new.organization_id and id = v_tarefa for key share;
  elsif tg_table_name = 'trabalhadores_rotinas' then
    perform 1 from public.trabalhadores_tarefas where organization_id = new.organization_id and id = v_tarefa for key share;
  end if;
  if exists (select 1 from public.trabalhadores_tarefas
              where organization_id = new.organization_id and id = v_tarefa and redigido_em is not null) then
    raise exception 'trabalhadores_tarefa_redigida';
  end if;
  -- A rotina repete o limite da tarefa de que nasceu; se ele já foi apagado, não há o que repetir.
  if tg_table_name = 'trabalhadores_rotinas' and tg_op = 'INSERT' and exists (
       select 1 from public.trabalhadores_tarefas where organization_id = new.organization_id and id = v_tarefa
          and ((limitada_a_canal and v_nova #>> '{parametros,canal_id}' is null)
            or (limitada_a_funil and v_nova #>> '{parametros,pipeline_id}' is null))) then
    raise exception 'trabalhadores_limite_apagado';
  end if;
  -- O que a execução escreve resume o que ela leu e o que chegou até ela (`recebem`).
  -- Tarefa já redigida não conta: o texto dela não existe mais.
  v_confere := v_confere or tg_table_name in ('trabalhadores_relatorios', 'trabalhadores_entregas')
    or (tg_op = 'INSERT' and tg_table_name in ('trabalhadores_achados', 'trabalhadores_provas'))
    or (tg_table_name in ('trabalhadores_propostas', 'trabalhadores_comentarios') and v_nova ->> 'execucao_id' is not null);
  if not v_confere then return new; end if;
  if public.fn_trabalhadores_alvo_recusado(new.organization_id, 'conversa', (v_nova ->> 'conversation_id')::uuid) is not null then
    raise exception 'trabalhadores_alvo_fora';
  end if;
  select array_agg(x.raiz_id), array_agg(x.em) into v_raizes, v_desde from (
    select t.raiz_id, min(least(l.lida_em, l.created_at)) as em from public.trabalhadores_tarefas t
      join public.trabalhadores_execucoes e on e.organization_id = t.organization_id and e.tarefa_id = t.id
      join public.trabalhadores_leituras l on l.organization_id = e.organization_id and l.execucao_id = e.id
      join public.conversations c on c.organization_id = l.organization_id and c.id = l.conversation_id
      left join public.contacts k on k.organization_id = c.organization_id and k.id = c.contact_id
     where t.organization_id = new.organization_id and t.redigido_em is null
       and t.raiz_id = any(public.fn_trabalhadores_raizes_acima(new.organization_id, v_tarefa))
       and (c.is_group or k.is_personal or k.is_anonymized)
     group by t.raiz_id) x;
  if cardinality(v_raizes) > 0 and exists (
       select 1 from public.fn_trabalhadores_recebem(new.organization_id, v_raizes, v_desde) x where x.id = v_tarefa) then
    raise exception 'trabalhadores_alvo_fora';
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_texto_redigido() from public, anon, authenticated, service_role;

-- ── Fila. Quem muda estado começa pela mesma trava e segue a ordem empresa, rotina, tarefa, execução
-- (a da exclusão em cascata). `sinal` e `somar_uso` ficam fora da fila: travam a tarefa e a execução. `abrir_chamada`, só a execução.
-- Quem já segura um contato pode entrar na fila; quem está na fila nunca trava contato. Conversa vem depois da fila, também
-- para quem as exclui.
create or replace function public.fn_trabalhadores_travar(p_org uuid, p_tarefa uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  perform 1 from public.organizations where id = p_org for key share;
  perform 1 from public.trabalhadores_rotinas r where r.organization_id = p_org and r.id = (
    select rotina_id from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa) for update;
  perform 1 from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa for update;
end;
$f$;
revoke execute on function public.fn_trabalhadores_travar(uuid, uuid) from public, anon, authenticated, service_role;

-- A seleção de conversas e o corte da análise, juntos e uma vez só: quem chega com o corte já fechado não muda nada.
-- Quem saiu do cadastro entre a escolha e a gravação fica de fora.
drop function if exists public.fn_trabalhadores_gravar_selecao(uuid, uuid, jsonb, timestamptz, timestamptz, timestamptz, text);
create or replace function public.fn_trabalhadores_gravar_selecao(
  p_org uuid, p_tarefa uuid, p_linhas jsonb, p_corte timestamptz, p_inicio timestamptz, p_fim timestamptz, p_modo text,
  p_procurou_desde timestamptz, p_leitura_anterior timestamptz)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  perform public.fn_trabalhadores_travar(p_org, p_tarefa);
  update public.trabalhadores_tarefas set corte_em = p_corte, periodo_inicio = p_inicio, periodo_fim = p_fim, modo_de_leitura = p_modo,
         procurou_desde = p_procurou_desde, leitura_anterior_em = p_leitura_anterior
   where organization_id = p_org and id = p_tarefa and corte_em is null;
  if not found then return; end if;
  delete from public.trabalhadores_selecao where organization_id = p_org and tarefa_id = p_tarefa;
  for v_vez in 1 .. 3 loop
    begin
      insert into public.trabalhadores_selecao
        (organization_id, tarefa_id, conversation_id, ordem, situacao, motivo_fora, lida_ate_criada_em, lida_ate_id)
        select p_org, p_tarefa, x.conversation_id, x.ordem, x.situacao, x.motivo_fora, x.lida_ate_criada_em, x.lida_ate_id
          from jsonb_to_recordset(p_linhas) as x(conversation_id uuid, ordem integer, situacao text, motivo_fora text,
                                                 lida_ate_criada_em timestamptz, lida_ate_id uuid)
         where public.fn_trabalhadores_alvo_recusado(p_org, 'conversa', x.conversation_id) is null;
      return;
    exception when raise_exception or foreign_key_violation then
      -- Saiu durante a própria gravação: na próxima volta a consulta já não o traz.
      if v_vez = 3 then raise; end if;
    end;
  end loop;
end;
$f$;
revoke execute on function public.fn_trabalhadores_gravar_selecao(uuid, uuid, jsonb, timestamptz, timestamptz, timestamptz, text, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_gravar_selecao(uuid, uuid, jsonb, timestamptz, timestamptz, timestamptz, text, timestamptz, timestamptz)
  to service_role;

-- A tarefa e tudo que nasceu dela.
create or replace function public.fn_trabalhadores_arvore(p_org uuid, p_tarefa uuid)
returns uuid[] language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return array(
    with recursive arvore(id) as (
      select p_tarefa
      union
      select t.id from public.trabalhadores_tarefas t join arvore a on t.tarefa_mae_id = a.id where t.organization_id = p_org
    )
    select id from arvore);
end;
$f$;
revoke execute on function public.fn_trabalhadores_arvore(uuid, uuid) from public, anon, authenticated, service_role;

-- Quanto da verba já saiu ou está prometido, em microdólares: o que ela gastou, a execução ainda aberta e as filhas.
-- Filha aberta reserva a verba dela (ou o que já passou disso); encerrada devolve o que não gastou, netas incluídas.
-- `p_sem_reserva`: sem o que está só reservado por uma chamada em andamento, que pode voltar.
create or replace function public.fn_trabalhadores_comprometido(p_org uuid, p_tarefa uuid, p_sem_reserva boolean default false)
returns bigint language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return coalesce((select gasto_microdolares from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa), 0)
    + coalesce((select sum(custo_microdolares) from public.trabalhadores_execucoes
                 where organization_id = p_org and tarefa_id = p_tarefa and situacao in ('na_fila', 'rodando', 'parando')), 0)
    - case when p_sem_reserva then
        coalesce((select sum(reservado_microdolares) from public.trabalhadores_execucoes
                   where organization_id = p_org and tarefa_id = p_tarefa and reserva_ate > now()), 0)
        + coalesce((select sum(reservado_microdolares) from public.trabalhadores_ensaios
                     where organization_id = p_org and tarefa_id = p_tarefa and reserva_ate > now()), 0)
      else 0 end
    + coalesce((select sum(greatest(public.fn_trabalhadores_comprometido(p_org, f.id, p_sem_reserva),
                        case when f.situacao in ('concluida', 'falhou', 'cancelada') then 0 else f.verba_centavos * 10000::bigint end))
                  from public.trabalhadores_tarefas f where f.organization_id = p_org and f.tarefa_mae_id = p_tarefa), 0);
end;
$f$;
revoke execute on function public.fn_trabalhadores_comprometido(uuid, uuid, boolean) from public, anon, authenticated, service_role;

-- Depois de a tarefa passar a contar (nasceu ou reabriu): cabe na verba de todas as que estão acima dela? A reserva de uma
-- chamada em andamento não impede: cada chamada desta ainda confere, antes de sair, o que sobra acima.
create or replace function public.fn_trabalhadores_conferir_verba(p_org uuid, p_tarefa uuid)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  if exists (
    with recursive acima(id) as (
      select tarefa_mae_id from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa
      union
      select t.tarefa_mae_id from public.trabalhadores_tarefas t join acima a on t.id = a.id where t.organization_id = p_org
    )
    select 1 from public.trabalhadores_tarefas t join acima using (id)
     where t.organization_id = p_org and t.verba_centavos is not null
       and public.fn_trabalhadores_comprometido(p_org, t.id, true) > t.verba_centavos * 10000::bigint
  ) then
    raise exception 'trabalhadores_verba_maior_que_a_da_mae';
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_conferir_verba(uuid, uuid) from public, anon, authenticated, service_role;

-- O que a tarefa ainda espera das que ela depende. Nulo: nada. A dispensada por uma pessoa não conta mais, e quem já
-- começou não volta a esperar: a que ela usou pode ter sido reaberta depois.
create or replace function public.fn_trabalhadores_dependencia(p_org uuid, p_tarefa uuid)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return (
    select case when bool_or(o.situacao in ('falhou', 'cancelada')) then 'dependencia_falhou'
                when count(*) > 0 then 'espera_outra_tarefa' end
      from public.trabalhadores_dependencias d
      join public.trabalhadores_tarefas o on o.organization_id = d.organization_id and o.id = d.depende_de_id
     where d.organization_id = p_org and d.tarefa_id = p_tarefa and d.dispensada_em is null and o.situacao <> 'concluida'
       and not exists (select 1 from public.trabalhadores_execucoes
                        where organization_id = p_org and tarefa_id = p_tarefa and iniciada_em is not null));
end;
$f$;
revoke execute on function public.fn_trabalhadores_dependencia(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.fn_trabalhadores_filhas_abertas(p_org uuid, p_tarefa uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return exists (select 1 from public.trabalhadores_tarefas where organization_id = p_org and tarefa_mae_id = p_tarefa
                    and situacao not in ('concluida', 'falhou', 'cancelada'));
end;
$f$;
revoke execute on function public.fn_trabalhadores_filhas_abertas(uuid, uuid) from public, anon, authenticated, service_role;

-- A pessoa respondeu ou pediu ajuste depois que a última execução começou: isso ainda precisa ser lido.
create or replace function public.fn_trabalhadores_pedido_novo(p_org uuid, p_tarefa uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return exists (select 1 from public.trabalhadores_comentarios
                  where organization_id = p_org and tarefa_id = p_tarefa and tipo in ('resposta', 'pedido_de_ajuste')
                    and created_at > (select max(iniciada_em) from public.trabalhadores_execucoes
                                       where organization_id = p_org and tarefa_id = p_tarefa));
end;
$f$;
revoke execute on function public.fn_trabalhadores_pedido_novo(uuid, uuid) from public, anon, authenticated, service_role;

-- A conta de uma pessoa só trabalha para ela: ninguém mais cria nem reabre tarefa de um trabalhador que a usa.
create or replace function public.fn_trabalhadores_conferir_titular(p_org uuid, p_trabalhador uuid, p_autor uuid)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  if exists (select 1 from public.trabalhadores_equipe q
               join public.trabalhadores_contas k on k.organization_id = q.organization_id and k.programa = q.programa
                and k.modalidade = 'conta' and k.situacao <> 'desconectada'
              where q.organization_id = p_org and q.id = p_trabalhador and q.modalidade = 'conta' and k.titular is distinct from p_autor) then
    raise exception 'trabalhadores_conta_de_outra_pessoa';
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_conferir_titular(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- Quem responde pelo pedido: quem criou a tarefa e, se um trabalhador a delegou, quem criou as de cima.
create or replace function public.fn_trabalhadores_responsaveis(p_org uuid, p_tarefa uuid)
returns setof uuid language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return query
    with recursive acima(mae, origem, criada_por) as (
      select t.tarefa_mae_id, t.origem, t.criada_por from public.trabalhadores_tarefas t where t.organization_id = p_org and t.id = p_tarefa
      union
      select t.tarefa_mae_id, t.origem, t.criada_por from acima a
        join public.trabalhadores_tarefas t on t.organization_id = p_org and t.id = a.mae
       where a.origem = 'trabalhador'
    )
    select a.criada_por from acima a;
end;
$f$;
revoke execute on function public.fn_trabalhadores_responsaveis(uuid, uuid) from public, anon, authenticated, service_role;

-- Um deles perdeu o acesso: a tarefa não roda mais, e reabri-la só serviria para ela ser cancelada com o que ainda espera decisão.
create or replace function public.fn_trabalhadores_conferir_responsaveis(p_org uuid, p_tarefa uuid)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  if exists (select 1 from public.fn_trabalhadores_responsaveis(p_org, p_tarefa) r(pessoa)
              where not public.fn_trabalhadores_autor_vale(p_org, r.pessoa)) then
    raise exception 'trabalhadores_autor_sem_acesso';
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_conferir_responsaveis(uuid, uuid) from public, anon, authenticated, service_role;

-- O papel que vale na execução: o menor entre o de quem a abriu e o de quem responde pelo pedido. Quem destrava uma tarefa
-- não empresta o papel a ela. Nulo: um deles perdeu o acesso.
create or replace function public.fn_trabalhadores_papel(p_org uuid, p_execucao uuid)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return (
    with responsaveis(pessoa) as (
      select autor from public.trabalhadores_execucoes where organization_id = p_org and id = p_execucao
      union
      select r from public.trabalhadores_execucoes e, public.fn_trabalhadores_responsaveis(p_org, e.tarefa_id) r
       where e.organization_id = p_org and e.id = p_execucao
    )
    select case when bool_and(public.fn_trabalhadores_autor_vale(p_org, pessoa)) is not true then null
                when bool_and(exists (select 1 from public.user_organizations u
                                       where u.organization_id = p_org and u.user_id = pessoa and u.accepted_at is not null
                                         and u.revoked_at is null and u.role::text = 'admin')) then 'admin'
                else 'manager' end
      from responsaveis);
end;
$f$;
revoke execute on function public.fn_trabalhadores_papel(uuid, uuid) from public, anon, authenticated, service_role;

-- Quem deu a última decisão sobre a proposta: é em nome dela que a tarefa segue.
create or replace function public.fn_trabalhadores_quem_decidiu(p_org uuid, p_proposta uuid)
returns uuid language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return (select autor from public.trabalhadores_decisoes where organization_id = p_org and proposta_id = p_proposta
           order by created_at desc, id limit 1);
end;
$f$;
revoke execute on function public.fn_trabalhadores_quem_decidiu(uuid, uuid) from public, anon, authenticated, service_role;

-- `p_autor`: a pessoa que agiu NESTA tarefa (retomou, respondeu, pediu ajuste, decidiu a proposta dela). Nulo: foi
-- consequência de outra coisa (a filha ou a dependência terminou, o relógio), e quem respondia por ela continua.
-- Nulo de volta: já roda, ou é contribuição, que uma pessoa faz no projeto isolado dela e não tem execução.
create or replace function public.fn_trabalhadores_enfileirar(p_org uuid, p_tarefa uuid, p_autor uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_ultima record;
  v_antes record;
  v_id uuid;
  v_autor uuid := p_autor;
begin
  select id, situacao, tentativa, autor, ponto into v_ultima from public.trabalhadores_execucoes
   where organization_id = p_org and tarefa_id = p_tarefa order by tentativa desc limit 1;
  if v_ultima.situacao = 'na_fila' then
    -- Ainda não começou, e vai começar pelo que esta pessoa acabou de pedir.
    update public.trabalhadores_execucoes set autor = p_autor
     where organization_id = p_org and id = v_ultima.id and p_autor is not null;
    return v_ultima.id;
  end if;
  if v_ultima.situacao in ('rodando', 'parando') then return null; end if;
  select situacao, redigido_em, tipo into v_antes from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa;
  -- O pedido foi apagado: não há o que mandar fazer.
  if v_antes.redigido_em is not null then raise exception 'trabalhadores_tarefa_redigida'; end if;
  -- Aberta pelo servidor: quem responde por ela é quem deu a última resposta que ninguém leu ainda.
  if v_autor is null then
    select autor into v_autor from public.trabalhadores_comentarios
     where organization_id = p_org and tarefa_id = p_tarefa and tipo in ('resposta', 'pedido_de_ajuste')
       and created_at > coalesce((select max(iniciada_em) from public.trabalhadores_execucoes
                                   where organization_id = p_org and tarefa_id = p_tarefa), '-infinity')
     order by created_at desc limit 1;
  end if;
  insert into public.trabalhadores_execucoes (organization_id, tarefa_id, tentativa, autor, ponto, continua_de)
    select p_org, p_tarefa, coalesce(v_ultima.tentativa, 0) + 1, coalesce(v_autor, v_ultima.autor, t.criada_por), v_ultima.ponto, v_ultima.id
      from public.trabalhadores_tarefas t where t.organization_id = p_org and t.id = p_tarefa and v_antes.tipo <> 'contribuir'
    returning id into v_id;
  update public.trabalhadores_tarefas set situacao = 'na_fila', motivo = null, encerrada_em = null
   where organization_id = p_org and id = p_tarefa;
  -- Encerrada, ela tinha devolvido a verba que não gastou; reaberta, volta a precisar dela.
  if v_antes.situacao in ('concluida', 'falhou', 'cancelada') then
    perform public.fn_trabalhadores_conferir_verba(p_org, p_tarefa);
  end if;
  return v_id;
end;
$f$;
revoke execute on function public.fn_trabalhadores_enfileirar(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- O que impede a tarefa de concluir, na ordem em que a pessoa precisa agir. Nulo: nada.
create or replace function public.fn_trabalhadores_pendencia(p_org uuid, p_tarefa uuid)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  if exists (
    select 1 from public.trabalhadores_comentarios p
     where p.organization_id = p_org and p.tarefa_id = p_tarefa and p.tipo = 'pergunta'
       and not exists (select 1 from public.trabalhadores_comentarios r
                        where r.organization_id = p_org and r.tarefa_id = p_tarefa and r.responde_a = p.id and r.tipo = 'resposta')
  ) then return 'aguardando_resposta'; end if;
  if exists (select 1 from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = p_tarefa
              and situacao in ('em_revisao', 'aprovada', 'aplicando')) then return 'em_revisao'; end if;
  -- Ninguém sabe ainda se este efeito aconteceu.
  if exists (select 1 from public.trabalhadores_propostas p
               join public.trabalhadores_itens i on i.organization_id = p.organization_id and i.proposta_id = p.id
              where p.organization_id = p_org and p.tarefa_id = p_tarefa and i.situacao = 'incerto') then return 'em_revisao'; end if;
  if public.fn_trabalhadores_filhas_abertas(p_org, p_tarefa) then return 'bloqueada'; end if;
  if exists (select 1 from public.trabalhadores_avaliacoes where organization_id = p_org and tarefa_id = p_tarefa
              and situacao = 'agendada')
     or exists (select 1 from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = p_tarefa
                 and medicao_pendente_desde is not null) then return 'acompanhando'; end if;
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_pendencia(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.fn_trabalhadores_encerrar_tarefa(
  p_org uuid, p_tarefa uuid, p_situacao text, p_motivo text, p_autor uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_tarefa record;
  v_outra record;
begin
  update public.trabalhadores_tarefas set situacao = p_situacao, motivo = p_motivo, encerrada_em = clock_timestamp()
   where organization_id = p_org and id = p_tarefa and situacao not in ('concluida', 'falhou', 'cancelada')
   returning tarefa_mae_id, rotina_id into v_tarefa;
  if not found then return; end if;
  perform public.fn_trabalhadores_evento(p_org, p_tarefa, null, case p_situacao when 'cancelada' then 'tarefa_cancelada' else 'tarefa_encerrada' end,
    case when p_autor is null then 'servidor' else 'pessoa' end, p_autor, jsonb_build_object('situacao', p_situacao, 'motivo', p_motivo));
  if p_situacao <> 'cancelada' then
    update public.trabalhadores_rotinas set falhas_seguidas = case p_situacao when 'concluida' then 0 else falhas_seguidas + 1 end
     where organization_id = p_org and id = v_tarefa.rotina_id;
  end if;
  for v_outra in
    select t.id from public.trabalhadores_dependencias d
      join public.trabalhadores_tarefas t on t.organization_id = d.organization_id and t.id = d.tarefa_id
     where d.organization_id = p_org and d.depende_de_id = p_tarefa and d.dispensada_em is null and t.situacao = 'bloqueada'
       and not exists (select 1 from public.trabalhadores_execucoes e
                        where e.organization_id = p_org and e.tarefa_id = t.id and e.iniciada_em is not null)
     order by t.id
  loop
    if p_situacao <> 'concluida' then
      update public.trabalhadores_tarefas set motivo = 'dependencia_falhou' where organization_id = p_org and id = v_outra.id;
      perform public.fn_trabalhadores_evento(p_org, v_outra.id, null, 'tarefa_bloqueada', 'servidor', null,
        jsonb_build_object('motivo', 'dependencia_falhou', 'tarefa_id', p_tarefa));
    elsif public.fn_trabalhadores_dependencia(p_org, v_outra.id) is null
          and not public.fn_trabalhadores_filhas_abertas(p_org, v_outra.id) then
      perform public.fn_trabalhadores_enfileirar(p_org, v_outra.id, null);
      perform public.fn_trabalhadores_evento(p_org, v_outra.id, null, 'tarefa_liberada', 'servidor', null, jsonb_build_object('tarefa_id', p_tarefa));
    end if;
  end loop;
  if v_tarefa.tarefa_mae_id is not null then
    perform public.fn_trabalhadores_acordar(p_org, v_tarefa.tarefa_mae_id, 'filhas_terminaram');
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_encerrar_tarefa(uuid, uuid, text, text, uuid) from public, anon, authenticated, service_role;

-- `filhas_terminaram` só acorda a mãe que estava esperando por elas, e quando não resta nenhuma.
create or replace function public.fn_trabalhadores_acordar(p_org uuid, p_tarefa uuid, p_motivo text, p_autor uuid default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_situacao text;
  v_execucao uuid;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  perform public.fn_trabalhadores_travar(p_org, p_tarefa);
  select situacao into v_situacao from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa;
  if not found then raise exception 'trabalhadores_tarefa_inexistente'; end if;
  if v_situacao in ('concluida', 'falhou', 'cancelada', 'pausada') or public.fn_trabalhadores_dependencia(p_org, p_tarefa) is not null then
    return null;
  end if;
  if p_motivo = 'filhas_terminaram' and (v_situacao <> 'bloqueada' or public.fn_trabalhadores_filhas_abertas(p_org, p_tarefa)) then
    return null;
  end if;
  v_execucao := public.fn_trabalhadores_enfileirar(p_org, p_tarefa, p_autor);
  if v_execucao is not null and v_situacao <> 'na_fila' then
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, v_execucao, 'tarefa_liberada', 'servidor', null, jsonb_build_object('motivo', p_motivo));
  end if;
  return v_execucao;
end;
$f$;
revoke execute on function public.fn_trabalhadores_acordar(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_acordar(uuid, uuid, text, uuid) to service_role;

-- O único caminho que cancela tarefa com o que pende dela: execução, acesso, proposta e medição. `p_principal` leva o
-- motivo pedido e as outras, o da mãe cancelada; nulo dá o motivo pedido a todas as de `p_tarefas`.
create or replace function public.fn_trabalhadores_cancelar(p_org uuid, p_tarefas uuid[], p_principal uuid, p_motivo text, p_autor uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_todas uuid[];
  v_abertas uuid[];
  v_id uuid;
  v record;
begin
  -- O que uma tarefa aberta delegou sai com ela.
  v_todas := array(
    with recursive abaixo(id) as (
      select id from public.trabalhadores_tarefas
       where organization_id = p_org and id = any(p_tarefas) and situacao not in ('concluida', 'falhou', 'cancelada')
      union
      select t.id from public.trabalhadores_tarefas t join abaixo a on t.tarefa_mae_id = a.id where t.organization_id = p_org
    )
    select id from abaixo);
  perform 1 from public.trabalhadores_tarefas where organization_id = p_org and id = any(v_todas) order by id for update;
  v_abertas := array(select id from public.trabalhadores_tarefas where organization_id = p_org and id = any(v_todas)
                        and situacao not in ('concluida', 'falhou', 'cancelada') order by profundidade, id);
  -- De cima para baixo: a filha que sai não pode acordar a mãe.
  foreach v_id in array v_abertas loop
    perform public.fn_trabalhadores_encerrar_tarefa(p_org, v_id, 'cancelada',
      case when v_id = p_principal or (p_principal is null and v_id = any(p_tarefas)) then p_motivo else 'tarefa_mae_cancelada' end, p_autor);
  end loop;
  for v in
    select e.id, e.situacao, e.api_token_id, t.motivo from public.trabalhadores_execucoes e
      join public.trabalhadores_tarefas t on t.organization_id = e.organization_id and t.id = e.tarefa_id
     where e.organization_id = p_org and e.tarefa_id = any(v_abertas) and e.situacao in ('na_fila', 'rodando', 'parando') order by e.id
  loop
    if v.situacao = 'na_fila' then
      perform public.fn_trabalhadores_fechar(p_org, v.id, 'cancelada', v.motivo);
    else
      update public.trabalhadores_execucoes
         set situacao = 'parando', motivo_falha = case situacao when 'parando' then motivo_falha else v.motivo end
       where organization_id = p_org and id = v.id;
      update public.api_tokens set revoked_at = now()
       where id = v.api_token_id and organization_id = p_org and revoked_at is null;
    end if;
  end loop;
  for v_id in
    select id from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = any(v_abertas)
       and situacao in ('em_revisao', 'ajuste_pedido', 'aprovada', 'aplicando') order by id for update
  loop
    update public.trabalhadores_itens set situacao = 'pulado', motivo = 'tarefa_cancelada'
     where organization_id = p_org and proposta_id = v_id and situacao = 'pendente';
    update public.trabalhadores_propostas set situacao = 'vencida'
     where organization_id = p_org and id = v_id and situacao in ('em_revisao', 'ajuste_pedido');
    perform public.fn_trabalhadores_fechar_proposta(p_org, v_id, 'vencida');
  end loop;
  update public.trabalhadores_avaliacoes set situacao = 'cancelada'
   where organization_id = p_org and tarefa_id = any(v_abertas) and situacao = 'agendada';
end;
$f$;
revoke execute on function public.fn_trabalhadores_cancelar(uuid, uuid[], uuid, text, uuid) from public, anon, authenticated, service_role;

-- Sem execução aberta: conclui, ou fica na situação do que ainda falta.
create or replace function public.fn_trabalhadores_assentar(p_org uuid, p_tarefa uuid, p_autor uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_situacao text;
  v_redigido_em timestamptz;
  v_pendencia text;
begin
  select situacao, redigido_em into v_situacao, v_redigido_em from public.trabalhadores_tarefas
   where organization_id = p_org and id = p_tarefa for update;
  if v_situacao is null or v_situacao in ('concluida', 'falhou', 'cancelada', 'pausada')
     or exists (select 1 from public.trabalhadores_execucoes where organization_id = p_org and tarefa_id = p_tarefa
                 and situacao in ('na_fila', 'rodando', 'parando')) then
    return;
  end if;
  v_pendencia := public.fn_trabalhadores_pendencia(p_org, p_tarefa);
  if v_pendencia is null and v_redigido_em is null and exists (
       select 1 from public.trabalhadores_tarefas where organization_id = p_org and tarefa_mae_id = p_tarefa
          and encerrada_em > (select max(terminada_em) from public.trabalhadores_execucoes
                               where organization_id = p_org and tarefa_id = p_tarefa and iniciada_em is not null)) then
    -- As filhas terminaram enquanto ela esperava uma pessoa: falta ler o que elas trouxeram.
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, public.fn_trabalhadores_enfileirar(p_org, p_tarefa, p_autor),
      'tarefa_liberada', 'servidor', null, jsonb_build_object('motivo', 'filhas_terminaram'));
  elsif v_pendencia is null then
    perform public.fn_trabalhadores_encerrar_tarefa(p_org, p_tarefa, 'concluida', null, p_autor);
  elsif v_pendencia <> v_situacao then
    update public.trabalhadores_tarefas set situacao = v_pendencia, motivo = null where organization_id = p_org and id = p_tarefa;
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_assentar(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- Os números são o acumulado da execução: repetir o mesmo sinal não soma duas vezes. A chamada que terminou depois do
-- encerramento também foi cobrada: só a diferença entra no gasto da tarefa. Quem chama já travou a tarefa e a execução.
create or replace function public.fn_trabalhadores_gravar_uso(p_org uuid, p_execucao uuid, p_uso jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_antes record;
  v_custo bigint;
begin
  if p_uso is null or jsonb_typeof(p_uso) <> 'object' then return; end if;
  select tarefa_id, situacao, custo_microdolares into v_antes from public.trabalhadores_execucoes where organization_id = p_org and id = p_execucao;
  update public.trabalhadores_execucoes
     set entrada = greatest(entrada, (p_uso ->> 'entrada')::bigint),
         entrada_em_cache = greatest(entrada_em_cache, (p_uso ->> 'entrada_em_cache')::bigint),
         saida = greatest(saida, (p_uso ->> 'saida')::bigint),
         custo_microdolares = greatest(custo_microdolares, (p_uso ->> 'custo_microdolares')::bigint)
   where organization_id = p_org and id = p_execucao returning custo_microdolares into v_custo;
  if v_antes.situacao not in ('na_fila', 'rodando', 'parando') and v_custo > coalesce(v_antes.custo_microdolares, 0) then
    update public.trabalhadores_tarefas set gasto_microdolares = gasto_microdolares + v_custo - coalesce(v_antes.custo_microdolares, 0)
     where organization_id = p_org and id = v_antes.tarefa_id;
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_gravar_uso(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- O único lugar que grava estado final de execução.
create or replace function public.fn_trabalhadores_fechar(p_org uuid, p_execucao uuid, p_situacao text, p_motivo text)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_tarefa record;
  v_execucao record;
  v_pendencia text;
begin
  select t.id, t.situacao into v_tarefa
    from public.trabalhadores_tarefas t join public.trabalhadores_execucoes e
      on e.organization_id = t.organization_id and e.tarefa_id = t.id
   where e.organization_id = p_org and e.id = p_execucao;
  if not found then return; end if;
  perform public.fn_trabalhadores_travar(p_org, v_tarefa.id);
  select id, situacao into v_tarefa from public.trabalhadores_tarefas where organization_id = p_org and id = v_tarefa.id;
  update public.trabalhadores_execucoes set situacao = p_situacao, motivo_falha = p_motivo, terminada_em = clock_timestamp(),
         reservado_microdolares = 0
   where organization_id = p_org and id = p_execucao and situacao in ('na_fila', 'rodando', 'parando')
   returning tentativa, continua_de, api_token_id, custo_microdolares into v_execucao;
  if not found then return; end if;
  update public.api_tokens set revoked_at = now()
   where id = v_execucao.api_token_id and organization_id = p_org and revoked_at is null;
  update public.trabalhadores_tarefas set gasto_microdolares = gasto_microdolares + coalesce(v_execucao.custo_microdolares, 0)
   where organization_id = p_org and id = v_tarefa.id;
  perform public.fn_trabalhadores_evento(p_org, v_tarefa.id, p_execucao, 'execucao_encerrada', 'servidor', null,
    jsonb_build_object('situacao', p_situacao, 'motivo', p_motivo, 'tentativa', v_execucao.tentativa));
  if v_tarefa.situacao in ('concluida', 'falhou', 'cancelada', 'pausada') then return; end if;

  if p_situacao = 'cancelada' then
    perform public.fn_trabalhadores_cancelar(p_org, public.fn_trabalhadores_arvore(p_org, v_tarefa.id), v_tarefa.id, p_motivo, null);
    return;
  end if;
  -- Uma repetição só: quem já nasceu de uma falha passageira não ganha outra.
  if p_situacao = 'falhou' and p_motivo in ('fornecedor_fora', 'executor_caiu')
     and not exists (select 1 from public.trabalhadores_execucoes
                      where organization_id = p_org and id = v_execucao.continua_de and situacao = 'falhou'
                        and motivo_falha in ('fornecedor_fora', 'executor_caiu')) then
    perform public.fn_trabalhadores_enfileirar(p_org, v_tarefa.id, null);
    return;
  end if;
  -- Terminando bem ou mal, o que a pessoa pediu enquanto ela rodava abre outra tentativa.
  if public.fn_trabalhadores_pedido_novo(p_org, v_tarefa.id) then
    perform public.fn_trabalhadores_enfileirar(p_org, v_tarefa.id, null);
    return;
  end if;
  if p_situacao = 'concluida' then
    perform public.fn_trabalhadores_assentar(p_org, v_tarefa.id);
    return;
  end if;
  -- Falhou, mas o que ela já entregou ainda espera alguém: a tarefa não some da vista.
  v_pendencia := public.fn_trabalhadores_pendencia(p_org, v_tarefa.id);
  if v_pendencia is null then
    perform public.fn_trabalhadores_encerrar_tarefa(p_org, v_tarefa.id, 'falhou', p_motivo);
  else
    update public.trabalhadores_tarefas set situacao = v_pendencia, motivo = p_motivo
     where organization_id = p_org and id = v_tarefa.id;
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_fechar(uuid, uuid, text, text) from public, anon, authenticated, service_role;

-- Quem diz que terminou bem é o que ficou gravado, não o executor.
create or replace function public.fn_trabalhadores_entregou(p_org uuid, p_execucao uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return exists (select 1 from public.trabalhadores_entregas where organization_id = p_org and execucao_id = p_execucao)
      or exists (select 1 from public.trabalhadores_relatorios where organization_id = p_org and execucao_id = p_execucao)
      or exists (select 1 from public.trabalhadores_propostas where organization_id = p_org and execucao_id = p_execucao)
      or exists (select 1 from public.trabalhadores_comentarios
                  where organization_id = p_org and execucao_id = p_execucao and tipo = 'pergunta')
      or exists (select 1 from public.trabalhadores_tarefas
                  where organization_id = p_org and origem = 'trabalhador' and origem_id = p_execucao and tarefa_mae_id is not null);
end;
$f$;
revoke execute on function public.fn_trabalhadores_entregou(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.fn_trabalhadores_criar_tarefa(p_org uuid, p_autor uuid, p_dados jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_id uuid := gen_random_uuid();
  v_pedido text := btrim(coalesce(p_dados ->> 'pedido', ''));
  v_tipo text := coalesce(p_dados ->> 'tipo', 'investigar');
  v_origem text := coalesce(p_dados ->> 'origem', 'pessoa');
  v_origem_id uuid := (p_dados ->> 'origem_id')::uuid;
  v_mae_id uuid := (p_dados ->> 'tarefa_mae_id')::uuid;
  v_execucao_mae uuid := (p_dados ->> 'execucao_mae_id')::uuid;
  v_trabalhador uuid := (p_dados ->> 'trabalhador_id')::uuid;
  v_autonomia smallint := (p_dados ->> 'autonomia')::smallint;
  v_verba integer := (p_dados ->> 'verba_centavos')::integer;
  v_mandato jsonb := nullif(p_dados -> 'mandato', 'null'::jsonb);
  v_inicio timestamptz := (p_dados ->> 'periodo_inicio')::timestamptz;
  v_fim timestamptz := (p_dados ->> 'periodo_fim')::timestamptz;
  v_modo text := p_dados ->> 'modo_de_leitura';
  v_canal uuid := (p_dados ->> 'canal_id')::uuid;
  v_funil uuid := (p_dados ->> 'pipeline_id')::uuid;
  v_vinculos jsonb := case jsonb_typeof(p_dados -> 'vinculos') when 'array' then p_dados -> 'vinculos' else '[]'::jsonb end;
  v_achado record;
  v_ferramentas text[];
  v_dependencias uuid[];
  v_fuso text;
  v_mae record;
  v_quem_delega uuid;
  v_falhou boolean;
  v_espera boolean;
  v_teto smallint;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  select public.fn_fuso_valido(timezone) into v_fuso from public.organizations where id = p_org for key share;
  if not public.fn_trabalhadores_empresa_ligada(p_org) then raise exception 'trabalhadores_empresa_desligada'; end if;
  if not public.fn_trabalhadores_autor_vale(p_org, p_autor) then raise exception 'trabalhadores_autor_sem_acesso'; end if;
  if v_pedido in ('', '[redigido]') then raise exception 'trabalhadores_pedido_vazio'; end if;
  if jsonb_typeof(p_dados -> 'ferramentas') = 'array' then
    v_ferramentas := array(select jsonb_array_elements_text(p_dados -> 'ferramentas'));
  end if;
  if v_inicio is null and p_dados ->> 'de' is not null then
    v_inicio := (p_dados ->> 'de')::date::timestamp at time zone v_fuso;
  end if;
  if v_fim is null and p_dados ->> 'ate' is not null then
    v_fim := ((p_dados ->> 'ate')::date + 1)::timestamp at time zone v_fuso;
  end if;
  -- Sob a fila: a redação do achado também passa por ela.
  if v_origem = 'achado' then
    select redigido_em into v_achado from public.trabalhadores_achados where organization_id = p_org and id = v_origem_id;
    if not found then raise exception 'trabalhadores_referencia_de_outra_empresa' using errcode = '23503'; end if;
    if v_achado.redigido_em is not null then raise exception 'trabalhadores_achado_redigido'; end if;
  end if;

  if v_mae_id is not null then
    select * into v_mae from public.trabalhadores_tarefas where organization_id = p_org and id = v_mae_id for update;
    if not found then raise exception 'trabalhadores_tarefa_inexistente'; end if;
    if v_mae.situacao in ('concluida', 'falhou', 'cancelada') then raise exception 'trabalhadores_tarefa_encerrada'; end if;
    v_quem_delega := v_mae.trabalhador_id;
    -- O fim da filha reabre a mãe.
    if v_execucao_mae is null and v_mae.tipo <> 'contribuir' then
      perform public.fn_trabalhadores_conferir_titular(p_org, v_quem_delega, p_autor);
    end if;
    if v_execucao_mae is not null then
      if not exists (select 1 from public.trabalhadores_execucoes where organization_id = p_org and id = v_execucao_mae
                       and tarefa_id = v_mae_id and situacao = 'rodando') then
        raise exception 'trabalhadores_execucao_encerrada';
      end if;
      if public.fn_trabalhadores_limite_apagado(p_org, v_mae_id) then raise exception 'trabalhadores_limite_apagado'; end if;
      v_origem := 'trabalhador';
      v_origem_id := v_execucao_mae;
      -- Quem delega é o programa: a filha herda o recorte da mãe e só pode estreitar. O que a mãe não tem, não limita.
      -- O primeiro e o último dia do período valem até a hora em que ele começa ou termina.
      if (p_dados ->> 'de')::date = (v_mae.periodo_inicio at time zone v_fuso)::date then v_inicio := greatest(v_inicio, v_mae.periodo_inicio); end if;
      if (p_dados ->> 'ate')::date = ((v_mae.periodo_fim - interval '1 microsecond') at time zone v_fuso)::date then
        v_fim := least(v_fim, v_mae.periodo_fim);
      end if;
      v_inicio := coalesce(v_inicio, v_mae.periodo_inicio);
      v_fim := coalesce(v_fim, v_mae.periodo_fim);
      v_canal := coalesce(v_canal, v_mae.canal_id);
      v_funil := coalesce(v_funil, v_mae.pipeline_id);
      v_modo := coalesce(v_modo, v_mae.modo_de_leitura);
      if v_inicio < v_mae.periodo_inicio or v_fim > v_mae.periodo_fim or v_canal <> v_mae.canal_id or v_funil <> v_mae.pipeline_id
         or v_modo not in ('rapida', v_mae.modo_de_leitura)
         or exists (
           select 1 from jsonb_array_elements(v_vinculos) x
            where not exists (select 1 from public.trabalhadores_vinculos m where m.organization_id = p_org and m.tarefa_id = v_mae_id
                                 and m.tipo = x ->> 'tipo' and m.alvo_id = (x ->> 'alvo_id')::uuid)
              and not (x ->> 'tipo' = 'conversa' and exists (
                select 1 from public.trabalhadores_leituras l
                  join public.trabalhadores_execucoes e on e.organization_id = l.organization_id and e.id = l.execucao_id
                 where l.organization_id = p_org and e.tarefa_id = v_mae_id and l.conversation_id = (x ->> 'alvo_id')::uuid))) then
        raise exception 'trabalhadores_fora_do_alcance_da_mae';
      end if;
      -- Sem dizer de quem, ela olha as mesmas pessoas: sem vínculo nenhum, olharia o período inteiro.
      if not exists (select 1 from jsonb_array_elements(v_vinculos) x where x ->> 'tipo' in ('conversa', 'contato', 'negocio')) then
        v_vinculos := v_vinculos || coalesce((
          select jsonb_agg(jsonb_build_object('tipo', tipo, 'alvo_id', alvo_id)) from public.trabalhadores_vinculos
           where organization_id = p_org and tarefa_id = v_mae_id and tipo in ('conversa', 'contato', 'negocio')), '[]'::jsonb);
      end if;
    elsif v_origem = 'trabalhador' then
      raise exception 'trabalhadores_execucao_encerrada';
    end if;
    if v_mae.profundidade >= 3 then raise exception 'trabalhadores_profundidade_maxima'; end if;
    if (select count(*) from public.trabalhadores_tarefas where organization_id = p_org and tarefa_mae_id = v_mae_id) >= 12 then
      raise exception 'trabalhadores_filhas_demais';
    end if;
    if v_mae.ferramentas is not null then
      if not coalesce(v_ferramentas, v_mae.ferramentas) <@ v_mae.ferramentas then
        raise exception 'trabalhadores_ferramenta_fora_da_mae';
      end if;
      v_ferramentas := coalesce(v_ferramentas, v_mae.ferramentas);
    end if;
    select least(v_mae.autonomia, q.autonomia) into v_teto from public.trabalhadores_equipe q
     where q.organization_id = p_org and q.id = v_mae.trabalhador_id;
    v_autonomia := coalesce(v_autonomia, v_teto);
    -- Contribuição pode não ter trabalhador: aí não há limite de ninguém a herdar.
    if v_mae.trabalhador_id is null then v_teto := coalesce(v_mae.autonomia, 4); end if;
    if v_autonomia > coalesce(v_teto, 1) then raise exception 'trabalhadores_autonomia_maior_que_a_da_mae'; end if;
    -- A verba da filha sai da verba da mãe: quanto cabe é conferido depois que ela entra.
    if v_mae.verba_centavos is not null and v_verba is null then raise exception 'trabalhadores_verba_obrigatoria'; end if;
    if v_mandato is not null and v_mandato is distinct from v_mae.mandato then
      raise exception 'trabalhadores_mandato_so_da_pessoa';
    end if;
    v_mandato := v_mae.mandato;
  elsif v_origem = 'trabalhador' or v_execucao_mae is not null then
    raise exception 'trabalhadores_tarefa_inexistente';
  elsif v_mandato is not null and v_origem not in ('pessoa', 'relatorio_do_dia', 'assistente') then
    raise exception 'trabalhadores_mandato_so_da_pessoa';
  end if;
  if (v_inicio is null) <> (v_fim is null) or v_fim <= v_inicio then raise exception 'trabalhadores_periodo_invalido'; end if;

  if v_trabalhador is null then
    -- Filha não volta para um coordenador, e contribuição é só de quem contribui.
    select id into v_trabalhador from public.trabalhadores_equipe e
     where organization_id = p_org and situacao = 'ativo' and arquivado_em is null
       and funcoes && (case v_tipo when 'investigar' then array['analista'] when 'preparar' then array['treinador', 'operador']
                         when 'executar' then array['operador'] when 'testar' then array['testador'] else array['contribuidor'] end
                       || case when v_mae_id is null and v_tipo <> 'contribuir' then array['coordenador'] else array[]::text[] end)
     order by (v_mae_id is null and 'coordenador' = any(funcoes)) desc, created_at, id limit 1;
    -- Ninguém executa a contribuição aqui: ela existe sem trabalhador.
    if not found and v_tipo <> 'contribuir' then raise exception 'trabalhadores_sem_trabalhador'; end if;
  elsif not exists (select 1 from public.trabalhadores_equipe
                     where organization_id = p_org and id = v_trabalhador and situacao = 'ativo' and arquivado_em is null) then
    raise exception 'trabalhadores_trabalhador_indisponivel';
  end if;
  if v_tipo <> 'contribuir' then perform public.fn_trabalhadores_conferir_titular(p_org, v_trabalhador, p_autor); end if;

  v_dependencias := array(select distinct x::uuid
    from jsonb_array_elements_text(case jsonb_typeof(p_dados -> 'depende_de') when 'array' then p_dados -> 'depende_de' else '[]'::jsonb end) x);
  if (select count(*) from public.trabalhadores_tarefas where organization_id = p_org and id = any(v_dependencias))
     <> cardinality(v_dependencias) then
    raise exception 'trabalhadores_dependencia_inexistente';
  end if;
  select coalesce(bool_or(situacao in ('falhou', 'cancelada')), false), coalesce(bool_or(situacao <> 'concluida'), false)
    into v_falhou, v_espera
    from public.trabalhadores_tarefas where organization_id = p_org and id = any(v_dependencias);

  insert into public.trabalhadores_tarefas (
    organization_id, id, trabalhador_id, rotina_id, titulo, pedido, tipo, objetivo, criterio, prioridade, prazo_em,
    periodo_inicio, periodo_fim, tarefa_mae_id, modo_de_leitura, canal_id, pipeline_id, autonomia, verba_centavos,
    ferramentas, mandato, origem, origem_id, assistente_conversa, situacao, motivo, criada_por)
  values (
    p_org, v_id, v_trabalhador, (p_dados ->> 'rotina_id')::uuid, nullif(btrim(p_dados ->> 'titulo'), ''), v_pedido, v_tipo,
    p_dados ->> 'objetivo', p_dados ->> 'criterio', coalesce(p_dados ->> 'prioridade', 'normal'), (p_dados ->> 'prazo_em')::timestamptz,
    v_inicio, v_fim, v_mae_id, v_modo, v_canal, v_funil,
    v_autonomia, v_verba, v_ferramentas, v_mandato, v_origem, v_origem_id, nullif(p_dados -> 'assistente_conversa', 'null'::jsonb),
    'bloqueada', case when v_falhou then 'dependencia_falhou' end, p_autor);
  perform public.fn_trabalhadores_conferir_verba(p_org, v_id);
  insert into public.trabalhadores_dependencias (organization_id, tarefa_id, depende_de_id)
    select p_org, v_id, d from unnest(v_dependencias) d;
  insert into public.trabalhadores_vinculos (organization_id, tarefa_id, tipo, alvo_id)
    select distinct p_org, v_id, x ->> 'tipo', (x ->> 'alvo_id')::uuid from jsonb_array_elements(v_vinculos) x;
  perform public.fn_trabalhadores_evento(p_org, v_id, null, 'tarefa_criada',
    case when v_origem = 'trabalhador' then 'trabalhador' when v_origem = 'rotina' then 'servidor' else 'pessoa' end,
    case when v_origem = 'trabalhador' then v_quem_delega when v_origem <> 'rotina' then p_autor end,
    jsonb_build_object('tipo', v_tipo, 'origem', v_origem, 'trabalhador_id', v_trabalhador));
  if v_mae_id is not null then
    perform public.fn_trabalhadores_evento(p_org, v_mae_id, v_execucao_mae, 'tarefa_delegada',
      case when v_execucao_mae is null then 'pessoa' else 'trabalhador' end,
      case when v_execucao_mae is null then p_autor else v_quem_delega end,
      jsonb_build_object('tarefa_id', v_id, 'trabalhador_id', v_trabalhador));
  end if;
  if v_espera then
    perform public.fn_trabalhadores_evento(p_org, v_id, null, 'tarefa_bloqueada', 'servidor', null,
      jsonb_build_object('motivo', case when v_falhou then 'dependencia_falhou' else 'espera_outra_tarefa' end));
  else
    perform public.fn_trabalhadores_enfileirar(p_org, v_id, p_autor);
  end if;
  return v_id;
end;
$f$;
revoke execute on function public.fn_trabalhadores_criar_tarefa(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_criar_tarefa(uuid, uuid, jsonb) to service_role;

create or replace function public.fn_trabalhadores_comentar(
  p_org uuid, p_tarefa uuid, p_tipo text, p_texto text, p_autor uuid, p_trabalhador uuid, p_execucao uuid, p_responde_a uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_tarefa record;
  v_id uuid;
  v_responde_a uuid := p_responde_a;
  v_execucao uuid;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  perform public.fn_trabalhadores_travar(p_org, p_tarefa);
  select situacao, trabalhador_id, tipo into v_tarefa from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa;
  if not found then raise exception 'trabalhadores_tarefa_inexistente'; end if;
  if btrim(coalesce(p_texto, '')) = '' then raise exception 'trabalhadores_texto_vazio'; end if;
  if p_autor is not null then
    if p_tipo = 'pergunta' or p_trabalhador is not null or p_execucao is not null then
      raise exception 'trabalhadores_comentario_invalido';
    end if;
    if not public.fn_trabalhadores_autor_vale(p_org, p_autor) then raise exception 'trabalhadores_autor_sem_acesso'; end if;
  elsif p_tipo not in ('comentario', 'pergunta') or v_tarefa.trabalhador_id is distinct from p_trabalhador
     or not exists (select 1 from public.trabalhadores_execucoes where organization_id = p_org and id = p_execucao
                      and tarefa_id = p_tarefa and situacao = 'rodando') then
    raise exception 'trabalhadores_comentario_invalido';
  end if;
  if (p_tipo in ('resposta', 'pedido_de_ajuste') and v_tarefa.situacao = 'cancelada')
     or (p_tipo = 'resposta' and v_tarefa.situacao in ('concluida', 'falhou')) then
    raise exception 'trabalhadores_tarefa_encerrada';
  end if;
  if p_tipo in ('resposta', 'pedido_de_ajuste') and v_tarefa.tipo <> 'contribuir' then
    perform public.fn_trabalhadores_conferir_titular(p_org, v_tarefa.trabalhador_id, p_autor);
    perform public.fn_trabalhadores_conferir_responsaveis(p_org, p_tarefa);
    if public.fn_trabalhadores_limite_apagado(p_org, p_tarefa) then raise exception 'trabalhadores_limite_apagado'; end if;
  end if;
  if p_tipo = 'resposta' then
    select p.id into v_responde_a from public.trabalhadores_comentarios p
     where p.organization_id = p_org and p.tarefa_id = p_tarefa and p.tipo = 'pergunta'
       and (p.id = p_responde_a or (p_responde_a is null and not exists (
         select 1 from public.trabalhadores_comentarios r where r.organization_id = p_org and r.responde_a = p.id and r.tipo = 'resposta')))
     order by p.created_at desc limit 1;
    if not found then raise exception 'trabalhadores_pergunta_inexistente'; end if;
  end if;
  -- `clock_timestamp`: a comparação com o início da execução não pode empatar dentro da transação.
  insert into public.trabalhadores_comentarios
      (organization_id, tarefa_id, tipo, texto, autor, trabalhador_id, execucao_id, responde_a, created_at)
    values (p_org, p_tarefa, p_tipo, p_texto, p_autor, p_trabalhador, p_execucao, v_responde_a, clock_timestamp())
    returning id into v_id;
  perform public.fn_trabalhadores_evento(p_org, p_tarefa, p_execucao,
    case p_tipo when 'pergunta' then 'pergunta_feita' when 'resposta' then 'resposta_dada' else 'comentario_feito' end,
    case when p_autor is null then 'trabalhador' else 'pessoa' end, coalesce(p_autor, p_trabalhador),
    jsonb_build_object('comentario_id', v_id, 'tipo', p_tipo));
  if p_tipo = 'pergunta' then
    update public.trabalhadores_tarefas set situacao = 'aguardando_resposta'
     where organization_id = p_org and id = p_tarefa and situacao not in ('concluida', 'falhou', 'cancelada', 'pausada');
  elsif p_tipo in ('resposta', 'pedido_de_ajuste') and v_tarefa.situacao not in ('pausada', 'bloqueada') then
    v_execucao := public.fn_trabalhadores_enfileirar(p_org, p_tarefa, p_autor);
    -- Nulo: ainda roda. O fim dela acha esta resposta e abre a próxima.
    if v_execucao is null and v_tarefa.tipo <> 'contribuir' then
      update public.trabalhadores_tarefas set situacao = 'em_execucao' where organization_id = p_org and id = p_tarefa;
    end if;
  end if;
  return v_id;
end;
$f$;
revoke execute on function public.fn_trabalhadores_comentar(uuid, uuid, text, text, uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_comentar(uuid, uuid, text, text, uuid, uuid, uuid, uuid) to service_role;

-- O que a pessoa trouxe do projeto do contribuidor. Tudo ou nada: entrega, registro e fim da tarefa. O título é o da
-- linha travada, e não o que o aplicativo leu antes.
create or replace function public.fn_trabalhadores_registrar_contribuicao(p_org uuid, p_tarefa uuid, p_autor uuid, p_resumo text, p_conteudo jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_tarefa record;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  if not public.fn_trabalhadores_autor_vale(p_org, p_autor) then raise exception 'trabalhadores_autor_sem_acesso'; end if;
  perform public.fn_trabalhadores_travar(p_org, p_tarefa);
  select titulo, tipo, situacao, redigido_em into v_tarefa from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa;
  if not found then raise exception 'trabalhadores_tarefa_inexistente'; end if;
  if v_tarefa.tipo <> 'contribuir' then raise exception 'trabalhadores_outro_tipo'; end if;
  if v_tarefa.redigido_em is not null then raise exception 'trabalhadores_tarefa_redigida'; end if;
  if v_tarefa.situacao in ('concluida', 'falhou', 'cancelada') then raise exception 'trabalhadores_tarefa_encerrada'; end if;
  insert into public.trabalhadores_entregas (organization_id, tarefa_id, tipo, titulo, resumo, conteudo)
    values (p_org, p_tarefa, 'contribuicao', v_tarefa.titulo, p_resumo, p_conteudo) returning id into v_id;
  perform public.fn_trabalhadores_evento(p_org, p_tarefa, null, 'entrega_criada', 'pessoa', p_autor,
    jsonb_build_object('entrega_id', v_id, 'tipo', 'contribuicao'));
  perform public.fn_trabalhadores_encerrar_tarefa(p_org, p_tarefa, 'concluida', null, p_autor);
  return v_id;
end;
$f$;
revoke execute on function public.fn_trabalhadores_registrar_contribuicao(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_registrar_contribuicao(uuid, uuid, uuid, text, jsonb) to service_role;

-- A situação da proposta sai da soma dos itens. `p_sem_nada`: a situação quando nenhum chegou a ser aplicado.
create or replace function public.fn_trabalhadores_fechar_proposta(p_org uuid, p_proposta uuid, p_sem_nada text default 'aplicada_em_parte')
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_proposta record;
  v_itens record;
begin
  select tarefa_id, situacao into v_proposta from public.trabalhadores_propostas
   where organization_id = p_org and id = p_proposta for update;
  if v_proposta.situacao is null or v_proposta.situacao in ('em_revisao', 'ajuste_pedido', 'rejeitada', 'vencida', 'substituida') then return; end if;
  select count(*) as total,
         count(*) filter (where situacao in ('pendente', 'aplicando', 'revertendo')) as abertos,
         count(*) filter (where situacao = 'aplicado') as aplicados,
         count(*) filter (where situacao = 'incerto') as incertos,
         count(*) filter (where situacao = 'revertido') as revertidos
    into v_itens from public.trabalhadores_itens
   where organization_id = p_org and proposta_id = p_proposta and situacao <> 'excluido';
  if v_itens.abertos > 0 then return; end if;
  update public.trabalhadores_propostas
     set situacao = case
       when v_itens.aplicados = v_itens.total and v_itens.total > 0 then 'aplicada'
       when v_itens.revertidos > 0 and v_itens.aplicados + v_itens.incertos = 0 then 'revertida'
       when v_itens.aplicados + v_itens.incertos + v_itens.revertidos = 0 then p_sem_nada
       else 'aplicada_em_parte' end,
         medicao_pendente_desde = case when v_itens.aplicados > 0 then now() end
   where organization_id = p_org and id = p_proposta;
  -- Desfeita por inteiro: o aviso de que ela piorou o resultado já foi atendido.
  if v_itens.revertidos > 0 and v_itens.aplicados + v_itens.incertos = 0 then
    update public.agent_inbox_items set status = 'resolved', resolved_at = now()
     where organization_id = p_org and ref_kind = 'trabalhadores_proposta' and ref_id = p_proposta and status <> 'resolved';
  end if;
  perform public.fn_trabalhadores_assentar(p_org, v_proposta.tarefa_id, public.fn_trabalhadores_quem_decidiu(p_org, p_proposta));
end;
$f$;
revoke execute on function public.fn_trabalhadores_fechar_proposta(uuid, uuid, text) from public, anon, authenticated, service_role;

-- O aplicativo terminou de agendar as medições desta mudança, ou viu que não há nenhuma: a tarefa pode seguir.
-- Devolve a situação em que ela ficou. Repetir não muda nada.
create or replace function public.fn_trabalhadores_medicoes_agendadas(p_org uuid, p_proposta uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_tarefa uuid;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  select tarefa_id into v_tarefa from public.trabalhadores_propostas where organization_id = p_org and id = p_proposta;
  if not found then raise exception 'trabalhadores_proposta_inexistente'; end if;
  perform public.fn_trabalhadores_travar(p_org, v_tarefa);
  update public.trabalhadores_propostas set medicao_pendente_desde = null
   where organization_id = p_org and id = p_proposta and medicao_pendente_desde is not null;
  perform public.fn_trabalhadores_assentar(p_org, v_tarefa, public.fn_trabalhadores_quem_decidiu(p_org, p_proposta));
  return (select situacao from public.trabalhadores_tarefas where organization_id = p_org and id = v_tarefa);
end;
$f$;
revoke execute on function public.fn_trabalhadores_medicoes_agendadas(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_medicoes_agendadas(uuid, uuid) to service_role;

create or replace function public.fn_trabalhadores_mudar(p_org uuid, p_tarefa uuid, p_acao text, p_autor uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_tarefa record;
  v_execucao record;
  v_trabalhador uuid;
  v_dependencia text;
  v_pendencia text;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  if not public.fn_trabalhadores_autor_vale(p_org, p_autor) then raise exception 'trabalhadores_autor_sem_acesso'; end if;
  perform public.fn_trabalhadores_travar(p_org, p_tarefa);
  select situacao, motivo, trabalhador_id, tipo into v_tarefa from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa;
  if not found then raise exception 'trabalhadores_tarefa_inexistente'; end if;
  if v_tarefa.situacao in ('concluida', 'cancelada') or (v_tarefa.situacao = 'falhou' and p_acao = 'cancelar') then
    raise exception 'trabalhadores_tarefa_encerrada';
  end if;
  select id, situacao into v_execucao from public.trabalhadores_execucoes
   where organization_id = p_org and tarefa_id = p_tarefa and situacao in ('na_fila', 'rodando', 'parando');

  if p_acao = 'pausar' then
    if v_tarefa.situacao in ('falhou', 'pausada') then raise exception 'trabalhadores_acao_indisponivel'; end if;
    -- Pausada, ela já não espera a vez: o motivo da espera sai.
    update public.trabalhadores_tarefas set situacao = 'pausada', motivo = case situacao when 'na_fila' then null else motivo end
     where organization_id = p_org and id = p_tarefa;
    if v_execucao.situacao = 'na_fila' then
      perform public.fn_trabalhadores_fechar(p_org, v_execucao.id, 'cancelada', 'cancelada_pela_pessoa');
    elsif v_execucao.situacao = 'rodando' then
      update public.trabalhadores_execucoes set situacao = 'parando', motivo_falha = 'cancelada_pela_pessoa'
       where organization_id = p_org and id = v_execucao.id;
    end if;
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, null, 'tarefa_pausada', 'pessoa', p_autor);

  elsif p_acao = 'retomar' then
    if v_tarefa.situacao not in ('pausada', 'falhou')
       and not (v_tarefa.situacao = 'bloqueada' and v_tarefa.motivo is not distinct from 'dependencia_falhou') then
      raise exception 'trabalhadores_acao_indisponivel';
    end if;
    if v_execucao.situacao = 'parando' then raise exception 'trabalhadores_ainda_parando'; end if;
    if public.fn_trabalhadores_limite_apagado(p_org, p_tarefa) then raise exception 'trabalhadores_limite_apagado'; end if;
    if v_tarefa.tipo <> 'contribuir' then
      perform public.fn_trabalhadores_conferir_titular(p_org, v_tarefa.trabalhador_id, p_autor);
      perform public.fn_trabalhadores_conferir_responsaveis(p_org, p_tarefa);
    end if;
    if v_tarefa.situacao = 'bloqueada' then
      -- Quem retoma uma tarefa bloqueada por falha de outra decidiu seguir sem ela, daqui em diante.
      update public.trabalhadores_dependencias d set dispensada_em = now() from public.trabalhadores_tarefas o
       where d.organization_id = p_org and d.tarefa_id = p_tarefa and d.dispensada_em is null
         and o.organization_id = d.organization_id and o.id = d.depende_de_id and o.situacao in ('falhou', 'cancelada');
    end if;
    v_dependencia := public.fn_trabalhadores_dependencia(p_org, p_tarefa);
    v_pendencia := public.fn_trabalhadores_pendencia(p_org, p_tarefa);
    if v_tarefa.situacao <> 'falhou' and v_dependencia is not null then
      update public.trabalhadores_tarefas
         set situacao = 'bloqueada', motivo = case v_dependencia when 'dependencia_falhou' then v_dependencia end
       where organization_id = p_org and id = p_tarefa;
    elsif v_tarefa.situacao = 'pausada' and not public.fn_trabalhadores_filhas_abertas(p_org, p_tarefa)
          and public.fn_trabalhadores_pedido_novo(p_org, p_tarefa) then
      perform public.fn_trabalhadores_enfileirar(p_org, p_tarefa, p_autor);
    elsif v_tarefa.situacao = 'pausada' and (v_pendencia is not null or (
            select situacao from public.trabalhadores_execucoes where organization_id = p_org and tarefa_id = p_tarefa and iniciada_em is not null
             order by tentativa desc limit 1) = 'concluida') then
      -- O trabalho ficou pronto enquanto ela estava pausada: não há o que refazer.
      update public.trabalhadores_tarefas set situacao = coalesce(v_pendencia, 'em_execucao'), motivo = null
       where organization_id = p_org and id = p_tarefa;
      perform public.fn_trabalhadores_assentar(p_org, p_tarefa, p_autor);
    else
      perform public.fn_trabalhadores_enfileirar(p_org, p_tarefa, p_autor);
    end if;
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, null, 'tarefa_retomada', 'pessoa', p_autor);

  elsif p_acao = 'cancelar' then
    perform public.fn_trabalhadores_cancelar(p_org, public.fn_trabalhadores_arvore(p_org, p_tarefa), p_tarefa, 'cancelada_pela_pessoa', p_autor);

  elsif p_acao ~ '^atribuir:[0-9a-fA-F-]{36}$' then
    v_trabalhador := substr(p_acao, 10)::uuid;
    if v_execucao.situacao in ('rodando', 'parando') then raise exception 'trabalhadores_em_execucao'; end if;
    if not exists (select 1 from public.trabalhadores_equipe
                    where organization_id = p_org and id = v_trabalhador and situacao = 'ativo' and arquivado_em is null) then
      raise exception 'trabalhadores_trabalhador_indisponivel';
    end if;
    if v_tarefa.tipo <> 'contribuir' then perform public.fn_trabalhadores_conferir_titular(p_org, v_trabalhador, p_autor); end if;
    -- Quem escolheu o trabalhador responde pela vez que ainda não começou.
    update public.trabalhadores_execucoes set autor = p_autor where organization_id = p_org and id = v_execucao.id;
    update public.trabalhadores_tarefas set trabalhador_id = v_trabalhador, motivo = case situacao when 'na_fila' then null else motivo end
     where organization_id = p_org and id = p_tarefa;
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, null, 'tarefa_atribuida', 'pessoa', p_autor,
      jsonb_build_object('trabalhador_id', v_trabalhador));
  else
    raise exception 'trabalhadores_acao_invalida';
  end if;
  return (select situacao from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa);
end;
$f$;
revoke execute on function public.fn_trabalhadores_mudar(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_mudar(uuid, uuid, text, uuid) to service_role;

-- O teto que a empresa gravou nos ajustes; fora da faixa ou ausente vale o padrão, como na tela.
create or replace function public.fn_trabalhadores_teto(p_valor jsonb, p_min integer, p_max integer, p_padrao integer)
returns integer language sql immutable security definer set search_path = public, pg_temp as $f$
  select case when jsonb_typeof(p_valor) is distinct from 'number' then p_padrao
              when (p_valor #>> '{}')::numeric between p_min and p_max and (p_valor #>> '{}')::numeric % 1 = 0
              then (p_valor #>> '{}')::numeric::integer else p_padrao end;
$f$;
revoke execute on function public.fn_trabalhadores_teto(jsonb, integer, integer, integer) from public, anon, authenticated, service_role;

-- O que saiu no mês por chave de API, em microdólares: execuções e testes de correção, com o que está reservado agora.
-- Sem trabalhador, a empresa inteira. O que atravessa a virada conta inteiro também no mês novo: nenhum dos dois passa do teto.
-- Uma execução dura no máximo uma hora: a de antes da véspera não gastou neste mês. `p_sem_reserva`: só o que já saiu.
create or replace function public.fn_trabalhadores_gasto_do_mes(p_org uuid, p_trabalhador uuid default null, p_sem_reserva boolean default false)
returns bigint language plpgsql stable security definer set search_path = public, pg_temp as $f$
declare
  v_inicio timestamptz := (
    select date_trunc('month', public.fn_dia_civil_da_organizacao(id, now())::timestamp) at time zone public.fn_fuso_valido(timezone)
      from public.organizations where id = p_org);
begin
  return coalesce((select sum(x.custo_microdolares - case when p_sem_reserva and x.reserva_ate > now() then x.reservado_microdolares else 0 end)
                     from public.trabalhadores_execucoes x
                     join public.trabalhadores_tarefas t on t.organization_id = x.organization_id and t.id = x.tarefa_id
                    where x.organization_id = p_org and x.modalidade <> 'conta' and x.iniciada_em >= v_inicio - interval '1 day'
                      and coalesce(x.terminada_em, 'infinity') >= v_inicio
                      and (p_trabalhador is null or t.trabalhador_id = p_trabalhador)), 0)
    + coalesce((select sum(n.custo_microdolares - case when p_sem_reserva and n.reserva_ate > now() then n.reservado_microdolares else 0 end)
                  from public.trabalhadores_ensaios n
                  left join public.trabalhadores_tarefas t on t.organization_id = n.organization_id and t.id = n.tarefa_id
                 where n.organization_id = p_org and coalesce(n.gasto_em, n.created_at) >= v_inicio
                   and (p_trabalhador is null or t.trabalhador_id = p_trabalhador)), 0);
end;
$f$;
revoke execute on function public.fn_trabalhadores_gasto_do_mes(uuid, uuid, boolean) from public, anon, authenticated, service_role;

-- Quanto ainda pode sair por chave de API agora, e que limite aperta: a execução, a verba da tarefa e das que estão acima
-- dela, o mês do trabalhador ou o da empresa. A conta é esta para quem reserva uma chamada, seja de tarefa ou de teste.
-- O que a tarefa de cima já reservou para a de baixo é a verba desta, e volta para a conta.
-- `livre` é o que restaria sem as reservas de chamadas em andamento: quem cabe nele e não em `resta` espera, e quem não cabe
-- nem nele parou no limite que `limite` diz. Só sai o que cabe em `resta`.
-- `p_reservar`: segura a conta da empresa até o fim da transação. Quem pede grava a reserva nela, e só pede depois de travar
-- a tarefa e a execução, ou o teste.
create or replace function public.fn_trabalhadores_resta(
  p_org uuid, p_tarefa uuid, p_execucao uuid default null, p_reservar boolean default false,
  out resta bigint, out livre bigint, out limite text)
language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if p_reservar then perform pg_advisory_xact_lock(hashtextextended('trabalhadores_gasto:' || p_org, 0)); end if;
  select min(x.valor) filter (where not x.sem), min(x.valor) filter (where x.sem),
         (array_agg(x.qual order by x.valor, x.qual) filter (where x.sem))[1]
    into resta, livre, limite from (
    select s.sem, public.fn_trabalhadores_teto(settings #> '{trabalhadores,custo_por_mes_centavos}', 100, 100000, 1000) * 10000::bigint
             - public.fn_trabalhadores_gasto_do_mes(p_org, null, s.sem) as valor, 'limite_do_mes' as qual
      from public.organizations cross join (values (false), (true)) s(sem) where id = p_org
    union all
    -- Com a conta, os limites do trabalhador são de tempo e de execuções.
    select s.sem, q.custo_por_mes_centavos * 10000::bigint - public.fn_trabalhadores_gasto_do_mes(p_org, q.id, s.sem), 'limite_do_mes'
      from public.trabalhadores_tarefas t
      join public.trabalhadores_equipe q on q.organization_id = t.organization_id and q.id = t.trabalhador_id
      cross join (values (false), (true)) s(sem)
     where t.organization_id = p_org and t.id = p_tarefa and q.modalidade <> 'conta'
    union all
    select s.sem, q.custo_por_execucao_centavos * 10000::bigint - coalesce(e.custo_microdolares, 0), 'limite_de_verba'
      from public.trabalhadores_execucoes e
      join public.trabalhadores_tarefas t on t.organization_id = e.organization_id and t.id = e.tarefa_id
      join public.trabalhadores_equipe q on q.organization_id = t.organization_id and q.id = t.trabalhador_id
      cross join (values (false), (true)) s(sem)
     where e.organization_id = p_org and e.id = p_execucao
    union all
    (with recursive linha(sem, mae, resta, reservado, encerrada) as (
       select s.sem, tarefa_mae_id, verba_centavos * 10000::bigint - public.fn_trabalhadores_comprometido(p_org, id, s.sem), 0::bigint,
              situacao in ('concluida', 'falhou', 'cancelada')
         from public.trabalhadores_tarefas cross join (values (false), (true)) s(sem) where organization_id = p_org and id = p_tarefa
       union all
       select l.sem, t.tarefa_mae_id, t.verba_centavos * 10000::bigint - public.fn_trabalhadores_comprometido(p_org, t.id, l.sem),
              l.reservado + case when l.encerrada then 0 else greatest(l.resta, 0) end, t.situacao in ('concluida', 'falhou', 'cancelada')
         from public.trabalhadores_tarefas t join linha l on t.id = l.mae where t.organization_id = p_org)
     select l.sem, l.resta + l.reservado, 'limite_de_verba' from linha l)) x
   where x.valor is not null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_resta(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_resta(uuid, uuid, uuid, boolean) to service_role;

-- O atendimento está ocupado e o aplicativo não vai chamar `reivindicar` agora: quem espera diz por quê. Devolve quantas mudaram.
create or replace function public.fn_trabalhadores_atendimento_primeiro(p_programa text, p_modalidade text)
returns integer language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_mudou integer;
begin
  if to_regclass('public.trabalhadores_execucoes') is null then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  update public.trabalhadores_tarefas set motivo = 'atendimento_primeiro'
   where (organization_id, id) in (
     select t.organization_id, t.id from public.trabalhadores_tarefas t
       join public.trabalhadores_equipe q on q.organization_id = t.organization_id and q.id = t.trabalhador_id
      where t.situacao = 'na_fila' and t.tipo <> 'contribuir' and t.motivo is distinct from 'atendimento_primeiro'
        and q.programa = p_programa and q.modalidade = p_modalidade and q.situacao = 'ativo' and q.arquivado_em is null
        and public.fn_trabalhadores_empresa_ligada(t.organization_id)
        for no key update of t skip locked);
  get diagnostics v_mudou = row_count;
  return v_mudou;
end;
$f$;
revoke execute on function public.fn_trabalhadores_atendimento_primeiro(text, text) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_atendimento_primeiro(text, text) to service_role;

-- Uma vaga por instalação. O rodízio olha a empresa que iniciou há mais tempo; a prioridade vale dentro dela.
-- Quem não pode começar por causa de um limite fica com o motivo na tarefa, e ele sai assim que deixa de valer.
-- A conta de uma pessoa só trabalha para ela: o pedido de outra espera com `conta_de_outra_pessoa`. E só enquanto o login
-- do servidor for o que ela ligou: sem a marca dele, ou com outra, nada começa.
create or replace function public.fn_trabalhadores_reivindicar(p_programa text, p_modalidade text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_posse uuid := gen_random_uuid();
  v_agora timestamptz;
  v_prazo timestamptz;
begin
  if to_regclass('public.trabalhadores_execucoes') is null then return null; end if;
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  if exists (select 1 from public.trabalhadores_execucoes where situacao in ('rodando', 'parando')) then return null; end if;
  for v in
    with empresas as materialized (
      select o.id, d.dia::timestamp at time zone f.fuso as inicio_do_dia,
             -- Os padrões são os de `trabalhadoresSchema` (lib/schemas/settings.ts).
             public.fn_trabalhadores_teto(o.settings #> '{trabalhadores,execucoes_por_dia}', 1, 24, 24) as teto_do_dia,
             public.fn_trabalhadores_teto(o.settings #> '{trabalhadores,custo_por_mes_centavos}', 100, 100000, 1000) * 10000::bigint as teto_do_mes
        from public.organizations o
        cross join lateral (select public.fn_fuso_valido(o.timezone) as fuso) f
        cross join lateral (select public.fn_dia_civil_da_organizacao(o.id, now()) as dia) d
       where exists (select 1 from public.trabalhadores_execucoes x where x.organization_id = o.id and x.situacao = 'na_fila')
         and public.fn_trabalhadores_empresa_ligada(o.id)
    ), usadas as materialized (
      select em.id, em.inicio_do_dia, em.teto_do_dia, em.teto_do_mes, max(x.iniciada_em) as ultima,
             count(*) filter (where x.iniciada_em >= em.inicio_do_dia) as hoje, public.fn_trabalhadores_gasto_do_mes(em.id, null, true) as no_mes
        from empresas em left join public.trabalhadores_execucoes x on x.organization_id = em.id and x.iniciada_em is not null
       group by em.id, em.inicio_do_dia, em.teto_do_dia, em.teto_do_mes
    ), candidatas as materialized (
    select u.ultima, t.prioridade, e.created_at,
           case when q.modalidade = 'conta' and c.titular is distinct from e.autor then 'conta_de_outra_pessoa'
                when u.hoje >= u.teto_do_dia or q.limite_por_dia <= (
                       select count(*) from public.trabalhadores_execucoes x
                         join public.trabalhadores_tarefas y on y.organization_id = x.organization_id and y.id = x.tarefa_id
                        where x.organization_id = e.organization_id and y.trabalhador_id = q.id and x.iniciada_em >= u.inicio_do_dia)
                then 'limite_do_dia'
                when (q.modalidade <> 'conta' and u.no_mes >= u.teto_do_mes)
                  or (q.modalidade = 'chave' and q.custo_por_mes_centavos * 10000::bigint <= public.fn_trabalhadores_gasto_do_mes(q.organization_id, q.id, true))
                then 'limite_do_mes' end as espera,
           e.organization_id, e.id, e.tarefa_id, e.tentativa, e.autor, e.ponto, e.continua_de,
           t.titulo, t.pedido, t.tipo, t.objetivo, t.criterio, t.periodo_inicio, t.periodo_fim, t.modo_de_leitura,
           t.canal_id, t.pipeline_id, t.pedido_de_trabalhador, t.ferramentas as da_tarefa, least(q.autonomia, coalesce(t.autonomia, 4)) as autonomia,
           q.id as trabalhador_id, q.funcoes, q.ferramentas as da_equipe, q.missao, q.instrucoes, q.revisao, q.modelo,
           q.minutos_por_execucao, q.chamadas_por_execucao, c.id as conta_id
      from public.trabalhadores_execucoes e
      join usadas u on u.id = e.organization_id
      join public.trabalhadores_tarefas t on t.organization_id = e.organization_id and t.id = e.tarefa_id
      join public.trabalhadores_equipe q on q.organization_id = e.organization_id and q.id = t.trabalhador_id
      left join lateral (
        select k.id, k.titular from public.trabalhadores_contas k
         where k.organization_id = e.organization_id and k.programa = q.programa and k.modalidade = q.modalidade
           and k.situacao = 'conectada' and (k.valida_ate is null or k.valida_ate > now())
           -- O login é um por programa: o trabalhador segue o de agora, e quem o ligou é conferido acima.
           and (q.conta_id is null or k.id = q.conta_id or k.modalidade = 'conta')
           and case k.modalidade when 'conta' then public.fn_trabalhadores_autor_vale(k.organization_id, k.titular)
                                   and exists (select 1 from public.trabalhadores_executores x
                                                where x.programa = k.programa and x.modalidade = 'conta' and x.conta_sessao = k.sessao)
                                 when 'chave' then k.credential_id is not null else true end
         order by k.conectada_em, k.id limit 1) c on true
     where e.situacao = 'na_fila' and e.created_at > now() - interval '7 days'
       -- A contribuição roda no projeto isolado dela, fora desta fila.
       and t.tipo <> 'contribuir'
       and q.programa = p_programa and q.modalidade = p_modalidade and q.situacao = 'ativo' and q.arquivado_em is null
       and (q.modalidade = 'simulada' or c.id is not null)
       and public.fn_trabalhadores_papel(e.organization_id, e.id) is not null
       and not public.fn_trabalhadores_limite_apagado(e.organization_id, e.tarefa_id)
    ), marcadas as (
      update public.trabalhadores_tarefas t
         set motivo = (select c.espera from candidatas c where c.organization_id = t.organization_id and c.tarefa_id = t.id)
       where (t.organization_id, t.id) in (
         select n.organization_id, n.id from public.trabalhadores_tarefas n
           join public.trabalhadores_equipe q on q.organization_id = n.organization_id and q.id = n.trabalhador_id
           left join candidatas c on c.organization_id = n.organization_id and c.tarefa_id = n.id
          where n.situacao = 'na_fila' and q.programa = p_programa and q.modalidade = p_modalidade and n.motivo is distinct from c.espera
            for no key update of n skip locked)
    )
    select * from candidatas where espera is null
     order by ultima nulls first, array_position(array['urgente', 'alta', 'normal', 'baixa'], prioridade), created_at, id
  loop
    -- Empresa sendo excluída agora: a vez passa.
    perform 1 from public.organizations where id = v.organization_id for key share skip locked;
    continue when not found;
    -- Não `now()`: a espera pela fila já passou, e o que a pessoa escreveu nesse meio-tempo vai ser lido por esta execução.
    v_agora := clock_timestamp();
    v_prazo := v_agora + make_interval(mins => v.minutos_por_execucao);
    update public.trabalhadores_tarefas set situacao = 'em_execucao', motivo = null
     where organization_id = v.organization_id and id = v.tarefa_id;
    update public.trabalhadores_execucoes
       set situacao = 'rodando', posse_id = v_posse, iniciada_em = v_agora, prazo_em = v_prazo, ultimo_sinal_em = v_agora,
           revisao = v.revisao, programa = p_programa, modalidade = p_modalidade, modelo = v.modelo, conta_id = v.conta_id,
           teto_de_chamadas = v.chamadas_por_execucao
     where organization_id = v.organization_id and id = v.id;
    perform public.fn_trabalhadores_evento(v.organization_id, v.tarefa_id, v.id,
      case when v.continua_de is null then 'execucao_iniciada' else 'execucao_retomada' end, 'servidor', null,
      jsonb_build_object('tentativa', v.tentativa, 'trabalhador_id', v.trabalhador_id, 'programa', p_programa));
    return jsonb_build_object(
      'organization_id', v.organization_id, 'execucao_id', v.id, 'tarefa_id', v.tarefa_id, 'trabalhador_id', v.trabalhador_id,
      'posse_id', v_posse, 'tentativa', v.tentativa, 'prazo_em', v_prazo, 'programa', p_programa, 'modalidade', p_modalidade,
      'modelo', v.modelo, 'conta_id', v.conta_id, 'autor', v.autor, 'revisao', v.revisao, 'funcoes', v.funcoes,
      'autonomia', v.autonomia, 'ferramentas_da_equipe', v.da_equipe, 'ferramentas_da_tarefa', v.da_tarefa,
      'missao', v.missao, 'instrucoes', v.instrucoes, 'titulo', v.titulo, 'pedido', v.pedido, 'pedido_de_trabalhador', v.pedido_de_trabalhador, 'tipo', v.tipo,
      'objetivo', v.objetivo, 'criterio', v.criterio, 'periodo_inicio', v.periodo_inicio, 'periodo_fim', v.periodo_fim,
      'modo_de_leitura', v.modo_de_leitura, 'canal_id', v.canal_id, 'pipeline_id', v.pipeline_id,
      'ponto', v.ponto, 'continua_de', v.continua_de,
      'papel', public.fn_trabalhadores_papel(v.organization_id, v.id));
  end loop;
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_reivindicar(text, text) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_reivindicar(text, text) to service_role;

create or replace function public.fn_trabalhadores_sinal(p_execucao uuid, p_posse uuid, p_uso jsonb default null)
returns text language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_custo bigint;
  v_motivo text;
begin
  if to_regclass('public.trabalhadores_execucoes') is null then return 'pare'; end if;
  perform 1 from public.trabalhadores_tarefas where (organization_id, id) in (
    select organization_id, tarefa_id from public.trabalhadores_execucoes where id = p_execucao and posse_id = p_posse) for no key update;
  select organization_id, tarefa_id, situacao, posse_id, prazo_em, modalidade, conta_id into v
    from public.trabalhadores_execucoes where id = p_execucao for update;
  if not found or v.posse_id is distinct from p_posse then return 'pare'; end if;
  perform public.fn_trabalhadores_gravar_uso(v.organization_id, p_execucao, p_uso);
  if v.situacao <> 'rodando' or now() >= v.prazo_em then return 'pare'; end if;
  if not public.fn_trabalhadores_empresa_ligada(v.organization_id) then
    v_motivo := 'empresa_desligada';
  elsif public.fn_trabalhadores_papel(v.organization_id, p_execucao) is null then
    v_motivo := 'autor_sem_acesso';
  elsif public.fn_trabalhadores_limite_apagado(v.organization_id, v.tarefa_id) then
    v_motivo := 'limite_apagado';
  -- Desconectada entre a reivindicação ler a conta e a execução começar: quem desconectou ainda não a via rodando.
  elsif v.modalidade = 'conta' and exists (
      select 1 from public.trabalhadores_contas where organization_id = v.organization_id and id = v.conta_id and situacao = 'desconectada') then
    v_motivo := 'cancelada_pela_pessoa';
  elsif v.modalidade <> 'conta' then
    -- O que uma chamada em andamento só reservou, desta ou de um teste, ainda pode voltar: não para ninguém.
    select custo_microdolares into v_custo from public.trabalhadores_execucoes
     where organization_id = v.organization_id and id = p_execucao;
    select case when v_custo >= q.custo_por_execucao_centavos * 10000::bigint
                  or (v_custo > 0 and public.fn_trabalhadores_comprometido(t.organization_id, t.id, true) >= t.verba_centavos * 10000::bigint)
                then 'limite_de_verba' end
      into v_motivo
      from public.trabalhadores_tarefas t
      join public.trabalhadores_equipe q on q.organization_id = t.organization_id and q.id = t.trabalhador_id
     where t.organization_id = v.organization_id and t.id = v.tarefa_id;
  end if;
  update public.trabalhadores_execucoes
     set ultimo_sinal_em = now(), situacao = case when v_motivo is null then situacao else 'parando' end,
         motivo_falha = v_motivo
   where organization_id = v.organization_id and id = p_execucao;
  return case when v_motivo is null then 'continue' else 'pare' end;
end;
$f$;
revoke execute on function public.fn_trabalhadores_sinal(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_sinal(uuid, uuid, jsonb) to service_role;

-- Reserva UMA chamada ao modelo antes de ela sair (modalidade `chave`): o máximo pedido, ou o que couber no que não foi gasto.
-- Quando não reserva, `espere` diz que caberia sem a reserva de outra chamada em andamento, e `limite`, o que acabou. Um a menos
-- do que resta: a reserva sozinha não alcança o limite, que pararia a execução no meio da resposta. Nulo: a execução não está
-- mais rodando com esta posse.
create or replace function public.fn_trabalhadores_reservar(p_execucao uuid, p_posse uuid, p_minimo bigint, p_maximo bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_conta record;
  v_reserva bigint;
begin
  if to_regclass('public.trabalhadores_execucoes') is null then return null; end if;
  perform 1 from public.trabalhadores_tarefas where (organization_id, id) in (
    select organization_id, tarefa_id from public.trabalhadores_execucoes where id = p_execucao and posse_id = p_posse) for no key update;
  select organization_id, tarefa_id, coalesce(custo_microdolares, 0) as custo into v from public.trabalhadores_execucoes
   where id = p_execucao and posse_id = p_posse and situacao = 'rodando' and modalidade = 'chave' for update;
  if not found then return null; end if;
  -- Uma chamada paga por vez em cada execução: reserva desta que ninguém acertou, por o aplicativo ter caído, já é gasto.
  update public.trabalhadores_execucoes set reservado_microdolares = 0
   where organization_id = v.organization_id and id = p_execucao and reservado_microdolares <> 0;
  select * into v_conta from public.fn_trabalhadores_resta(v.organization_id, v.tarefa_id, p_execucao, true);
  v_reserva := least(p_maximo, v_conta.livre - 1);
  if v_reserva is null or v_reserva < greatest(p_minimo, 1) then
    return jsonb_build_object('antes', v.custo, 'reservado', 0, 'limite', v_conta.limite);
  end if;
  -- Reserva alheia não encurta a resposta: ela espera.
  if v_conta.resta - 1 < v_reserva then return jsonb_build_object('antes', v.custo, 'reservado', 0, 'espere', true); end if;
  update public.trabalhadores_execucoes
     set custo_microdolares = v.custo + v_reserva, reservado_microdolares = v_reserva, reserva_ate = prazo_em
   where organization_id = v.organization_id and id = p_execucao;
  return jsonb_build_object('antes', v.custo, 'reservado', v_reserva);
end;
$f$;
revoke execute on function public.fn_trabalhadores_reservar(uuid, uuid, bigint, bigint) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_reservar(uuid, uuid, bigint, bigint) to service_role;

-- Soma o consumo de UMA chamada ao modelo, medida pelo servidor (modalidade `chave`).
create or replace function public.fn_trabalhadores_somar_uso(p_execucao uuid, p_posse uuid, p_uso jsonb)
returns text language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
begin
  if to_regclass('public.trabalhadores_execucoes') is null then return 'pare'; end if;
  perform 1 from public.trabalhadores_tarefas where (organization_id, id) in (
    select organization_id, tarefa_id from public.trabalhadores_execucoes where id = p_execucao and posse_id = p_posse) for no key update;
  select entrada, entrada_em_cache, saida, custo_microdolares into v from public.trabalhadores_execucoes
   where id = p_execucao and posse_id = p_posse for update;
  if not found then return 'pare'; end if;
  return public.fn_trabalhadores_sinal(p_execucao, p_posse, jsonb_build_object(
    'entrada', v.entrada + greatest(coalesce((p_uso ->> 'entrada')::bigint, 0), 0),
    'entrada_em_cache', v.entrada_em_cache + greatest(coalesce((p_uso ->> 'entrada_em_cache')::bigint, 0), 0),
    'saida', v.saida + greatest(coalesce((p_uso ->> 'saida')::bigint, 0), 0),
    'custo_microdolares', case when p_uso ->> 'custo_microdolares' is null then v.custo_microdolares
      else coalesce(v.custo_microdolares, 0) + greatest((p_uso ->> 'custo_microdolares')::bigint, 0) end));
end;
$f$;
revoke execute on function public.fn_trabalhadores_somar_uso(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_somar_uso(uuid, uuid, jsonb) to service_role;

create or replace function public.fn_trabalhadores_encerrar(p_execucao uuid, p_posse uuid, p_motivo text default null, p_uso jsonb default null)
returns text language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_situacao text;
  v_motivo text;
begin
  if to_regclass('public.trabalhadores_execucoes') is null then return 'posse_perdida'; end if;
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  select organization_id, tarefa_id into v from public.trabalhadores_execucoes where id = p_execucao and posse_id = p_posse;
  if not found then return 'posse_perdida'; end if;
  perform public.fn_trabalhadores_travar(v.organization_id, v.tarefa_id);
  select organization_id, situacao, prazo_em, motivo_falha, chamadas, teto_de_chamadas into v
    from public.trabalhadores_execucoes where id = p_execucao and posse_id = p_posse for update;
  if not found then return 'posse_perdida'; end if;
  perform public.fn_trabalhadores_gravar_uso(v.organization_id, p_execucao, p_uso);
  -- Resposta perdida na rede: repetir o encerramento devolve o que já ficou gravado.
  if v.situacao not in ('rodando', 'parando') then return v.situacao; end if;
  if public.fn_trabalhadores_entregou(v.organization_id, p_execucao) then
    v_situacao := 'concluida';
  elsif v.situacao = 'parando' then
    v_motivo := v.motivo_falha;
    v_situacao := case when v_motivo in ('limite_de_verba', 'limite_do_mes') then 'falhou' else 'cancelada' end;
  else
    v_situacao := 'falhou';
    v_motivo := case
      when now() >= v.prazo_em then 'prazo_esgotado'
      when p_motivo is null then case when v.chamadas >= v.teto_de_chamadas then 'limite_de_chamadas' else 'sem_entrega' end
      when p_motivo in ('fornecedor_fora', 'executor_caiu', 'sem_login', 'login_vencido', 'conta_trocada', 'limite_do_plano',
                        'sem_chave', 'sem_saldo', 'sem_permissao', 'teto_de_acessos') then p_motivo
      else 'erro_do_programa' end;
  end if;
  perform public.fn_trabalhadores_fechar(v.organization_id, p_execucao, v_situacao, v_motivo);
  return v_situacao;
end;
$f$;
revoke execute on function public.fn_trabalhadores_encerrar(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_encerrar(uuid, uuid, text, jsonb) to service_role;

-- O que ninguém veio encerrar. Um registro com problema não impede os outros.
create or replace function public.fn_trabalhadores_varrer()
returns integer language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_mudou integer := 0;
begin
  if to_regclass('public.trabalhadores_execucoes') is null then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  for v in
    select e.organization_id, e.id, e.situacao, e.motivo_falha, e.prazo_em, e.ultimo_sinal_em, 'execucao' as o_que
      from public.trabalhadores_execucoes e
     where (e.situacao in ('rodando', 'parando') and now() > e.prazo_em + interval '2 minutes')
        or (e.situacao = 'na_fila' and (public.fn_trabalhadores_papel(e.organization_id, e.id) is null
             or e.created_at < now() - interval '7 days'))
    union all
    select i.organization_id, i.id, i.situacao, null, null, null, 'item' from public.trabalhadores_itens i
     where i.situacao in ('aplicando', 'revertendo') and i.aplicando_desde < now() - interval '5 minutes'
    union all
    select p.organization_id, p.id, p.situacao, null, null, null, 'proposta' from public.trabalhadores_propostas p
     where p.situacao in ('em_revisao', 'aprovada', 'aplicando') and p.valida_ate < now()
    union all
    -- O aplicativo caiu entre aplicar e agendar as medições.
    select p.organization_id, p.id, p.situacao, null, null, null, 'medicao' from public.trabalhadores_propostas p
     where p.medicao_pendente_desde < now() - interval '10 minutes'
    union all
    select t.organization_id, t.id, t.situacao, null, null, null, 'tarefa' from public.trabalhadores_tarefas t
     where t.situacao in ('em_revisao', 'acompanhando')
       and public.fn_trabalhadores_pendencia(t.organization_id, t.id) is distinct from t.situacao
    union all
    -- Perdeu o canal ou o funil que a limitava. A que só espera decisão ou medição não olha mais nada: fica.
    select t.organization_id, t.id, t.situacao, null, null, null, 'limite' from public.trabalhadores_tarefas t
     where t.situacao not in ('concluida', 'falhou', 'cancelada', 'em_revisao', 'acompanhando')
       and public.fn_trabalhadores_limite_apagado(t.organization_id, t.id)
    union all
    -- Bloqueada sem nada que a segure: o aviso de quem a segurava não chegou.
    select t.organization_id, t.id, t.situacao, null, null, null, 'bloqueada' from public.trabalhadores_tarefas t
     where t.situacao = 'bloqueada' and public.fn_trabalhadores_dependencia(t.organization_id, t.id) is null
       and not public.fn_trabalhadores_filhas_abertas(t.organization_id, t.id)
  loop
    begin
      -- Empresa sendo excluída agora leva a linha junto.
      perform 1 from public.organizations where id = v.organization_id for key share skip locked;
      continue when not found;
      if v.o_que = 'execucao' then
        if v.situacao = 'na_fila' then
          perform public.fn_trabalhadores_fechar(v.organization_id, v.id, 'cancelada',
            case when public.fn_trabalhadores_papel(v.organization_id, v.id) is null then 'autor_sem_acesso' else 'esperou_demais' end);
        elsif public.fn_trabalhadores_entregou(v.organization_id, v.id) then
          perform public.fn_trabalhadores_fechar(v.organization_id, v.id, 'concluida', null);
        elsif v.situacao = 'parando' then
          perform public.fn_trabalhadores_fechar(v.organization_id, v.id,
            case when v.motivo_falha in ('limite_de_verba', 'limite_do_mes') then 'falhou' else 'cancelada' end, v.motivo_falha);
        else
          perform public.fn_trabalhadores_fechar(v.organization_id, v.id, 'falhou',
            case when v.ultimo_sinal_em < v.prazo_em - interval '2 minutes' then 'executor_caiu' else 'prazo_esgotado' end);
        end if;
      elsif v.o_que = 'item' then
        -- Pode ter acontecido: só quem procurar o efeito pela chave decide. Nunca volta a pendente.
        perform public.fn_trabalhadores_fechar_item(v.organization_id, v.id, 'incerto', 'sem_confirmacao', null);
      elsif v.o_que = 'proposta' then
        update public.trabalhadores_itens set situacao = 'pulado', motivo = 'proposta_vencida'
         where organization_id = v.organization_id and proposta_id = v.id and situacao = 'pendente' and v.situacao <> 'em_revisao';
        update public.trabalhadores_propostas set situacao = 'vencida'
         where organization_id = v.organization_id and id = v.id and situacao = 'em_revisao';
        perform public.fn_trabalhadores_fechar_proposta(v.organization_id, v.id, 'vencida');
        perform public.fn_trabalhadores_assentar(p.organization_id, p.tarefa_id) from public.trabalhadores_propostas p
          where p.organization_id = v.organization_id and p.id = v.id;
      elsif v.o_que = 'medicao' then
        perform public.fn_trabalhadores_medicoes_agendadas(v.organization_id, v.id);
      elsif v.o_que = 'limite' then
        perform public.fn_trabalhadores_cancelar(v.organization_id, array[v.id], v.id, 'limite_apagado', null);
      elsif v.o_que = 'bloqueada' then
        perform public.fn_trabalhadores_acordar(v.organization_id, v.id, 'filhas_terminaram');
      else
        perform public.fn_trabalhadores_assentar(v.organization_id, v.id);
      end if;
      v_mudou := v_mudou + 1;
    exception when others then
      raise warning 'trabalhadores_varrer: % sqlstate %', v.o_que, sqlstate;
    end;
  end loop;
  return v_mudou;
end;
$f$;
revoke execute on function public.fn_trabalhadores_varrer() from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_varrer() to service_role;

-- ── Porteiro das ferramentas
create or replace function public.fn_trabalhadores_abrir_chamada(p_org uuid, p_execucao uuid, p_token uuid, p_ferramenta text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_papel text;
  v_motivo text;
begin
  if to_regclass('public.trabalhadores_execucoes') is null then
    return jsonb_build_object('ok', false, 'motivo', 'execucao_encerrada');
  end if;
  select e.situacao, e.api_token_id, e.prazo_em, e.chamadas, e.teto_de_chamadas, e.ferramentas, e.autor, e.tarefa_id,
         t.trabalhador_id, q.funcoes, least(q.autonomia, coalesce(t.autonomia, 4)) as autonomia
    into v
    from public.trabalhadores_execucoes e
    join public.trabalhadores_tarefas t on t.organization_id = e.organization_id and t.id = e.tarefa_id
    join public.trabalhadores_equipe q on q.organization_id = t.organization_id and q.id = t.trabalhador_id
   where e.organization_id = p_org and e.id = p_execucao
   for update of e;
  v_papel := public.fn_trabalhadores_papel(p_org, p_execucao);
  v_motivo := case
    when v.situacao is distinct from 'rodando' then 'execucao_encerrada'
    when p_token is null or v.api_token_id is distinct from p_token then 'token_invalido'
    when now() >= v.prazo_em then 'prazo_esgotado'
    when not public.fn_trabalhadores_empresa_ligada(p_org) then 'empresa_desligada'
    when v_papel is null then 'autor_sem_acesso'
    when public.fn_trabalhadores_limite_apagado(p_org, v.tarefa_id) then 'limite_apagado'
    when v.chamadas >= v.teto_de_chamadas then 'limite_de_chamadas'
    -- Lista ainda não gravada também recusa.
    when not coalesce(p_ferramenta = any(v.ferramentas), false) then 'ferramenta_nao_permitida' end;
  if v_motivo is not null then return jsonb_build_object('ok', false, 'motivo', v_motivo); end if;
  update public.trabalhadores_execucoes set chamadas = chamadas + 1 where organization_id = p_org and id = p_execucao;
  return jsonb_build_object('ok', true, 'motivo', null, 'autor', v.autor, 'papel', v_papel, 'funcoes', v.funcoes,
    'autonomia', v.autonomia, 'tarefa_id', v.tarefa_id, 'trabalhador_id', v.trabalhador_id, 'ferramentas', v.ferramentas);
end;
$f$;
revoke execute on function public.fn_trabalhadores_abrir_chamada(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_abrir_chamada(uuid, uuid, uuid, text) to service_role;

create or replace function public.fn_trabalhadores_guardar_ponto(p_execucao uuid, p_token uuid, p_ponto jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
begin
  if jsonb_typeof(p_ponto) is distinct from 'object' or octet_length(p_ponto::text) > 65536 then
    raise exception 'trabalhadores_ponto_invalido';
  end if;
  select e.organization_id, e.tarefa_id, t.trabalhador_id into v
    from public.trabalhadores_execucoes e
    join public.trabalhadores_tarefas t on t.organization_id = e.organization_id and t.id = e.tarefa_id
   where e.id = p_execucao and e.api_token_id = p_token and e.situacao = 'rodando' and now() < e.prazo_em;
  if not found then raise exception 'trabalhadores_execucao_encerrada'; end if;
  perform public.fn_trabalhadores_evento(v.organization_id, v.tarefa_id, p_execucao, 'ponto_guardado', 'trabalhador', v.trabalhador_id);
  update public.trabalhadores_execucoes set ponto = p_ponto
   where organization_id = v.organization_id and id = p_execucao and api_token_id = p_token and situacao = 'rodando';
  if not found then raise exception 'trabalhadores_execucao_encerrada'; end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_guardar_ponto(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_guardar_ponto(uuid, uuid, jsonb) to service_role;

-- ── Propostas
create or replace function public.fn_trabalhadores_decidir(
  p_org uuid, p_proposta uuid, p_impressao text, p_decisao text, p_autor uuid, p_excluidos uuid[] default '{}'::uuid[],
  p_comentario text default null, p_por_mandato boolean default false)
returns text language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_tarefa record;
  v_excluidos uuid[] := coalesce(p_excluidos, '{}'::uuid[]);
  v_itens integer;
  v_situacao text;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  if not public.fn_trabalhadores_empresa_ligada(p_org) then raise exception 'trabalhadores_empresa_desligada'; end if;
  if not public.fn_trabalhadores_autor_vale(p_org, p_autor) then raise exception 'trabalhadores_autor_sem_acesso'; end if;
  select tarefa_id into v from public.trabalhadores_propostas where organization_id = p_org and id = p_proposta;
  if not found then raise exception 'trabalhadores_proposta_inexistente'; end if;
  perform public.fn_trabalhadores_travar(p_org, v.tarefa_id);
  select t.id, t.situacao, t.raiz_id, t.criada_por, t.mandato, least(q.autonomia, coalesce(t.autonomia, 4)) as autonomia into v_tarefa
    from public.trabalhadores_tarefas t
    left join public.trabalhadores_equipe q on q.organization_id = t.organization_id and q.id = t.trabalhador_id
   where t.organization_id = p_org and t.id = v.tarefa_id;
  select * into v from public.trabalhadores_propostas where organization_id = p_org and id = p_proposta for update;
  if v.impressao is distinct from p_impressao then raise exception 'trabalhadores_proposta_mudou'; end if;
  if v.situacao <> 'em_revisao' or v.redigido_em is not null then raise exception 'trabalhadores_proposta_ja_decidida'; end if;
  if v.valida_ate <= now() then raise exception 'trabalhadores_proposta_vencida'; end if;
  if v_tarefa.situacao = 'cancelada' then raise exception 'trabalhadores_tarefa_encerrada'; end if;
  if (select count(*) from public.trabalhadores_itens where organization_id = p_org and proposta_id = p_proposta and id = any(v_excluidos))
     <> (select count(distinct x) from unnest(v_excluidos) x) then
    raise exception 'trabalhadores_item_inexistente';
  end if;
  perform 1 from public.trabalhadores_itens where organization_id = p_org and proposta_id = p_proposta order by id for update;

  if p_decisao = 'aprovar' then
    select count(*) into v_itens from public.trabalhadores_itens
     where organization_id = p_org and proposta_id = p_proposta and situacao = 'pendente' and id <> all(v_excluidos);
    if v_itens = 0 then raise exception 'trabalhadores_nada_a_aplicar'; end if;
    if jsonb_path_exists(v.efeitos, '$.** ? (@ == "desconhecido")') or exists (
         select 1 from public.trabalhadores_itens where organization_id = p_org and proposta_id = p_proposta and id <> all(v_excluidos)
            and jsonb_path_exists(efeitos, '$.** ? (@ == "desconhecido")')) then
      raise exception 'trabalhadores_efeito_desconhecido';
    end if;
    if p_por_mandato and not coalesce(
         v_tarefa.autonomia = 4 and v_tarefa.criada_por = p_autor
         and (v_tarefa.mandato -> 'operacoes') ? v.operacao
         and (v_tarefa.mandato ->> 'valido_ate')::timestamptz > now()
         -- O limite é da árvore inteira: dividir em filhas não o multiplica.
         and v_itens + (select count(*) from public.trabalhadores_tarefas t
                          join public.trabalhadores_propostas p on p.organization_id = t.organization_id and p.tarefa_id = t.id
                          join public.trabalhadores_itens i on i.organization_id = p.organization_id and i.proposta_id = p.id
                         where t.organization_id = p_org and t.raiz_id = v_tarefa.raiz_id and i.situacao <> 'excluido'
                           and exists (select 1 from public.trabalhadores_decisoes d where d.organization_id = p_org
                                          and d.proposta_id = p.id and d.por_mandato and d.decisao = 'aprovar'))
             <= (v_tarefa.mandato ->> 'max_itens')::integer
         and (v_tarefa.mandato ->> 'pipeline_id' is null or not exists (
               select 1 from public.trabalhadores_itens i
                where i.organization_id = p_org and i.proposta_id = p_proposta and i.id <> all(v_excluidos)
                  and not exists (select 1 from public.crm_leads l where l.organization_id = p_org and l.id = i.alvo_id
                                     and l.pipeline_id = (v_tarefa.mandato ->> 'pipeline_id')::uuid))), false) then
      raise exception 'trabalhadores_fora_do_mandato';
    end if;
    v_situacao := 'aprovada';
    update public.trabalhadores_itens set situacao = 'excluido'
     where organization_id = p_org and proposta_id = p_proposta and id = any(v_excluidos);
  elsif p_por_mandato then
    raise exception 'trabalhadores_fora_do_mandato';
  elsif p_decisao = 'rejeitar' then
    v_situacao := 'rejeitada';
  elsif p_decisao = 'pedir_ajuste' then
    if btrim(coalesce(p_comentario, '')) = '' then raise exception 'trabalhadores_texto_vazio'; end if;
    v_situacao := 'ajuste_pedido';
  else
    raise exception 'trabalhadores_decisao_invalida';
  end if;

  update public.trabalhadores_propostas
     set situacao = v_situacao, valida_ate = case v_situacao when 'aprovada' then now() + interval '72 hours' else valida_ate end
   where organization_id = p_org and id = p_proposta returning valida_ate into v.valida_ate;
  insert into public.trabalhadores_decisoes
      (organization_id, proposta_id, decisao, impressao, autor, papel, por_mandato, itens_excluidos, comentario, valida_ate)
    values (p_org, p_proposta, p_decisao, p_impressao, p_autor,
      (select role::text from public.user_organizations where organization_id = p_org and user_id = p_autor and revoked_at is null limit 1),
      coalesce(p_por_mandato, false), v_excluidos, nullif(btrim(p_comentario), ''),
      case v_situacao when 'aprovada' then v.valida_ate end);
  perform public.fn_trabalhadores_evento(p_org, v_tarefa.id, null, 'proposta_decidida',
    case when p_por_mandato then 'servidor' else 'pessoa' end, p_autor,
    jsonb_build_object('proposta_id', p_proposta, 'decisao', p_decisao, 'por_mandato', coalesce(p_por_mandato, false),
                       'excluidos', cardinality(v_excluidos)));
  if v_situacao = 'ajuste_pedido' then
    perform public.fn_trabalhadores_comentar(p_org, v_tarefa.id, 'pedido_de_ajuste', p_comentario, p_autor, null, null, null);
  elsif v_situacao = 'rejeitada' then
    perform public.fn_trabalhadores_assentar(p_org, v_tarefa.id, p_autor);
  end if;
  return v_situacao;
end;
$f$;
revoke execute on function public.fn_trabalhadores_decidir(uuid, uuid, text, text, uuid, uuid[], text, boolean) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_decidir(uuid, uuid, text, text, uuid, uuid[], text, boolean) to service_role;

create or replace function public.fn_trabalhadores_pegar_item(p_org uuid, p_proposta uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_item uuid;
  v_linha jsonb;
begin
  perform 1 from public.organizations where id = p_org for key share;
  select situacao, valida_ate, redigido_em, operacao, tarefa_id into v from public.trabalhadores_propostas
   where organization_id = p_org and id = p_proposta for update;
  if not found then raise exception 'trabalhadores_proposta_inexistente'; end if;
  if not public.fn_trabalhadores_empresa_ligada(p_org) then raise exception 'trabalhadores_empresa_desligada'; end if;
  if v.situacao not in ('aprovada', 'aplicando') or v.redigido_em is not null then
    raise exception 'trabalhadores_proposta_nao_aprovada';
  end if;
  if v.valida_ate <= now() then raise exception 'trabalhadores_proposta_vencida'; end if;
  if (select situacao from public.trabalhadores_tarefas where organization_id = p_org and id = v.tarefa_id) = 'cancelada' then
    raise exception 'trabalhadores_tarefa_encerrada';
  end if;
  -- Na montagem, um item usa o recibo do anterior: a fila anda um por vez.
  if v.operacao = 'operacao.montar' and exists (
    select 1 from public.trabalhadores_itens where organization_id = p_org and proposta_id = p_proposta and situacao in ('aplicando', 'incerto')) then
    return null;
  end if;
  select id into v_item from public.trabalhadores_itens
   where organization_id = p_org and proposta_id = p_proposta and situacao = 'pendente'
   order by ordem limit 1 for update skip locked;
  if not found then return null; end if;
  update public.trabalhadores_itens i set situacao = 'aplicando', aplicando_desde = now(), tentativas = tentativas + 1
   where i.organization_id = p_org and i.id = v_item returning to_jsonb(i) into v_linha;
  update public.trabalhadores_propostas set situacao = 'aplicando'
   where organization_id = p_org and id = p_proposta and situacao = 'aprovada';
  return v_linha;
end;
$f$;
revoke execute on function public.fn_trabalhadores_pegar_item(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_pegar_item(uuid, uuid) to service_role;

-- De onde para onde um item pode ir. Aplicado e recusado não voltam; incerto só sai quando alguém confere o efeito.
create or replace function public.fn_trabalhadores_fechar_item(p_org uuid, p_item uuid, p_situacao text, p_motivo text, p_recibo jsonb)
returns text language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_proposta record;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  select i.proposta_id, p.tarefa_id into v from public.trabalhadores_itens i
    join public.trabalhadores_propostas p on p.organization_id = i.organization_id and p.id = i.proposta_id
   where i.organization_id = p_org and i.id = p_item;
  if not found then raise exception 'trabalhadores_item_inexistente'; end if;
  perform public.fn_trabalhadores_travar(p_org, v.tarefa_id);
  -- O efeito aconteceu e fica registrado; o texto dele, de uma proposta redigida, não.
  select case when p.redigido_em is null and t.redigido_em is null then p_recibo else p_recibo - 'detalhe' end as recibo into v_proposta
    from public.trabalhadores_propostas p
    join public.trabalhadores_tarefas t on t.organization_id = p.organization_id and t.id = p.tarefa_id
   where p.organization_id = p_org and p.id = v.proposta_id for update of p;
  update public.trabalhadores_itens
     set situacao = p_situacao, motivo = p_motivo, recibo = coalesce(v_proposta.recibo, recibo),
         aplicando_desde = case when p_situacao = 'revertendo' then now() end,
         aplicado_em = case when p_situacao = 'aplicado' then coalesce(aplicado_em, now()) else aplicado_em end
   where organization_id = p_org and id = p_item and case situacao
     when 'aplicando' then p_situacao in ('aplicado', 'pulado', 'recusado', 'incerto')
     when 'incerto' then p_situacao in ('aplicado', 'recusado', 'revertido')
     when 'aplicado' then p_situacao = 'revertendo'
     when 'revertendo' then p_situacao in ('revertido', 'aplicado', 'incerto')
     else false end;
  if not found then raise exception 'trabalhadores_item_em_outra_situacao'; end if;
  if p_situacao <> 'revertendo' then
    perform public.fn_trabalhadores_evento(p_org, v.tarefa_id, null, 'item_' || p_situacao, 'servidor', null,
      jsonb_build_object('proposta_id', v.proposta_id, 'item_id', p_item, 'motivo', p_motivo));
    perform public.fn_trabalhadores_fechar_proposta(p_org, v.proposta_id);
  end if;
  return p_situacao;
end;
$f$;
revoke execute on function public.fn_trabalhadores_fechar_item(uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_fechar_item(uuid, uuid, text, text, jsonb) to service_role;

-- ── Rotinas
-- A primeira ocorrência depois de `p_apos`, contada em dia civil: somar 24 horas erra na troca do horário de verão.
create or replace function public.fn_trabalhadores_proxima_em(
  p_periodicidade text, p_dia_semana smallint, p_hora time, p_fuso text, p_apos timestamptz)
returns timestamptz language plpgsql stable security definer set search_path = public, pg_temp as $f$
declare
  v_fuso text := public.fn_fuso_valido(p_fuso);
  v_dia date := (p_apos at time zone v_fuso)::date;
  v_em timestamptz;
begin
  for i in 0 .. 8 loop
    if p_periodicidade = 'diaria' or extract(dow from v_dia + i) = p_dia_semana then
      v_em := (v_dia + i + p_hora) at time zone v_fuso;
      if v_em > p_apos then return v_em; end if;
    end if;
  end loop;
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_proxima_em(text, smallint, time, text, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_proxima_em(text, smallint, time, text, timestamptz) to service_role;

create or replace function public.fn_trabalhadores_rotina_proxima()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if new.situacao = 'ativa' then new.motivo_pausa := null; end if;
  if tg_op = 'UPDATE' then
    if old.situacao = 'pausada' and new.situacao = 'ativa' then new.falhas_seguidas := 0; end if;
  end if;
  new.proxima_em := case when new.situacao = 'ativa' and new.gatilho = 'horario'
    then public.fn_trabalhadores_proxima_em(new.periodicidade, new.dia_semana, new.hora, new.fuso, now()) end;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_rotina_proxima() from public, anon, authenticated, service_role;

-- Ligar, pausar e rodar não mudam a revisão. O resto muda, inclusive a coluna que ainda vier a existir.
create or replace function public.fn_trabalhadores_rotina_revisao()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_andamento constant text[] := array['revisao', 'situacao', 'motivo_pausa', 'falhas_seguidas', 'proxima_em', 'ultima_tarefa_id', 'tarefa_de_origem_id'];
begin
  new.revisao := old.revisao + (to_jsonb(new) - v_andamento is distinct from to_jsonb(old) - v_andamento)::integer;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_rotina_revisao() from public, anon, authenticated, service_role;

-- Aviso na Central quando o servidor pausa a rotina ou quando ela falha duas vezes seguidas. Só na mudança de estado: a
-- rodada seguinte não repete, nem depois de alguém resolver o aviso. Fecha quando a rotina volta, é pausada por uma pessoa ou
-- excluída. O texto não leva o título nem o pedido, que podem citar um cliente. O aviso que falha não segura a mudança.
create or replace function public.fn_trabalhadores_rotina_avisa()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_antes text := case when old.situacao = 'pausada' then case when old.motivo_pausa is not null then 'pausada' end
    when old.falhas_seguidas >= 2 then 'falhando' end;
  v_agora text;
  v_es boolean;
begin
  if tg_op = 'UPDATE' then
    v_agora := case when new.situacao = 'pausada' then case when new.motivo_pausa is not null then 'pausada' end
      when new.falhas_seguidas >= 2 then 'falhando' end;
  end if;
  if v_agora is not distinct from v_antes then return null; end if;
  update public.agent_inbox_items set status = 'resolved', resolved_at = now()
   where organization_id = old.organization_id and ref_kind = 'trabalhadores_rotina' and ref_id = old.id and status <> 'resolved';
  if v_agora is null then return null; end if;
  select locale ilike 'es%' into v_es from public.organizations where id = old.organization_id;
  insert into public.agent_inbox_items (organization_id, kind, severity, ref_kind, ref_id, title, body)
    select old.organization_id, 'other', 'warn', 'trabalhadores_rotina', old.id, x.titulo, x.corpo
      from (values
        ('pausada', false, 'Uma rotina dos trabalhadores foi pausada sozinha',
          'Ela não roda mais até alguém ligar de novo. Abra a rotina para ver o motivo e o que fazer.'),
        ('pausada', true, 'Una rutina de los trabajadores se pausó sola',
          'No vuelve a ejecutarse hasta que alguien la active. Abre la rutina para ver el motivo y qué hacer.'),
        ('falhando', false, 'Uma rotina dos trabalhadores falhou duas vezes seguidas',
          'Ela continua ligada. Abra o Histórico da rotina para ver as tarefas que falharam. Este aviso fecha sozinho quando ela der certo.'),
        ('falhando', true, 'Una rutina de los trabajadores falló dos veces seguidas',
          'Sigue activa. Abre el Historial de la rutina para ver las tareas que fallaron. Este aviso se cierra solo cuando salga bien.')
      ) as x(estado, es, titulo, corpo)
     where x.estado = v_agora and x.es = coalesce(v_es, false);
  return null;
exception when others then
  raise warning 'fn_trabalhadores_rotina_avisa: sqlstate %', sqlstate;
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_rotina_avisa() from public, anon, authenticated, service_role;

-- Um disparo por chave. O que pulou por motivo passageiro pode tentar de novo com a mesma chave.
create or replace function public.fn_trabalhadores_rodar_rotina(
  p_org uuid, p_rotina uuid, p_chave text, p_vinculos jsonb, p_quantidade integer, p_inicio timestamptz, p_fim timestamptz, p_pular text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  r record;
  v_anterior record;
  v_disparo record;
  v_vinculos jsonb;
  v_validos integer;
  v_novos integer;
  v_situacao text := 'pulou';
  v_motivo text := p_pular;
  v_tarefa uuid;
begin
  select * into r from public.trabalhadores_rotinas where organization_id = p_org and id = p_rotina for update;
  if not found then raise exception 'trabalhadores_rotina_inexistente'; end if;
  select situacao, motivo, tarefa_id into v_disparo from public.trabalhadores_disparos
   where organization_id = p_org and rotina_id = p_rotina and chave = p_chave;
  if v_disparo.situacao in ('criou', 'juntou') then
    update public.trabalhadores_disparos set quantidade = quantidade + greatest(coalesce(p_quantidade, 1), 1)
     where organization_id = p_org and rotina_id = p_rotina and chave = p_chave;
    return jsonb_build_object('situacao', 'juntou', 'motivo', 'disparo_repetido', 'tarefa_id', v_disparo.tarefa_id);
  end if;
  -- O alvo que sumiu, virou pessoal ou é de fora sai da lista: não é defeito da rotina.
  select coalesce(jsonb_agg(x order by n), '[]'::jsonb), count(*) into v_vinculos, v_validos from (
    select x, n from jsonb_array_elements(case jsonb_typeof(p_vinculos) when 'array' then p_vinculos else '[]'::jsonb end) with ordinality y(x, n)
     where x ->> 'alvo_id' is not null and public.fn_trabalhadores_alvo_recusado(p_org, x ->> 'tipo', (x ->> 'alvo_id')::uuid) is null
     order by n limit r.max_alvos) z;
  select t.id, t.situacao, exists (select 1 from public.trabalhadores_execucoes e
                                     where e.organization_id = p_org and e.tarefa_id = t.id and e.iniciada_em is not null) as comecou
    into v_anterior from public.trabalhadores_tarefas t
   where t.organization_id = p_org and t.rotina_id = p_rotina and t.situacao in ('na_fila', 'em_execucao', 'bloqueada')
   order by t.created_at desc limit 1;

  begin
    if v_motivo is not null then
      null;
    elsif r.situacao <> 'ativa' then
      v_motivo := 'rotina_pausada';
    elsif not public.fn_trabalhadores_autor_vale(p_org, r.criada_por) then
      v_motivo := 'autor_sem_acesso';
    elsif (r.parametros ->> 'canal_id' is not null and not exists (
             select 1 from public.channel_sessions where id = (r.parametros ->> 'canal_id')::uuid))
       or (r.parametros ->> 'pipeline_id' is not null and not exists (
             select 1 from public.crm_pipelines where id = (r.parametros ->> 'pipeline_id')::uuid)) then
      v_motivo := 'limite_apagado';
    elsif v_validos = 0 and jsonb_typeof(p_vinculos) = 'array' and p_vinculos <> '[]'::jsonb then
      v_motivo := 'alvo_fora';
    elsif v_anterior.id is null then
      v_tarefa := public.fn_trabalhadores_criar_tarefa(p_org, r.criada_por, jsonb_strip_nulls(jsonb_build_object(
        'titulo', r.titulo, 'pedido', r.pedido, 'tipo', r.tipo, 'trabalhador_id', r.trabalhador_id, 'rotina_id', r.id,
        'origem', 'rotina', 'origem_id', r.id, 'periodo_inicio', p_inicio, 'periodo_fim', p_fim,
        'modo_de_leitura', r.modo_de_leitura, 'autonomia', r.autonomia, 'canal_id', r.parametros ->> 'canal_id',
        'pipeline_id', r.parametros ->> 'pipeline_id', 'vinculos', v_vinculos)));
      v_situacao := 'criou';
    elsif r.gatilho = 'evento' and v_anterior.situacao = 'na_fila' and not v_anterior.comecou then
      insert into public.trabalhadores_vinculos (organization_id, tarefa_id, tipo, alvo_id)
        select distinct p_org, v_anterior.id, x ->> 'tipo', (x ->> 'alvo_id')::uuid from jsonb_array_elements(v_vinculos) x
        on conflict do nothing;
      get diagnostics v_novos = row_count;
      -- Não coube: o bloco desfaz, a chave fica livre e o próximo disparo dela tenta de novo.
      if v_novos > 0 and (select count(*) from public.trabalhadores_vinculos
                           where organization_id = p_org and tarefa_id = v_anterior.id) > r.max_alvos then
        raise exception 'trabalhadores_limite_de_alvos';
      end if;
      v_situacao := 'juntou';
      v_tarefa := v_anterior.id;
    else
      v_motivo := 'anterior_em_andamento';
    end if;
  exception when raise_exception or foreign_key_violation then
    if sqlerrm !~ '^trabalhadores_[a-z0-9_]+$' then raise; end if;
    v_situacao := 'pulou';
    v_tarefa := null;
    v_motivo := left(substr(sqlerrm, 15), 60);
  end;

  if v_motivo in ('autor_sem_acesso', 'pedido_vazio', 'referencia_de_outra_empresa', 'limite_apagado') then
    update public.trabalhadores_rotinas set situacao = 'pausada', motivo_pausa = v_motivo where organization_id = p_org and id = p_rotina;
  end if;
  if v_tarefa is not null then
    update public.trabalhadores_rotinas set ultima_tarefa_id = v_tarefa where organization_id = p_org and id = p_rotina;
  end if;
  insert into public.trabalhadores_disparos (organization_id, rotina_id, chave, situacao, motivo, tarefa_id, quantidade)
    values (p_org, p_rotina, p_chave, v_situacao, v_motivo, v_tarefa, greatest(coalesce(p_quantidade, 1), 1))
  on conflict (organization_id, rotina_id, chave) do update
    set situacao = excluded.situacao, motivo = excluded.motivo, tarefa_id = excluded.tarefa_id, quantidade = excluded.quantidade;
  return jsonb_build_object('situacao', v_situacao, 'motivo', v_motivo, 'tarefa_id', v_tarefa);
end;
$f$;
revoke execute on function public.fn_trabalhadores_rodar_rotina(uuid, uuid, text, jsonb, integer, timestamptz, timestamptz, text)
  from public, anon, authenticated, service_role;

create or replace function public.fn_trabalhadores_disparar(p_org uuid, p_rotina uuid, p_chave text, p_vinculos jsonb, p_quantidade integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_fuso text;
  v_inicio timestamptz;
begin
  if btrim(coalesce(p_chave, '')) = '' then raise exception 'trabalhadores_chave_vazia'; end if;
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  select public.fn_fuso_valido(timezone) into v_fuso from public.organizations where id = p_org for key share;
  if not public.fn_trabalhadores_empresa_ligada(p_org) then
    return jsonb_build_object('situacao', 'pulou', 'motivo', 'empresa_desligada', 'tarefa_id', null);
  end if;
  -- Os dias inteiros de antes, mais o de hoje até agora: foi agora que aconteceu. Sem `olhar_dias`, a tarefa não tem período.
  select ((now() at time zone v_fuso)::date - public.fn_trabalhadores_teto(parametros -> 'olhar_dias', 1, 90, null))::timestamp at time zone v_fuso
    into v_inicio from public.trabalhadores_rotinas where organization_id = p_org and id = p_rotina;
  return public.fn_trabalhadores_rodar_rotina(p_org, p_rotina, p_chave, p_vinculos, p_quantidade,
    v_inicio, case when v_inicio is not null then now() end, null);
end;
$f$;
revoke execute on function public.fn_trabalhadores_disparar(uuid, uuid, text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_disparar(uuid, uuid, text, jsonb, integer) to service_role;

-- `p_fora`: as empresas paradas, informadas pelo aplicativo.
create or replace function public.fn_trabalhadores_agendar(p_fora uuid[] default '{}'::uuid[])
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  r record;
  v_fuso text;
  v_dia date;
  v_feito jsonb;
  v_conta jsonb := '{"criadas": 0, "perdidas": 0, "agrupadas": 0, "pausadas": 0, "falhas": 0}'::jsonb;
  v_chave text;
begin
  if to_regclass('public.trabalhadores_rotinas') is null then return v_conta; end if;
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  -- A empresa mudou de fuso: a rotina das 8h passa a ser às 8h de lá.
  with fusos as materialized (
    select f.timezone, public.fn_fuso_valido(f.timezone) as valido
      from (select distinct o.timezone from public.organizations o
             where exists (select 1 from public.trabalhadores_rotinas x
                            where x.organization_id = o.id and x.situacao = 'ativa' and x.gatilho = 'horario')) f
  )
  update public.trabalhadores_rotinas x set fuso = f.valido
    from public.organizations o join fusos f on f.timezone is not distinct from o.timezone
   where o.id = x.organization_id and x.situacao = 'ativa' and x.gatilho = 'horario' and x.fuso is distinct from f.valido;

  for r in
    select x.organization_id, x.id, x.periodicidade, x.dia_semana, x.hora, x.fuso, x.proxima_em, x.parametros
      from public.trabalhadores_rotinas x
      join public.trabalhadores_equipe q on q.organization_id = x.organization_id and q.id = x.trabalhador_id
     where x.situacao = 'ativa' and x.gatilho = 'horario' and x.proxima_em <= now()
       and q.situacao = 'ativo' and q.arquivado_em is null
       and x.organization_id <> all(coalesce(p_fora, '{}'::uuid[]))
       and public.fn_trabalhadores_empresa_ligada(x.organization_id)
     order by x.proxima_em, x.id limit 50 for update of x skip locked
  loop
    begin
      perform 1 from public.organizations where id = r.organization_id for key share skip locked;
      continue when not found;
      v_fuso := public.fn_fuso_valido(r.fuso);
      -- O período sai da hora marcada, não da hora em que rodou.
      v_dia := (r.proxima_em at time zone v_fuso)::date;
      v_feito := public.fn_trabalhadores_rodar_rotina(r.organization_id, r.id,
        'horario:' || to_char(r.proxima_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '[]'::jsonb, 1,
        (v_dia - public.fn_trabalhadores_teto(r.parametros -> 'olhar_dias', 1, 90, case r.periodicidade when 'semanal' then 7 else 1 end))::timestamp
          at time zone v_fuso,
        v_dia::timestamp at time zone v_fuso,
        case when r.proxima_em < now() - interval '6 hours' then 'horario_perdido' end);
      update public.trabalhadores_rotinas
         set proxima_em = public.fn_trabalhadores_proxima_em(r.periodicidade, r.dia_semana, r.hora, r.fuso, now())
       where organization_id = r.organization_id and id = r.id and situacao = 'ativa';
      v_chave := case when v_feito ->> 'situacao' = 'criou' then 'criadas'
        when v_feito ->> 'motivo' = 'horario_perdido' then 'perdidas'
        when v_feito ->> 'motivo' in ('anterior_em_andamento', 'disparo_repetido') then 'agrupadas'
        when v_feito ->> 'motivo' in ('autor_sem_acesso', 'pedido_vazio', 'referencia_de_outra_empresa', 'limite_apagado') then 'pausadas'
        else 'falhas' end;
    exception when others then
      raise warning 'trabalhadores_agendar: sqlstate %', sqlstate;
      v_chave := 'falhas';
    end;
    v_conta := jsonb_set(v_conta, array[v_chave], to_jsonb((v_conta ->> v_chave)::integer + 1));
  end loop;
  return v_conta;
end;
$f$;
revoke execute on function public.fn_trabalhadores_agendar(uuid[]) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_agendar(uuid[]) to service_role;

-- ── Privacidade. Anonimizar chega pelas duas seções declaradas e pelo gatilho do contato, que alcança o resto.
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
     array['titulo', 'explicacao', 'motivo_ignorado'], array['redigido_em']),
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
     set titulo = '[redigido]', explicacao = '[redigido]', redigido_em = now(),
         motivo_ignorado = case when motivo_ignorado is null then null else '[redigido]' end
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

-- As fichas absorvidas são a mesma pessoa. `union`, sem `all`: encerra ponteiro em círculo.
create or replace function public.fn_trabalhadores_fichas(p_org uuid, p_contatos uuid[])
returns uuid[] language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return array(
    with recursive fichas(id) as (
      select unnest(p_contatos)
      union
      select k.id from public.contacts k join fichas f on k.is_merged_into = f.id where k.organization_id = p_org
    )
    select id from fichas);
end;
$f$;
revoke execute on function public.fn_trabalhadores_fichas(uuid, uuid[]) from public, anon, authenticated, service_role;

-- Quem copiou o pedido destas tarefas: a rotina que nasceu delas, as tarefas que uma rotina criou com ele (a rotina pode já
-- ter sido excluída), o que elas delegaram, e a rotina que nasceu de uma dessas.
create or replace function public.fn_trabalhadores_copias(p_org uuid, p_origens uuid[], out rotinas uuid[], out tarefas uuid[])
language plpgsql stable security definer set search_path = public, pg_temp as $f$
declare
  v_todas uuid[];
begin
  v_todas := array(
    with recursive copias(id) as (
      select unnest(p_origens)
      union
      select o.id from copias c
        join public.trabalhadores_tarefas f on f.organization_id = p_org and f.pedido_de_id = c.id
        join public.trabalhadores_tarefas o on o.organization_id = p_org and o.raiz_id = f.raiz_id and (o.id = f.id or o.origem = 'trabalhador')
    )
    select id from copias);
  rotinas := array(select x.id from public.trabalhadores_rotinas x where x.organization_id = p_org and x.tarefa_de_origem_id = any(v_todas));
  tarefas := array(select unnest(v_todas) except select unnest(p_origens));
end;
$f$;
revoke execute on function public.fn_trabalhadores_copias(uuid, uuid[]) from public, anon, authenticated, service_role;

-- A quem chegou o texto destas árvores, e quando. `p_desde`, na mesma ordem de `p_raizes`: a hora em que a pessoa entrou em
-- cada uma. A árvore inteira entra, porque a mãe resume o que a filha leu. Dali ele segue: quem depende e rodou depois
-- recebeu a entrega; a mãe que rodou depois leu o resultado; o que foi delegado depois nasceu escrito com ele. Quem já
-- existia e não recebeu nada (a irmã, a mãe que não voltou a rodar, a dependente que terminou antes) fica de fora.
-- `pelo_pedido`: o texto está no próprio pedido, então quem copiou o pedido também o tem.
create or replace function public.fn_trabalhadores_recebem(p_org uuid, p_raizes uuid[], p_desde timestamptz[])
returns table (id uuid, pelo_pedido boolean) language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return query
    with recursive passou(tarefa, desde, no_pedido) as (
      select t.id, u.desde, false from unnest(p_raizes, p_desde) u(raiz, desde)
        join public.trabalhadores_tarefas t on t.organization_id = p_org and t.raiz_id = u.raiz
      union
      select x.tarefa, x.desde, x.no_pedido from passou p cross join lateral (
        select d.tarefa_id as tarefa, greatest(p.desde, e.iniciada_em) as desde, false as no_pedido
          from public.trabalhadores_dependencias d
          join public.trabalhadores_execucoes e on e.organization_id = p_org and e.tarefa_id = d.tarefa_id
         where d.organization_id = p_org and d.depende_de_id = p.tarefa
           and e.iniciada_em is not null and coalesce(e.terminada_em, 'infinity') >= p.desde
        union all
        select f.tarefa_mae_id, greatest(p.desde, e.iniciada_em), false
          from public.trabalhadores_tarefas f
          join public.trabalhadores_execucoes e on e.organization_id = p_org and e.tarefa_id = f.tarefa_mae_id
         where f.organization_id = p_org and f.id = p.tarefa
           and e.iniciada_em is not null and coalesce(e.terminada_em, 'infinity') >= p.desde
        union all
        select f.id, f.created_at, true from public.trabalhadores_tarefas f
         where f.organization_id = p_org and f.tarefa_mae_id = p.tarefa and f.origem = 'trabalhador' and f.created_at >= p.desde
      ) x
    )
    select p.tarefa, bool_or(p.no_pedido) from passou p group by p.tarefa;
end;
$f$;
revoke execute on function public.fn_trabalhadores_recebem(uuid, uuid[], timestamptz[]) from public, anon, authenticated, service_role;

-- O caminho contrário, sem olhar a hora: as árvores de onde algum texto PODE ter chegado até esta tarefa. Quem confirma é
-- `recebem`.
create or replace function public.fn_trabalhadores_raizes_acima(p_org uuid, p_tarefa uuid)
returns uuid[] language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return array(
    with recursive acima(raiz) as (
      select raiz_id from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa
      union
      select o.raiz_id from acima a
        join public.trabalhadores_tarefas t on t.organization_id = p_org and t.raiz_id = a.raiz
        join public.trabalhadores_dependencias d on d.organization_id = p_org and d.tarefa_id = t.id
        join public.trabalhadores_tarefas o on o.organization_id = p_org and o.id = d.depende_de_id
    )
    select raiz from acima);
end;
$f$;
revoke execute on function public.fn_trabalhadores_raizes_acima(uuid, uuid) from public, anon, authenticated, service_role;

-- As tarefas que citam um negócio enquanto ele era destas pessoas. O negócio troca de dono: a citação é de quem o tinha
-- entre ela ser escrita e a tarefa encerrar. A tarefa aberta durante a troca é dos dois. `desde`: quando passou a ser delas.
create or replace function public.fn_trabalhadores_por_negocio(p_org uuid, p_contatos uuid[])
returns table (tarefa_id uuid, pelo_pedido boolean, desde timestamptz) language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return query
    with periodos as (
      select x.lead_id, x.de, x.ate from (
        select a.lead_id, a.contact_id, a.created_at as ate,
               lag(a.created_at) over (partition by a.lead_id order by a.created_at, a.id) as de
          from public.trabalhadores_negocios_anteriores a
         where a.organization_id = p_org and a.lead_id in (
           select n.lead_id from public.trabalhadores_negocios_anteriores n where n.organization_id = p_org and n.contact_id = any(p_contatos))
        union all
        select l.id, l.contact_id, 'infinity'::timestamptz, (
                 select max(a.created_at) from public.trabalhadores_negocios_anteriores a where a.organization_id = p_org and a.lead_id = l.id)
          from public.crm_leads l where l.organization_id = p_org and l.contact_id = any(p_contatos)) x
       where x.contact_id = any(p_contatos)
    ), citam as (
      select v.tarefa_id as tarefa, v.alvo_id, v.created_at, v.created_at as visto_em, true as no_pedido from public.trabalhadores_vinculos v
       where v.organization_id = p_org and v.alvo_id in (select lead_id from periodos)
      union all
      select p.tarefa_id, i.alvo_id, i.created_at, coalesce(e.iniciada_em, i.created_at), false from public.trabalhadores_itens i
        join public.trabalhadores_propostas p on p.organization_id = i.organization_id and p.id = i.proposta_id
        left join public.trabalhadores_execucoes e on e.organization_id = p.organization_id and e.id = p.execucao_id
       where i.organization_id = p_org and i.alvo_id in (select lead_id from periodos)
    )
    select t.id, bool_or(c.no_pedido), min(greatest(c.visto_em, d.de)) from citam c
      join periodos d on d.lead_id = c.alvo_id
      join public.trabalhadores_tarefas t on t.organization_id = p_org and t.id = c.tarefa
     where c.created_at <= d.ate and coalesce(t.encerrada_em, 'infinity') >= coalesce(d.de, '-infinity')
     group by t.id;
end;
$f$;
revoke execute on function public.fn_trabalhadores_por_negocio(uuid, uuid[]) from public, anon, authenticated, service_role;

-- A regra única: o que o módulo escreveu sobre estas pessoas, e por qual motivo. Vale para a redação e para a cópia do
-- titular; a guarda de texto novo e o prazo de guarda usam os mesmos `recebem` e `copias`.
--   `tarefas`  perdem todo o texto: a árvore em que alguém leu, citou, escolheu ou mexeu na pessoa, e quem recebeu esse texto.
--   `rotinas`  e `copias` perdem só o pedido. A pessoa entrou por ele (vínculo, achado que a cita, ou texto de quem já a
--              tinha lido), e a rotina e as tarefas dela o repetem. O resultado delas fala de outros clientes e fica.
--   Origem que só leu a pessoa não leva à rotina: o pedido foi escrito antes.
create or replace function public.fn_trabalhadores_ligacoes(p_org uuid, p_contatos uuid[], p_conversas uuid[],
  out conversas uuid[], out achados uuid[], out tarefas uuid[], out rotinas uuid[], out copias uuid[])
language plpgsql stable security definer set search_path = public, pg_temp as $f$
declare
  v_contatos uuid[] := public.fn_trabalhadores_fichas(p_org, p_contatos);
  v_alvos uuid[];
  v_no_pedido uuid[];
  v_raizes uuid[];
  v_desde timestamptz[];
  v_copias record;
begin
  conversas := p_conversas || array(select id from public.conversations where organization_id = p_org and contact_id = any(v_contatos));
  v_alvos := v_contatos || conversas;
  v_no_pedido := array(select n.tarefa_id from public.fn_trabalhadores_por_negocio(p_org, v_contatos) n where n.pelo_pedido);
  achados := array(
    select distinct achado_id from public.trabalhadores_provas where organization_id = p_org and conversation_id = any(conversas));
  -- Cada caminho com a hora em que a pessoa entrou por ele. `lida_em` anda quando a conversa é lida de novo. O que o programa escreveu ele já sabia desde que começou.
  select array_agg(x.raiz_id), array_agg(x.em) into v_raizes, v_desde from (
    select o.raiz_id, min(y.em) as em from (
      select tarefa_id, created_at as em from public.trabalhadores_vinculos where organization_id = p_org and alvo_id = any(v_alvos)
       union all
      select id, created_at from public.trabalhadores_tarefas where organization_id = p_org and origem = 'achado' and origem_id = any(achados)
       union all
      select n.tarefa_id, n.desde from public.fn_trabalhadores_por_negocio(p_org, v_contatos) n
       union all
      select tarefa_id, created_at from public.trabalhadores_selecao where organization_id = p_org and conversation_id = any(conversas)
       union all
      select e.tarefa_id, least(l.lida_em, l.created_at) from public.trabalhadores_leituras l
        join public.trabalhadores_execucoes e on e.organization_id = l.organization_id and e.id = l.execucao_id
       where l.organization_id = p_org and l.conversation_id = any(conversas)
       union all
      -- Por item, ou pela proposta que nasceu do achado que a cita.
      select p.tarefa_id, coalesce(e.iniciada_em, p.created_at) from public.trabalhadores_propostas p
        left join public.trabalhadores_execucoes e on e.organization_id = p.organization_id and e.id = p.execucao_id
       where p.organization_id = p_org and (p.achado_id = any(achados) or p.id in (
         select proposta_id from public.trabalhadores_itens where organization_id = p_org and alvo_id = any(v_alvos)))
       union all
      select a.tarefa_id, x.created_at from public.trabalhadores_avaliacao_alvos x
        join public.trabalhadores_avaliacoes a on a.organization_id = x.organization_id and a.id = x.avaliacao_id
       where x.organization_id = p_org and x.contact_id = any(v_contatos)
       union all
      select n.tarefa_id, c.created_at from public.trabalhadores_ensaio_casos c
        join public.trabalhadores_ensaios n on n.organization_id = c.organization_id and n.id = c.ensaio_id
       where c.organization_id = p_org and c.origem_conversation_id = any(conversas)
       union all
      -- Pelo achado que cita a conversa: quem achou e quem corrige.
      select e.tarefa_id, coalesce(e.iniciada_em, a.created_at) from public.trabalhadores_achados a
        join public.trabalhadores_relatorios r on r.organization_id = a.organization_id and r.id = a.relatorio_id
        join public.trabalhadores_execucoes e on e.organization_id = r.organization_id and e.id = r.execucao_id
       where a.organization_id = p_org and a.id = any(achados)
       union all
      -- Quando o achado foi ligado à tarefa que o corrige não fica gravado: vale desde que ela existe.
      select t.id, t.created_at from public.trabalhadores_achados a
        join public.trabalhadores_tarefas t on t.organization_id = a.organization_id and t.id = a.tarefa_id
       where a.organization_id = p_org and a.id = any(achados)) y
      join public.trabalhadores_tarefas o on o.organization_id = p_org and o.id = y.tarefa_id
     group by o.raiz_id) x;
  select coalesce(array_agg(x.id), '{}'), v_no_pedido || coalesce(array_agg(x.id) filter (where x.pelo_pedido), '{}')
    into tarefas, v_no_pedido from public.fn_trabalhadores_recebem(p_org, v_raizes, v_desde) x;
  select * into v_copias from public.fn_trabalhadores_copias(p_org, array(
    -- Na tarefa de rotina o pedido é o da rotina, escrito antes de os alvos deste disparo existirem.
    select o.id from public.trabalhadores_tarefas o
     where o.organization_id = p_org and o.id = any(tarefas) and o.origem <> 'rotina' and (
       o.id = any(v_no_pedido) or (o.origem = 'achado' and o.origem_id = any(achados)) or exists (
         select 1 from public.trabalhadores_vinculos l
          where l.organization_id = p_org and l.tarefa_id = o.id and l.alvo_id = any(v_alvos)))));
  rotinas := v_copias.rotinas;
  copias := array(select unnest(v_copias.tarefas) except select unnest(tarefas));
end;
$f$;
revoke execute on function public.fn_trabalhadores_ligacoes(uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;

-- Os casos de teste que falam da pessoa: o que veio de uma conversa dela, e o escrito à mão nos ensaios das tarefas e
-- propostas que `ligacoes` aponta. A pergunta que não pode piorar é copiada para o teste seguinte do mesmo agente, às vezes
-- de outra tarefa: o mesmo texto é a mesma pergunta, esteja onde estiver. De quem ela fala, a cópia responde pela tarefa em
-- que o texto foi escrito, e não pela do teste que a levou.
create or replace function public.fn_trabalhadores_casos(p_org uuid, p_conversas uuid[], p_tarefas uuid[])
returns uuid[] language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return array(
    with escritos as (
      select c.id, c.pergunta, c.esperado, c.contexto -> 'historico' as historico, c.redigido_em, n.agent_id,
             case when c.contexto ->> 'tarefa_de_origem' is not null then (c.contexto ->> 'tarefa_de_origem')::uuid = any(p_tarefas)
                  else n.tarefa_id = any(p_tarefas) or n.proposta_id in (
                    select id from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = any(p_tarefas)) end as dela
        from public.trabalhadores_ensaios n
        join public.trabalhadores_ensaio_casos c on c.organization_id = n.organization_id and c.ensaio_id = n.id
       where n.organization_id = p_org and c.origem_conversation_id is null and cardinality(p_tarefas) > 0
    )
    select id from public.trabalhadores_ensaio_casos where organization_id = p_org and origem_conversation_id = any(p_conversas)
    union
    select id from escritos where dela
    union
    select c.id from escritos o join escritos c on c.agent_id = o.agent_id and c.pergunta = o.pergunta
       and c.esperado is not distinct from o.esperado and c.historico is not distinct from o.historico
     where o.dela and o.redigido_em is null and c.redigido_em is null);
end;
$f$;
revoke execute on function public.fn_trabalhadores_casos(uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;

-- O motivo da liberação mora em `contexto`, junto do histórico: sai com ele. Primeiro segura, e só então relê: quem está
-- copiando uma destas perguntas a segura (`for share`) até gravar a cópia, que assim também entra. A pergunta de outra tarefa
-- fica no teste destas e continua liberada ou não, mas o motivo e as respostas foram escritos aqui, e saem. O que ainda não foi
-- comparado fica sem resposta: sem o texto, a comparação diria que nada mudou.
create or replace function public.fn_trabalhadores_redigir_casos(p_org uuid, p_conversas uuid[], p_tarefas uuid[])
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  -- Fora do `where`, que procuraria de novo a cada linha.
  v_casos uuid[] := public.fn_trabalhadores_casos(p_org, p_conversas, p_tarefas);
  v_do_teste uuid[] := array(
    select c.id from public.trabalhadores_ensaios n
      join public.trabalhadores_ensaio_casos c on c.organization_id = n.organization_id and c.ensaio_id = n.id
     where n.organization_id = p_org and c.redigido_em is null and (n.tarefa_id = any(p_tarefas) or n.proposta_id in (
       select id from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = any(p_tarefas))));
  v_sem_resposta jsonb := jsonb_build_object('desde', now(), 'acoes', '[]'::jsonb, 'bloqueada', false, 'passou', false, 'custo_microdolares', null, 'tokens', 0);
  v_parou constant jsonb := '{"situacao": "falhou", "codigo": "tarefa_cancelada", "texto": null}';
begin
  perform 1 from public.trabalhadores_ensaio_casos
   where organization_id = p_org and redigido_em is null and id = any(v_casos || v_do_teste) order by id for update;
  v_casos := public.fn_trabalhadores_casos(p_org, p_conversas, p_tarefas);
  update public.trabalhadores_ensaio_casos
     set contexto = null, pergunta = '[redigido]', esperado = null, atual = null, candidata = null, veredito = null, redigido_em = now()
   where organization_id = p_org and redigido_em is null and id = any(v_casos);
  update public.trabalhadores_ensaio_casos
     set contexto = contexto #- '{liberado,motivo}',
         atual = case when veredito is null then v_sem_resposta || coalesce(atual, '{}') || v_parou else atual || '{"texto": null, "apagada": true}' end,
         candidata = case when veredito is null then v_sem_resposta || coalesce(candidata, '{}') || v_parou else candidata || '{"texto": null, "apagada": true}' end
   where organization_id = p_org and redigido_em is null and id = any(v_do_teste);
end;
$f$;
revoke execute on function public.fn_trabalhadores_redigir_casos(uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;

-- Os registros internos sobre o titular, para a cópia dele (lib/lgpd/export-collector.ts): só onde estão, nunca o texto.
create or replace function public.fn_trabalhadores_registros_da_pessoa(p_org uuid, p_contato uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_execucoes uuid[];
  v_propostas uuid[];
  v_casos uuid[];
begin
  select * into v from public.fn_trabalhadores_ligacoes(p_org, array[p_contato], '{}'::uuid[]);
  v_casos := public.fn_trabalhadores_casos(p_org, v.conversas, v.tarefas);
  v_execucoes := array(select id from public.trabalhadores_execucoes where organization_id = p_org and tarefa_id = any(v.tarefas));
  v_propostas := array(select id from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = any(v.tarefas));
  return coalesce((
    select jsonb_agg(jsonb_build_object('tabela', x.tabela, 'id', x.id, 'created_at', x.created_at) order by x.tabela, x.created_at, x.id) from (
      select 'tarefas' as tabela, id, created_at from public.trabalhadores_tarefas where organization_id = p_org and id = any(v.tarefas || v.copias)
      union all
      select 'rotinas', id, created_at from public.trabalhadores_rotinas where organization_id = p_org and id = any(v.rotinas)
      union all
      select 'execucoes', id, created_at from public.trabalhadores_execucoes where organization_id = p_org and id = any(v_execucoes)
      union all
      select 'comentarios', id, created_at from public.trabalhadores_comentarios where organization_id = p_org and tarefa_id = any(v.tarefas)
      union all
      select 'relatorios', id, created_at from public.trabalhadores_relatorios where organization_id = p_org and execucao_id = any(v_execucoes)
      union all
      select 'entregas', id, created_at from public.trabalhadores_entregas
       where organization_id = p_org and (tarefa_id = any(v.tarefas) or (tarefa_id = any(v.copias) and tipo = 'contribuicao'))
      union all
      select 'propostas', id, created_at from public.trabalhadores_propostas where organization_id = p_org and id = any(v_propostas)
      union all
      select 'itens', id, created_at from public.trabalhadores_itens where organization_id = p_org and proposta_id = any(v_propostas)
      union all
      select 'decisoes', id, created_at from public.trabalhadores_decisoes where organization_id = p_org and proposta_id = any(v_propostas)
      union all
      select 'ensaio_casos', id, created_at from public.trabalhadores_ensaio_casos
       where organization_id = p_org and id = any(v_casos)) x), '[]'::jsonb);
end;
$f$;
revoke execute on function public.fn_trabalhadores_registros_da_pessoa(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_registros_da_pessoa(uuid, uuid) to service_role;

-- O pedido copiado sai, a rotina para, e a tarefa dela que ainda precisava dele termina. O que já foi entregue ou
-- proposto fica, menos o título da contribuição, que é o da tarefa. Quem chama já está na fila.
create or replace function public.fn_trabalhadores_redigir_copias(p_org uuid, p_rotinas uuid[], p_tarefas uuid[])
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  perform 1 from public.trabalhadores_rotinas where organization_id = p_org and id = any(p_rotinas) order by id for update;
  perform 1 from public.trabalhadores_tarefas where organization_id = p_org and id = any(p_tarefas) order by id for update;
  update public.trabalhadores_rotinas
     set titulo = case when titulo is null then null else '[redigido]' end, pedido = '[redigido]',
         situacao = 'pausada', motivo_pausa = 'texto_redigido', tarefa_de_origem_id = null
   where organization_id = p_org and id = any(p_rotinas);
  update public.trabalhadores_tarefas
     set titulo = '[redigido]', pedido = '[redigido]', redigido_em = coalesce(redigido_em, now()),
         objetivo = case when objetivo is null then null else '[redigido]' end,
         criterio = case when criterio is null then null else '[redigido]' end
   where organization_id = p_org and id = any(p_tarefas);
  update public.trabalhadores_entregas set titulo = '[redigido]'
   where organization_id = p_org and tarefa_id = any(p_tarefas) and tipo = 'contribuicao';
  update public.trabalhadores_execucoes set ponto = null, redigido_em = coalesce(redigido_em, now())
   where organization_id = p_org and tarefa_id = any(p_tarefas);
  perform public.fn_trabalhadores_cancelar(p_org, array(
    select id from public.trabalhadores_tarefas
     where organization_id = p_org and id = any(p_tarefas) and situacao not in ('acompanhando', 'em_revisao')), null, 'texto_redigido', null);
end;
$f$;
revoke execute on function public.fn_trabalhadores_redigir_copias(uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;

-- Apaga o que `ligacoes` aponta. O achado é mais fino: só o que tem prova da pessoa. Proposta ainda aberta vence, porque
-- perdeu o conteúdo. Devolve quantas tarefas perderam texto.
create or replace function public.fn_trabalhadores_redigir_pessoas(p_org uuid, p_contatos uuid[], p_conversas uuid[] default '{}'::uuid[])
returns integer language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_contatos uuid[];
  v record;
  v_id uuid;
begin
  if to_regclass('public.trabalhadores_tarefas') is null or cardinality(p_contatos || p_conversas) = 0 then return 0; end if;
  -- Empresa já excluída: a cascata leva as linhas, e redigir pessoa por pessoa só atrasaria a exclusão.
  if not exists (select 1 from public.organizations where id = p_org)
     or not (exists (select 1 from public.trabalhadores_equipe where organization_id = p_org)
             -- Contribuição existe sem equipe.
             or exists (select 1 from public.trabalhadores_tarefas where organization_id = p_org)
             -- O teste pedido direto no agente, também.
             or exists (select 1 from public.trabalhadores_ensaios where organization_id = p_org)) then
    return 0;
  end if;
  v_contatos := public.fn_trabalhadores_fichas(p_org, p_contatos);
  -- A ficha vem antes da fila: quem exclui ou anonimiza outra delas já a segura quando pede a fila. A própria linha do
  -- gatilho já está travada. Conversa, não: quem as exclui pega a fila antes delas.
  perform public.fn_service_lock(p_org, id) from (select id from unnest(v_contatos) id where id <> all(p_contatos) order by id) f;
  perform 1 from public.contacts where organization_id = p_org and id = any(v_contatos) and id <> all(p_contatos) order by id for no key update;
  -- Só depois da fila se lê o que há: o que entrou enquanto ela esperava também conta.
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  perform 1 from public.organizations where id = p_org for key share;
  select * into v from public.fn_trabalhadores_ligacoes(p_org, p_contatos, p_conversas);
  perform 1 from public.trabalhadores_rotinas x where x.organization_id = p_org and (x.id = any(v.rotinas) or x.id in (
    select rotina_id from public.trabalhadores_tarefas where organization_id = p_org and id = any(v.tarefas || v.copias))) order by x.id for update;
  perform 1 from public.trabalhadores_tarefas where organization_id = p_org and id = any(v.tarefas || v.copias) order by id for update;

  -- Quem está rodando pode ter gravado o achado e ainda não a prova: enquanto roda, o texto dela sai inteiro.
  perform public.fn_trabalhadores_redigir_achados(p_org, v.achados || array(
    select a.id from public.trabalhadores_execucoes e
      join public.trabalhadores_relatorios r on r.organization_id = e.organization_id and r.execucao_id = e.id
      join public.trabalhadores_achados a on a.organization_id = r.organization_id and a.relatorio_id = r.id
     where e.organization_id = p_org and e.tarefa_id = any(v.tarefas) and e.situacao in ('rodando', 'parando')));
  perform public.fn_trabalhadores_redigir_casos(p_org, v.conversas, v.tarefas);
  if cardinality(v.tarefas) = 0 then return 0; end if;

  update public.trabalhadores_tarefas
     set titulo = '[redigido]', pedido = '[redigido]', assistente_conversa = null, redigido_em = coalesce(redigido_em, now()),
         objetivo = case when objetivo is null then null else '[redigido]' end,
         criterio = case when criterio is null then null else '[redigido]' end,
         resumo_final = case when resumo_final is null then null else '[redigido]' end
   where organization_id = p_org and id = any(v.tarefas);
  update public.trabalhadores_execucoes set ponto = null, redigido_em = coalesce(redigido_em, now())
   where organization_id = p_org and tarefa_id = any(v.tarefas);
  update public.trabalhadores_comentarios set texto = '[redigido]', redigido_em = now()
   where organization_id = p_org and tarefa_id = any(v.tarefas) and redigido_em is null;
  -- Também o relatório ainda sem resumo: a marca na linha é o que recusa o que chegar depois.
  update public.trabalhadores_relatorios set resumo = case when resumo is null then null else '[redigido]' end, redigido_em = now()
   where organization_id = p_org and redigido_em is null and execucao_id in (
     select id from public.trabalhadores_execucoes where organization_id = p_org and tarefa_id = any(v.tarefas));
  update public.trabalhadores_entregas
     set titulo = '[redigido]', resumo = case when resumo is null then null else '[redigido]' end, conteudo = null, redigido_em = now()
   where organization_id = p_org and tarefa_id = any(v.tarefas) and redigido_em is null;
  update public.trabalhadores_propostas
     set titulo = '[redigido]', justificativa = case when justificativa is null then null else '[redigido]' end, conteudo = null,
         base = '{}'::jsonb, reversivel = false, redigido_em = now(),
         situacao = case when situacao in ('em_revisao', 'ajuste_pedido', 'aprovada') then 'vencida' else situacao end
   where organization_id = p_org and tarefa_id = any(v.tarefas) and redigido_em is null;
  -- De todas as propostas da árvore, já redigidas ou não.
  update public.trabalhadores_itens
     set antes = null, depois = null, recibo = recibo - 'detalhe',
         situacao = case situacao when 'pendente' then 'pulado' else situacao end,
         motivo = case situacao when 'pendente' then 'texto_redigido' else motivo end
   where organization_id = p_org and proposta_id in (
     select id from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = any(v.tarefas));
  update public.trabalhadores_decisoes set comentario = '[redigido]'
   where organization_id = p_org and comentario <> '[redigido]' and proposta_id in (
     select id from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = any(v.tarefas));
  perform public.fn_trabalhadores_redigir_copias(p_org, v.rotinas, v.copias);
  -- Sem o pedido não há o que fazer: o que estava aberto termina. A medição já agendada segue, porque só guarda números.
  perform public.fn_trabalhadores_cancelar(p_org, array(
    select id from public.trabalhadores_tarefas where organization_id = p_org and id = any(v.tarefas) and situacao <> 'acompanhando'),
    null, 'texto_redigido', null);
  for v_id in select id from public.trabalhadores_propostas
               where organization_id = p_org and tarefa_id = any(v.tarefas) and situacao = 'aplicando' order by id loop
    perform public.fn_trabalhadores_fechar_proposta(p_org, v_id, 'vencida');
  end loop;
  return cardinality(v.tarefas || v.copias);
end;
$f$;
revoke execute on function public.fn_trabalhadores_redigir_pessoas(uuid, uuid[], uuid[]) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_redigir_pessoas(uuid, uuid[], uuid[]) to service_role;

-- Excluir o contato ou a conversa: a chave estrangeira solta a prova, e o texto sai.
create or replace function public.fn_trabalhadores_prova_sem_conversa()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  perform public.fn_trabalhadores_redigir_achados(new.organization_id, array[new.achado_id]);
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_prova_sem_conversa() from public, anon, authenticated, service_role;

-- Antes da linha sair: depois, seleção, item e vínculo já não diriam de quem eram.
create or replace function public.fn_trabalhadores_pessoa_excluida()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if tg_table_name = 'contacts' then
    perform public.fn_trabalhadores_redigir_pessoas(old.organization_id, array[old.id]);
  else
    perform public.fn_trabalhadores_redigir_pessoas(old.organization_id, '{}'::uuid[], array[old.id]);
  end if;
  return old;
end;
$f$;
revoke execute on function public.fn_trabalhadores_pessoa_excluida() from public, anon, authenticated, service_role;
drop trigger if exists trg_trabalhadores_pessoa_excluida on public.contacts;
create trigger trg_trabalhadores_pessoa_excluida before delete on public.contacts
  for each row execute function public.fn_trabalhadores_pessoa_excluida();
drop trigger if exists trg_trabalhadores_pessoa_excluida on public.conversations;
create trigger trg_trabalhadores_pessoa_excluida before delete on public.conversations
  for each row execute function public.fn_trabalhadores_pessoa_excluida();

-- Quem exclui várias conversas num comando pega a fila antes da primeira: pedindo-a já com uma delas na mão, esperaria
-- quem anonimiza, que espera as conversas. Na exclusão em cascata a linha de cima já está travada, e nada muda.
create or replace function public.fn_trabalhadores_conversas_excluidas()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if pg_trigger_depth() = 1 and to_regclass('public.trabalhadores_tarefas') is not null then
    perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  end if;
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_conversas_excluidas() from public, anon, authenticated, service_role;
drop trigger if exists trg_trabalhadores_conversas_excluidas on public.conversations;
create trigger trg_trabalhadores_conversas_excluidas before delete on public.conversations
  for each statement execute function public.fn_trabalhadores_conversas_excluidas();

create or replace function public.fn_apagar_contato_com_historico(
  p_contact_id uuid,
  p_organization_id uuid
)
returns boolean
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_pessoa boolean := auth.uid() is not null;
begin
  if v_pessoa then
    -- Papel da rota, na organização pedida, e suporte com escrita.
    if not (public.fn_role_at_least(p_organization_id, 'agent')
            or public.fn_is_platform_admin_full())
       or not public.fn_support_write_allowed(p_organization_id) then
      return false;
    end if;
    if not public.fn_session_mfa_proven() then
      raise exception 'contact_delete_mfa_required' using errcode = '42501';
    end if;
    -- A ficha é visível para quem chama: a regra de `tenant_isolation_contacts_read`.
    if not exists (
      select 1 from public.contacts c
       where c.id = p_contact_id
         and c.organization_id = p_organization_id
         and case
               when public.fn_is_platform_admin() then true
               when p_organization_id in (
                 select s.organization_id from public.fn_contact_scope() s where s.org_wide_read) then true
               when c.created_by_user_id = auth.uid() then true
               else public.fn_contact_visivel_por_dono(c.organization_id, c.id, c.created_by_user_id)
             end
    ) then
      return false;
    end if;
  end if;

  -- 9405: compromisso CANCELADO não segura a ficha. Ele fica na agenda, sem
  -- o contato. Reserva de serviço fica de fora (ver cabeçalho da 9405).
  -- Para uma pessoa, só o que ela pode mudar na agenda (`calendar_appointments_write`).
  update public.calendar_appointments a
     set contact_id = null,
         conversation_id = null
   where a.contact_id = p_contact_id
     and a.organization_id = p_organization_id
     and a.status = 'cancelled'
     and a.service_occurrence_id is null
     and (not v_pessoa
          or public.fn_is_platform_admin_full()
          or public.fn_role_at_least(a.organization_id, 'manager')
          or public.fn_can_view_appointment(a.organization_id, a.owner_user_id)
          or public.fn_colegas_podem_mexer_na_agenda(a.organization_id));

  -- Só com o módulo Trabalhadores: apagar conversa pede a fila dele, e quem já está nela não pode esperar por uma ficha.
  -- Por isso a ficha e as absorvidas por ela, que a exclusão também toca, vêm antes; e depois da agenda, que recalcula o
  -- cliente. Sem o módulo, a ordem das travas é a de sempre.
  if to_regclass('public.trabalhadores_tarefas') is not null then
    perform public.fn_service_lock(p_organization_id, p_contact_id);
    perform public.fn_service_lock(p_organization_id, a.id) from (
      select id from public.contacts where organization_id = p_organization_id and is_merged_into = p_contact_id order by id) a;
    perform 1 from public.contacts
     where organization_id = p_organization_id and (id = p_contact_id or is_merged_into = p_contact_id)
     order by id for update;
    perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  end if;

  -- RESTRICT da #752: o histórico sai antes da ficha, na mesma transação. Para uma
  -- pessoa, só as conversas que ela vê; havendo outra, a chave estrangeira recusa a
  -- ficha (23503) e nada sai.
  delete from public.messages m
   where m.contact_id = p_contact_id
     and m.organization_id = p_organization_id
     and (not v_pessoa or exists (
       select 1 from public.conversations c
        where c.id = m.conversation_id
          and c.organization_id = m.organization_id
          and public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)));

  delete from public.conversations c
   where c.contact_id = p_contact_id
     and c.organization_id = p_organization_id
     and (not v_pessoa
          or public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id));

  delete from public.contacts
   where id = p_contact_id
     and organization_id = p_organization_id;

  -- `found` é do DELETE da ficha: false = a ficha não estava acessível para quem
  -- chamou (outra organização, papel, corrida) — a rota devolve 404 nesse caso.
  return found;
end;
$$;

revoke execute on function public.fn_apagar_contato_com_historico(uuid, uuid) from public, anon;
grant  execute on function public.fn_apagar_contato_com_historico(uuid, uuid) to authenticated, service_role;

-- Anonimizar, marcar como pessoal, ou fundir numa ficha pessoal: vale para a ficha e para todas as absorvidas
-- por ela. `fn_mesclar_contatos` grava `is_merged_into` antes de mover as conversas. As leituras ficam: são o
-- registro que a cópia do titular promete.
create or replace function public.fn_trabalhadores_contato_pessoal()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  -- O gatilho existe também em quem não instalou o módulo.
  if to_regclass('public.trabalhadores_provas') is null then return null; end if;
  perform public.fn_trabalhadores_redigir_pessoas(new.organization_id, array(
    with recursive acima(id) as (
      select new.id
      union
      select k.is_merged_into from public.contacts k join acima a on k.id = a.id
       where k.organization_id = new.organization_id and k.is_merged_into is not null
    )
    select k.id from public.contacts k join acima a on k.id = a.id
     where k.organization_id = new.organization_id and (k.is_personal or (k.id = new.id and new.is_anonymized))));
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_contato_pessoal() from public, anon, authenticated, service_role;
drop trigger if exists trg_trabalhadores_contato_pessoal on public.contacts;
drop trigger if exists trg_a_trabalhadores_contato_pessoal on public.contacts;
-- O nome a põe na frente: os outros gatilhos da anonimização mexem nas conversas, e a fila vem antes delas.
create trigger trg_a_trabalhadores_contato_pessoal
  after update of is_personal, is_merged_into, is_anonymized on public.contacts
  for each row when (
    (new.is_personal and not old.is_personal)
    or (new.is_anonymized and not old.is_anonymized)
    or (new.is_merged_into is not null and new.is_merged_into is distinct from old.is_merged_into))
  execute function public.fn_trabalhadores_contato_pessoal();

-- O negócio muda de pessoa ou sai, e o que foi escrito sobre ele continua falando de quem era. Só anota: nenhuma tarefa é
-- lida nem travada aqui, porque quem redige já segura as tarefas quando chega aos negócios.
create or replace function public.fn_trabalhadores_negocio_sem_pessoa()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  -- Sozinha: na mesma condição, o banco procuraria as tabelas de um módulo que não está instalado.
  if to_regclass('public.trabalhadores_negocios_anteriores') is null then
    return case tg_op when 'DELETE' then old else new end;
  end if;
  if exists (select 1 from public.organizations where id = old.organization_id)
     and (exists (select 1 from public.trabalhadores_equipe where organization_id = old.organization_id)
          or exists (select 1 from public.trabalhadores_tarefas where organization_id = old.organization_id))
     -- Numa fusão o negócio vai para a ficha que ficou, e a redação já alcança as absorvidas.
     and exists (select 1 from public.contacts where id = old.contact_id and organization_id = old.organization_id
                    and (is_merged_into is null or is_merged_into is distinct from new.contact_id) and not is_personal and not is_anonymized) then
    insert into public.trabalhadores_negocios_anteriores (organization_id, lead_id, contact_id, created_at)
      values (old.organization_id, old.id, old.contact_id, clock_timestamp());
  end if;
  return case tg_op when 'DELETE' then old else new end;
end;
$f$;
revoke execute on function public.fn_trabalhadores_negocio_sem_pessoa() from public, anon, authenticated, service_role;
drop trigger if exists trg_trabalhadores_negocio_excluido on public.crm_leads;
create trigger trg_trabalhadores_negocio_excluido before delete on public.crm_leads
  for each row when (old.contact_id is not null) execute function public.fn_trabalhadores_negocio_sem_pessoa();
drop trigger if exists trg_trabalhadores_negocio_de_outra_pessoa on public.crm_leads;
create trigger trg_trabalhadores_negocio_de_outra_pessoa before update of contact_id on public.crm_leads
  for each row when (old.contact_id is not null and new.contact_id is distinct from old.contact_id)
  execute function public.fn_trabalhadores_negocio_sem_pessoa();

-- Desde quando a árvore fala de alguém do CRM. Nulo: não fala. Os mesmos caminhos de `ligacoes`.
create or replace function public.fn_trabalhadores_pessoa_entrou(p_org uuid, p_raiz uuid)
returns timestamptz language plpgsql stable security definer set search_path = public, pg_temp as $f$
declare
  v_tarefas uuid[] := array(select id from public.trabalhadores_tarefas where organization_id = p_org and raiz_id = p_raiz);
  v_execucoes uuid[] := array(select id from public.trabalhadores_execucoes where organization_id = p_org and tarefa_id = any(v_tarefas));
begin
  return (select min(em) from (
    select created_at as em from public.trabalhadores_vinculos
     where organization_id = p_org and tarefa_id = any(v_tarefas) and tipo in ('contato', 'conversa', 'negocio')
    union all
    select created_at from public.trabalhadores_tarefas where organization_id = p_org and id = any(v_tarefas) and origem = 'achado'
    union all
    select created_at from public.trabalhadores_selecao where organization_id = p_org and tarefa_id = any(v_tarefas)
    union all
    select least(lida_em, created_at) from public.trabalhadores_leituras where organization_id = p_org and execucao_id = any(v_execucoes)
    union all
    select coalesce(e.iniciada_em, p.created_at) from public.trabalhadores_relatorios r
      join public.trabalhadores_execucoes e on e.organization_id = r.organization_id and e.id = r.execucao_id
      join public.trabalhadores_achados a on a.organization_id = r.organization_id and a.relatorio_id = r.id
      join public.trabalhadores_provas p on p.organization_id = a.organization_id and p.achado_id = a.id
     where r.organization_id = p_org and r.execucao_id = any(v_execucoes)
    union all
    select coalesce(e.iniciada_em, p.created_at) from public.trabalhadores_propostas p
      left join public.trabalhadores_execucoes e on e.organization_id = p.organization_id and e.id = p.execucao_id
     where p.organization_id = p_org and p.tarefa_id = any(v_tarefas) and (p.achado_id is not null or exists (
       select 1 from public.trabalhadores_itens i
        where i.organization_id = p.organization_id and i.proposta_id = p.id and i.alvo_tipo in ('contato', 'conversa', 'negocio')))
    union all
    select x.created_at from public.trabalhadores_avaliacoes a
      join public.trabalhadores_avaliacao_alvos x on x.organization_id = a.organization_id and x.avaliacao_id = a.id
     where a.organization_id = p_org and a.tarefa_id = any(v_tarefas)
    union all
    select c.created_at from public.trabalhadores_ensaios n
      join public.trabalhadores_ensaio_casos c on c.organization_id = n.organization_id and c.ensaio_id = n.id
     where n.organization_id = p_org and n.tarefa_id = any(v_tarefas) and c.origem_conversation_id is not null) x);
end;
$f$;
revoke execute on function public.fn_trabalhadores_pessoa_entrou(uuid, uuid) from public, anon, authenticated, service_role;

-- A árvore vai ser apagada, e sem ela a redação não acharia mais as cópias do que ela escreveu sobre alguém: o texto
-- copiado sai agora. É a regra de `ligacoes`, para qualquer pessoa. As outras cópias passam a apontar para a tarefa de que
-- o pedido desta árvore foi copiado, se ele veio de uma rotina.
create or replace function public.fn_trabalhadores_soltar_copias(p_org uuid, p_raiz uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_com_pessoa uuid[];
  v_desde timestamptz[];
  v_acima uuid;
  v_mesmo_pedido uuid[];
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  perform 1 from public.organizations where id = p_org for key share;
  select array_agg(x.raiz), array_agg(x.em) into v_com_pessoa, v_desde from (
    select r as raiz, public.fn_trabalhadores_pessoa_entrou(p_org, r) as em from unnest(public.fn_trabalhadores_raizes_acima(p_org, p_raiz)) r) x
   where x.em is not null;
  select c.* into v from public.fn_trabalhadores_copias(p_org, array(
    select o.id from public.trabalhadores_tarefas o
     where o.organization_id = p_org and o.raiz_id = p_raiz and case o.origem
       when 'rotina' then false
       when 'achado' then true
       when 'trabalhador' then exists (select 1 from public.fn_trabalhadores_recebem(p_org, v_com_pessoa, v_desde) x where x.id = o.id and x.pelo_pedido)
       else exists (select 1 from public.trabalhadores_vinculos l where l.organization_id = p_org and l.tarefa_id = o.id
                       and l.tipo in ('contato', 'conversa', 'negocio')) end)) c;
  if cardinality(v.rotinas || v.tarefas) > 0 then perform public.fn_trabalhadores_redigir_copias(p_org, v.rotinas, v.tarefas); end if;
  -- E a pergunta de teste escrita numa tarefa que falava de alguém, copiada para o teste de outra.
  perform public.fn_trabalhadores_redigir_casos(p_org, '{}'::uuid[], array(
    select o.id from public.fn_trabalhadores_recebem(p_org, v_com_pessoa, v_desde) x
      join public.trabalhadores_tarefas o on o.organization_id = p_org and o.id = x.id and o.raiz_id = p_raiz));
  select o.id into v_acima from public.trabalhadores_tarefas t
    join public.trabalhadores_tarefas o on o.organization_id = t.organization_id and o.id = t.pedido_de_id and o.redigido_em is null
   where t.organization_id = p_org and t.id = p_raiz;
  if v_acima is null then return; end if;
  v_mesmo_pedido := array(
    select id from public.trabalhadores_tarefas where organization_id = p_org and raiz_id = p_raiz and (id = p_raiz or origem = 'trabalhador'));
  update public.trabalhadores_rotinas set tarefa_de_origem_id = v_acima where organization_id = p_org and tarefa_de_origem_id = any(v_mesmo_pedido);
  update public.trabalhadores_tarefas set pedido_de_id = v_acima where organization_id = p_org and pedido_de_id = any(v_mesmo_pedido);
end;
$f$;
revoke execute on function public.fn_trabalhadores_soltar_copias(uuid, uuid) from public, anon, authenticated, service_role;

-- Prazo de guarda: a árvore de tarefas vencida sai com tudo que pende dela, pelas chaves em cascata; os marcos de
-- leitura ficam. O piso mora aqui, para valer contra qualquer chamador; trabalho em andamento espera terminar. A árvore
-- que entregou algo a outra mais nova sai junto com ela: é por ela que a redação sabe de quem a outra fala.
-- `lock_timeout`: quem está redigindo ou excluindo uma pessoa nunca espera pela limpeza; ela desiste e volta depois.
create or replace function public.fn_expurgar_trabalhadores_vencidos(p_retencao_dias integer, p_limite integer)
returns integer language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '50ms' as $$
declare
  v_corte timestamptz := now() - make_interval(days => greatest(coalesce(p_retencao_dias, 365), 90));
  v_limite integer := least(greatest(coalesce(p_limite, 1000), 1), 10000);
  v_apagadas integer;
  v_orgs uuid[];
  v_ids uuid[];
begin
  if to_regclass('public.trabalhadores_tarefas') is null then return 0; end if;
  with vencidas as (
    select t.organization_id, t.id from public.trabalhadores_tarefas t
     where t.created_at < v_corte
       and not exists (
         with recursive juntas(raiz) as (
           select t.raiz_id
           union
           select x.raiz_id from juntas j
             join public.trabalhadores_tarefas o on o.organization_id = t.organization_id and o.raiz_id = j.raiz
             join public.trabalhadores_dependencias d on d.organization_id = t.organization_id and d.depende_de_id = o.id
             join public.trabalhadores_tarefas x on x.organization_id = t.organization_id and x.id = d.tarefa_id
         )
         select 1 from juntas j
           join public.trabalhadores_tarefas a on a.organization_id = t.organization_id and a.raiz_id = j.raiz
           left join public.trabalhadores_execucoes e on e.organization_id = a.organization_id and e.tarefa_id = a.id
          where a.created_at >= v_corte or e.situacao in ('rodando', 'parando'))
     order by t.created_at
     limit v_limite
  )
  select array_agg(organization_id), array_agg(id) into v_orgs, v_ids from vencidas;
  -- Só as árvores de que alguém copiou o pedido ou pode ter copiado uma pergunta de teste.
  perform public.fn_trabalhadores_soltar_copias(a.organization_id, a.raiz_id) from (
    select distinct t.organization_id, t.raiz_id from unnest(v_orgs, v_ids) v(org, id)
      join public.trabalhadores_tarefas t on t.organization_id = v.org and t.id = v.id
     where exists (select 1 from public.trabalhadores_tarefas o
                    where o.organization_id = t.organization_id and o.raiz_id = t.raiz_id and (
                      exists (select 1 from public.trabalhadores_rotinas x where x.organization_id = o.organization_id and x.tarefa_de_origem_id = o.id)
                      or exists (select 1 from public.trabalhadores_tarefas x where x.organization_id = o.organization_id and x.pedido_de_id = o.id)
                      or exists (select 1 from public.trabalhadores_ensaios n
                                   join public.trabalhadores_ensaio_casos c on c.organization_id = n.organization_id and c.ensaio_id = n.id
                                  where n.organization_id = o.organization_id and n.tarefa_id = o.id
                                    and c.origem_conversation_id is null and c.redigido_em is null)))
     order by 1, 2) a;
  delete from public.trabalhadores_tarefas t using unnest(v_orgs, v_ids) v(organization_id, id)
   where t.organization_id = v.organization_id and t.id = v.id;
  get diagnostics v_apagadas = row_count;
  -- Sem tarefa: o ensaio pedido direto no agente e o registro dos disparos.
  delete from public.trabalhadores_ensaios n where (n.organization_id, n.id) in (
    select organization_id, id from public.trabalhadores_ensaios where tarefa_id is null and created_at < v_corte limit v_limite);
  delete from public.trabalhadores_disparos d where (d.organization_id, d.id) in (
    select organization_id, id from public.trabalhadores_disparos where created_at < v_corte limit v_limite);
  -- De quem o negócio era só interessa enquanto algo escrito sobre ele existir.
  delete from public.trabalhadores_negocios_anteriores n where (n.organization_id, n.id) in (
    select a.organization_id, a.id from public.trabalhadores_negocios_anteriores a
     where a.created_at < now() - interval '1 day'
       and not exists (select 1 from public.trabalhadores_vinculos l where l.organization_id = a.organization_id and l.alvo_id = a.lead_id)
       and not exists (select 1 from public.trabalhadores_itens i where i.organization_id = a.organization_id and i.alvo_id = a.lead_id)
     limit v_limite);
  return v_apagadas;
exception when lock_not_available then
  return 0;
end;
$$;
revoke execute on function public.fn_expurgar_trabalhadores_vencidos(integer, integer) from public, anon, authenticated;
grant execute on function public.fn_expurgar_trabalhadores_vencidos(integer, integer) to service_role;

-- Quem foi anonimizado, marcado como contato pessoal ou fundido enquanto a instalação esteve numa versão que não conhecia estas
-- tabelas: a limpeza daquela versão só alcança o achado. Parte do que o módulo cita, e não das fichas: sem nada pendente, só lê.
-- Excluir continua limpando lá, pelos gatilhos daqui. Devolve em quantas empresas havia o que limpar.
create or replace function public.fn_trabalhadores_refazer_limpeza()
returns integer language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_org uuid;
  v_contatos uuid[];
  v record;
  v_casos uuid[];
  v_pendentes jsonb := '{}'::jsonb;
begin
  if to_regclass('public.trabalhadores_negocios_anteriores') is null then return 0; end if;
  -- Primeiro só lê, empresa por empresa: a fila fica presa apenas enquanto se apaga.
  for v_org in
    select o.id from public.organizations o
     where exists (select 1 from public.trabalhadores_tarefas where organization_id = o.id)
        or exists (select 1 from public.trabalhadores_ensaios where organization_id = o.id)
     order by o.id
  loop
    v_contatos := array(
      with recursive alvos(id) as (
        select alvo_id from public.trabalhadores_vinculos where organization_id = v_org
        union
        select alvo_id from public.trabalhadores_itens where organization_id = v_org and alvo_id is not null
      ), conversas(id) as (
        select id from alvos
        union
        select conversation_id from public.trabalhadores_selecao where organization_id = v_org
        union
        select conversation_id from public.trabalhadores_leituras where organization_id = v_org
        union
        select conversation_id from public.trabalhadores_provas where organization_id = v_org
        union
        select origem_conversation_id from public.trabalhadores_ensaio_casos where organization_id = v_org
      ), citadas(id) as (
        select id from alvos
        union
        select c.contact_id from conversas x join public.conversations c on c.id = x.id where c.organization_id = v_org
        union
        select l.contact_id from alvos x join public.crm_leads l on l.id = x.id where l.organization_id = v_org
        union
        select contact_id from public.trabalhadores_negocios_anteriores where organization_id = v_org
        union
        select contact_id from public.trabalhadores_avaliacao_alvos where organization_id = v_org
      ), acima(id, proxima, fora) as (
        select k.id, k.is_merged_into, k.is_personal or k.is_anonymized from citadas x join public.contacts k on k.id = x.id where k.organization_id = v_org
        union
        select k.id, k.is_merged_into, k.is_personal or k.is_anonymized from acima a join public.contacts k on k.id = a.proxima where k.organization_id = v_org
      )
      select id from acima where fora);
    continue when cardinality(v_contatos) = 0;
    select * into v from public.fn_trabalhadores_ligacoes(v_org, v_contatos, '{}'::uuid[]);
    v_casos := public.fn_trabalhadores_casos(v_org, v.conversas, v.tarefas);
    if exists (select 1 from public.trabalhadores_tarefas where organization_id = v_org and id = any(v.tarefas || v.copias) and redigido_em is null)
       or exists (select 1 from public.trabalhadores_achados where organization_id = v_org and id = any(v.achados) and redigido_em is null)
       or exists (select 1 from public.trabalhadores_ensaio_casos where organization_id = v_org and id = any(v_casos) and redigido_em is null)
       or exists (select 1 from public.trabalhadores_rotinas where organization_id = v_org and id = any(v.rotinas) and pedido <> '[redigido]') then
      v_pendentes := v_pendentes || jsonb_build_object(v_org, to_jsonb(v_contatos));
    end if;
  end loop;
  for v_org, v_contatos in select key::uuid, array(select jsonb_array_elements_text(value)::uuid) from jsonb_each(v_pendentes) order by key loop
    perform public.fn_trabalhadores_redigir_pessoas(v_org, v_contatos);
  end loop;
  -- A versão anterior apagava o achado sem apagar o motivo de alguém o ter ignorado.
  update public.trabalhadores_achados set motivo_ignorado = '[redigido]' where redigido_em is not null and motivo_ignorado <> '[redigido]';
  return (select count(*) from jsonb_object_keys(v_pendentes));
end;
$f$;
revoke execute on function public.fn_trabalhadores_refazer_limpeza() from public, anon, authenticated, service_role;

do $reaplicar$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'trabalhadores') then
    perform public.fn_trabalhadores_provisionar();
  end if;
end $reaplicar$;

-- Fora da provisionadora, que roda mais de uma vez por atualização, e num comando só dela: se falhar, as tabelas já ficaram.
do $limpeza$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'trabalhadores') then
    perform public.fn_trabalhadores_refazer_limpeza();
  end if;
end $limpeza$;

notify pgrst, 'reload schema';
