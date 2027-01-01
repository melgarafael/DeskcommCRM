-- manifest: **Trabalhadores: análise interrompida no meio não conta como pronta, tarefa espera o limite da conta voltar e rotina espera a conta ser reconectada.** `fn_trabalhadores_entregou` deixa de aceitar o relatório sozinho: a entrega é a marca de completo. `trabalhadores_contas` ganha `limite_ate`; com a hora informada, `fn_trabalhadores_fechar` põe a próxima tentativa na fila (três esperas, até seis dias) e `fn_trabalhadores_reivindicar` segura a conta até lá. Login recusado deixa a ligação à espera de nova conexão, a rotina pula com `login_vencido`, avisa a Central e volta sozinha. Execução já encerrada não recebe mais entrega (`fn_trabalhadores_vem_a_tempo`). Nenhuma tarefa já encerrada muda. Idempotente; no `baseline.sql` as definições foram trocadas no lugar.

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
  -- Até quando o fornecedor recusa esta conta por limite de uso. Nulo ou no passado: nada a segura.
  alter table public.trabalhadores_contas add column if not exists limite_ate timestamptz;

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
  -- Pela ordem do nome, vem depois do gatilho acima, que já segura a tarefa: quem encerra a execução espera, e esta a vê como ficou.
  -- A entrega da proposta fica de fora: o servidor a refaz depois, com a execução já encerrada.
  drop trigger if exists trg_trabalhadores_vem_a_tempo on public.trabalhadores_entregas;
  create trigger trg_trabalhadores_vem_a_tempo before insert on public.trabalhadores_entregas
    for each row when (new.execucao_id is not null and new.tipo <> 'proposta') execute function public.fn_trabalhadores_vem_a_tempo();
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
   returning tentativa, continua_de, api_token_id, custo_microdolares, conta_id, iniciada_em into v_execucao;
  if not found then return; end if;
  -- O fornecedor recusou este login: sem a marca da entrada, a ligação espera a pessoa conectar de novo, mesmo que o servidor
  -- reinicie e volte a se dizer conectado. Quem já conectou de novo enquanto ela rodava fica como está.
  if p_motivo = 'login_vencido' then
    update public.trabalhadores_contas set situacao = 'vencida', sessao = null, situacao_em = clock_timestamp()
     where organization_id = p_org and id = v_execucao.conta_id and modalidade = 'conta' and situacao <> 'desconectada'
       and conectada_em <= v_execucao.iniciada_em;
  end if;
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
  -- A conta chegou ao limite e o fornecedor disse quando volta: a próxima tentativa espera na fila, e `reivindicar` segura a
  -- conta até lá. Três esperas desde que uma pessoa mandou tentar; a quarta recusa encerra. Seis dias, porque a fila desiste em sete.
  if p_situacao = 'falhou' and p_motivo = 'limite_do_plano'
     and exists (select 1 from public.trabalhadores_contas
                  where organization_id = p_org and id = v_execucao.conta_id and modalidade = 'conta'
                    and limite_ate > now() and limite_ate <= now() + interval '6 days')
     and (select count(*) from public.trabalhadores_execucoes
           where organization_id = p_org and tarefa_id = v_tarefa.id and motivo_falha = 'limite_do_plano'
             and terminada_em > coalesce((select max(created_at) from public.trabalhadores_eventos
                                           where organization_id = p_org and tarefa_id = v_tarefa.id and tipo = 'tarefa_retomada'), '-infinity')) <= 3 then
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

-- O que a pessoa cancelou, ou o que já falhou, não ganha entrega da chamada que ainda estava no caminho. Cancelada, a tarefa
-- recusa na hora, com a execução ainda parando; pausada ou sem verba, ela ainda guarda o que ficou pronto.
create or replace function public.fn_trabalhadores_vem_a_tempo()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if exists (select 1 from public.trabalhadores_execucoes
              where organization_id = new.organization_id and id = new.execucao_id and situacao in ('concluida', 'falhou', 'cancelada'))
     or exists (select 1 from public.trabalhadores_tarefas
                 where organization_id = new.organization_id and id = new.tarefa_id and situacao = 'cancelada') then
    raise exception 'trabalhadores_execucao_encerrada';
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_vem_a_tempo() from public, anon, authenticated, service_role;

-- Quem diz que terminou bem é o que ficou gravado, não o executor. O relatório sozinho não conta: a entrega vem por último, e
-- sem ela a gravação da análise parou no meio.
create or replace function public.fn_trabalhadores_entregou(p_org uuid, p_execucao uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return exists (select 1 from public.trabalhadores_entregas where organization_id = p_org and execucao_id = p_execucao)
      or exists (select 1 from public.trabalhadores_propostas where organization_id = p_org and execucao_id = p_execucao)
      or exists (select 1 from public.trabalhadores_comentarios
                  where organization_id = p_org and execucao_id = p_execucao and tipo = 'pergunta')
      or exists (select 1 from public.trabalhadores_tarefas
                  where organization_id = p_org and origem = 'trabalhador' and origem_id = p_execucao and tarefa_mae_id is not null);
end;
$f$;
revoke execute on function public.fn_trabalhadores_entregou(uuid, uuid) from public, anon, authenticated, service_role;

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
           and (k.limite_ate is null or k.limite_ate <= now())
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

-- Aviso na Central quando o servidor pausa a rotina, quando ela, ainda ligada, espera a conta, ou quando falha duas vezes
-- seguidas. Só na mudança de estado: a rodada seguinte não repete, nem depois de alguém resolver o aviso. Fecha quando a rotina volta, é pausada por uma pessoa ou
-- excluída. O texto não leva o título nem o pedido, que podem citar um cliente. O aviso que falha não segura a mudança.
create or replace function public.fn_trabalhadores_rotina_avisa()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_antes text := case when old.situacao = 'pausada' then case when old.motivo_pausa <> 'login_vencido' then 'pausada' end
    when old.motivo_pausa is not null then 'sem_login' when old.falhas_seguidas >= 2 then 'falhando' end;
  v_agora text;
  v_es boolean;
begin
  if tg_op = 'UPDATE' then
    v_agora := case when new.situacao = 'pausada' then case when new.motivo_pausa <> 'login_vencido' then 'pausada' end
      when new.motivo_pausa is not null then 'sem_login' when new.falhas_seguidas >= 2 then 'falhando' end;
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
        ('sem_login', false, 'Reconecte a conta: uma rotina dos trabalhadores está esperando',
          'A conexão da conta venceu, e a rotina não cria tarefas enquanto isso. Entre de novo no servidor e reconecte a conta em Configurações › Configurar trabalhadores. A rotina volta sozinha.'),
        ('sem_login', true, 'Vuelve a conectar la cuenta: una rutina de los trabajadores está esperando',
          'La conexión de la cuenta venció, y la rutina no crea tareas mientras tanto. Inicia sesión de nuevo en el servidor y vuelve a conectar la cuenta en Configuración › Configurar trabajadores. La rutina vuelve sola.'),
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

-- A conta que este trabalhador usaria para `p_titular` precisa ser conectada de novo. Com o programa fora do ar o servidor não
-- sabe da conta: só vale o que o fornecedor já recusou (`fechar` tira a marca da entrada) ou a validade vencida.
-- `p_esperando`: a rotina já espera por ela, e o programa cair ou voltar não muda isso; só a conta conectada de novo.
create or replace function public.fn_trabalhadores_login_vencido(p_org uuid, p_trabalhador uuid, p_titular uuid, p_esperando boolean)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return exists (
    select 1 from public.trabalhadores_equipe q
      join public.trabalhadores_contas k on k.organization_id = q.organization_id and k.programa = q.programa
       and k.modalidade = 'conta' and k.titular = p_titular and k.situacao <> 'desconectada'
     where q.organization_id = p_org and q.id = p_trabalhador and q.modalidade = 'conta'
       and (k.valida_ate <= now() or (k.situacao = 'vencida' and (p_esperando or k.sessao is null or exists (
             select 1 from public.trabalhadores_executores x
              where x.programa = k.programa and x.modalidade = 'conta' and x.saudavel)))));
end;
$f$;
revoke execute on function public.fn_trabalhadores_login_vencido(uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;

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
    elsif public.fn_trabalhadores_login_vencido(p_org, r.trabalhador_id, r.criada_por, r.motivo_pausa is not null) then
      v_motivo := 'login_vencido';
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
  elsif v_motivo = 'login_vencido' then
    -- Continua ligada: só espera a conta, e `agendar` tira o motivo quando ela volta.
    update public.trabalhadores_rotinas set motivo_pausa = v_motivo where organization_id = p_org and id = p_rotina and motivo_pausa is null;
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
  -- A conta foi reconectada, ou a rotina já não depende dela.
  update public.trabalhadores_rotinas x set motivo_pausa = null
   where x.motivo_pausa = 'login_vencido'
     and (x.situacao <> 'ativa' or not public.fn_trabalhadores_login_vencido(x.organization_id, x.trabalhador_id, x.criada_por, true));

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
        when v_feito ->> 'motivo' in ('autor_sem_acesso', 'pedido_vazio', 'referencia_de_outra_empresa', 'limite_apagado', 'login_vencido') then 'pausadas'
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

do $reaplicar$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'trabalhadores') then
    perform public.fn_trabalhadores_provisionar();
  end if;
end $reaplicar$;

notify pgrst, 'reload schema';
