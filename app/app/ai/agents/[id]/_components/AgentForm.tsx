"use client";
/**
 * Form principal de configuração de um mcp_agent (Spec 12 §3 / S-13.11).
 *
 * Renderiza o agent + sua draft mais recente. Carregamento inicial vem do
 * Server Component pai (initial props). Mutations passam por:
 *   - `saveAgentDraftAction` (cria draft nova ou PATCH na existente)
 *   - `publishAgentAction` (versão draft → published; flip atômico via fn)
 *
 * Estados visíveis ao usuário:
 *   - "Publicado vN" (sem draft, valores espelham published)
 *   - "Rascunho vN+1" (sem published)
 *   - "Publicado vN + Rascunho vM" (formulário mostra a draft)
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { LinkPorPapel } from "@/components/auth/LinkPorPapel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TokenCounter } from "@/lib/ui/TokenCounter";
import { Info } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import Link from "next/link";

import { ehToolIdRemoto } from "@/lib/mcp/servidor-externo/ids";
import { TETO_TOOLS_POR_AGENTE } from "@/lib/mcp/tools/selecao-por-pacote";
import { PROVEDOR_POR_ASSINATURA, PROVEDORES } from "@/lib/ai/pontos/provedores";

import { ModelPicker, useModelMeta } from "./ModelPicker";
import {
  CHAVE_DA_INSTALACAO,
  CredentialPicker,
  STATUS_LABEL,
  findCredential,
} from "./CredentialPicker";
import { rotuloDoEstadoDoCanal } from "@/lib/channels/estado";
import { decidirAvisoDoModoDeTeste } from "@/lib/ai/elegibilidade/aviso-do-modo-de-teste";
import { AvisoDoModoDeTeste } from "./AvisoDoModoDeTeste";
import { AvisoSemOuvirAudio } from "./AvisoSemOuvirAudio";
import { bloqueioDePublicacao } from "@/lib/ai/agents/bloqueio-de-publicacao";
import { RASCUNHO_MUDOU, mesmoRascunho } from "@/lib/ai/agents/mesmo-rascunho";
import {
  CODIGO_NOME_DE_AGENTE_EM_USO,
  NOME_DE_AGENTE_EM_USO,
  RASCUNHO_SALVO_NOME_NAO_MUDOU,
} from "@/lib/ai/agents/nome-repetido";
import { ToolPicker, useCatalogoDeFerramentas } from "./ToolPicker";
import { RolagemDeChegada, type Chegada } from "@/lib/ui/rolagem-de-chegada";
import { TriggerEditor, type TriggerValue } from "./TriggerEditor";
import { HandoffKeywordsInput } from "./HandoffKeywordsInput";
import { LimiarDeSentimento } from "./LimiarDeSentimento";
import { VozDoAgente } from "./VozDoAgente";
import { FollowupFlowPicker } from "./FollowupFlowPicker";
import { FollowupWindowEditor, type FollowupWindowValue } from "./FollowupWindowEditor";
import { PainelDoOperador } from "./PainelDoOperador";
import { PainelDeSeguranca } from "./PainelDeSeguranca";
import { BasesDoAgente, type MaterialDoAcervo } from "./BasesDoAgente";
import { SkillsDoAgente } from "./SkillsDoAgente";
import type { SkillDisponivel } from "@/lib/ai/skills/skills-do-agente";
import { FunisDoAgente, type CoberturaPorFunil, type NumeroDoAgente } from "./FunisDoAgente";
import { nomesParaACaixaDePublicar, PublishConfirmDialog } from "./PublishConfirmDialog";
import { ComandosDoCelular } from "./ComandosDoCelular";
import { FraseDoAviso } from "./FraseDoAviso";
import { ServidorExternoNoAtendimento } from "./ServidorExternoNoAtendimento";
import { ServidoresMcpDoAgente } from "./ServidoresMcpDoAgente";
import { FRASE_DO_MODELO_FORA_DO_PLANO, MODELO_FORA_DO_PLANO } from "@/lib/ai/modelos-do-plano/vocabulario";
import { saveAgentDraftAction, publishAgentAction, createMcpAgentAction } from "../_actions";

import {
  versionCreateSchema,
  agentMcpCreateSchema,
  agentMcpPatchSchema,
} from "@/lib/ai/agents/validation";
import type { SelectableChannel as ChannelSessionLite } from "@/lib/channels/selectable";
import type { AgentRow } from "@/hooks/ai/useAgent";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";
import type { CredentialRow, Provider } from "@/hooks/ai/useCredentials";
import { credentialStatus } from "@/hooks/ai/useCredentials";
import type { FunilDaResposta } from "@/hooks/pipelines/usePipelines";
import { callbacksHabilitados } from "@/lib/followup/callback-policy";
import {
  EscolhaQuandoHaCompromisso,
  lerEscolhaNoEnvio,
} from "@/components/agenda/EscolhaQuandoHaCompromisso";
import type { EscolhaNoEnvio } from "@/lib/agenda/escolha-no-envio";

/**
 * O canal oferecido no seletor é exatamente o que `listSelectableChannels`
 * devolve — alias, e não uma cópia da forma, para que a tela não possa divergir
 * de quem monta a lista (é lá que mora o filtro de canal arquivado).
 */
export type { ChannelSessionLite };

/**
 * O id que liga o botão "Publicar" ao TEXTO que diz por que ele está desabilitado.
 *
 * O motivo vivia só no `title` de um span: aparecia com o ponteiro parado em
 * cima. Em tela de toque não existe hover — nunca aparecia —, e o botão
 * desabilitado nem entra na ordem do Tab, então quem navega de teclado também
 * não sabia o que faltava para o agente entrar no ar. Além do texto na tela, o
 * `aria-describedby` do botão aponta para cá: quem chega pelo leitor de tela
 * ouve o motivo junto do rótulo, sem depender de hover.
 */
const ID_DO_MOTIVO_DO_PUBLICAR = "motivo-do-publicar";

/**
 * O id que liga o CAMPO de nome à frase que o servidor devolveu quando o nome já
 * existia na organização (#3952). O `aria-describedby` do input aponta para cá:
 * quem chega pelo leitor de tela ouve o motivo junto do campo.
 */
const ID_DO_ERRO_DO_NOME = "erro-do-nome";

interface BaseProps {
  credentials: CredentialRow[];
  /**
   * Provedores cujas chaves vieram na INSTALAÇÃO (o `.env`), e não da tela de
   * Credenciais. Sem isto, o editor exigia uma linha em `ai_provider_credentials`
   * que a instalação pelo kit nunca cria — e o dono caía numa tela onde não
   * conseguia salvar nada.
   */
  provedoresDaInstalacao?: string[];
  /**
   * O provedor que a organização já usa — `organizations.settings.llm.provider`,
   * lido pela página de CRIAÇÃO junto com as credenciais.
   *
   * É o defeito do "agente novo já nasce Anthropic": o formulário oferecia
   * `anthropic` (e "Cadastrar credencial anthropic") para uma organização cuja
   * única chave é da OpenAI. Aqui só o valor chega; quem lê `settings` é a
   * página server component, do mesmo jeito que as credenciais.
   */
  provedorPadrao?: string;
  /**
   * `organizations.settings.llm.default_model`. Só serve para decidir o modo em
   * que o editor abre: agente com outro modelo abre no avançado (doc 434).
   */
  modeloPadrao?: string;
  /**
   * Os provedores que ESTA instalação oferece — o servidor filtra por
   * `idsDosProvedoresOferecidos` (a assinatura do ChatGPT só com o módulo
   * `login_codex` ligado). Ausente = sem a assinatura (falha fechada).
   */
  provedoresOferecidos?: readonly string[];
  /**
   * A escada de transcrição terminou em `nada` para esta organização: o agente
   * não vai ouvir nota de voz, seja qual for o provedor escolhido (#7022).
   * Ausente = sem o aviso.
   */
  semOuvirAudio?: boolean;
  channelSessions: ChannelSessionLite[];
  routerMembership?: {
    routerId: string;
    routerName: string;
    channelSessionId: string;
    channelStatus: string | null;
  } | null;
  readOnly?: boolean;
  organizationTimezone?: string;
  /**
   * O módulo opcional `mcp_por_agente` (doc 252) está ligado nesta instalação.
   * Ausente = desligado (falha fechada): a seção Servidores MCP não aparece.
   */
  mcpPorAgente?: boolean;
  /**
   * `COMPACTION_TRIGGER_MESSAGES` do motor (#6845). Com a janela de histórico
   * nesse número ou acima, o flush e a compaction podem rodar a cada turno, e o
   * campo avisa. Ausente = sem o aviso.
   */
  gatilhoDaCompaction?: number;
}

interface EditProps extends BaseProps {
  mode: "edit";
  agent: AgentRow;
  /** Rascunho VIGENTE (mais novo que a publicada) — `null` se não há. */
  draft: AgentVersionRow | null;
  published: AgentVersionRow | null;
  /**
   * A versão de onde o formulário se hidrata: rascunho vigente > publicada >
   * última que existiu. Decidida em `lib/ai/agents/versoes-da-tela.ts`.
   */
  base?: AgentVersionRow | null;
  /** Rascunho anterior à publicada — mostrado como aviso, nunca aberto. */
  draftObsoleto?: AgentVersionRow | null;
  /**
   * A impressão do conteúdo de `draft`, calculada no servidor sobre a mesma
   * linha que a caixa de publicar mostra (`impressaoDaVersao`). Vai junto no
   * publicar: se o rascunho mudou desde então, o servidor recusa.
   */
  impressaoDoRascunho?: string | null;
}

interface CreateProps extends BaseProps {
  mode: "create";
}

type Props = (EditProps | CreateProps) & {
  /**
   * Os funis da organização, para a marcação de escopo (spec 17 passo 3).
   *
   * Vem por PROP e não por hook: a página já é server component e busca o resto
   * do contexto lá: um fetch client-side aqui faria a lista piscar vazia no
   * primeiro render, e "nenhum funil" é exatamente o estado que esta tela usa
   * para dizer algo importante.
   */
  funis?: FunilDaResposta[];
  /**
   * Funis ARQUIVADOS que as versões da tela citam (#6594) — ver `FunisDoAgente`,
   * que só desenha os marcados. A caixa de publicar nomeia todos.
   */
  funisArquivadosMarcados?: FunilDaResposta[];
  /** Os fluxos de follow-up que as versões da tela citam, para a caixa de publicar nomeá-los. */
  fluxosCitados?: Array<{ id: string; name: string }>;
  /** A leitura dos itens citados falhou: a caixa de publicar não afirma que o que falta foi apagado. */
  citadosIncompletos?: boolean;
  /** Quanto de cada funil o assistente sabe percorrer (spec 17 passo 4). */
  cobertura?: CoberturaPorFunil;
  /**
   * Onde nasce o card das conversas novas de cada número (#4921), por id do
   * número, já pela régua do nascimento do lead (nulo = funil padrão). Ausente:
   * o aviso do funil de entrada olha só o funil padrão, como antes.
   */
  funilDeEntradaPorNumero?: Record<string, string | null>;
  /** Números vivos dos roteadores ativos que levam conversa a este agente (#4940). */
  numerosDoRoteador?: string[];
  /**
   * O acervo da organização, para o assistente escolher o que consulta (0181).
   *
   * Vem por PROP pelo mesmo motivo dos funis: a página já é server component, e
   * um fetch client-side faria a lista piscar vazia no primeiro render — sendo
   * que "nenhum material" é exatamente o estado que esta seção usa para dizer
   * algo importante.
   */
  materiais?: MaterialDoAcervo[];
  /** As skills que a organização tem (dela e de plataforma), para a escolha por agente (9107). */
  skills?: SkillDisponivel[];
};

interface FormState {
  name: string;
  description: string;
  priority: number;
  provider: Provider;
  model: string;
  credential_id: string;
  channel_session_id: string;
  system_prompt: string;
  tool_ids: string[];
  trigger_config: TriggerValue;
  max_steps: number;
  token_budget: number;
  cost_budget_cents: number;
  history_message_window: number;
  history_token_window: number;
  handoff_keywords: string[];
  handoff_tool_enabled: boolean;
  /**
   * A chave por ASSUNTO JURÍDICO (#2097, #2156) — irmã da de cima, só que ela
   * não remove a ferramenta: troca a descrição que manda passar em "questão
   * jurídica". Padrão LIGADO (`?? true` abaixo), como a coluna na versão.
   */
  handoff_legal_enabled: boolean;
  /** Ver as fotos que o cliente envia (9108). Padrão LIGADO, como a coluna. */
  image_vision_enabled: boolean;
  proposal_ai_draft_enabled: boolean;
  cases_enabled: boolean;
  split_messages: boolean;
  split_max_chars: number;
  /** Janela de rajada (ms) do agente. `null` = usa a env da instalação. */
  inbound_debounce_ms: number | null;
  reply_min_interval_ms: number | null;
  followup: FollowupValue;
  voz_enabled: boolean;
  voz_quando: "nunca" | "espelhar" | "sempre" | "quando_pede" | "agente_decide";
  voz_max_por_conversa: number | null;
  // Papel OPERADOR (spec 16 §3.2) — o que mexe no sistema depois da conversa.
  operator_enabled: boolean;
  /** "" = herda o modelo do Conversador (vira null no payload). */
  operator_model: string;
  operator_tool_ids: string[];
  pipeline_ids: string[];
  knowledge_source_ids: string[];
  /** `null` = todas as skills (o padrão); `[]` = nenhuma. */
  skill_names: string[] | null;
}

interface FollowupValue {
  enabled: boolean;
  flow_pointer_ids: string[];
  callback_enabled: boolean;
  /** Ausente em versões antigas; null = sem janela própria. */
  send_window?: FollowupWindowValue | null;
  /**
   * #3813 — "Quando o contato tiver horário marcado" DESTE agente.
   *
   * Ausente nas versões gravadas antes desta entrega, e ausente é `adiar`: a
   * leitura é tolerante (`lerEscolhaNoEnvio`), então quem nunca configurou não
   * vê diferença e o jsonb que a tela grava continua sendo o de sempre.
   *
   * Mora ao lado de `send_window` porque as duas são regras de envio PROATIVO
   * e é esta a configuração que o disparo lê (`lib/followup/janela-de-disparo`).
   */
  quando_ha_compromisso?: EscolhaNoEnvio;
}

const DEFAULT_FOLLOWUP: FollowupValue = {
  enabled: false,
  flow_pointer_ids: [],
  send_window: null,
  callback_enabled: true,
};

const DEFAULT_TRIGGER: TriggerValue = {
  events: ["message"],
  filters: {
    ignore_groups: true,
    ignore_self: true,
    keyword_regex: null,
    business_hours: null,
  },
  concurrency: "one_per_conversation",
};

const SEM_A_ASSINATURA: readonly string[] = PROVEDORES.map((p) => p.id).filter(
  (id) => id !== PROVEDOR_POR_ASSINATURA,
);

/**
 * O provedor inicial de um agente que ainda não tem versão.
 *
 * Só a lista que o seletor OFERECE vale como resposta: `settings.llm` é jsonb
 * gravado por várias telas, e um id que `PROVEDORES` não conhece cairia num
 * `<Select>` sem opção correspondente — o campo abrindo em branco e o
 * formulário pedindo para escolher de novo. Fora da lista, `anthropic` (o que
 * o seed da instalação sempre teve).
 */
export function provedorInicial(
  provedorPadrao?: string,
  oferecidos: readonly string[] = SEM_A_ASSINATURA,
): Provider {
  if (provedorPadrao && oferecidos.includes(provedorPadrao)) {
    return provedorPadrao as Provider;
  }
  return "anthropic";
}

export function buildState(args: {
  agent?: AgentRow;
  version: AgentVersionRow | null;
  t: (texto: string) => string;
  /**
   * O provedor que a ORGANIZAÇÃO já usa (`organizations.settings.llm.provider`).
   *
   * Sem isto, um agente NOVO nascia `anthropic` — e o formulário mostrava
   * "Cadastrar credencial anthropic" para uma organização que só tem chave da
   * OpenAI. A escolha passa a herdar o que a instalação já decidiu; o `anthropic`
   * continua sendo o último degrau, para instalação que ainda não escolheu nada.
   */
  provedorPadrao?: string;
  provedoresOferecidos?: readonly string[];
}): FormState {
  const { agent, version, t, provedorPadrao, provedoresOferecidos } = args;
  return {
    name: agent?.name ?? "",
    description: agent?.description ?? "",
    priority: agent?.priority ?? 0,
    provider:
      (version?.provider as Provider) ?? provedorInicial(provedorPadrao, provedoresOferecidos),
    model: version?.model ?? "",
    // `null` gravado = a versão usa a chave da instalação. Sem esta tradução,
    // reabrir o agente mostraria o campo em branco e pediria para escolher de novo.
    credential_id: version ? (version.credential_id ?? CHAVE_DA_INSTALACAO) : "",
    channel_session_id: version?.channel_session_id ?? "",
    // O DEFAULT vira o prompt real do agente se ninguém editar — por isso é
    // traduzido de verdade (não só a interface): em espanhol ele instrui a IA
    // a responder em espanhol, não em pt-BR.
    system_prompt:
      version?.system_prompt ??
      t("Você é um atendente. Responda de forma educada e clara, em pt-BR."),
    tool_ids: version?.tool_ids ?? [],
    trigger_config: (version?.trigger_config as unknown as TriggerValue) ?? DEFAULT_TRIGGER,
    max_steps: version?.max_steps ?? 10,
    token_budget: version?.token_budget ?? 50_000,
    cost_budget_cents: version?.cost_budget_cents ?? 50,
    history_message_window: version?.history_message_window ?? 20,
    history_token_window: version?.history_token_window ?? 8_000,
    handoff_keywords: version?.handoff_keywords ?? ["falar com humano", "atendente", "pessoa real"],
    handoff_tool_enabled: version?.handoff_tool_enabled ?? true,
    handoff_legal_enabled: version?.handoff_legal_enabled ?? true,
    // `?? true`: a versão de antes da 9108 via as fotos, e continua vendo.
    image_vision_enabled: version?.image_vision_enabled ?? true,
    proposal_ai_draft_enabled: version?.proposal_ai_draft_enabled ?? true,
    cases_enabled: version?.cases_enabled ?? false,
    split_messages: version?.split_messages ?? false,
    split_max_chars: version?.split_max_chars ?? 600,
    inbound_debounce_ms: version?.inbound_debounce_ms ?? null,
    reply_min_interval_ms: version?.reply_min_interval_ms ?? null,
    followup: version?.followup
      ? {
          ...DEFAULT_FOLLOWUP,
          ...version.followup,
          callback_enabled: callbacksHabilitados(version.followup),
        }
      : DEFAULT_FOLLOWUP,
    voz_enabled: version?.voz_enabled ?? false,
    voz_quando: version?.voz_quando ?? "espelhar",
    voz_max_por_conversa: version?.voz_max_por_conversa ?? null,
    operator_enabled: version?.operator_enabled ?? false,
    // O form usa "" onde o banco usa null — Select controlado não aceita null.
    // A conversão de volta acontece em `toVersionPayload`, num ponto só.
    operator_model: version?.operator_model ?? "",
    operator_tool_ids: version?.operator_tool_ids ?? [],
    // `?? []` = nenhum funil. Agente novo nasce fechado, como o banco.
    pipeline_ids: version?.pipeline_ids ?? [],
    // `?? []` = nenhum material. Mesma direção segura: agir de menos.
    knowledge_source_ids: version?.knowledge_source_ids ?? [],
    // `?? null` = todas: a versão de antes da 9107 não escolheu, e o runtime lhe dá todas.
    skill_names: version?.skill_names ?? null,
  };
}

/**
 * As três colunas que moram em `ai_agents`, não em `ai_agent_versions`.
 *
 * Existir separado não é gosto: `versionCreateSchema` é `.strict()` e recusa
 * estes campos, com razão — eles não descrevem a versão. O que faltava era o
 * segundo construtor, e sem ele o modo EDIÇÃO mandava só a versão: a pessoa
 * digitava o nome, via "Rascunho vN salvo.", publicava com sucesso, e o cartão
 * da lista seguia com o nome antigo (issue #463). O modo CRIAÇÃO sempre
 * mandou os três, e é por isso que o defeito só aparecia ao editar.
 */
function toCadastroPayload(s: FormState) {
  return {
    name: s.name.trim(),
    // "" na tela é APAGAR, e apagar é `null` no banco — `undefined` seria
    // "não mexi", e a descrição antiga sobreviveria a um campo esvaziado.
    description: s.description.trim() === "" ? null : s.description.trim(),
    priority: s.priority,
  };
}

function toVersionPayload(s: FormState) {
  return {
    system_prompt: s.system_prompt,
    provider: s.provider,
    model: s.model,
    // O token é da TELA; o contrato da versão é `null` = chave da instalação.
    credential_id: s.credential_id === CHAVE_DA_INSTALACAO ? null : s.credential_id,
    // "" na tela é "ainda não escolhi o número", e no contrato da versão isso é
    // `null`. Sem a tradução, o Zod recusaria a string vazia e o rascunho de
    // quem ainda não conectou o WhatsApp não salvaria — o defeito de origem.
    channel_session_id: s.channel_session_id === "" ? null : s.channel_session_id,
    tool_ids: s.tool_ids,
    trigger_config: s.trigger_config,
    max_steps: s.max_steps,
    token_budget: s.token_budget,
    cost_budget_cents: s.cost_budget_cents,
    history_message_window: s.history_message_window,
    history_token_window: s.history_token_window,
    handoff_keywords: s.handoff_keywords,
    handoff_tool_enabled: s.handoff_tool_enabled,
    handoff_legal_enabled: s.handoff_legal_enabled,
    image_vision_enabled: s.image_vision_enabled,
    proposal_ai_draft_enabled: s.proposal_ai_draft_enabled,
    cases_enabled: s.cases_enabled,
    split_messages: s.split_messages,
    split_max_chars: s.split_max_chars,
    inbound_debounce_ms: s.inbound_debounce_ms,
    reply_min_interval_ms: s.reply_min_interval_ms,
    followup: s.followup,
    voz_enabled: s.voz_enabled,
    voz_quando: s.voz_quando,
    voz_max_por_conversa: s.voz_max_por_conversa,
    operator_enabled: s.operator_enabled,
    // "" (não escolheu) → null (herda o do Conversador). São o mesmo conceito em
    // camadas diferentes, e o mapeamento vive AQUI para não se espalhar.
    operator_model: s.operator_model.trim() === "" ? null : s.operator_model.trim(),
    operator_tool_ids: s.operator_tool_ids,
    pipeline_ids: s.pipeline_ids,
    knowledge_source_ids: s.knowledge_source_ids,
    skill_names: s.skill_names,
  };
}

/**
 * O que o payload da tela vira DEPOIS que o servidor o aceita.
 *
 * `mesmoRascunho` responde "salvar mudaria alguma coisa?" comparando os dois
 * payloads — mas o servidor NÃO grava o payload cru: `versionShapeSchema` faz
 * `.trim()` no prompt e completa o `trigger_config` com
 * `include_tags`/`exclude_tags`/`include_pipeline_ids`/`exclude_pipeline_ids`/
 * `include_sources`/`exclude_sources`
 * (`.default([])`). Comparar o formulário com o que está no banco sem passar os
 * dois pela MESMA régua acusava alteração para sempre, e Publicar ficava apagado
 * com "Salve o rascunho antes de publicar" mesmo depois de salvar — o defeito da
 * #3951, que só "sumia" ao recarregar a página porque aí o formulário passava a
 * ser hidratado do que estava gravado, e os dois lados ficavam iguais por
 * construção.
 *
 * `safeParse` e não `parse`: o formulário no meio da digitação é inválido de
 * propósito (nome vazio, modelo ainda não escolhido), e derrubar o render por
 * isso seria trocar um defeito por outro. Sem parse, compara-se o cru — que é o
 * que a tela sempre fez.
 */
function payloadQueSeraGravado(s: FormState) {
  const cru = { cadastro: toCadastroPayload(s), versao: toVersionPayload(s) };
  const versao = versionCreateSchema.safeParse(cru.versao);
  const cadastro = agentMcpPatchSchema.safeParse(cru.cadastro);
  return {
    cadastro: cadastro.success ? cadastro.data : cru.cadastro,
    versao: versao.success ? versao.data : cru.versao,
  };
}

/**
 * Os padrões de quem nunca mexeu, lidos do schema da versão — e não copiados à
 * mão: o schema é quem preenche o default ao gravar, então é ele a régua do
 * "este campo foi ajustado".
 */
const CAMPOS_DA_VERSAO = versionCreateSchema.shape;
const PADRAO = {
  max_steps: CAMPOS_DA_VERSAO.max_steps.parse(undefined),
  token_budget: CAMPOS_DA_VERSAO.token_budget.parse(undefined),
  cost_budget_cents: CAMPOS_DA_VERSAO.cost_budget_cents.parse(undefined),
  history_message_window: CAMPOS_DA_VERSAO.history_message_window.parse(undefined),
  history_token_window: CAMPOS_DA_VERSAO.history_token_window.parse(undefined),
  handoff_keywords: CAMPOS_DA_VERSAO.handoff_keywords.parse(undefined),
  handoff_legal_enabled: CAMPOS_DA_VERSAO.handoff_legal_enabled.parse(undefined),
  image_vision_enabled: CAMPOS_DA_VERSAO.image_vision_enabled.parse(undefined),
  proposal_ai_draft_enabled: CAMPOS_DA_VERSAO.proposal_ai_draft_enabled.parse(undefined),
  cases_enabled: CAMPOS_DA_VERSAO.cases_enabled.parse(undefined),
  split_messages: CAMPOS_DA_VERSAO.split_messages.parse(undefined),
  split_max_chars: CAMPOS_DA_VERSAO.split_max_chars.parse(undefined),
  voz_enabled: CAMPOS_DA_VERSAO.voz_enabled.parse(undefined),
  operator_enabled: CAMPOS_DA_VERSAO.operator_enabled.parse(undefined),
  priority: agentMcpCreateSchema.shape.priority.parse(undefined),
};

/**
 * O gatilho que a tela grava em todo agente novo (`DEFAULT_TRIGGER`) não é
 * ajuste: comparar com `null` faria TODO agente criado pela tela abrir no
 * avançado. Gatilho ilegível conta como ajuste — melhor mostrar a mais.
 */
const GATILHO = CAMPOS_DA_VERSAO.trigger_config.unwrap();
const GATILHO_PADRAO = GATILHO.parse({});
function gatilhoAjustado(config: unknown): boolean {
  if (config == null) return false;
  const lido = GATILHO.safeParse(config);
  return !lido.success || !mesmoRascunho(lido.data, GATILHO_PADRAO);
}

/** Nulo é "nunca gravado", e nunca gravado é o padrão. */
function difere<T>(valor: T | null | undefined, padrao: T): boolean {
  return valor != null && valor !== padrao;
}

/** O que a organização usa quando ninguém escolhe — ver `temConfiguracaoAvancada`. */
export interface PadraoDaOrganizacao {
  /** `ai_agents.priority` — mora no agente, não na versão. */
  prioridade?: number | null;
  /** `organizations.settings.llm.provider`. Ausente = não há padrão a comparar. */
  provedorPadrao?: string;
  /** `organizations.settings.llm.default_model`. Ausente = não há padrão a comparar. */
  modeloPadrao?: string;
  /** Provedores com chave da instalação: só com ela existe "a chave padrão". */
  provedoresDaInstalacao?: readonly string[];
}

/**
 * O agente tem algum ajuste que o modo simples NÃO mostra? É o que decide o
 * modo em que um agente existente abre (doc 434, opção C): quem já configurou
 * não pode abrir numa tela que esconde o que está ligado.
 *
 * Ferramenta do servidor externo (`mcp_externo:*`) não conta: o modo simples
 * a mostra e a marca — contá-la faria o agente que marcou uma leitura pelo
 * simples reabrir no avançado.
 */
export function temConfiguracaoAvancada(
  version: AgentVersionRow | null | undefined,
  org: PadraoDaOrganizacao = {},
): boolean {
  if (!version) return false;
  const modeloPadrao = org.modeloPadrao?.trim();
  const outroModelo =
    !!modeloPadrao &&
    version.model !== modeloPadrao &&
    `${version.provider}/${version.model}` !== modeloPadrao;
  const outraChave =
    version.credential_id != null &&
    (org.provedoresDaInstalacao ?? []).includes(version.provider);
  return (
    difere(version.max_steps, PADRAO.max_steps) ||
    difere(version.token_budget, PADRAO.token_budget) ||
    difere(version.cost_budget_cents, PADRAO.cost_budget_cents) ||
    difere(version.history_message_window, PADRAO.history_message_window) ||
    difere(version.history_token_window, PADRAO.history_token_window) ||
    version.inbound_debounce_ms != null ||
    version.reply_min_interval_ms != null ||
    difere(version.voz_enabled, PADRAO.voz_enabled) ||
    difere(version.image_vision_enabled, PADRAO.image_vision_enabled) ||
    difere(version.cases_enabled, PADRAO.cases_enabled) ||
    difere(version.proposal_ai_draft_enabled, PADRAO.proposal_ai_draft_enabled) ||
    difere(version.handoff_legal_enabled, PADRAO.handoff_legal_enabled) ||
    difere(version.operator_enabled, PADRAO.operator_enabled) ||
    difere(version.split_messages, PADRAO.split_messages) ||
    difere(version.split_max_chars, PADRAO.split_max_chars) ||
    (version.handoff_keywords != null &&
      JSON.stringify(version.handoff_keywords) !== JSON.stringify(PADRAO.handoff_keywords)) ||
    version.tool_ids.some((id) => !ehToolIdRemoto(id)) ||
    version.skill_names != null ||
    gatilhoAjustado(version.trigger_config) ||
    version.followup?.enabled === true ||
    difere(org.prioridade, PADRAO.priority) ||
    (!!org.provedorPadrao && version.provider !== org.provedorPadrao) ||
    outroModelo ||
    outraChave
  );
}

export function AgentForm(props: Props) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const funis = props.funis ?? [];
  const materiais = props.materiais ?? [];
  const skills = props.skills ?? [];
  const router = useRouter();
  const isEdit = props.mode === "edit";
  const readOnly = props.readOnly ?? false;

  const baseline = React.useMemo(() => {
    if (isEdit) {
      // `base` já traz a regra (rascunho vigente > publicada > última versão).
      // O fallback existe para chamadores que ainda não a passam; sem ele, um
      // agente pausado abriria no texto padrão e o prompt "sumiria".
      const ref = props.base ?? props.draft ?? props.published;
      return buildState({ agent: props.agent, version: ref, t });
    }
    return buildState({
      version: null,
      t,
      provedorPadrao: props.provedorPadrao,
      provedoresOferecidos: props.provedoresOferecidos,
    });
  }, [isEdit, props, t]);

  const [form, setForm] = React.useState<FormState>(baseline);
  const [saving, setSaving] = React.useState(false);
  const [publishing, setPublishing] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  /** O servidor recusou publicar: o rascunho já não é o que a caixa mostrou. */
  const [rascunhoMudou, setRascunhoMudou] = React.useState(false);
  /** A impressão que o servidor recusou — até o rascunho novo chegar pelo refresh. */
  const [impressaoRecusada, setImpressaoRecusada] = React.useState<string | null>(null);
  /**
   * A página está sendo buscada de novo (depois de salvar, ou da recusa do
   * publicar). Enquanto isso a caixa de publicar não confirma: o rascunho que
   * ela mostra ainda é o de antes, e o servidor o recusaria.
   */
  const [atualizando, comecarAtualizacao] = React.useTransition();
  /**
   * A chegada pelo link «Abrir o agente» da tela de Casos (`#cases_enabled`, #3975).
   * O catálogo de capacidades carrega depois e empurra o interruptor para baixo
   * de onde o navegador rolou: medido, fora da tela em 1280. SÓ NA MONTAGEM, como
   * a chegada ao funil: o hash fica na URL depois de salvar.
   */
  const [chegada, setChegada] = React.useState<Chegada | null>(null);
  React.useEffect(() => {
    if (window.location.hash === "#cases_enabled") {
      setChegada({ ancora: "cases_enabled", scrollY: window.scrollY });
    }
  }, []);
  const terminarChegada = React.useCallback(() => setChegada(null), []);
  const catalogoDeFerramentas = useCatalogoDeFerramentas();
  const catalogoChegando = catalogoDeFerramentas.isFetching;
  /**
   * Qual papel está aberto. Estado LOCAL e não rota: trocar de papel não é
   * navegação — o rascunho é um só, e uma URL por papel faria o usuário achar
   * que salvou um e não o outro.
   */
  const [papel, setPapel] = React.useState<"conversa" | "operacao" | "seguranca">("conversa");
  /**
   * Em que modo o editor abre (doc 434, opção C): agente NOVO abre no simples;
   * agente que já tem ajuste fora do simples abre no avançado. A preferência
   * guardada no navegador só LIGA o avançado — nunca esconde de ninguém o que
   * está ligado no agente dele.
   */
  const temAjusteAvancado =
    props.mode === "edit" &&
    temConfiguracaoAvancada(props.base ?? props.draft ?? props.published, {
      prioridade: props.agent.priority,
      provedorPadrao: props.provedorPadrao,
      modeloPadrao: props.modeloPadrao,
      provedoresDaInstalacao: props.provedoresDaInstalacao,
    });
  const [modoAvancado, setModoAvancado] = React.useState(temAjusteAvancado);
  React.useEffect(() => {
    try {
      if (window.localStorage.getItem("agente-configuracao-avancada") === "true") {
        // Lido na montagem e não no useState: o servidor não tem o navegador, e
        // ler no primeiro render desencontraria a hidratação.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setModoAvancado(true);
      }
    } catch {
      // Navegador sem armazenamento local: vale o modo que o agente decidiu.
    }
  }, []);
  function alterarModoAvancado(avancado: boolean) {
    setModoAvancado(avancado);
    try {
      window.localStorage.setItem("agente-configuracao-avancada", String(avancado));
    } catch {
      // A tela continua utilizável quando o navegador bloqueia o armazenamento local.
    }
  }

  /**
   * A recusa do SERVIDOR que mora num CAMPO — hoje, só "esse nome já existe"
   * (#3952).
   *
   * Fica fora de `validation` de propósito: aquela é a régua do cliente, que
   * roda a cada tecla e descreve o que a pessoa ainda precisa preencher. Esta é
   * a resposta de quem foi ao banco, e um toast no canto não serve — o erro é do
   * campo de nome, e é ali que a pessoa olha. Some assim que ela digita (o
   * primeiro caractere muda o nome que o banco recusou) e NÃO sobrevive a um
   * reload: recarregar já mostra o formulário limpo, sem prometer um conflito
   * que talvez não exista mais.
   */
  const [erroDoServidorNoNome, setErroDoServidorNoNome] = React.useState<string | null>(null);
  const [erroAoSalvar, setErroAoSalvar] = React.useState<string | null>(null);

  /**
   * A pergunta é "salvar mudaria alguma coisa?", e não "os dois objetos são
   * idênticos". Por isso a comparação é feita sobre o que SERIA GRAVADO, de
   * forma canônica (ver `lib/ai/agents/mesmo-rascunho.ts`): campo que o servidor
   * completa sozinho e ordem de chaves do `jsonb` deixavam `dirty` verdadeiro
   * para sempre, e o botão "Publicar" cinza com "Salve o rascunho antes de
   * publicar" — medido numa instalação em produção, com o agente preso na versão
   * anterior até alguém publicar por fora da tela.
   *
   * ⚠️ Os DOIS lados passam por `payloadQueSeraGravado`: comparar o formulário
   * com o que está gravado sem a mesma normalização é o que mantinha o botão
   * apagado depois de salvar (#3951).
   */
  const referenciaDoServidor = React.useMemo(() => payloadQueSeraGravado(baseline), [baseline]);

  /**
   * O rascunho que ESTA sessão acabou de gravar.
   *
   * `props.draft` é uma prop do server component: ela só muda quando a página é
   * buscada de novo. Logo depois do salvamento — e ANTES de o refresh chegar —
   * a tela não tinha rascunho nenhum para publicar, e o botão ficava apagado com
   * "Sem rascunho para publicar" mesmo com a versão já gravada no banco. A ação
   * devolve `version_id`/`version_number`, então a tela não precisa esperar: ela
   * sabe o que acabou de salvar.
   *
   * Este estado só é preenchido com `res.ok` — falha no salvamento não pode
   * acender Publicar nem limpar a marca de alteração pendente.
   */
  const [salvo, setSalvo] = React.useState<{
    agentId: string;
    versionId: string;
    versionNumber: number;
    formulario: FormState;
    payload: ReturnType<typeof payloadQueSeraGravado>;
  } | null>(null);

  /**
   * O rascunho novo chegou depois da recusa: o formulário passa a mostrar o que
   * o servidor tem. Publicar só acende sem alteração pendente, então não há
   * edição local a perder — e, sem isto, o formulário ficaria com o conteúdo
   * antigo marcado como "alteração pendente", e salvar gravaria o antigo por
   * cima do rascunho que a pessoa acabou de ver na caixa.
   *
   * Ajuste de estado durante o render (e não num efeito): a tela nunca chega a
   * pintar o formulário antigo ao lado da caixa já recarregada.
   */
  if (
    impressaoRecusada !== null &&
    props.mode === "edit" &&
    (props.impressaoDoRascunho ?? null) !== impressaoRecusada
  ) {
    setImpressaoRecusada(null);
    setSalvo(null);
    setForm(baseline);
    // Sem rascunho (alguém o publicou nesse meio-tempo), não há o que confirmar.
    if (!props.draft) {
      setConfirmOpen(false);
      setRascunhoMudou(false);
    }
  }

  const idDesteAgente = props.mode === "edit" ? props.agent.id : "";
  /**
   * Vale enquanto a prop do servidor fala do MESMO rascunho que acabamos de
   * gravar (ou de nenhum, antes do refresh chegar). Um rascunho com outro id é
   * de outra sessão/edição, e aí quem manda é o servidor.
   *
   * Sem rascunho na prop, o recém-salvo só vale enquanto NÃO for ele o publicado:
   * o refresh depois do publish também chega com `draft=null`, e o formulário não
   * é remontado — sem essa guarda o botão seguia aceso oferecendo "Publicar vN"
   * para a versão que acabou de ser publicada.
   *
   * O rascunho que já existia é PATCHado no lugar (`saveAgentDraftAction`), então
   * `props.draft.id` continua sendo o mesmo depois de salvar — comparar contra a
   * prop velha acusaria alteração pendente sobre o conteúdo de antes.
   */
  const salvoDaqui =
    salvo &&
    salvo.agentId === idDesteAgente &&
    (props.mode !== "edit" ||
      (props.draft ? props.draft.id === salvo.versionId : props.published?.id !== salvo.versionId))
      ? salvo
      : null;

  /** O rascunho que o botão Publicar publica: o do servidor ou o recém-salvo. */
  const rascunhoParaPublicar =
    (props.mode === "edit" ? props.draft : null) ??
    (salvoDaqui ? { id: salvoDaqui.versionId, version_number: salvoDaqui.versionNumber } : null);

  const dirty = !mesmoRascunho(
    payloadQueSeraGravado(form),
    salvoDaqui?.payload ?? referenciaDoServidor,
  );

  function patch(p: Partial<FormState>) {
    if (erroAoSalvar) setErroAoSalvar(null);
    setForm((prev) => ({ ...prev, ...p }));
  }

  // Quando provider muda, limpa credential e modelo (eles dependem do provider).
  function changeProvider(p: Provider) {
    patch({ provider: p, credential_id: "", model: "" });
  }

  const cred = findCredential(props.credentials, form.credential_id);
  const credSt = cred ? credentialStatus(cred) : null;
  const channelSession = props.channelSessions.find((c) => c.id === form.channel_session_id);
  /**
   * O canal escolhido está em modo de teste e não responde ninguém? A tela dizia
   * só o nome, o telefone e o estado da conexão; o canal nasce com a lista de
   * teste vazia e a IA ficava muda sem ninguém entender por quê (#3976).
   *
   * O aviso é do CANAL ESCOLHIDO, não do agente: ele desaparece ao trocar para um
   * número aberto, e volta se o número voltar. `readOnly` é o mesmo papel que
   * trava a edição — quem não é administrador recebe o motivo sem o link que
   * levaria a um 403 no painel de acesso.
   */
  const avisoDoCanal = decidirAvisoDoModoDeTeste({ acesso: channelSession?.acessoDaAi ?? null });
  const modelMeta = useModelMeta(form.provider, form.model);

  /**
   * Os avisos que protegem o usuário aparecem nos DOIS modos (doc 434): o
   * modo simples esconde campo, nunca o motivo de o agente não atender.
   *
   * A recusa do SERVIDOR, embaixo do campo que a causou — e não no toast do
   * canto (#3952). `role="alert"` porque a frase aparece depois de um envio:
   * quem usa leitor de tela precisa ouvi-la sem procurar na página.
   */
  const erroDoNome = erroDoServidorNoNome ? (
    <p
      id={ID_DO_ERRO_DO_NOME}
      data-testid="erro-do-nome"
      role="alert"
      className="text-xs text-destructive"
    >
      {erroDoServidorNoNome}
    </p>
  ) : null;
  /**
   * NÃO é erro: é o estado normal de quem ainda não pareou o aparelho. Antes,
   * esta linha era vermelha e vinha de `validation`, que também travava o botão
   * de salvar — o dono de uma instalação nova escrevia o prompt inteiro e não
   * conseguia guardar nada.
   */
  const avisoSemNumero =
    !form.channel_session_id && !props.routerMembership ? (
      <p className="text-xs text-muted-foreground">
        {props.channelSessions.length === 0 ? (
          <>
            {t("Nenhum número conectado ainda — o rascunho salva sem ele.")}{" "}
            <LinkPorPapel
              href="/app/connections"
              className="font-medium text-foreground underline underline-offset-4"
              semAcesso={t("Peça a quem administra que conecte o WhatsApp")}
            >
              {t("Conectar WhatsApp")}
            </LinkPorPapel>{" "}
            {t("para poder publicar.")}
          </>
        ) : (
          t("Escolha o número para poder publicar. Sem ele, o rascunho salva mas não atende.")
        )}
      </p>
    ) : null;
  /**
   * O editor das instruções é UM nos dois modos: contador, fonte e a ausência
   * de `maxLength` são o mesmo conserto (#3951), e a cópia do modo simples
   * tinha voltado a cortar a colagem em 20.000.
   */
  function cartaoDoPrompt(titulo: string, rotulo?: string) {
    return (
      <Card className="space-y-2 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">{titulo}</h3>
          <div className="flex items-center gap-2">
            {/* O contador é o aviso que chega ANTES do erro: quem cola um
              texto grande vê na hora que ele não vai caber, em vez de
              descobrir depois — ou nunca. */}
            <span
              data-testid="contador-do-prompt"
              className={
                form.system_prompt.trim().length > 20000
                  ? "text-xs text-destructive"
                  : "text-xs text-muted-foreground"
              }
            >
              {form.system_prompt.trim().length.toLocaleString(tagDoIdioma)}/
              {(20000).toLocaleString(tagDoIdioma)}
            </span>
            <TokenCounter
              text={form.system_prompt}
              contextWindow={modelMeta?.context_window ?? null}
              className="text-xs"
            />
          </div>
        </div>
        <Textarea
          value={form.system_prompt}
          onChange={(e) => patch({ system_prompt: e.target.value })}
          disabled={disabled}
          rows={12}
          /**
           * SEM `maxLength`, e é o conserto — não um esquecimento.
           *
           * O navegador aplica o atributo na COLAGEM, sem evento e sem
           * aviso: o que passa do limite não entra no campo. Cinco versões
           * de um agente em produção foram salvas com exatamente 19.999
           * caracteres, a última cortada no meio de uma frase, e o aviso
           * logo acima — "passaram de 20.000" — era inalcançável, porque o
           * estado nunca podia exceder o teto que o atributo já impunha.
           *
           * Sem ele o texto inteiro entra, a validação dispara e o autor lê
           * quanto precisa cortar. Limite que recusa é honesto; limite que
           * corta em silêncio faz o autor publicar o que não escreveu.
           */
          spellCheck={false}
          className="font-mono text-xs"
          aria-label={rotulo}
          aria-invalid={!!validation.system_prompt}
        />
        {validation.system_prompt ? (
          <p className="text-xs text-destructive">{validation.system_prompt}</p>
        ) : null}
      </Card>
    );
  }

  /** Digitar é a resposta à recusa: o nome mudou, e "já existe" deixou de valer. */
  function mudarNome(nome: string) {
    if (erroDoServidorNoNome) setErroDoServidorNoNome(null);
    patch({ name: nome });
  }

  // ---------------------------------------------------------------------
  // Validação (espelha versionCreateSchema, no client; server revalida).
  // ---------------------------------------------------------------------
  const validation = React.useMemo(() => {
    const errors: Record<string, string> = {};
    // As mensagens abaixo aparecem embaixo do campo ANTES de a pessoa tentar
    // salvar, então são escritas como INSTRUÇÃO ("dê um nome") e não como
    // acusação ("nome obrigatório") — um formulário recém-aberto acusando o
    // usuário de errar é a primeira coisa que ele vê nesta tela.
    if (form.name.trim().length === 0) errors.name = t("Dê um nome para este agente.");
    if (form.name.length > 120) errors.name = t("O nome pode ter até 120 caracteres.");
    // A rota REST já cobra `0..1000` (`app/api/v1/ai/agents/[id]/route.ts:90`).
    // Sem a mesma régua aqui, o número inválido só reprovaria no servidor e o
    // aviso chegaria como erro genérico, depois de a versão já ter sido gravada.
    if (!Number.isInteger(form.priority) || form.priority < 0 || form.priority > 1000)
      errors.priority = t("A ordem de preferência vai de 0 a 1000.");
    if (form.system_prompt.trim().length < 10)
      errors.system_prompt = t("Escreva as instruções do agente (pelo menos uma frase).");
    // `.trim()` porque é o que o servidor mede: `z.string().trim().max(20000)`
    // em lib/ai/agents/validation.ts — o trim roda ANTES do max. Duas réguas
    // diferentes barrariam aqui um texto que o servidor aceitaria.
    const tamanhoDoPrompt = form.system_prompt.trim().length;
    if (tamanhoDoPrompt > 20000)
      errors.system_prompt =
        `${t("As instruções têm")} ${tamanhoDoPrompt.toLocaleString(tagDoIdioma)} ${t("caracteres, e o máximo é 20.000. Corte")} ` +
        `${(tamanhoDoPrompt - 20000).toLocaleString(tagDoIdioma)} ${t("para conseguir salvar.")}`;
    if (!form.model) errors.model = t("Escolha o modelo de inteligência artificial.");
    if (!form.credential_id)
      errors.credential_id = t("Escolha a chave de acesso da empresa de inteligência artificial.");
    // Escolher "a chave desta instalação" para um provedor que a instalação NÃO
    // tem seria publicar um agente que morre em toda mensagem. A mesma recusa
    // existe no servidor (rota de versões); aqui ela chega antes do clique.
    if (
      form.credential_id === CHAVE_DA_INSTALACAO &&
      !(props.provedoresDaInstalacao ?? []).includes(form.provider)
    )
      errors.credential_id = `${t("Esta instalação não tem chave de")} ${form.provider}. ${t("Escolha outra empresa de IA ou cadastre uma chave.")}`;
    // ⚠️ O NÚMERO NÃO ENTRA AQUI — de propósito, e não por esquecimento.
    //
    // Esta lista é o que impede de SALVAR. Exigir o número aqui travava o
    // rascunho de toda instalação fresca: sem WhatsApp pareado não existe uma
    // linha em `channel_sessions`, o seletor abria vazio, e o dono que acabou de
    // escrever o prompt do atendente não conseguia guardá-lo — tinha de escolher
    // de uma lista sem opção. Escrever quem o agente é e conectar o aparelho são
    // dois dias diferentes na vida de quem instala.
    //
    // Quem cobra o número é `bloqueioDePublicacao` (logo abaixo): sem ele o
    // agente não vai ao ar, e o botão "Publicar" explica o que falta.
    if (form.tool_ids.length > TETO_TOOLS_POR_AGENTE)
      errors.tool_ids = `${t("Máximo de")} ${TETO_TOOLS_POR_AGENTE} ${t("capacidades por agente.")}`;

    // Tenta o schema completo:
    if (Object.keys(errors).length === 0) {
      const parsed = versionCreateSchema.safeParse(toVersionPayload(form));
      if (!parsed.success) {
        const flat = parsed.error.flatten();
        const first = Object.entries(flat.fieldErrors)[0];
        if (first) errors[first[0]] = first[1]?.[0] ?? t("Campo inválido.");
      }
    }
    return errors;
  }, [form, t, tagDoIdioma]);

  const isValid = Object.keys(validation).length === 0;

  /**
   * A dica do botão "Publicar" — uma frase, vinda de UM motivo.
   *
   * A régua é `lib/ai/agents/bloqueio-de-publicacao.ts`, e ela saiu daqui porque
   * aqui ela estava errada para o caso mais comum do produto: perguntava por uma
   * LINHA de credencial (`cred`), e "a chave desta instalação" não é uma linha —
   * é `credential_id: null`. Quem instalou pelo kit e nunca abriu a tela de
   * Credenciais via o botão desabilitado para sempre, pedindo para escolher a
   * chave que tinha acabado de escolher.
   */
  const publishBlockReason = React.useMemo(() => {
    if (!isEdit) return t("Salve o agente antes de publicar.");
    const motivo = bloqueioDePublicacao({
      temRascunhoVigente: !!rascunhoParaPublicar,
      formularioValido: isValid,
      alteracoesNaoSalvas: dirty,
      provedor: form.provider,
      chave: {
        daInstalacao: form.credential_id === CHAVE_DA_INSTALACAO,
        instalacaoTemChaveDoProvedor: (props.provedoresDaInstalacao ?? []).includes(form.provider),
        estadoDaCredencialDaOrg: credSt,
      },
      numero: { estado: channelSession?.status ?? null },
      roteador: props.routerMembership
        ? { estadoDoCanal: props.routerMembership.channelStatus }
        : null,
    });
    if (!motivo) return null;
    switch (motivo.codigo) {
      case "sem_rascunho":
        return t("Sem rascunho para publicar.");
      case "formulario_invalido":
        return t("Resolva os erros do formulário.");
      case "alteracoes_nao_salvas":
        return t("Salve o rascunho antes de publicar.");
      case "instalacao_sem_chave_do_provedor":
        return `${t("Esta instalação não tem chave de")} ${motivo.provedor}. ${t("Escolha outra empresa de IA ou cadastre uma chave.")}`;
      case "sem_chave":
        return t("Escolha a chave de acesso da empresa de inteligência artificial.");
      case "chave_nao_utilizavel":
        return `${t("Credencial")} ${motivo.provedor} ${motivo.estado === "invalid" ? t("inválida") : t("ainda não validada")}.`;
      case "sem_numero":
        return t(
          "Escolha por qual número de WhatsApp ele atende. O rascunho está salvo; conecte um número em Conexões e volte aqui para publicar.",
        );
      case "numero_desconectado":
        return `${t("Número WhatsApp não está conectado (status:")} ${motivo.estado}).`;
    }
  }, [
    isEdit,
    props,
    isValid,
    dirty,
    credSt,
    form.provider,
    form.credential_id,
    channelSession,
    rascunhoParaPublicar,
    t,
  ]);

  // ---------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------

  async function handleSave() {
    if (!isValid) {
      const first = Object.values(validation)[0];
      const campo = Object.keys(validation)[0];
      if (campo && !["name", "system_prompt"].includes(campo)) {
        alterarModoAvancado(true);
        window.requestAnimationFrame(() => {
          const alvo = document.getElementById(campo);
          alvo?.scrollIntoView({ behavior: "smooth", block: "center" });
          alvo?.focus();
        });
      }
      toast.error(first ?? t("Formulário inválido."));
      return;
    }
    setErroAoSalvar(null);
    setSaving(true);
    try {
      if (isEdit) {
        // A mesma régua do cadastro que a Server Action valida de novo
        // (_actions.ts, `agentMcpPatchSchema` — não a da rota REST, que é
        // `agentPatchSchema` e diverge em name/description), aqui só para o erro
        // aparecer no campo em vez de voltar como 500 depois de a versão já ter
        // sido gravada.
        const cadastro = agentMcpPatchSchema.safeParse(toCadastroPayload(form));
        if (!cadastro.success) {
          toast.error(t("Validação falhou."));
          return;
        }
        const res = await saveAgentDraftAction(
          props.agent.id,
          toVersionPayload(form),
          cadastro.data,
        );
        if (!res.ok) {
          // Nome repetido na organização (#3952): a frase vai para o CAMPO de
          // nome, que é onde a pessoa olha e onde o conserto acontece — o toast
          // do canto some sozinho e não diz qual campo mudar.
          // A frase é montada AQUI, com `t()`: a `message` da Action é pt e
          // quem usa es/en leria português no campo.
          if (res.error === CODIGO_NOME_DE_AGENTE_EM_USO) {
            setErroDoServidorNoNome(
              `${t(NOME_DE_AGENTE_EM_USO)} ${t(RASCUNHO_SALVO_NOME_NAO_MUDOU)}`,
            );
            return;
          }
          const mensagem = res.message ?? `${t("Erro")}: ${res.error}`;
          setErroAoSalvar(mensagem);
          toast.error(mensagem);
          return;
        }
        // A tela passa a saber, sem esperar o refresh, que o rascunho está
        // salvo: Publicar acende e Salvar apaga agora (#3951). Só chega aqui com
        // `res.ok` — falha não acende nada.
        setSalvo({
          agentId: props.agent.id,
          versionId: res.data!.version_id,
          versionNumber: res.data!.version_number,
          formulario: form,
          payload: payloadQueSeraGravado(form),
        });
        toast.success(`${t("Rascunho")} v${res.data!.version_number} ${t("salvo.")}`);
        comecarAtualizacao(() => router.refresh());
      } else {
        const payload = {
          name: form.name,
          description: form.description.trim() === "" ? undefined : form.description,
          priority: form.priority,
          version: toVersionPayload(form),
        };
        const validated = agentMcpCreateSchema.safeParse(payload);
        if (!validated.success) {
          toast.error(t("Validação falhou."));
          return;
        }
        const res = await createMcpAgentAction(validated.data);
        if (!res.ok) {
          // Mesmo tratamento do salvar: recusa de nome mora no campo (#3952).
          if (res.error === CODIGO_NOME_DE_AGENTE_EM_USO) {
            setErroDoServidorNoNome(t(NOME_DE_AGENTE_EM_USO));
            return;
          }
          const mensagem = res.message ?? `${t("Erro")}: ${res.error}`;
          setErroAoSalvar(mensagem);
          toast.error(mensagem);
          return;
        }
        toast.success(t("Agente criado."));
        router.push(`/app/ai/agents/${res.data!.agent_id}`);
      }
    } catch {
      const mensagem = isEdit
        ? t("Não foi possível salvar o rascunho. Tente novamente.")
        : t("Não foi possível criar o agente. Tente novamente.");
      setErroAoSalvar(mensagem);
      toast.error(mensagem);
    } finally {
      setSaving(false);
    }
  }

  async function handlePublish() {
    if (!isEdit || !rascunhoParaPublicar) return;
    const alvo = rascunhoParaPublicar;
    setPublishing(true);
    try {
      // A impressão é a do rascunho que a caixa mostrou: o servidor só publica
      // se a linha de agora ainda for aquela.
      const res = await publishAgentAction(
        props.agent.id,
        alvo.id,
        props.impressaoDoRascunho ?? "",
      );
      if (!res.ok) {
        if (res.error === RASCUNHO_MUDOU) {
          // Outra aba, outra pessoa ou um aplicativo conectado regravou o
          // rascunho. A caixa segue aberta e recarrega com o conteúdo novo.
          setRascunhoMudou(true);
          setImpressaoRecusada(props.impressaoDoRascunho ?? "");
          comecarAtualizacao(() => router.refresh());
          return;
        }
        toast.error(res.error === MODELO_FORA_DO_PLANO ? t(FRASE_DO_MODELO_FORA_DO_PLANO) : `${t("Falha ao publicar:")} ${res.error}`);
        // Como sempre foi: a falha fecha a caixa e fica no aviso do canto.
        setConfirmOpen(false);
        return;
      }
      toast.success(`v${alvo.version_number} ${t("publicada e ativa.")}`);
      setConfirmOpen(false);
      setRascunhoMudou(false);
      router.refresh();
    } finally {
      setPublishing(false);
    }
  }

  function handleReset() {
    // "Descartar" volta para o que está SALVO — que, logo depois de um
    // salvamento e antes do refresh, é o rascunho desta sessão e não a prop
    // antiga do servidor.
    setErroAoSalvar(null);
    setForm(salvoDaqui?.formulario ?? baseline);
  }

  const disabled = readOnly || saving || publishing;

  // Status badge
  const statusBadge = (() => {
    if (!isEdit) return <Badge variant="secondary">{t("Novo")}</Badge>;
    const pubN = props.published?.version_number;
    const draftN = props.draft?.version_number;
    if (pubN && draftN) {
      return (
        <Badge variant="secondary">
          {t("Publicado")} v{pubN} + {t("Rascunho")} v{draftN}
        </Badge>
      );
    }
    if (pubN) {
      // O rascunho anterior à publicada não abre nem publica — mas some da tela
      // sem explicação se ninguém o nomear, e aí o autor procura por um trabalho
      // que acha ter perdido. Ele continua no Histórico.
      const obsoleta = props.draftObsoleto?.version_number;
      return (
        <Badge
          variant="default"
          title={
            obsoleta
              ? `${t("O rascunho v")}${obsoleta}${t(" é anterior a esta versão e foi superado por ela — ele continua no Histórico.")}`
              : undefined
          }
        >
          {t("Publicado")} v{pubN}
          {obsoleta ? ` ${t("(rascunho v")}${obsoleta}${t(" superado)")}` : ""}
        </Badge>
      );
    }
    if (draftN)
      return (
        <Badge variant="outline">
          {t("Rascunho")} v{draftN}
        </Badge>
      );
    // Sem rascunho e sem publicada: o formulário abriu da última versão que
    // existiu (props.base), e não do texto padrão. Dizer isso é o que impede o
    // autor de achar que o prompt sumiu — e de salvar por cima achando que não.
    if (props.base) {
      return (
        <Badge variant="outline">
          {t("Pausado")} {t("· editando a v")}
          {props.base.version_number}
        </Badge>
      );
    }
    return <Badge variant="outline">{t("Sem versão")}</Badge>;
  })();

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-semibold tracking-tight">
              {isEdit ? props.agent.name : t("Novo agente")}
            </h2>
            {statusBadge}
          </div>
          {isEdit && props.agent.description ? (
            <p className="text-xs text-muted-foreground">{props.agent.description}</p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isEdit ? (
            <Button variant="outline" onClick={handleReset} disabled={!dirty || disabled}>
              {t("Descartar alterações")}
            </Button>
          ) : null}
          <Button onClick={handleSave} disabled={(!dirty && isEdit) || disabled || !isValid}>
            {saving ? t("Salvando…") : isEdit ? t("Salvar rascunho") : t("Criar agente")}
          </Button>
          {isEdit ? (
            <span title={publishBlockReason ?? undefined}>
              <Button
                variant="default"
                onClick={() => setConfirmOpen(true)}
                disabled={disabled || publishBlockReason !== null}
                aria-describedby={publishBlockReason ? ID_DO_MOTIVO_DO_PUBLICAR : undefined}
              >
                {publishing
                  ? t("Publicando…")
                  : rascunhoParaPublicar
                    ? `${t("Publicar v")}${rascunhoParaPublicar.version_number}`
                    : t("Publicar")}
              </Button>
            </span>
          ) : null}
        </div>
      </div>

      {erroAoSalvar ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {erroAoSalvar}
        </div>
      ) : null}

      {/*
        O MOTIVO NA TELA, não só no `title` (issue #951).

        O `title` do span acima continua ali para quem usa mouse, mas ele é
        hover: em tela de toque não existe, e um botão desabilitado nem entra na
        ordem do Tab — a explicação do bloqueio ficava inalcançável justamente
        para quem mais precisa dela. Aqui o MESMO motivo (`publishBlockReason`) é
        texto da tela, e o `aria-describedby` do botão o anuncia junto do rótulo.
      */}
      {isEdit && publishBlockReason ? (
        <p
          id={ID_DO_MOTIVO_DO_PUBLICAR}
          data-testid={ID_DO_MOTIVO_DO_PUBLICAR}
          role="status"
          aria-live="polite"
          className="-mt-2 text-xs text-muted-foreground"
        >
          {publishBlockReason}
        </p>
      ) : null}

      {/*
        NAVEGAÇÃO POR PAPEL (spec 16 §6). Um form só, um save só — os papéis são
        SEÇÕES, não telas separadas: separá-las em abas com save próprio faria o
        usuário publicar metade da configuração e criaria dois caminhos para o
        mesmo `ai_agent_versions`.

        Os rótulos dizem o que cada papel FAZ. "Conversador"/"Operador" é o nosso
        vocabulário interno; quem configura pensa em "quem fala com meu cliente" e
        "quem organiza minha casa".
      */}
      <div
        className="flex flex-wrap gap-1 border-b"
        role="tablist"
        aria-label={t("Papéis do agente")}
      >
        {(
          [
            ["conversa", t("Conversa com o cliente")],
            ["operacao", t("Organiza o sistema")],
            // O TERCEIRO PAPEL. O rótulo diz o que ele FAZ, como os outros dois:
            // "Segurança" é o nosso nome; quem configura quer saber o que é
            // conferido antes de a mensagem chegar ao cliente dele.
            ["seguranca", t("Confere antes de enviar")],
          ] as const
        ).map(([id, rotulo]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={papel === id}
            data-testid={`papel-${id}`}
            onClick={() => setPapel(id)}
            className={
              papel === id
                ? "border-b-2 border-foreground px-3 py-2 text-sm font-medium"
                : "border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
            }
          >
            {t(rotulo)}
          </button>
        ))}
      </div>

      {papel === "seguranca" ? <PainelDeSeguranca /> : null}

      {papel === "operacao" ? (
        <PainelDoOperador
          enabled={form.operator_enabled}
          onEnabledChange={(v) => patch({ operator_enabled: v })}
          model={form.operator_model}
          onModelChange={(v) => patch({ operator_model: v })}
          provider={form.provider}
          toolIds={form.operator_tool_ids}
          onToolIdsChange={(ids) => patch({ operator_tool_ids: ids })}
          modeloDoConversador={form.model}
          agentId={props.mode === "edit" ? props.agent.id : null}
          disabled={disabled}
        />
      ) : null}

      {/* Fica na aba de OPERAÇÃO e não na de conversa: é permissão de mexer em
          negócio, não de falar com cliente — a mesma separação que a spec 16
          impôs no resto da tela. */}
      {papel === "operacao" ? (
        <>
          {/*
            O PACOTE LIGADO SEM FUNIL MARCADO (issue #4118, saída 3).

            A ferramenta "Mover oportunidade de etapa" sozinha não move nada: quem
            diz DE QUAIS funis o agente pode mexer é a caixa abaixo. Quem liga
            "Vender e mover o funil" e não marca nenhum funil publica um agente que
            conversa e não organiza — e só descobre na hora de iniciar a campanha,
            com uma recusa em outra tela.

            AVISO, não bloqueio: é uma configuração legítima (agente que só
            conversa), e travar o Publicar por causa dela seria transformar uma
            escolha em erro. Por isso este parágrafo não entra em
            `publishBlockReason` nem em `isValid` — ele informa e some sozinho
            quando a primeira caixa é marcada.
          */}
          {form.operator_tool_ids.includes("crm_move_lead_stage") &&
          form.pipeline_ids.length === 0 ? (
            <p
              data-testid="aviso-vender-sem-funil"
              role="status"
              className="rounded-md border border-dashed border-amber-500/40 p-3 text-xs text-amber-700 dark:text-amber-400"
            >
              {t(
                'O pacote "Vender e mover o funil" está ligado, mas nenhum funil está marcado logo abaixo: o agente não vai poder mover negócio de funil nenhum, e uma campanha de Prospecção não inicia com ele assim. Não é bloqueio — dá para salvar e publicar agora e marcar o funil depois.',
              )}
            </p>
          ) : null}
          <FunisDoAgente
            funis={funis}
            arquivados={props.funisArquivadosMarcados}
            cobertura={props.cobertura}
            numeros={numerosDoAgente(
              [form.channel_session_id, ...(props.numerosDoRoteador ?? [])],
              props.channelSessions,
              props.funilDeEntradaPorNumero,
            )}
            value={form.pipeline_ids}
            onChange={(ids) => patch({ pipeline_ids: ids })}
            disabled={disabled}
          />
        </>
      ) : null}

      {papel === "conversa" ? (
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between rounded-md border p-3">
            <span className="text-sm font-medium">
              {modoAvancado ? t("Configuração avançada") : t("Configuração simples")}
            </span>
            <Button
              type="button"
              variant="outline"
              onClick={() => alterarModoAvancado(!modoAvancado)}
            >
              {modoAvancado ? t("Usar modo simples") : t("Abrir configurações avançadas")}
            </Button>
          </div>
          {!modoAvancado ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {temAjusteAvancado ? (
                <div
                  className="col-span-full rounded-md border border-amber-500/40 p-3 text-sm"
                  role="status"
                >
                  {t("Este agente tem ajustes avançados.")}{" "}
                  {t("Abra as configurações avançadas para conferir.")}
                </div>
              ) : null}
              {/* Erro num campo que o modo simples não mostra desliga o "Salvar"
                  sem motivo visível — então o motivo aparece aqui, com a porta. */}
              {Object.entries(validation).filter(
                ([campo]) => !["name", "system_prompt"].includes(campo),
              ).length > 0 ? (
                <div
                  className="col-span-full flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
                  role="alert"
                  data-testid="erro-em-campo-avancado"
                >
                  <span>
                    {
                      Object.entries(validation).find(
                        ([campo]) => !["name", "system_prompt"].includes(campo),
                      )?.[1]
                    }
                  </span>
                  {/* Desvio para consertar um campo, não preferência: não grava no
                      navegador, senão todo agente novo passaria a abrir no avançado. */}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setModoAvancado(true)}
                  >
                    {t("Abrir configurações avançadas")}
                  </Button>
                </div>
              ) : null}

              <Card className="space-y-3 p-4">
                <h3 className="text-sm font-medium">{t("Quem é")}</h3>
                <div className="space-y-1">
                  <Label htmlFor="simple-agent-name">{t("Nome")}</Label>
                  <Input
                    id="simple-agent-name"
                    value={form.name}
                    onChange={(e) => mudarNome(e.target.value)}
                    disabled={disabled}
                    maxLength={120}
                    aria-invalid={!!validation.name || !!erroDoServidorNoNome}
                    aria-describedby={erroDoServidorNoNome ? ID_DO_ERRO_DO_NOME : undefined}
                  />
                  {validation.name ? (
                    <p className="text-xs text-destructive">{validation.name}</p>
                  ) : null}
                  {erroDoNome}
                </div>
                <div className="space-y-1">
                  <Label htmlFor="simple-agent-description">{t("Descrição")}</Label>
                  <Textarea
                    id="simple-agent-description"
                    value={form.description}
                    onChange={(e) => patch({ description: e.target.value })}
                    disabled={disabled}
                    rows={2}
                    maxLength={2000}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="simple-channel-session">{t("Número conectado")}</Label>
                  <Select
                    value={form.channel_session_id || undefined}
                    onValueChange={(v) => patch({ channel_session_id: v })}
                    disabled={disabled}
                  >
                    <SelectTrigger id="simple-channel-session">
                      <SelectValue placeholder={t("Selecione um número")} />
                    </SelectTrigger>
                    <SelectContent>
                      {props.channelSessions.map((session) => (
                        <SelectItem key={session.id} value={session.id}>
                          {session.display_name}
                          {session.phone_number ? ` · ${session.phone_number}` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <AvisoDoModoDeTeste aviso={avisoDoCanal} podeConfigurar={!readOnly} />
                  {avisoSemNumero}
                </div>
              </Card>
              <AvisoSemOuvirAudio mostrar={props.semOuvirAudio === true} />
              {cartaoDoPrompt(t("Instruções"), t("Instruções do agente"))}
              <div className="space-y-4" data-testid="de-onde-tira-as-respostas">
                <h3 className="text-sm font-medium">{t("De onde tira as respostas")}</h3>
                <BasesDoAgente
                  materiais={materiais}
                  value={form.knowledge_source_ids}
                  onChange={(ids) => patch({ knowledge_source_ids: ids })}
                  agentId={props.mode === "edit" ? props.agent.id : undefined}
                  modoInicial={
                    props.mode === "edit" ? (props.agent.config ?? {}).knowledge_mode : undefined
                  }
                  consultaObrigatoriaInicial={
                    props.mode === "edit"
                      ? (props.agent.config ?? {}).consultar_base_sempre
                      : undefined
                  }
                  disabled={disabled}
                />
                {isEdit && !readOnly ? (
                  <ServidorExternoNoAtendimento
                    agentId={props.agent.id}
                    inicial={(props.agent.config ?? {}).mcp_externo_no_atendimento}
                    toolIds={form.tool_ids}
                    onChangeToolIds={(ids) => patch({ tool_ids: ids })}
                    disabled={disabled}
                    simples
                  />
                ) : null}
                {isEdit && !readOnly && props.mcpPorAgente === true ? (
                  <ServidoresMcpDoAgente
                    agentId={props.agent.id}
                    toolIds={form.tool_ids}
                    onChangeToolIds={(ids) => patch({ tool_ids: ids })}
                    disabled={disabled}
                    simples
                  />
                ) : null}
                {!isEdit ? (
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Depois de criar o agente, você escolhe aqui as ferramentas do seu sistema (MCP) que ele pode consultar.",
                    )}
                  </p>
                ) : null}
              </div>

              <Card className="space-y-3 p-4">
                <h3 className="text-sm font-medium">{t("Passar para uma pessoa")}</h3>
                <div className="flex items-center gap-2">
                  <Switch
                    id="simple-handoff-enabled"
                    checked={form.handoff_tool_enabled}
                    onCheckedChange={(v) => patch({ handoff_tool_enabled: v })}
                    disabled={disabled}
                  />
                  <Label htmlFor="simple-handoff-enabled">
                    {t("Permitir que o agente chame uma pessoa quando precisar")}
                  </Label>
                </div>
              </Card>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Two-column grid */}
      {/* Modo simples DESMONTA a grade avançada (não só esconde): senão o mesmo campo
          existiria duas vezes e os cartões de MCP teriam dois interruptores com estado próprio. */}
      {modoAvancado ? (
        <div className={papel === "conversa" ? "grid grid-cols-1 gap-4 lg:grid-cols-2" : "hidden"}>
          {/* COLUMN 1 */}
          <div className="space-y-4">
            {/* Identification */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("Quem é este agente")}</h3>
              <div className="space-y-1">
                <Label htmlFor="name">{t("Nome")}</Label>
                <Input
                  id="name"
                  value={form.name}
                  onChange={(e) => mudarNome(e.target.value)}
                  disabled={disabled}
                  maxLength={120}
                  aria-invalid={!!validation.name || !!erroDoServidorNoNome}
                  aria-describedby={erroDoServidorNoNome ? ID_DO_ERRO_DO_NOME : undefined}
                />
                {validation.name ? (
                  <p className="text-xs text-destructive">{validation.name}</p>
                ) : null}
                {erroDoNome}
              </div>
              <div className="space-y-1">
                <Label htmlFor="description">{t("Descrição")}</Label>
                <Textarea
                  id="description"
                  value={form.description}
                  onChange={(e) => patch({ description: e.target.value })}
                  disabled={disabled}
                  rows={2}
                  maxLength={2000}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="priority">{t("Ordem de preferência (0 a 1000)")}</Label>
                <Input
                  id="priority"
                  type="number"
                  min={0}
                  max={1000}
                  step={1}
                  value={form.priority}
                  onChange={(e) => patch({ priority: Number(e.target.value) })}
                  disabled={disabled}
                  aria-invalid={!!validation.priority}
                />
                {validation.priority ? (
                  <p className="text-xs text-destructive">{validation.priority}</p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Quando mais de um agente puder atender a mesma conversa, o de número maior tenta primeiro. Se você só tem um agente, pode deixar como está.",
                  )}
                </p>
              </div>
            </Card>

            {/* Provider + credential + model */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("A inteligência que ele usa")}</h3>
              <div className="space-y-1">
                <Label htmlFor="provider">{t("Empresa de inteligência artificial")}</Label>
                <Select
                  value={form.provider}
                  onValueChange={(v) => changeProvider(v as Provider)}
                  disabled={disabled}
                >
                  <SelectTrigger id="provider">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/*
                    Derivado de PROVEDORES, nunca escrito à mão: esta lista tinha
                    três itens fixos enquanto o sistema executava quatro, e a
                    OpenRouter — a opção [1] do instalador — não aparecia. Um
                    agente publicado nela abria com o campo em BRANCO, porque
                    nenhum item casava com o valor, e o primeiro save silencioso
                    trocava o provedor do dono por outro.
                  */}
                    {/*
                    Só o que a instalação oferece — mais o provedor já gravado,
                    para o campo não abrir em branco (o mesmo defeito acima); a
                    gravação é que recusa um desligado.
                  */}
                    {PROVEDORES.filter(
                      (p) =>
                        (props.provedoresOferecidos ?? SEM_A_ASSINATURA).includes(p.id) ||
                        p.id === form.provider,
                    ).map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.rotulo}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <ModelPicker
                provider={form.provider}
                value={form.model}
                onChange={(modelId) => patch({ model: modelId })}
                disabled={disabled}
                id="model"
              />
              {validation.model ? (
                <p className="text-xs text-destructive">{validation.model}</p>
              ) : null}

              <CredentialPicker
                provider={form.provider}
                credentials={props.credentials}
                value={form.credential_id}
                onChange={(id) => patch({ credential_id: id })}
                disabled={disabled}
                id="credential_id"
                instalacaoTemChave={(props.provedoresDaInstalacao ?? []).includes(form.provider)}
              />
              {validation.credential_id ? (
                <p className="text-xs text-destructive">{validation.credential_id}</p>
              ) : null}
              {cred && credSt && credSt !== "validated" ? (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {t("Credencial selecionada está com status")} {t(STATUS_LABEL[credSt])}
                  {t(". Publish bloqueado até validar.")}
                </p>
              ) : null}
              <AvisoSemOuvirAudio mostrar={props.semOuvirAudio === true} />
            </Card>

            {/* WhatsApp session */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("Por qual número ele atende")}</h3>
              {props.routerMembership && (
                <div className="flex items-start gap-2 rounded-md bg-accent-soft p-3 text-xs text-text-muted">
                  <Info className="mt-0.5 shrink-0" aria-hidden />
                  <p>
                    {t("Este agente é acionado pelo roteador")}{" "}
                    <Link
                      href={`/app/ai/routers/${props.routerMembership.routerId}`}
                      className="font-medium underline underline-offset-2"
                    >
                      «{props.routerMembership.routerName}»
                    </Link>{" "}
                    {t(
                      "— a publicação usa o canal do roteador, sem número próprio neste especialista.",
                    )}
                  </p>
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="channel_session_id">{t("Número conectado")}</Label>
                <Select
                  value={form.channel_session_id || undefined}
                  onValueChange={(v) => patch({ channel_session_id: v })}
                  disabled={disabled}
                >
                  <SelectTrigger id="channel_session_id">
                    <SelectValue placeholder={t("Selecione um número")} />
                  </SelectTrigger>
                  <SelectContent>
                    {props.channelSessions.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {/*
                        O estado vinha CRU daqui — a opção lia "org_2dd5e6ea ·
                        STARTING", juntando o identificador interno da sessão com
                        o enum em inglês do banco. O nome agora nunca é o
                        identificador (ver `nomeDoCanal`), e o estado passa pela
                        mesma tradução que a tela de Conexões usa.
                      */}
                        {s.display_name}
                        {s.phone_number ? ` · ${s.phone_number}` : ""} ·{" "}
                        {rotuloDoEstadoDoCanal(s.status, t)}
                      </SelectItem>
                    ))}
                    {props.channelSessions.length === 0 ? (
                      <SelectItem value="__none__" disabled>
                        {t("Nenhum número conectado")}
                      </SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
                <AvisoDoModoDeTeste aviso={avisoDoCanal} podeConfigurar={!readOnly} />
                {avisoSemNumero}
              </div>
            </Card>

            {/* Limits */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("Freios de segurança")}</h3>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="max_steps">{t("Ações por atendimento (1 a 25)")}</Label>
                  <Input
                    id="max_steps"
                    type="number"
                    min={1}
                    max={25}
                    value={form.max_steps}
                    onChange={(e) => patch({ max_steps: Number(e.target.value) })}
                    disabled={disabled}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="token_budget">{t("Volume de texto por atendimento")}</Label>
                  <Input
                    id="token_budget"
                    type="number"
                    min={1000}
                    max={500000}
                    step={1000}
                    value={form.token_budget}
                    onChange={(e) => patch({ token_budget: Number(e.target.value) })}
                    disabled={disabled}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cost_budget_cents">
                    {t("Custo máximo por atendimento (centavos)")}
                  </Label>
                  <Input
                    id="cost_budget_cents"
                    type="number"
                    min={1}
                    max={10000}
                    value={form.cost_budget_cents}
                    onChange={(e) => patch({ cost_budget_cents: Number(e.target.value) })}
                    disabled={disabled}
                    aria-describedby="cost_budget_cents_ajuda"
                  />
                  <p id="cost_budget_cents_ajuda" className="text-xs text-muted-foreground">
                    {t(
                      "Com o padrão, 50, o sistema só avisa na Central quando um atendimento passa do valor. Com outro número, a IA para ao chegar nele.",
                    )}
                  </p>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="history_message_window">
                    {t("Mensagens anteriores que ele lê")}
                  </Label>
                  <Input
                    id="history_message_window"
                    type="number"
                    min={0}
                    max={200}
                    value={form.history_message_window}
                    onChange={(e) => patch({ history_message_window: Number(e.target.value) })}
                    disabled={disabled}
                  />
                </div>
                <div className="col-span-2 space-y-1">
                  <Label htmlFor="history_token_window">
                    {t("Tamanho máximo desse histórico")}
                  </Label>
                  <Input
                    id="history_token_window"
                    type="number"
                    min={0}
                    max={50000}
                    step={500}
                    value={form.history_token_window}
                    onChange={(e) => patch({ history_token_window: Number(e.target.value) })}
                    disabled={disabled}
                  />
                </div>
                {props.gatilhoDaCompaction !== undefined &&
                  form.history_message_window >= props.gatilhoDaCompaction && (
                    <p className="col-span-2 text-xs text-amber-700 dark:text-amber-400">
                      {t(
                        "A partir de {n} mensagens, o resumo automático da conversa pode rodar a cada resposta: são duas chamadas a mais ao modelo antes de responder, e a resposta demora mais. Só chegam a esse ponto as conversas com mensagens suficientes, porque o tamanho máximo do histórico também corta as mais antigas. Para evitar, use um número menor.",
                      ).replace("{n}", String(props.gatilhoDaCompaction))}
                    </p>
                  )}
                <div className="col-span-2 space-y-1">
                  <Label htmlFor="inbound_debounce_ms">
                    {t("Esperar antes de responder (segundos)")}
                  </Label>
                  <Input
                    id="inbound_debounce_ms"
                    type="number"
                    min={0}
                    max={60}
                    step={1}
                    placeholder={t("Vazio = padrão da instalação")}
                    value={
                      form.inbound_debounce_ms === null
                        ? ""
                        : String(Math.round(form.inbound_debounce_ms / 1000))
                    }
                    onChange={(e) => {
                      const raw = e.target.value;
                      // Vazio = usa a env da instalação (campo null). A UI fala em
                      // SEGUNDOS; o banco e o worker falam em ms (conversão aqui,
                      // num ponto só). Teto de 60s no campo espelha o do worker.
                      patch({
                        inbound_debounce_ms:
                          raw === ""
                            ? null
                            : Math.round(Math.max(0, Math.min(60, Number(raw))) * 1000),
                      });
                    }}
                    disabled={disabled}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Mensagens do mesmo contato dentro desse tempo viram uma resposta só. Vazio usa a janela padrão da instalação (máximo 60 segundos).",
                    )}
                  </p>
                </div>
                <div className="col-span-2 space-y-1">
                  <Label htmlFor="reply_min_interval_ms">
                    {t("Pausa entre uma resposta e a próxima (segundos)")}
                  </Label>
                  <Input
                    id="reply_min_interval_ms"
                    type="number"
                    min={0}
                    max={600}
                    step={1}
                    placeholder={t("Vazio = sem pausa")}
                    value={
                      form.reply_min_interval_ms === null
                        ? ""
                        : String(Math.round(form.reply_min_interval_ms / 1000))
                    }
                    onChange={(e) => {
                      const raw = e.target.value;
                      // Vazio = sem pausa (campo null). A UI fala em SEGUNDOS; o
                      // banco e o worker falam em ms (conversão aqui, num ponto só).
                      // Teto de 600s no campo espelha o da validação e do worker.
                      patch({
                        reply_min_interval_ms:
                          raw === ""
                            ? null
                            : Math.round(Math.max(0, Math.min(600, Number(raw))) * 1000),
                      });
                    }}
                    disabled={disabled}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Depois que a IA responde uma conversa, ela só responde de novo depois desse tempo. O que o cliente escrever nesse meio-tempo é respondido junto. Vazio ou 0 = sem pausa (máximo 600 segundos).",
                    )}
                  </p>
                </div>
              </div>
            </Card>
          </div>

          {/* COLUMN 2 */}
          <div className="space-y-4">
            {cartaoDoPrompt(t("As instruções dele"))}

            {/* Estilo de resposta (split de mensagens — Onda 4) */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("Estilo de resposta")}</h3>
              <div className="flex items-center gap-2">
                <Switch
                  id="split_messages"
                  checked={form.split_messages}
                  onCheckedChange={(v) => patch({ split_messages: v })}
                  disabled={disabled}
                />
                <Label htmlFor="split_messages">
                  {t("Responder em várias mensagens curtas (como uma pessoa digita)")}
                </Label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Em vez de um bloco único, a resposta sai em bolhas separadas, espaçadas pelo mesmo ritmo anti-banimento do envio. O agente também é instruído a escrever em parágrafos curtos.",
                )}
              </p>
              {form.split_messages ? (
                <div className="space-y-1">
                  <Label htmlFor="split_max_chars">{t("Tamanho máximo por bolha (80–4000)")}</Label>
                  <Input
                    id="split_max_chars"
                    type="number"
                    min={80}
                    max={4000}
                    step={20}
                    value={form.split_max_chars}
                    onChange={(e) => patch({ split_max_chars: Number(e.target.value) })}
                    disabled={disabled}
                    aria-invalid={!!validation.split_max_chars}
                  />
                  {validation.split_max_chars ? (
                    <p className="text-xs text-destructive">{validation.split_max_chars}</p>
                  ) : null}
                </div>
              ) : null}
            </Card>

            {/* Voz (plano de voz, Fase 7) */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("Responder falando")}</h3>
              <div className="flex items-center gap-2">
                <Switch
                  id="voz_enabled"
                  checked={form.voz_enabled}
                  onCheckedChange={(v) => patch({ voz_enabled: v })}
                  disabled={disabled}
                />
                <Label htmlFor="voz_enabled">{t("Enviar nota de voz, não só texto")}</Label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Precisa de uma credencial do ElevenLabs cadastrada e de uma voz escolhida em Agente de IA → Provedores. Sem os dois, o agente continua respondendo em texto — ligar aqui não quebra nada.",
                )}
              </p>
              {form.voz_enabled && channelSession?.enviaNotaDeVoz === false ? (
                <p
                  className="text-xs text-amber-700 dark:text-amber-400"
                  data-testid="voz-canal-sem-nota"
                >
                  {t(
                    "O canal escolhido não recebe nota de voz da IA (como o Facebook e o Telegram). Nele, o agente responde em texto.",
                  )}
                </p>
              ) : null}
              {form.voz_enabled ? (
                <div className="space-y-1">
                  <Label htmlFor="voz_quando">{t("Quando falar")}</Label>
                  <Select
                    value={form.voz_quando}
                    onValueChange={(v) => patch({ voz_quando: v as FormState["voz_quando"] })}
                    disabled={disabled}
                  >
                    <SelectTrigger id="voz_quando">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="espelhar">
                        {t("Só quando o cliente mandar áudio")}
                      </SelectItem>
                      <SelectItem value="quando_pede">
                        {t("Quando o cliente mandar ou pedir áudio")}
                      </SelectItem>
                      <SelectItem value="agente_decide">
                        {t("O agente decide quando falar")}
                      </SelectItem>
                      <SelectItem value="sempre">{t("Sempre")}</SelectItem>
                      <SelectItem value="nunca">
                        {t("Nunca (desligado, sem apagar a configuração)")}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  {form.voz_quando === "quando_pede" ? (
                    <p className="text-xs text-muted-foreground">
                      {t(
                        "Responde em áudio quando o cliente manda áudio, pede áudio por escrito ou avisa que não consegue ler. Quem pede para continuar no texto segue recebendo texto.",
                      )}
                    </p>
                  ) : null}
                  {form.voz_quando === "agente_decide" ? (
                    <p className="text-xs text-muted-foreground">
                      {t(
                        "O agente escolhe a cada resposta: fala em explicações, acolhimento e respostas a áudio; responde em texto em links, números para copiar, saudações e confirmações curtas. Quem manda áudio continua recebendo áudio.",
                      )}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {form.voz_enabled && form.voz_quando === "agente_decide" ? (
                <div className="space-y-1">
                  <Label htmlFor="voz_max_por_conversa">
                    {t("Máximo de notas de voz por conversa em 24 horas")}
                  </Label>
                  <Input
                    id="voz_max_por_conversa"
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    placeholder={t("Vazio = sem máximo")}
                    value={form.voz_max_por_conversa ?? ""}
                    onChange={(e) => {
                      const raw = e.target.value;
                      patch({
                        voz_max_por_conversa:
                          raw === "" ? null : Math.max(1, Math.min(100, Math.round(Number(raw)))),
                      });
                    }}
                    disabled={disabled}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Conta só as notas que o agente escolheu mandar. Passado o máximo (de 1 a 100), ele responde em texto. Quem manda áudio continua recebendo áudio.",
                    )}
                  </p>
                </div>
              ) : null}
            </Card>

            {/* A voz DESTE agente (#4228): grava em `ai_agents.config.voz_voice_id`,
              por isso só em edição — como o limiar de sentimento logo abaixo. */}
            {isEdit && (
              <VozDoAgente
                agentId={props.agent.id}
                inicial={(props.agent.config ?? {}).voz_voice_id}
                disabled={disabled}
              />
            )}

            {/* Capacidades */}
            <Card className="space-y-2 p-4">
              <h3 className="text-sm font-medium">{t("O que o agente pode fazer")}</h3>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Ligue por jornada de trabalho. O agente só consegue fazer o que estiver ligado aqui — e o que estiver ligado, ele fará sozinho durante o atendimento.",
                )}
              </p>
              <ToolPicker
                value={form.tool_ids}
                onChange={(ids) => patch({ tool_ids: ids })}
                disabled={disabled}
              />
              {validation.tool_ids ? (
                <p className="text-xs text-destructive">{validation.tool_ids}</p>
              ) : null}
            </Card>

            {/* O acervo que este assistente consulta (0181). O MODO de leitura
              (#4358) é `config` do agente: grava por PATCH imediato, como o
              limiar de sentimento — por isso o cartão só recebe o id em
              edição. */}
            <BasesDoAgente
              materiais={materiais}
              value={form.knowledge_source_ids}
              onChange={(ids) => patch({ knowledge_source_ids: ids })}
              agentId={props.mode === "edit" ? props.agent.id : undefined}
              modoInicial={
                props.mode === "edit" ? (props.agent.config ?? {}).knowledge_mode : undefined
              }
              consultaObrigatoriaInicial={
                props.mode === "edit" ? (props.agent.config ?? {}).consultar_base_sempre : undefined
              }
              disabled={disabled}
            />

            {/* As skills que este assistente usa (9107) */}
            <SkillsDoAgente
              skills={skills}
              value={form.skill_names}
              onChange={(nomes) => patch({ skill_names: nomes })}
              disabled={disabled}
            />

            {/* Triggers */}
            <Card className="space-y-2 p-4">
              <h3 className="text-sm font-medium">{t("Quando ele entra em ação")}</h3>
              <TriggerEditor
                value={form.trigger_config}
                onChange={(v) => patch({ trigger_config: v })}
                disabled={disabled}
                organizationTimezone={props.organizationTimezone}
                funis={props.funis}
              />
            </Card>

            {/* Ver as fotos que o cliente envia (9108). O custo vai escrito ao lado
              porque é ele que decide: cada foto descrita é uma chamada paga. */}
            <Card className="space-y-2 p-4">
              <h3 className="text-sm font-medium">{t("Fotos que o cliente envia")}</h3>
              <div className="flex items-center gap-2">
                <Switch
                  id="image_vision_enabled"
                  checked={form.image_vision_enabled}
                  onCheckedChange={(v) => patch({ image_vision_enabled: v })}
                  disabled={disabled}
                />
                <Label htmlFor="image_vision_enabled">
                  {t("Ver as fotos que o cliente envia")}
                </Label>
              </div>
              <p className="text-xs text-muted-foreground" data-testid="visao-de-foto-ajuda">
                {t(
                  "Ligado, o agente entende o que a foto mostra: cada foto descrita é uma chamada paga a um modelo de IA com visão. Desligado, ele sabe que chegou uma foto, mas não vê o que ela mostra, e pode pedir ao cliente que conte. PDF não muda com esta opção: o texto do PDF é tirado no próprio servidor, sem chamada a modelo.",
                )}
              </p>
            </Card>

            {/* Handoff */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("Passar para uma pessoa")}</h3>
              <div className="flex items-center gap-2">
                <Switch
                  id="handoff_tool_enabled"
                  checked={form.handoff_tool_enabled}
                  onCheckedChange={(v) => patch({ handoff_tool_enabled: v })}
                  disabled={disabled}
                />
                <Label htmlFor="handoff_tool_enabled">
                  {t("Deixar o agente chamar uma pessoa quando perceber que não é caso dele")}
                </Label>
              </div>
              {/* A chave por ASSUNTO JURÍDICO (#2097, #2156): irmã da de cima,
                mas com efeito diferente — ela NÃO remove a ferramenta, só troca
                a descrição que mandava passar em "questão jurídica". Por isso
                ela fica DESABILITADA quando a de cima está desligada: sem a
                ferramenta não há descrição nenhuma para trocar. Só admin mexe
                (toda escrita de versão exige admin), e o pedido explícito de
                pessoa continua passando dos dois lados. */}
              <div className="flex items-center gap-2">
                <Switch
                  id="handoff_legal_enabled"
                  checked={form.handoff_legal_enabled}
                  onCheckedChange={(v) => patch({ handoff_legal_enabled: v })}
                  disabled={disabled || !form.handoff_tool_enabled}
                />
                <Label
                  htmlFor="handoff_legal_enabled"
                  className={form.handoff_tool_enabled ? undefined : "text-muted-foreground"}
                >
                  {t(
                    "Passar para uma pessoa quando o cliente falar de assunto jurídico (Procon, advogado, processo)",
                  )}
                </Label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Desligue se assunto jurídico é o trabalho normal deste agente. Quem pede para falar com uma pessoa continua sendo passado.",
                )}
              </p>
              <HandoffKeywordsInput
                value={form.handoff_keywords}
                onChange={(v) => patch({ handoff_keywords: v })}
                disabled={disabled}
              />
            </Card>

            {/* A FRASE que o cliente lê quando a conversa é passada para uma pessoa
              (#3725; tela no #3816). Salva em `ai_agents.config.aviso_de_handoff`
              — a chave que o `agentConfigPatchSchema` descartava, e por isso só se
              configurava por SQL. Só em edição, como o cartão dos comandos do
              celular: sem agente gravado não há id para o PATCH. */}
            {isEdit && (
              <FraseDoAviso
                agentId={props.agent.id}
                inicial={(props.agent.config ?? {}).aviso_de_handoff}
                disabled={disabled}
              />
            )}

            {/* O OUTRO caminho para uma pessoa: o clima fechado
              (`ai.sentiment_alert`, em `workers/ai-sentiment-worker.ts`).
              Mesma chave que o worker já lia, agora com porta pública — issue
              #2209. Grava em `ai_agents.config.sentiment_threshold`, por isso
              só em edição, como o cartão dos comandos do celular. */}
            {isEdit && (
              <LimiarDeSentimento
                agentId={props.agent.id}
                inicial={(props.agent.config ?? {}).sentiment_threshold}
                disabled={disabled}
              />
            )}

            {/* Casos humanos */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("Pedir ajuda sem sair da conversa")}</h3>
              <div className="flex items-center gap-2">
                <Switch
                  id="cases_enabled"
                  className="scroll-mt-28"
                  checked={form.cases_enabled}
                  onCheckedChange={(v) => patch({ cases_enabled: v })}
                  disabled={disabled}
                />
                <Label htmlFor="cases_enabled">
                  {t("Deixar o agente pedir uma tarefa a alguém e seguir conversando")}
                </Label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Diferente de passar a conversa: aqui o agente continua atendendo. Quando esbarra em algo que só uma pessoa resolve — aprovar um desconto, por exemplo — ele abre um pedido interno e retoma assim que for respondido.",
                )}
              </p>
            </Card>

            {/* Propostas comerciais */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("Propostas comerciais")}</h3>
              <div className="flex items-center gap-2">
                <Switch
                  id="proposal_ai_draft_enabled"
                  checked={form.proposal_ai_draft_enabled}
                  onCheckedChange={(v) => patch({ proposal_ai_draft_enabled: v })}
                  disabled={disabled}
                />
                <Label htmlFor="proposal_ai_draft_enabled">
                  {t("Deixar o agente rascunhar uma proposta quando o cliente pedir orçamento")}
                </Label>
              </div>
            </Card>

            {/* Follow-up */}
            <Card className="space-y-3 p-4">
              <h3 className="text-sm font-medium">{t("Follow-up")}</h3>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Retomar sozinho quem parou de responder, para o interessado não sumir sem ninguém perceber.",
                )}
              </p>
              <div className="flex items-center gap-2">
                <Switch
                  id="callback_enabled"
                  checked={form.followup.callback_enabled}
                  onCheckedChange={(v) =>
                    patch({ followup: { ...form.followup, callback_enabled: v } })
                  }
                  disabled={disabled}
                />
                <Label htmlFor="callback_enabled">
                  {t("Permitir que o agente marque novos retornos por conta própria")}
                </Label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Desligar impede novos retornos prometidos pelo agente. Os fluxos configurados abaixo e a consulta ou o cancelamento de retornos existentes continuam disponíveis.",
                )}
              </p>
              <div className="flex items-center gap-2">
                <Switch
                  id="followup_enabled"
                  checked={form.followup.enabled}
                  onCheckedChange={(v) => patch({ followup: { ...form.followup, enabled: v } })}
                  disabled={disabled}
                />
                <Label htmlFor="followup_enabled">
                  {t("Habilitar gatilhos automáticos de follow-up")}
                </Label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Os fluxos abaixo só entram em ação para um cliente se este agente estiver publicado com follow-up habilitado.",
                )}
              </p>
              <FollowupWindowEditor
                value={form.followup.send_window ?? null}
                onChange={(send_window) => patch({ followup: { ...form.followup, send_window } })}
                disabled={disabled || !form.followup.enabled}
              />
              {/*
              #3813 — o SELETOR que faltava: o disparo já lia
              `followup.quando_ha_compromisso` (`lib/agenda/
              escolha-no-envio.ts`), mas não havia onde escolhê-la aqui, então
              todo follow-up adiava para sempre. A mesma tela do passo de
              automação, no mesmo lugar em que `send_window` mora — é a
              configuração publicada que o worker lê.

              Grava SEMPRE a chave, inclusive `adiar`: o PATCH da versão funde
              o `followup` (`{...existing, ...patch}`), então omitir o padrão
              não apagaria a escolha anterior — quem voltasse de "enviar" para
              "adiar" ficaria preso em "enviar".
            */}
              <EscolhaQuandoHaCompromisso
                escolha={lerEscolhaNoEnvio(form.followup)}
                onChange={(quando_ha_compromisso: EscolhaNoEnvio) =>
                  patch({ followup: { ...form.followup, quando_ha_compromisso } })
                }
                disabled={disabled || !form.followup.enabled}
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  "Vale para todos os fluxos de follow-up deste agente. Cada passo de automação tem a escolha própria.",
                )}
              </p>
              <FollowupFlowPicker
                value={form.followup.flow_pointer_ids}
                onChange={(ids) => patch({ followup: { ...form.followup, flow_pointer_ids: ids } })}
                disabled={disabled}
              />
            </Card>

            {/* Comandos pelo celular (`#on`/`#off`, C-076). Salva em
              `ai_agents.config.aceita_comandos_celular`. */}
            {isEdit && (
              <ComandosDoCelular
                agentId={props.agent.id}
                inicial={(props.agent.config ?? {}).aceita_comandos_celular}
                disabled={disabled}
              />
            )}

            {/* Servidor MCP externo no atendimento (#2147). Só admin vê e
              grava; salva em `ai_agents.config.mcp_externo_no_atendimento`.
              A ESCOLHA das ferramentas do servidor (#3586) vai para o
              `tool_ids` da versão, pelo mesmo salvar do resto do formulário —
              por isso o cartão recebe o valor e o setter do formulário, como o
              `ToolPicker` acima. */}
            {isEdit && !readOnly && modoAvancado && (
              <ServidorExternoNoAtendimento
                agentId={props.agent.id}
                inicial={(props.agent.config ?? {}).mcp_externo_no_atendimento}
                toolIds={form.tool_ids}
                onChangeToolIds={(ids) => patch({ tool_ids: ids })}
                disabled={disabled}
              />
            )}

            {/* Servidores MCP DO AGENTE (migration 9095): N servidores, cada um
              com o seu modo de autenticação — inclusive OAuth em que cada
              cliente autoriza a própria conta. A escolha das ferramentas vai
              para o `tool_ids` da versão, pelo mesmo salvar do formulário.
              Módulo opcional desligado de fábrica (doc 252). */}
            {isEdit && !readOnly && modoAvancado && props.mcpPorAgente === true && (
              <ServidoresMcpDoAgente
                agentId={props.agent.id}
                toolIds={form.tool_ids}
                onChangeToolIds={(ids) => patch({ tool_ids: ids })}
                disabled={disabled}
              />
            )}
          </div>
        </div>
      ) : null}

      {chegada && (
        <RolagemDeChegada {...chegada} esperando={catalogoChegando} aoTerminar={terminarChegada} />
      )}

      {/* Publish dialog */}
      {isEdit && props.draft ? (
        <PublishConfirmDialog
          open={confirmOpen}
          onOpenChange={(aberta) => {
            setConfirmOpen(aberta);
            if (!aberta) setRascunhoMudou(false);
          }}
          draft={props.draft}
          published={props.published}
          onConfirm={handlePublish}
          isPending={publishing}
          nomes={nomesParaACaixaDePublicar(
            {
              materiais,
              funis,
              funisArquivados: props.funisArquivadosMarcados ?? [],
              fluxos: props.fluxosCitados ?? [],
              canais: props.channelSessions,
              credenciais: props.credentials,
              capacidades: catalogoDeFerramentas.data?.tools ?? [],
            },
            t,
          )}
          nomesIncompletos={props.citadosIncompletos}
          rascunhoMudou={rascunhoMudou}
          rascunhoChegando={atualizando}
        />
      ) : null}
    </div>
  );
}

/**
 * Os números que este assistente atende, para o aviso do funil de entrada
 * (#4940): o número escolhido no formulário (vale na hora, antes de salvar) e os
 * dos roteadores ativos que levam conversa a ele. Sem o mapa de funis de entrada, devolve
 * `undefined` e o aviso fica na régua antiga (só o funil padrão).
 */
function numerosDoAgente(
  ids: Array<string | null | undefined>,
  canais: ChannelSessionLite[],
  funilDeEntradaPorNumero: Record<string, string | null> | undefined,
): NumeroDoAgente[] | undefined {
  if (!funilDeEntradaPorNumero) return undefined;
  const unicos = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  // Só números vivos (a lista oferecível já exclui arquivado): número arquivado
  // não recebe conversa nova.
  return unicos.flatMap((id) => {
    const canal = canais.find((c) => c.id === id);
    if (!canal) return [];
    return [
      {
        id,
        nome: `${canal.display_name}${canal.phone_number ? ` · ${canal.phone_number}` : ""}`,
        funilDeEntradaId: funilDeEntradaPorNumero[id] ?? null,
      },
    ];
  });
}
