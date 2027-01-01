import { textoEstavel } from "@/lib/ai/agents/mesmo-rascunho";
import { versionCreateSchema } from "@/lib/ai/agents/validation";
import { RISK_COLD_HOURS } from "@/lib/leads/risk-radar";
import type { CampoDeProposta, ItemDaProposta } from "@/lib/trabalhadores/respostas";

/**
 * O que acontece de verdade quando o campo vem vazio, conforme o código que o usa. Quando a lista
 * vazia faz outra coisa que o campo sem valor, as duas frases estão aqui. Vazio que é nada mesmo
 * fica em `NADA_MESMO`.
 */
export const VAZIO: Record<string, string | { nulo: string; lista: string }> = {
  // Agente
  skill_names: { nulo: "Todas", lista: "Nenhuma" },
  capacidades: { nulo: "O conjunto de todo agente novo", lista: "Nenhuma capacidade" },
  tool_ids: "Nenhuma capacidade",
  operator_tool_ids: "Nenhuma capacidade",
  operator_model: "O mesmo do agente",
  credential_id: "Nenhuma escolhida: usa a chave da empresa para este fornecedor ou, se não houver, a da instalação",
  modelo: "Nenhum: falta uma chave de IA",
  reserve_provider: "Nenhum: se o principal falhar, não há outro no lugar",
  reserve_model: "Nenhum: se o principal falhar, não há outro no lugar",
  channel_session_id: "Nenhum: só responde o que o roteador de agentes mandar",
  pipeline_ids: "Nenhum: não mexe em funil",
  knowledge_source_ids: "Nenhuma: não consulta material. Para consultar, peça um ajuste ou marque o material na tela do agente",
  handoff_keywords: "Nenhuma a mais: o sistema ainda reconhece quem pede uma pessoa",
  inbound_debounce_ms: "O tempo padrão da instalação",
  reply_min_interval_ms: "Sem intervalo",
  voz_max_por_conversa: "Sem limite",
  trigger_config: "Responde a todos, a qualquer hora",
  filters: "Todos, a qualquer hora",
  // Nenhum código lê a lista: o agente responde do mesmo jeito.
  events: "Mensagem do cliente",
  keyword_regex: "Qualquer assunto",
  business_hours: "A qualquer hora",
  horario_por_dia: "O mesmo horário em todos os dias marcados",
  weekdays: "Nenhum: sem dia marcado, o agente responde a qualquer hora",
  notice: "Não avisa",
  notice_feriado: "A mesma de fora do horário, se houver",
  include_tags: "Sem restrição",
  include_pipeline_ids: "Sem restrição",
  include_sources: "Sem restrição",
  exclude_tags: "Ninguém fica de fora",
  exclude_pipeline_ids: "Ninguém fica de fora",
  exclude_sources: "Ninguém fica de fora",
  flow_pointer_ids: "Nenhum",
  send_window: "Sem horário próprio",
  // Funil
  descricao: "Sem descrição",
  description: "Sem descrição",
  // Em etapa que já existe, a tela não sabe se é de ganho ou perda, e o efeito depende disso.
  win_probability: "Não definida",
  expected_duration_hours: "Não definido",
  agent_id: "Nenhum: a etapa não escolhe quem atende",
  depois_de: "Nenhuma: entra no começo do funil",
  // Agenda
  slot_interval_minutes: "O mesmo da duração",
  location_details: "Sem endereço ou link",
  default_owner_user_id: "Ninguém: só há horário quando alguém escolhe o responsável",
  default_price_cents: "Sem preço padrão: digitado na hora",
  reminder_channel_session_id: "Automático: o número por onde o cliente conversa",
  reminder_meta_template_id: "Nenhum: se o número só aceitar modelo, o lembrete não sai e a equipe é avisada",
  reminder_extra_offsets_minutes: "Nenhum",
  jornada: { nulo: "Nunca teve disponibilidade cadastrada", lista: "Sem horário cadastrado" },
  windows: "Nenhum: a pessoa recebe conversas a qualquer hora, e a agenda não oferece horário",
  // Negócios e memória
  responsavel_id: "Ninguém",
  vence_em: "Sem prazo",
  respondeu_em: "Ainda não respondeu",
  contato_id: "Sem contato",
  agente: "Nenhum",
  canal_id: "Nenhum",
  numero_telefone: "Não informado",
  motivo_da_perda: "Nenhum",
  motivo_do_ganho: "Nenhum",
  nota: "Nenhuma",
  cobranca_mensal: "Nenhuma cobrança mensal",
  ate: "Sem data para acabar",
  valida_ate: "Sem prazo: vale até alguém arquivar",
  // Retorno
  versao_ativa: "Nenhuma: ainda não está no ar",
  grafo: "Os passos não puderam ser mostrados. Peça um ajuste antes de aprovar.",
  gatilho: "Só quando alguém coloca o cliente",
  event_type_ids: "Qualquer tipo",
  pipeline_id: "Qualquer funil",
  tag: "Com qualquer etiqueta ou sem nenhuma",
  segments: "Sem restrição",
  max_silence_minutes: "Sem limite: pega também quem parou de responder há dias",
  max_enrollments_por_contato: "Sem limite",
  move_to_stage_on_reply: "Não muda de etapa",
  gatilhos: "Nenhuma",
  etapas_do_funil: "Nenhuma",
  ate_o_horario: "A qualquer hora",
  key: "Nenhum: falta escolher o campo",
  offset_dias: "No próprio dia",
  guidance: "Nenhuma",
  hint: "Nenhuma",
  prompt: "Nenhuma",
  save_to: "Não guarda",
  variacoes: "Nenhuma: manda sempre o mesmo texto",
  enviar_como: "Como arquivo comum",
  fallback_template_id: "Nenhum: se o número só aceitar modelo, a mensagem não sai",
  template_values: "Nada: modelo com espaço para preencher não sai",
  lost_reason: "Nenhum",
  tags: "Nenhuma",
  question: "O agente pergunta pelo nome do campo",
};

/** Sem isto, nada acontece e nada muda: não há o que dizer a quem aprova. Sem `branches`, valem as `classes`, que já aparecem. */
export const NADA_MESMO = ["branches", "media_url", "media_storage_path", "media_name", "note", "label", "options"];

type Objeto = Record<string, CampoDeProposta>;

const PARAMS: Record<string, Objeto> = {
  appointment_no_show: { event_type_ids: null },
  lead_created: { pipeline_id: null, tag: null },
  inbound_after_silence: { segments: null },
  silence: {
    segments: null,
    max_silence_minutes: null,
    reentry_pause_minutes: 0,
    exige_resposta_da_equipe: false,
    max_enrollments_por_contato: null,
  },
};

/** Etapa nova que não é de ganho nem de perda: sem prazo próprio, vale o do radar de risco. */
const etapaNova = (e: Objeto): Objeto => ({
  description: null,
  win_probability: null,
  ...e,
  expected_duration_hours: e.expected_duration_hours ?? RISK_COLD_HOURS,
});

/** O que vale quando o campo não vem. `null` leva à frase de `VAZIO`. */
const QUANDO_FALTA: Record<string, Objeto> = {
  trigger_config: { events: ["message"], filters: {}, concurrency: "one_per_conversation", resume_on_handback: false, pausar_em_audio: false, reacao_abre_turno: false },
  filters: {
    ignore_groups: true,
    ignore_self: true,
    keyword_regex: null,
    business_hours: null,
    include_tags: null,
    exclude_tags: null,
    include_pipeline_ids: null,
    exclude_pipeline_ids: null,
    include_sources: null,
    exclude_sources: null,
  },
  business_hours: { horario_por_dia: null, notice: null, notice_feriado: null, fechado_em_feriado_nacional: false },
  followup: { enabled: false, flow_pointer_ids: null, send_window: null, callback_enabled: true, quando_ha_compromisso: "adiar" },
  // Os outros ajustes só valem em roteiro de atendimento, que não chega a esta tela.
  settings: { somente_interno: false },
  "wait fixed": { immune_to_reply: false, ate_o_horario: null },
  "wait until_lead_date": { key: null, offset_dias: null, immune_to_reply: false, ate_o_horario: null },
  "wait smart": { guidance: null },
  ai_classify: { hint: null },
  match_reply: { save_to: null },
  condition: { branching: "combined" },
  "action text": { variacoes: null },
  "action ai_message": { fallback_template_id: null },
  "action template": { template_values: null },
  move_lead: { lost_reason: null },
  collect: { question: null, destino: "contato" },
  end: { ao_finalizar: { tipo: "nada" } },
};

/** O objeto com o que vale no lugar de cada campo que não veio. */
export function completar(campo: string, v: Objeto): Objeto {
  if (campo === "gatilho" && typeof v.kind === "string") {
    const params: Objeto = { ...PARAMS[v.kind], ...(v.params as Objeto | undefined) };
    // Sem pausa, não há de onde contar.
    if (params.reentry_pause_minutes && !params.reentry_pause_basis) params.reentry_pause_basis = "ultima_mensagem";
    return {
      kind: v.kind,
      ...(Object.keys(params).length > 0 ? { params } : {}),
      // A falta ao horário é o único em que a resposta encerra sem ninguém pedir.
      cancel_on_reply: v.cancel_on_reply ?? v.kind === "appointment_no_show",
      ...(v.kind === "stage_change" ? { move_to_stage_on_reply: v.move_to_stage_on_reply ?? null } : {}),
    };
  }
  if (campo === "etapas") {
    // O endereço e a identificação só ligam uma parte da proposta à outra.
    const { slug: _slug, chave: _chave, ...etapa } = v;
    // Na previsão, ganho já conta 100% e perda 0%. Nas duas o negócio está encerrado e não esfria.
    if (etapa.is_won === true || etapa.is_lost === true) {
      const { expected_duration_hours: horas, ...fim } = etapa;
      const chance = etapa.is_won === true ? 100 : 0;
      return { ...fim, description: etapa.description ?? null, win_probability: chance, ...(horas ? { expected_duration_hours: horas } : {}) };
    }
    return etapaNova(etapa);
  }
  if (campo === "ao_finalizar") return v.tipo === "ia" ? { ...v, prompt: v.prompt ?? null } : v;
  return { ...QUANDO_FALTA[campo], ...v };
}

/** O mesmo, para a configuração de um passo do retorno. */
export function completarPasso(tipo: string, config: Objeto): Objeto {
  // Com um caminho por condição, cada uma decide o seu: juntar todas não se aplica.
  const { combinator, ...resto } = config;
  return {
    ...QUANDO_FALTA[typeof config.mode === "string" ? `${tipo} ${config.mode}` : tipo],
    ...(config.save_to ? { if_exists: "overwrite" } : {}),
    ...(config.media_url || config.media_storage_path ? { enviar_como: null } : {}),
    ...(combinator !== undefined && config.branching !== "per_check" ? { combinator } : {}),
    ...resto,
  };
}

const TIPO_NOVO: Objeto = {
  description: null,
  location_details: null,
  slot_interval_minutes: null,
  default_owner_user_id: null,
  default_price_cents: null,
  // Os padrões das colunas de `calendar_event_types`; o teste os confere no baseline.
  requires_confirmation: false,
  buffer_before_minutes: 0,
  buffer_after_minutes: 0,
  minimum_notice_minutes: 120,
  booking_window_days: 60,
  reminder_enabled: false,
  levar_dados_do_negocio: false,
};
/** Só dizem algo quando há lembrete. */
const LEMBRETE_NOVO: Objeto = {
  reminder_email_enabled: false,
  reminder_minutes_before: 1440,
  reminder_extra_offsets_minutes: [],
  reminder_channel_session_id: null,
  reminder_meta_template_id: null,
};

/** O agente novo sem configuração: o mesmo esquema com que o servidor completa a versão, mais o que o banco preenche. */
const {
  system_prompt: _texto, provider: _fornecedor, model: _modelo, credential_id: _chaveDeIa, channel_session_id: _numero, tool_ids: _capacidades,
  // Em que funis ele mexe e o que ele consulta é aviso, não detalhe.
  pipeline_ids: _funis, knowledge_source_ids: _materiais,
  ...VERSAO_NOVA
} = versionCreateSchema.parse({ system_prompt: "x".repeat(10), provider: "anthropic", model: "x", credential_id: null, channel_session_id: null, trigger_config: {} });

const ETAPA_NOVA: Objeto = { description: null, win_probability: null, expected_duration_hours: null, avisar_na_central: false, agent_id: null };
const { default_owner_user_id: _responsavel, ...TIPO_SEM_AVISO } = TIPO_NOVO;

/**
 * O que o servidor escreve quando ninguém pede outra coisa, por tipo de item e ação. Campo com outro
 * valor foi pedido. Fica de fora daqui, e por isso sempre à vista, o que avisa: se nasce ligado, de
 * plantão ou pausado, quem entra no retorno, em que ritmo sai, e o que ainda falta alguém escolher.
 */
const PADRAO: Record<string, Objeto> = {
  "funil criar": {
    descricao: null,
    is_default: false,
    vocabulary: ["Contato", "Contatos", "Negócio", "Negócios", "Etapa", "Etapas", "Ganho", "Perdido"],
  },
  "etapa criar": ETAPA_NOVA,
  "tipo_de_agendamento criar": { ...TIPO_SEM_AVISO, ...LEMBRETE_NOVO },
  "jornada alterar": { capacity: 5 },
  "fluxo_de_retorno criar": { ao_assumir: "pause", send_when_assigned: false },
  "agente criar": {
    ...(VERSAO_NOVA as unknown as Objeto),
    descricao: null,
    inbound_debounce_ms: null,
    reply_min_interval_ms: null,
    multimodal_input: true,
    video_frames_enabled: false,
  },
  "negocio mover": { motivo_da_perda: null, motivo_do_ganho: null, nota: null },
  "negocio criar_tarefa": { descricao: null, vence_em: null, prioridade: "medium" },
};

/** Campo que não veio também é padrão: ninguém o pediu. */
const iguaisAoPadrao = (padrao: Objeto, v: Objeto) =>
  Object.keys(padrao).filter((c) => v[c] === undefined || textoEstavel(v[c]) === textoEstavel(padrao[c]));

/** Os campos padrão de uma etapa dentro do funil novo, lidos antes de `completar`. O que foi pedido fica à vista. */
export const padraoDaEtapa = (e: Objeto, pedidos: readonly string[] = []): string[] =>
  iguaisAoPadrao({ ...ETAPA_NOVA, is_won: false, is_lost: false }, e).filter((c) => !pedidos.includes(c));

/** De `etapas.0.name`, visto de `etapas`, sobra `0.name`. */
export const pedidosDentro = (pedidos: readonly string[] | undefined, lugar: string | number): string[] =>
  (pedidos ?? []).flatMap((p) => (p.startsWith(`${lugar}.`) ? [p.slice(`${lugar}.`.length)] : []));

export type ItemNaTela = ItemDaProposta & {
  /** Campos do depois que ninguém pediu: vão no bloco recolhido. */
  padrao?: string[];
};

/** O item que cria algo novo diz também o que vale nos campos que ninguém escreveu. Em mudança, campo que falta não muda. */
export function completarItem<I extends Pick<ItemDaProposta, "alvo_tipo" | "acao" | "depois"> & Partial<Pick<ItemDaProposta, "antes" | "pedidos">>>(
  i: I,
): I & { padrao: string[] } {
  const d = i.depois;
  const completo = d && i.acao === "criar" ? completarNovo(i.alvo_tipo, d) : d;
  const padrao = d ? iguaisAoPadrao(PADRAO[`${i.alvo_tipo} ${i.acao}`] ?? {}, d) : [];
  // Com o lembrete ligado, quando, por onde e com que texto ele sai é aviso.
  const aviso = (campo: string) => d?.reminder_enabled === true && campo.startsWith("reminder_");
  // Voltar ao padrão apaga o que havia: é mudança, e fica à vista.
  const apaga = (campo: string) => (i.antes?.[campo] ?? null) !== null && textoEstavel(i.antes?.[campo]) !== textoEstavel(d?.[campo]);
  const pedido = (campo: string) => i.pedidos?.includes(campo) === true;
  return { ...i, depois: completo, padrao: padrao.filter((c) => completo && Object.hasOwn(completo, c) && !aviso(c) && !apaga(c) && !pedido(c)) };
}

function completarNovo(tipo: string, d: Objeto): Objeto {
  if (tipo === "etapa") return etapaNova({ avisar_na_central: false, agent_id: null, ...d });
  if (tipo === "agente") return { descricao: null, capacidades: null, ...d };
  if (tipo !== "tipo_de_agendamento") return d;
  return { ...TIPO_NOVO, ...(d.reminder_enabled === true ? LEMBRETE_NOVO : {}), ...d };
}
