/**
 * Config do agente por PONTEIRO PUBLICADO (Fase 2B da fusão) — a tela
 * app/app/ai/agents/[id] é a fonte de verdade da config do agente.
 *
 * Contrato:
 *   - resolvida no início de CADA turno (zero cache de processo): publicar na
 *     tela ⇒ o PRÓXIMO turno já usa a versão nova;
 *   - a versão publicada é imutável no banco (trigger da 0051) — mesma garantia
 *     versões-imutáveis+ponteiro do harness (0050);
 *   - seleção espelha o dispatcher do CRM: org + não-arquivado + published_version_id
 *     preenchido + binding da channel_session do job, ordenado por priority desc;
 *   - org e channel_session vêm de fonte confiável (row do job), nunca de payload;
 *   - sem agente publicado para a sessão ⇒ null (o turno cai no comportamento
 *     de fallback: playbook por ponteiro + settings.llm da org + knobs de env).
 */
import type pg from 'pg';

import { lerFraseDoAvisoConfigurada } from '@/lib/escalacao/frase-do-aviso-configurada';

import {
  lerFechadoEmFeriadoNacional,
  lerJanelaDeAtendimento,
  type JanelaDeAtendimento,
} from './janela-de-atendimento';
import {
  lerTextoDoAvisoDeFeriadoForaDoHorario,
  lerTextoDoAvisoForaDoHorario,
} from './aviso-fora-do-horario';
import { lerFiltroDePalavraChave } from './palavra-chave-do-gatilho';
import { lerReacaoAbreTurno } from './reacao-abre-turno';
import { lerModoDeConhecimento } from './modo-de-conhecimento';
import {
  avaliarPublico,
  carregarFatosDoContato,
  lerPublicoDoGatilho,
  type DecisaoDoPublico,
  type PublicoDoAgente,
} from './publico-do-gatilho';

export interface PublishedAgentConfig {
  operationMode?: 'automatic' | 'assisted';
  pausedAt?: string | null;
  operationRevision?: string;
  agentId: string;
  versionId: string;
  agentName: string;
  systemPrompt: string;
  provider: string;
  model: string;
  credentialId: string | null;
  /**
   * A RESERVA DE MODELO (#4600): provedor e modelo para onde a chamada cai
   * quando o principal falha por cota (429), servidor (5xx) ou tempo esgotado.
   * `ai_agent_versions.reserve_provider` / `reserve_model`, NULOS por padrão —
   * sem configuração não há degrau, e o comportamento é o de antes.
   *
   * Opcionais na interface porque nascem depois das fixtures que montam este
   * tipo à mão; quem consome lê com `?? null`.
   */
  reserveProvider?: string | null;
  reserveModel?: string | null;
  maxSteps: number;
  /**
   * Custo máximo por atendimento, em centavos de dólar. Opcional porque nasce
   * depois das fixtures que montam este tipo à mão; ausente = sem limite.
   */
  costBudgetCents?: number;
  historyMessageWindow: number;
  historyTokenWindow: number;
  handoffKeywords: string[];
  handoffToolEnabled: boolean;
  /**
   * A versão publicada passa a conversa para uma pessoa por ASSUNTO JURÍDICO
   * (#2097, #2156)? Coluna `ai_agent_versions.handoff_legal_enabled`, padrão
   * LIGADO — quem não mexer fica com o resultado de antes.
   *
   * Opcional na interface porque nasce depois das fixtures que montam este
   * tipo à mão (`avisoForaDoHorario` é o precedente); quem consome lê com
   * `?? true`, que é o lado seguro: sem o campo, o comportamento é o de hoje.
   * Consumidor: `inbound-turn.ts` (a descrição da ferramenta de passagem).
   */
  handoffLegalEnabled?: boolean;
  proposalAiDraftEnabled: boolean;
  splitMessages: boolean;
  splitMaxChars: number;
  /** Janela de rajada inbound (ms) configurada na versão. `null` = usa a env. */
  inboundDebounceMs: number | null;
  /** Intervalo mínimo (ms) entre uma resposta da IA e a próxima à mesma conversa. `null` = sem intervalo. */
  replyMinIntervalMs: number | null;
  /** input multimodal (imagem/áudio/pdf) habilitado no turno (Onda 3). */
  multimodalInput: boolean;
  /**
   * O agente vê as fotos que o cliente envia (`ai_agent_versions.image_vision_enabled`,
   * migration 9108, padrão LIGADO). Desligado, a foto entra no turno como o aviso
   * `MARCADOR_IMAGEM_NAO_VISTA` (nem a descrição nem a imagem nativa), e ele deixa de
   * contar como leitor em `haLeitorDaDescricao` (a régua do dreno quando o agente da
   * conversa não vê). Opcional porque nasce depois das fixtures que montam este
   * tipo à mão; quem consome lê com `?? true`, o comportamento de antes.
   */
  imageVisionEnabled?: boolean;
  /** tools open_human_case/provide_case_update habilitadas no turno (spec 15). */
  casesEnabled: boolean;
  /** JSON versionado com `followup.callback_enabled` e os fluxos normais. */
  followup?: unknown;
  /** tool_ids do catálogo MCP habilitadas na tela (2B-tools). */
  toolIds: string[];
  /**
   * Materiais que ESTE agente consulta (`ai_agent_versions.knowledge_source_ids`).
   * Vazio = NENHUM: a ferramenta de busca some do turno.
   */
  knowledgeSourceIds: string[];
  /**
   * Skills que ESTE agente usa (`ai_agent_versions.skill_names`, migration 9107).
   * `null` = todas as da organização e da plataforma (o comportamento de antes, e
   * o default de toda versão); `[]` = nenhuma. Resolvido em `skillsDoAgente`.
   *
   * O clone sem a coluna não chega aqui com `undefined`: o SELECT abaixo a nomeia,
   * e sem ela falharia com 42703. Quem garante a coluna é a ORDEM do `update.sh`
   * (`reaplicar_baseline` antes do `pull`/`up` da imagem nova), como para
   * `knowledge_source_ids` e `voz_*`. O `?? null` do mapeamento é só tipagem.
   */
  skillNames: string[] | null;
  /**
   * Como o agente lê a base de conhecimento (#4133), de `ai_agents.config`:
   * `busca` (default, o caminho de sempre: `search_knowledge` + embedding) ou
   * `leitura_direta` (índice no contexto + `ler_documento`, sem provedor de
   * embedding). Ausente/torto = `busca`; ver `lerModoDeConhecimento`.
   */
  knowledgeMode?: 'busca' | 'leitura_direta';
  /**
   * O `ai_agents.config` CRU (#4358). O turno lê dele a chave
   * `consultar_base_sempre` (`lerConsultaObrigatoria`), do mesmo jeito que
   * `knowledgeMode` sai de `knowledge_mode`. Opcional porque nasce depois das
   * fixtures que montam este tipo à mão; ausente = desligado, o lado seguro.
   */
  config?: Record<string, unknown> | null;
  /**
   * LEGADO: a KB ativa do agente (`ai_agents.active_kb_version_id`).
   *
   * Só é usada quando `knowledgeSourceIds` vem vazio — o clone que ainda não
   * aplicou a 0181. A direção segura aqui é continuar respondendo com o acervo
   * antigo em vez de emudecer a busca por causa de um schema desatualizado.
   */
  activeKbVersionId: string | null;
  /** knobs de RAG do ai_agents.config (defaults calibrados na 0097: 5 / 0.40). */
  ragTopK: number;
  ragSimilarityThreshold: number;
  /**
   * O papel OPERADOR está ligado nesta versão (spec 16 §3.2)?
   *
   * Default do banco é FALSE: um papel que gasta uma chamada de modelo por turno
   * na chave do self-hoster não se liga por migration, se liga na tela.
   */
  operatorEnabled: boolean;
  /** modelo do papel Operador. `null` = herda `model` (o do Conversador). */
  operatorModel: string | null;
  /**
   * Capacidades do papel Operador — INDEPENDENTES de `toolIds` (do Conversador).
   * Vazio = o papel roda sem mão, que é estado legítimo e observável: ele ainda
   * registra promessa em aberto. Herdar as do Conversador daria 20 capacidades a
   * quem não escolheu nenhuma.
   */
  operatorToolIds: string[];
  /**
   * Funis em que o agente pode ESCREVER (spec 17 passo 3). Vazio = NENHUM.
   * Lido pelo gate em `lib/leads/escopo-de-funil.ts`.
   */
  pipelineIds: string[];
  /**
   * Horário de funcionamento declarado na tela (`trigger_config.filters.business_hours`).
   * `null` = atende a qualquer hora. Quem obedece é o turno inbound, adiando o
   * job para a abertura — ver `janela-de-atendimento.ts` para o defeito que isto
   * conserta (o campo existia na tela e nenhum leitor vivo o consultava).
   */
  janelaDeAtendimento: JanelaDeAtendimento | null;
  /**
   * Filtro "Só responder quando a mensagem falar de algo específico"
   * (`trigger_config.filters.keyword_regex`, #2679). `null` = sem filtro (o
   * agente entra em tudo). Quem obedece é o turno inbound, que encerra o job
   * sem resposta quando a mensagem não casa — ver `palavra-chave-do-gatilho.ts`
   * para o defeito que isto conserta e a direção da falha aberta.
   * Opcional porque nasce depois das fixtures que montam esta interface à mão.
   */
  filtroDePalavraChave?: RegExp | null;
  /**
   * Texto do aviso de fora do horário (#1926), lido do mesmo `trigger_config`
   * (`filters.business_hours.notice`). `null` = sem aviso configurado: quem
   * escreve fora da janela só espera a resposta na abertura, como antes.
   * Opcional porque nasce depois das fixtures que montam esta interface à mão.
   */
  avisoForaDoHorario?: string | null;
  /**
   * A frase que o cliente lê quando a IA sai de campo (#3725), escrita pelo
   * tenant em `ai_agents.config.aviso_de_handoff`. `null` = sem frase própria:
   * sai o padrão do produto (curto e humano) de `textoDoAviso`. Lida por
   * `lerFraseDoAvisoConfigurada`, que também recusa frase vazia/absurda — um
   * aviso de passagem inválido não pode virar silêncio.
   */
  fraseDoAviso?: string | null;
  /**
   * Texto do aviso de FERIADO NACIONAL (#3877), da chave irmã
   * `filters.business_hours.notice_feriado`. `null` = não configurado, e o
   * feriado sai com o `notice` de sempre. Opcional pela mesma razão acima.
   */
  avisoDeFeriadoForaDoHorario?: string | null;
  /**
   * "Não atender em feriado nacional" (#3877, doc 316 A), da chave irmã
   * `filters.business_hours.fechado_em_feriado_nacional`. Ligada, o feriado
   * nacional conta como dia FECHADO da janela: sai o aviso e o turno espera o
   * próximo dia útil. Opcional pela mesma razão acima; ausente = desligada.
   */
  naoAtenderEmFeriadoNacional?: boolean;
  /**
   * `ai_agents.config.mcp_externo_no_atendimento` (#2147): o servidor MCP
   * externo também carrega em turno com contato, com a identidade dele em
   * cabeçalho. Opcional porque nasce depois das fixtures; ausente = desligado.
   */
  mcpExternoNoAtendimento?: boolean;
  /** criadores (p/ mint do token efêmero de audit — padrão do runtime nativo). */
  versionCreatedBy: string | null;
  agentCreatedBy: string | null;
  /**
   * A resposta pode saír como nota de voz nesta versão (Fase 6b do plano de
   * voz). Default do banco é FALSE — mesma doutrina de `operatorEnabled`:
   * feature que gasta não se liga por migration, se liga na tela (que ainda
   * não existe — Fase 7).
   */
  vozEnabled: boolean;
  /** `'nunca' | 'espelhar' | 'sempre' | 'quando_pede' | 'agente_decide'` — decidido em `voz-do-turno.ts`. */
  vozQuando: 'nunca' | 'espelhar' | 'sempre' | 'quando_pede' | 'agente_decide';
  /**
   * O PÚBLICO que a versão declara no `trigger_config` (#3722, fatia 2).
   * `null`/ausente = atende todo mundo.
   *
   * Existe para o ROTEADOR: o fallback do router é carregado por
   * `loadPublishedAgentConfigById`, e sem o público aqui ele assumiria o
   * contato que a régua barrou. Opcional porque nasce depois das fixtures que
   * montam este tipo à mão — ausente vale "sem público", o lado que não cala.
   * Mora no jsonb, como `janelaDeAtendimento`/`filtroDePalavraChave`; nenhuma
   * coluna nova, nenhuma migration.
   */
  publico?: PublicoDoAgente | null;
  /** Áudio do cliente passa a conversa para a equipe sem mensagem — `pausa-por-audio.ts`. */
  pausarEmAudio?: boolean;
  /** Reação do cliente à última mensagem do agente abre um turno (#6519). */
  reacaoAbreTurno?: boolean;
  /**
   * A voz PRÓPRIA deste agente (`ai_agents.config.voz_voice_id`, #4228), em
   * `voice_id` do ElevenLabs. `null` = herda a voz da organização — mesma
   * resolução de antes desta fatia. Opcional porque nasce depois das fixtures
   * que montam este tipo à mão; quem consome lê com `?? null`.
   */
  vozVoiceId?: string | null;
  vozMaxPorConversa?: number | null;
}

interface Row {
  operation_mode: 'automatic' | 'assisted';
  paused_at: string | null;
  operation_revision: string;
  agent_id: string;
  version_id: string;
  agent_name: string;
  system_prompt: string;
  provider: string;
  model: string;
  credential_id: string | null;
  reserve_provider: string | null;
  reserve_model: string | null;
  max_steps: number;
  cost_budget_cents: number;
  history_message_window: number;
  history_token_window: number;
  handoff_keywords: string[] | null;
  handoff_tool_enabled: boolean;
  handoff_legal_enabled: boolean;
  proposal_ai_draft_enabled: boolean;
  split_messages: boolean;
  split_max_chars: number;
  inbound_debounce_ms: number | null;
  reply_min_interval_ms: number | null;
  multimodal_input: boolean;
  image_vision_enabled: boolean | null;
  cases_enabled: boolean;
  followup: unknown;
  tool_ids: string[] | null;
  active_kb_version_id: string | null;
  config: Record<string, unknown> | null;
  operator_enabled: boolean | null;
  operator_model: string | null;
  operator_tool_ids: string[] | null;
  pipeline_ids: string[] | null;
  knowledge_source_ids: string[] | null;
  skill_names: string[] | null;
  trigger_config: unknown;
  version_created_by: string | null;
  agent_created_by: string | null;
  voz_enabled: boolean | null;
  voz_quando: string | null;
  voz_max_por_conversa: number | null;
}

const SELECT_AGENT_CONFIG_COLUMNS = `a.operation_mode,a.paused_at,a.operation_revision::text,a.id as agent_id,
            v.id as version_id,
            a.name as agent_name,
            v.system_prompt,
            v.provider,
            v.model,
            v.credential_id,
            v.reserve_provider,
            v.reserve_model,
            v.max_steps,
            v.cost_budget_cents,
            v.history_message_window,
            v.history_token_window,
            v.handoff_keywords,
            v.handoff_tool_enabled,
            v.handoff_legal_enabled,
            v.proposal_ai_draft_enabled,
            v.split_messages,
            v.split_max_chars,
            v.inbound_debounce_ms,
            v.reply_min_interval_ms,
            v.multimodal_input,
            v.image_vision_enabled,
            v.cases_enabled,
            v.followup,
            v.tool_ids,
            a.active_kb_version_id,
            a.config,
            v.operator_enabled,
            v.operator_model,
            v.operator_tool_ids,
            v.pipeline_ids,
            v.knowledge_source_ids,
            v.skill_names,
            v.voz_enabled,
            v.voz_quando,
            v.voz_max_por_conversa,
            v.trigger_config,
            v.created_by as version_created_by,
            a.created_by as agent_created_by`;

/** `config.voz_voice_id` como o turno precisa: string não vazia, ou `null` (= herda). */
function lerVozDoAgente(bruto: unknown): string | null {
  if (typeof bruto !== 'string') return null;
  const limpo = bruto.trim();
  return limpo === '' ? null : limpo;
}

/** Mapeamento Row (snake_case do banco) → PublishedAgentConfig, compartilhado
 * pelas duas variantes de loader (por channel_session e por agent id). */
function mapAgentConfigRow(r: Row): PublishedAgentConfig {
  const cfg = (r.config ?? {}) as {
    rag_top_k?: unknown;
    rag_similarity_threshold?: unknown;
    mcp_externo_no_atendimento?: unknown;
    voz_voice_id?: unknown;
    aviso_de_handoff?: unknown;
    aviso_de_passagem?: unknown;
    handoff_notice?: unknown;
  };
  const ragTopK =
    typeof cfg.rag_top_k === 'number' &&
    Number.isInteger(cfg.rag_top_k) &&
    cfg.rag_top_k >= 1 &&
    cfg.rag_top_k <= 20
      ? cfg.rag_top_k
      : 5;
  const ragSimilarityThreshold =
    typeof cfg.rag_similarity_threshold === 'number' &&
    cfg.rag_similarity_threshold >= 0 &&
    cfg.rag_similarity_threshold <= 1
      ? cfg.rag_similarity_threshold
      : // 0.40 e nao 0.72: o valor foi CALIBRADO com medicao na migration 0097 (pergunta literal 0.849, parafrase 0.49-0.65, irrelevante 0.27).
        // Com 0.72 toda parafrase — que e como o cliente escreve — era descartada, e o RAG parecia quebrado funcionando.
        // O banco moveu o default; estes tres sitios de codigo ficaram para tras e venciam o banco, porque quem corta pelo limiar e o TypeScript.
        0.4;

  return {
    operationMode: r.operation_mode,
    pausedAt: r.paused_at,
    operationRevision: r.operation_revision,
    agentId: r.agent_id,
    versionId: r.version_id,
    agentName: r.agent_name,
    systemPrompt: r.system_prompt,
    provider: r.provider,
    model: r.model,
    credentialId: r.credential_id,
    // Nulos por padrão no banco: sem reserva configurada não há degrau nenhum.
    reserveProvider: r.reserve_provider ?? null,
    reserveModel: r.reserve_model ?? null,
    maxSteps: r.max_steps,
    costBudgetCents: r.cost_budget_cents,
    historyMessageWindow: r.history_message_window,
    historyTokenWindow: r.history_token_window,
    handoffKeywords: palavrasDePassagem(r.handoff_keywords),
    handoffToolEnabled: r.handoff_tool_enabled,
    handoffLegalEnabled: r.handoff_legal_enabled,
    proposalAiDraftEnabled: r.proposal_ai_draft_enabled,
    splitMessages: r.split_messages,
    splitMaxChars: r.split_max_chars,
    inboundDebounceMs: r.inbound_debounce_ms ?? null,
    replyMinIntervalMs: r.reply_min_interval_ms ?? null,
    multimodalInput: r.multimodal_input,
    // `?? true`: só tipagem — a coluna é NOT NULL default true, e quem a garante
    // num clone é a ORDEM do `update.sh` (baseline antes da imagem nova), como
    // para `skill_names`.
    imageVisionEnabled: r.image_vision_enabled ?? true,
    casesEnabled: r.cases_enabled,
    followup: r.followup,
    toolIds: r.tool_ids ?? [],
    // `?? []` cobre o clone sem a 0181: sem a coluna, o agente cai no ponteiro
    // legado abaixo em vez de ficar sem material nenhum.
    knowledgeSourceIds: r.knowledge_source_ids ?? [],
    // `?? 'busca'` (dentro de `lerModoDeConhecimento`): o modo novo (#4133) não
    // se liga por acidente — config ausente/torta mantém o caminho de sempre.
    knowledgeMode: lerModoDeConhecimento(r.config),
    // #4358: o turno lê `consultar_base_sempre` daqui. Copiar o jsonb cru
    // (nunca a referência da linha) mantém a leitura no mesmo lugar das outras
    // guardas e deixa a decisão em `consulta-obrigatoria.ts`.
    config: r.config ? { ...r.config } : null,
    skillNames: r.skill_names ?? null,
    activeKbVersionId: r.active_kb_version_id,
    ragTopK,
    ragSimilarityThreshold,
    // `?? false` cobre o clone que ainda não aplicou a 0111: coluna ausente vem
    // como null/undefined, e a direção segura é o papel DESLIGADO — nunca gastar
    // modelo por causa de um schema desatualizado.
    operatorEnabled: r.operator_enabled ?? false,
    operatorModel: r.operator_model,
    // `?? []` cobre o clone sem a 0112: sem coluna, o papel roda sem mão em vez
    // de herdar a lista do Conversador — a direção segura é agir de menos.
    operatorToolIds: r.operator_tool_ids ?? [],
    // `?? []` = NENHUM funil. O clone que ainda não aplicou a 0125 nasce
    // fechado — a direção segura é agir de menos (mesma decisão da linha acima).
    pipelineIds: r.pipeline_ids ?? [],
    // Leitura DEFENSIVA e que falha ABERTA: jsonb livre com shape estranho vira
    // `null` (sem janela ⇒ atende sempre), nunca uma mordaça acidental.
    janelaDeAtendimento: lerJanelaDeAtendimento(r.trigger_config),
    avisoForaDoHorario: lerTextoDoAvisoForaDoHorario(r.trigger_config),
    // #3725: `null` = sem frase própria, sai o padrão do produto. A leitura
    // valida tamanho e conteúdo (ver `frase-do-aviso-configurada.ts`).
    fraseDoAviso: lerFraseDoAvisoConfigurada(r.config),
    avisoDeFeriadoForaDoHorario: lerTextoDoAvisoDeFeriadoForaDoHorario(r.trigger_config),
    // `=== true` lá dentro: ausente/outro tipo é DESLIGADA (feriado = dia comum).
    naoAtenderEmFeriadoNacional: lerFechadoEmFeriadoNacional(r.trigger_config),
    // `=== true`: jsonb ausente ou com outro tipo é DESLIGADO, o lado seguro.
    mcpExternoNoAtendimento: cfg.mcp_externo_no_atendimento === true,
    // Mesma leitura defensiva da linha acima: regex torta/valor vazio ⇒ `null`
    // (sem filtro ⇒ entra em tudo), nunca uma mordaça acidental (#2679).
    filtroDePalavraChave: lerFiltroDePalavraChave(r.trigger_config),
    versionCreatedBy: r.version_created_by,
    agentCreatedBy: r.agent_created_by,
    // `?? false`: mesma direção segura de `operatorEnabled` — gasto novo nasce
    // desligado, nunca ligado por acidente.
    vozEnabled: r.voz_enabled ?? false,
    // `?? 'espelhar'` é o default do BANCO, repetido aqui só por simetria com
    // o resto do mapeamento — nunca deveria faltar (coluna NOT NULL), e um
    // valor fora do vocabulário (CHECK do banco impede, mas TS não confia
    // cegamente num texto livre) cai no mesmo default seguro. `quando_pede`
    // (#4345) e `agente_decide` (#4228) entram na lista: sem eles aqui, a
    // versão que pede a leitura do turno voltaria a espelhar só o canal, e a
    // que escolhe por envio voltaria a falar sem pedir — em silêncio.
    vozQuando:
      r.voz_quando === 'nunca' ||
      r.voz_quando === 'sempre' ||
      r.voz_quando === 'quando_pede' ||
      r.voz_quando === 'agente_decide'
        ? r.voz_quando
        : 'espelhar',
    // Mesma leitura defensiva de `janelaDeAtendimento`: lista torta ⇒ `null`
    // (atende todo mundo), nunca uma mordaça acidental.
    publico: lerPublicoDoGatilho(r.trigger_config),
    pausarEmAudio: (r.trigger_config as { pausar_em_audio?: unknown } | null)?.pausar_em_audio === true,
    reacaoAbreTurno: lerReacaoAbreTurno(r.trigger_config),
    // Leitura defensiva: jsonb livre. Texto vazio/espaço, número ou objeto ⇒
    // `null` (herda a voz da organização), nunca um id torto indo à ElevenLabs.
    vozVoiceId: lerVozDoAgente(cfg.voz_voice_id),
    vozMaxPorConversa: r.voz_max_por_conversa ?? null,
  };
}

/** Por que a seleção devolveu este agente (ou nenhum). Vai para o log do turno. */
export type MotivoDaEscolha =
  /** Nenhum agente publicado neste número. */
  | 'sem_agente'
  /** Nenhum candidato declarou público: o primeiro da ordem de sempre atende. */
  | 'primeiro_da_fila'
  /** Havia público e este foi o primeiro candidato que o contato cumpre. */
  | 'publico_liberou'
  /** Havia público e NENHUM candidato aceitou este contato. */
  | 'publico_barrou'
  /** Havia público e o chamador não trouxe o contato — a régua não foi aplicada. */
  | 'sem_contato';

export interface EscolhaDoNumero {
  config: PublishedAgentConfig | null;
  motivo: MotivoDaEscolha;
  /**
   * QUEM foi considerado e a decisão de cada um (#3722). Só existe quando
   * algum candidato declarou público — quem não usa o recurso não ganha rastro
   * (e não paga uma linha de log por turno).
   */
  rastro?: RastroDoPublico;
}

/** Um candidato no rastro: quem entrou na fila e o que a régua disse dele. */
export interface CandidatoNoRastroDoPublico {
  agentId: string;
  agentName: string;
  /** Posição na ordem de precedência (0 = o primeiro da fila de sempre). */
  posicao: number;
  /** `true` = pausado, que vem por último na ordem. */
  pausado: boolean;
  /**
   * `true` = este agente NÃO declarou público: atende qualquer contato e a
   * régua não o avalia. Distinto de "barrado" — é o agente genérico que a
   * issue não quer que assuma quando outro barrou.
   */
  semPublico: boolean;
  /**
   * A decisão da régua. `null` em dois casos, ambos com `semPublico`
   * desambiguando: sem público declarado, ou candidato que veio DEPOIS de quem
   * ganhou e por isso não chegou a ser avaliado (a seleção para no primeiro
   * elegível — o rastro não inventa decisão para quem não foi julgado).
   */
  decisao: DecisaoDoPublico | null;
}

/**
 * O rastro da decisão do público em UM turno.
 *
 * Existe porque o motivo agregado (`publico_barrou`) responde "ninguém atendeu"
 * e nada mais: não diz QUAL candidato barrou o contato nem QUAL item do
 * público o barrou. Sem isso, a pergunta "por que o agente de vendas não
 * respondeu este cliente?" só tinha como resposta abrir o banco.
 */
export interface RastroDoPublico {
  /** `false` = o chamador não trouxe contato: a régua NÃO foi aplicada. */
  contatoAvaliado: boolean;
  /** A fila inteira, na ordem de precedência, com a decisão de cada um. */
  candidatos: CandidatoNoRastroDoPublico[];
  /** Quem ganhou. `null` = o público barrou todo mundo (silêncio). */
  escolhidoAgentId: string | null;
  /**
   * De ONDE veio a fila (#3722, fatia 2). Ausente/`'numero'` = a seleção do
   * agente do número (fatia 1), comportamento e formato de antes. `'roteador'`
   * = a régua passou sobre os MEMBROS do roteador antes da pergunta do
   * classificador; aí `escolhidoAgentId` é o agente que o turno de fato
   * escolheu (ou `null` no silêncio).
   */
  origem?: 'numero' | 'roteador';
  /** Quantos candidatos (membros e, quando avaliado, o fallback) o público barrou. */
  barrados?: number;
  /** Por que o turno ficou sem agente, quando foi o público. */
  motivo?: 'publico_barrou';
}

/**
 * QUAL agente do número atende este contato — o ponto único da escolha (#3722).
 *
 * Até esta entrega a resposta era uma linha de SQL (`limit 1`): o agente de
 * maior prioridade do número atendia todo mundo, e o segundo publicado no mesmo
 * número NUNCA era escolhido. Agora a mesma consulta traz TODOS os candidatos,
 * na MESMA ordem de sempre (`pausado por último, priority desc, created_at
 * asc`), e a escolha passa a ser o primeiro cujo PÚBLICO o contato cumpre.
 *
 * ## Precedência — quem ganha quando dois públicos se sobrepõem
 *
 * **O primeiro elegível na ordem de sempre.** Não existe pontuação de
 * especificidade: um agente com `include_tags: [cliente]` e outro sem público
 * nenhum, ambos no número, são resolvidos pela ordem (não-pausado, prioridade
 * maior, mais antigo). Quem quiser que o agente de cliente vença põe
 * prioridade maior nele — a tela já mostra esse campo. É a régua que o
 * operador já conhece para desempatar dois agentes no mesmo número, estendida
 * ao público; inventar uma segunda (especificidade, quantidade de critérios)
 * seria uma regra que ninguém vê na tela.
 *
 * O pausado continua vindo por último, como antes: um pausado de prioridade
 * maior não cala o número inteiro (`agente-pausado-nao-sequestra-o-numero`).
 * E se o primeiro elegível for justamente um pausado, o turno para no
 * `pausedAt` dele — o comportamento de antes, preservado de propósito: pausar
 * significa "este agente não responde agora", não "passe para o próximo".
 *
 * ## Nenhum elegível = silêncio (e o genérico NÃO assume)
 *
 * `motivo: 'publico_barrou'` com `config: null`. Quem chama trata como
 * silêncio — o turno termina sem modelo, sem caso e sem aviso, com o motivo no
 * log, e a mensagem continua na caixa de entrada (mesma defesa do filtro de
 * palavra-chave). O agente genérico não assume porque ele não tem público
 * nenhum: assumir seria justamente o defeito da issue, agora com outro nome.
 *
 * ## Custo
 *
 * Os dados do contato só são lidos se ALGUM candidato declarou público. Quem
 * não usa o recurso não paga consulta extra por turno.
 */
export async function escolherAgenteDoNumero(
  db: pg.Pool,
  organizationId: string,
  channelSessionId: string,
  contactId?: string | null,
): Promise<EscolhaDoNumero> {
  const { rows } = await db.query<Row>(
    `select ${SELECT_AGENT_CONFIG_COLUMNS}
     from ai_agents a
     join ai_agent_versions v on v.id = a.published_version_id
     where a.organization_id = $1
       and a.archived_at is null
       -- is_active é semântica do rag_bot legado; para mcp_agent "ativo" =
       -- published_version_id preenchido + não arquivado. Pausar NÃO despublica
       -- (grava só paused_at): o pausado vem aqui, e o turno sai no pausedAt.
       and v.status = 'published'
       -- O número PRINCIPAL da versão, mais os que ela declarou em
       -- ai_agent_version_channels (0665). O vínculo adicional nasce da
       -- herança da conexão nova (#4013): a versão publicada que atende o
       -- telefone passa a atender também a conexão por onde ele voltou, sem
       -- tirar nada da conexão antiga.
       and (
         v.channel_session_id = $2
         or exists (
           select 1
             from ai_agent_version_channels vc
            where vc.organization_id = a.organization_id
              and vc.agent_version_id = v.id
              and vc.channel_session_id = $2
         )
       )
     -- Quem está NO AR vem antes de qualquer pausado: sem isto um pausado de
     -- prioridade maior calava o número inteiro, com outro agente publicado nele
     -- (produção, 2026-10-05). O pausado segue vindo quando é o único: null
     -- aqui vira o agente genérico, e pausar faria o número voltar a responder.
     order by (a.paused_at is not null) asc, a.priority desc, a.created_at asc`,
    [organizationId, channelSessionId],
  );
  // O público (#3722) é lido da linha crua, ao lado da config: quem o consome é
  // só esta seleção, então ele não entra em `PublishedAgentConfig` (o turno não
  // tem o que fazer com ele). Lista torta ⇒ `null` ⇒ atende todo mundo.
  const candidatos = rows.map((r, posicao) => ({
    config: mapAgentConfigRow(r),
    publico: lerPublicoDoGatilho(r.trigger_config),
    posicao,
    // `!= null` cobre o fixture sem a coluna e o NULL do banco: pausado é
    // "tem data", não "a chave existe".
    pausado: r.paused_at != null,
  }));
  const primeiro = candidatos[0];
  if (primeiro === undefined) return { config: null, motivo: 'sem_agente' };

  // Ninguém declarou público: comportamento de antes, sem tocar em `contacts`.
  // Sem público não há decisão a rastrear — e não inventar rastro aqui é o que
  // mantém o log do turno silencioso para quem não usa o recurso.
  if (!candidatos.some((c) => c.publico !== null)) {
    return { config: primeiro.config, motivo: 'primeiro_da_fila' };
  }

  // A decisão de cada candidato, preenchida conforme a régua julga. Quem vem
  // depois do escolhido fica `null` — a seleção para no primeiro elegível e o
  // rastro não inventa decisão para quem não foi avaliado.
  const decisoes: Array<DecisaoDoPublico | null> = candidatos.map(() => null);
  const rastro = (escolhidoAgentId: string | null, contatoAvaliado: boolean): RastroDoPublico => ({
    contatoAvaliado,
    escolhidoAgentId,
    candidatos: candidatos.map((c, i) => ({
      agentId: c.config.agentId,
      agentName: c.config.agentName,
      posicao: c.posicao,
      pausado: c.pausado,
      semPublico: c.publico === null,
      decisao: decisoes[i] ?? null,
    })),
  });

  // Público configurado mas sem contato no chamador: a régua não pode ser
  // aplicada, e chutar "barrou" calaria o número por um erro de fiação. Cai no
  // primeiro da fila e o motivo + o rastro dizem que NADA foi avaliado.
  if (contactId == null) {
    return { config: primeiro.config, motivo: 'sem_contato', rastro: rastro(null, false) };
  }

  // Erro de leitura sobe de propósito: a fila re-tenta o job.
  const fatos = await carregarFatosDoContato(db, organizationId, contactId);
  for (const [i, candidato] of candidatos.entries()) {
    if (candidato.publico !== null) {
      const decisao = avaliarPublico(candidato.publico, fatos);
      decisoes[i] = decisao;
      if (!decisao.passa) continue;
    }
    return {
      config: candidato.config,
      motivo: 'publico_liberou',
      rastro: rastro(candidato.config.agentId, true),
    };
  }
  return { config: null, motivo: 'publico_barrou', rastro: rastro(null, true) };
}

/**
 * Agente publicado do número, ou `null`.
 *
 * Delega para `escolherAgenteDoNumero` — a régua do público é UMA, no mesmo
 * ponto da escolha. `contactId` é opcional porque há chamadores que não falam
 * de um contato (checagem de vínculo da campanha, leitura de configuração);
 * sem ele, o público não é aplicado e o motivo `sem_contato` fica no caminho
 * com resultado.
 */
export async function loadPublishedAgentConfig(
  db: pg.Pool,
  organizationId: string,
  channelSessionId: string,
  contactId?: string | null,
): Promise<PublishedAgentConfig | null> {
  return (await escolherAgenteDoNumero(db, organizationId, channelSessionId, contactId)).config;
}

/**
 * Variante por agent_id — usada pelo Intent Router (Fase 3): membros de
 * router (`ai_router_members.agent_id`) apontam pro agente diretamente, sem
 * vínculo com a channel_session do turno (quem tem o vínculo é o ROUTER, não
 * o agente-membro). `id` é único, então sem order/limit.
 */
export async function loadPublishedAgentConfigById(
  db: pg.Pool,
  organizationId: string,
  agentId: string,
): Promise<PublishedAgentConfig | null> {
  const { rows } = await db.query<Row>(
    `select ${SELECT_AGENT_CONFIG_COLUMNS}
     from ai_agents a
     join ai_agent_versions v on v.id = a.published_version_id
     where a.organization_id = $1
       and a.archived_at is null
       and v.status = 'published'
       and a.id = $2`,
    [organizationId, agentId],
  );
  const r = rows[0];
  if (r === undefined) return null;
  return mapAgentConfigRow(r);
}

/**
 * O override que o turno passa ao seam, montado num lugar só (#4600): provedor,
 * credencial e — quando CONFIGURADA — a reserva de modelo da versão publicada.
 *
 * A reserva só entra no objeto quando os dois campos existem: um provedor sem
 * modelo (ou o contrário) é configuração pela metade, e meia reserva não é
 * reserva — o seam recebe o campo ausente e segue com o comportamento de hoje.
 */
export function overrideLlmDoAgente(
  config: PublishedAgentConfig,
  reservaDeModelo?: { provider: string; model: string },
): {
  provider: string;
  credentialId: string | null;
  reservaDeModelo?: { provider: string; model: string };
} {
  return {
    provider: config.provider,
    credentialId: config.credentialId,
    ...(reservaDeModelo ? { reservaDeModelo } : {}),
  };
}

/**
 * `ai_agent_versions.handoff_keywords` como `matchesHandoffKeyword` as espera:
 * minúsculas, sem espaço de borda, sem vazias. Exportada para quem lê a versão
 * por outro caminho (o worker de clima, pelo cliente admin) casar igual ao turno.
 */
export function palavrasDePassagem(brutas: readonly string[] | null | undefined): string[] {
  return (brutas ?? []).map((k) => k.toLowerCase().trim()).filter((k) => k !== '');
}

/**
 * Detecção de handoff por keywords CONFIGURADAS na tela (soma-se à detecção
 * determinística regex do engine — nunca a substitui). Case-insensitive,
 * substring simples: a semântica do EPIC-13 (sentinel de handoff_keywords).
 */
export function matchesHandoffKeyword(signal: string, keywords: readonly string[]): boolean {
  if (keywords.length === 0) return false;
  const lower = signal.toLowerCase();
  return keywords.some((k) => lower.includes(k));
}

/** Exact authenticated version, including a draft: uses the production projection. */
export async function loadAgentVersionConfig(
  db: pg.Pool,
  organizationId: string,
  agentId: string,
  versionId: string,
): Promise<PublishedAgentConfig | null> {
  const { rows } = await db.query<Row>(
    `select ${SELECT_AGENT_CONFIG_COLUMNS} from ai_agents a
 join ai_agent_versions v on v.organization_id=a.organization_id and v.agent_id=a.id
 where a.organization_id=$1 and a.id=$2 and v.id=$3 and a.archived_at is null`,
    [organizationId, agentId, versionId],
  );
  return rows[0] ? mapAgentConfigRow(rows[0]) : null;
}

/** Read-only selection for assistance: honor an existing conversation owner. */
export async function loadConversationAgentConfig(
  pool: pg.Pool,
  organizationId: string,
  conversationId: string,
  channelId: string,
) {
  const { rows } = await pool.query<{ active_ai_agent_id: string | null; contact_id: string | null }>(
    'select active_ai_agent_id,contact_id from conversations where organization_id=$1 and id=$2 and channel_session_id=$3',
    [organizationId, conversationId, channelId],
  );
  return rows[0]?.active_ai_agent_id
    ? loadPublishedAgentConfigById(pool, organizationId, rows[0].active_ai_agent_id)
    : // #3722: o público do agente do número é do CONTATO desta conversa.
      loadPublishedAgentConfig(pool, organizationId, channelId, rows[0]?.contact_id ?? null);
}
