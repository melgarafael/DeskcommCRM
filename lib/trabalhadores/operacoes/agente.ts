import { z } from "zod";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { lerModoDeConhecimento } from "@/lib/agent-engine/agent/modo-de-conhecimento";
import { aplicarConfiguracoes, QUANDO_VOZ } from "@/lib/ai/agents/configuracao-do-rascunho";
import { ferramentasInvalidas } from "@/lib/ai/agents/edicao";
import { aplicarEdicaoNoPrompt, PROMPT_MAX, PROMPT_MIN } from "@/lib/ai/agents/editar-prompt";
import { codigoDoEscopo, validarEscopoDaVersao } from "@/lib/ai/agents/escopo";
import { impressaoDaVersao } from "@/lib/ai/agents/impressao-da-versao";
import { linhaDoRascunhoClonado, VERSION_COLUMNS, type LinhaDaVersao } from "@/lib/ai/agents/linha-da-versao";
import { textoEstavel } from "@/lib/ai/agents/mesmo-rascunho";
import { publicarConferido } from "@/lib/ai/agents/publicar-conferido";
import { PROVIDERS } from "@/lib/ai/agents/validation";
import { versaoForaDoPlano } from "@/lib/ai/modelos-do-plano/regra";
import { FRASE_DO_MODELO_FORA_DO_PLANO, MODELO_FORA_DO_PLANO } from "@/lib/ai/modelos-do-plano/vocabulario";
import { ApiError } from "@/lib/api/types";

import { conferirContato } from "./contato-no-texto";
import { idDoItem, itemPrevisto, lerLinha, somarEfeitos } from "./crm-comum";
import { conferirMateriais, impedimentosDosMateriais, materiaisSchema, operacaoMontar, operacaoMontarSchema, type OperacaoMontar } from "./montar";
import type {
  Conferencia, CtxOperacao, Impedimento, ItemDaProposta, Operacao, Previsao, PropostaGravada, Recibo,
} from "./tipos";

/** Copiados com a versão, mas fora da linha do rascunho clonado. */
const SO_NA_COPIA = ["reserve_provider", "reserve_model", "multimodal_input", "video_frames_enabled"] as const;
type SoNaCopia = Partial<Record<(typeof SO_NA_COPIA)[number], string | boolean | null>>;
type VersaoLida = LinhaDaVersao & SoNaCopia & { id: string; agent_id: string; version_number: number };
interface AgenteLido {
  id: string;
  name: string;
  archived_at: string | null;
  published_version_id: string | null;
  config: unknown;
}

/** O que precisa continuar igual entre a prévia e a publicação. Entra na impressão da proposta. */
interface BaseDoAgente {
  versao_publicada: string;
  /** Versão copiada para a nova. */
  copiar_de: string;
  /** O número que o agente atende hoje vai junto: mudança nenhuma daqui troca de WhatsApp. */
  canal: string | null;
  impressao_da_nova: string;
}

const lerAgente = (ctx: CtxOperacao, id: string) =>
  lerLinha<AgenteLido>(ctx, "ai_agents", id, "id, name, archived_at, published_version_id, config");

async function lerVersao(ctx: CtxOperacao, agentId: string, id: string): Promise<VersaoLida | null> {
  const versao = await lerLinha<VersaoLida>(ctx, "ai_agent_versions", id, `${VERSION_COLUMNS}, multimodal_input, video_frames_enabled`);
  return versao?.agent_id === agentId ? versao : null;
}

/** Só os campos que mudam, dos dois lados. */
function diferenca(de: LinhaDaVersao & SoNaCopia, para: LinhaDaVersao & SoNaCopia) {
  const antes: Record<string, unknown> = {};
  const depois: Record<string, unknown> = {};
  const linha = (v: LinhaDaVersao & SoNaCopia): Record<string, unknown> => ({
    ...linhaDoRascunhoClonado(v), ...Object.fromEntries(SO_NA_COPIA.map((c) => [c, v[c]])),
  });
  const [a, b] = [linha(de), linha(para)];
  for (const campo of Object.keys(b)) {
    if (textoEstavel(a[campo] ?? null) === textoEstavel(b[campo] ?? null)) continue;
    antes[campo] = a[campo] ?? null;
    depois[campo] = b[campo] ?? null;
  }
  return { antes, depois };
}

/** O que já está no ar e o que a versão antiga dizia: voltar uma versão não traz contato novo. */
const textosDaVersao = (...versoes: VersaoLida[]) => versoes.map((v) => v.system_prompt).join("\n");

/** O agente e a versão no ar, ou o que impede mexer nele. A primeira publicação é ato de pessoa. */
async function agenteNoAr(ctx: CtxOperacao, agentId: string) {
  const agente = await lerAgente(ctx, agentId);
  const publicada = agente?.published_version_id ? await lerVersao(ctx, agentId, agente.published_version_id) : null;
  if (!agente || agente.archived_at) return { recusa: "agente_nao_encontrado" } as const;
  if (!publicada) return { recusa: "agente_sem_versao_publicada" } as const;
  return { agente, publicada } as const;
}

async function preverVersao<C>(
  ctx: CtxOperacao,
  conteudo: C,
  alvo: { agente: AgenteLido; publicada: VersaoLida; copiarDe: VersaoLida; nova: LinhaDaVersao },
): Promise<Previsao<C>> {
  const { agente, publicada, copiarDe, nova } = alvo;
  const impedimentos: Impedimento[] = [];
  const { antes, depois } = diferenca(publicada, nova);
  if (Object.keys(depois).length === 0) impedimentos.push({ codigo: "ja_esta_assim" });
  const invalidas = ferramentasInvalidas(nova.tool_ids);
  if (invalidas.length > 0) impedimentos.push({ codigo: "tool_id_invalid", detalhe: invalidas.join(", ") });
  const contato = await conferirContato(ctx, depois.system_prompt ? nova.system_prompt : "", textosDaVersao(publicada, copiarDe), "instrucoes");
  impedimentos.push(...contato.impedimentos);
  const escopo = await validarEscopoDaVersao(ctx.admin, ctx.orgId, {
    provider: nova.provider,
    pipeline_ids: nova.pipeline_ids ?? [],
    skill_names: nova.skill_names,
    credential_id: nova.credential_id,
    channel_session_id: nova.channel_session_id,
  });
  if (!escopo.ok) impedimentos.push({ codigo: codigoDoEscopo(escopo), onde: escopo.campo });
  const materiais = nova.knowledge_source_ids ?? [];
  // O que a versão antiga já usava não é novo: falta de preparo não impede de voltar a ela.
  const novos = materiais.filter((id) => ![publicada, copiarDe].some((v) => v.knowledge_source_ids?.includes(id)));
  impedimentos.push(...(await impedimentosDosMateriais(ctx, materiais, novos, "knowledge_source_ids", lerModoDeConhecimento(agente.config) === "leitura_direta")));
  if (await versaoForaDoPlano(ctx.admin, ctx.orgId, agente.id, nova)) {
    impedimentos.push({ codigo: MODELO_FORA_DO_PLANO, detalhe: FRASE_DO_MODELO_FORA_DO_PLANO });
  }
  const item = itemPrevisto({
    alvo_tipo: "agente",
    alvo_id: agente.id,
    acao: "publicar",
    antes,
    depois,
    efeitos: [
      { classe: "muda_atendimento_da_ia", codigo: "agente_passa_a_responder_assim", quantidade: 1, origem: agente.name, origem_id: agente.id },
      ...contato.avisos,
    ],
  });
  const base: BaseDoAgente = {
    versao_publicada: publicada.id,
    copiar_de: copiarDe.id,
    canal: publicada.channel_session_id,
    impressao_da_nova: impressaoDaVersao(nova),
  };
  return { conteudo, base: { ...base }, itens: [item], efeitos: somarEfeitos(item.efeitos), impedimentos, reversivel: true };
}

const impedida = <C>(conteudo: C, impedimento: Impedimento): Previsao<C> => ({
  conteudo, base: {}, itens: [], efeitos: [], impedimentos: [impedimento], reversivel: true,
});

/** Id da versão que este item publica. O ensaio congela a mesma linha antes da aprovação. */
export const versaoDoItem = (item: Pick<ItemDaProposta, "id">): string => idDoItem(item, "versao");
const versaoQueDesfaz = (item: Pick<ItemDaProposta, "id">): string => idDoItem(item, "versao-desfeita");

/** Como a versão nova nasce: a cópia de `copiar_de` com os campos que a pessoa viu mudar. */
export function versaoCandidata(ctx: Pick<CtxOperacao, "orgId" | "ator">, proposta: PropostaGravada<unknown>, item: ItemDaProposta) {
  const base = proposta.base as unknown as BaseDoAgente;
  return {
    orgId: ctx.orgId,
    agentId: item.alvo_id as string,
    versaoId: versaoDoItem(item),
    copiarDe: base.copiar_de,
    mudancas: { ...item.depois, channel_session_id: base.canal },
    autor: ctx.ator.userId,
    impressaoAprovada: base.impressao_da_nova,
    publicadaEsperada: base.versao_publicada,
  };
}

const publicada = (ctx: CtxOperacao, id: string) =>
  lerLinha<{ id: string; version_number: number; published_at: string | null }>(ctx, "ai_agent_versions", id, "id, version_number, published_at")
    .then((v) => (v?.published_at ? v : null));

const recibo = (item: ItemDaProposta, versao: { id: string; version_number: number }, anterior: string): Recibo => ({
  alvo_tipo: "agente",
  alvo_id: item.alvo_id,
  versao: versao.version_number,
  detalhe: { versao_id: versao.id, versao_anterior: anterior },
});

/** Conferir, aplicar, achar e desfazer são iguais para quem altera e para quem volta uma versão. */
const PUBLICACAO = {
  async conferir(ctx: CtxOperacao, proposta: PropostaGravada<unknown>, item: ItemDaProposta): Promise<Conferencia> {
    const agente = await lerAgente(ctx, item.alvo_id as string);
    if (!agente || agente.archived_at) return { ok: false, situacao: "recusado", motivo: "agente_nao_encontrado" };
    if (agente.published_version_id !== (proposta.base as unknown as BaseDoAgente).versao_publicada) {
      return { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
    }
    return conferirMateriais(ctx, item.depois.knowledge_source_ids);
  },

  async aplicar(ctx: CtxOperacao, proposta: PropostaGravada<unknown>, item: ItemDaProposta): Promise<Recibo> {
    const feito = await PUBLICACAO.localizar(ctx, proposta, item);
    if (feito) return feito;
    const pedido = versaoCandidata(ctx, proposta, item);
    const r = await publicarConferido(getRequestPool(), ctx.admin, {
      ...pedido,
      requestId: ctx.requestId,
      acao: "ai_agent.published",
    });
    if (!r.ok) throw new ApiError(409, "state_conflict", { motivo: r.codigo }, ctx.requestId);
    return recibo(item, { id: r.versaoId, version_number: r.numero }, r.anterior);
  },

  async localizar(ctx: CtxOperacao, proposta: PropostaGravada<unknown>, item: ItemDaProposta): Promise<Recibo | null> {
    const nova = await publicada(ctx, versaoDoItem(item));
    if (!nova || (await publicada(ctx, versaoQueDesfaz(item)))) return null;
    return recibo(item, nova, (proposta.base as unknown as BaseDoAgente).versao_publicada);
  },

  /** Volta com uma versão nova, igual à que estava no ar antes; o histórico fica inteiro. */
  async reverter(ctx: CtxOperacao, proposta: PropostaGravada<unknown>, item: ItemDaProposta): Promise<Recibo> {
    const { versao_publicada: anterior } = proposta.base as unknown as BaseDoAgente;
    const linha = await lerVersao(ctx, item.alvo_id as string, anterior);
    if (!linha) throw new ApiError(409, "state_conflict", { motivo: "versao_nao_encontrada" }, ctx.requestId);
    const r = await publicarConferido(getRequestPool(), ctx.admin, {
      orgId: ctx.orgId,
      agentId: item.alvo_id as string,
      versaoId: versaoQueDesfaz(item),
      copiarDe: anterior,
      mudancas: {},
      autor: ctx.ator.userId,
      publicadaEsperada: versaoDoItem(item),
      impressaoAprovada: impressaoDaVersao(linha),
      requestId: ctx.requestId,
      acao: "ai_agent.reverted",
    });
    if (!r.ok) throw new ApiError(409, "state_conflict", { motivo: r.codigo }, ctx.requestId);
    return recibo(item, { id: r.versaoId, version_number: r.numero }, r.anterior);
  },
} satisfies Partial<Operacao>;

// ── agente.criar ─────────────────────────────────────────────────────────────

const agenteSchema = operacaoMontarSchema.shape.agente.unwrap();
type AgenteNovo = z.infer<typeof agenteSchema>;

/** O agente da planta, sozinho: nasce rascunho, pausado e sem número. */
export const agenteCriar: Operacao<AgenteNovo> = {
  chave: "agente.criar",
  rotulo: "Criar um agente",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "admin",
  aceitaMandato: false,
  conteudo: agenteSchema,
  prever: async (ctx, c) => {
    const p = await operacaoMontar.prever(ctx, { agente: c, tipos_de_agendamento: [], jornadas: [], retornos: [] });
    return { ...p, conteudo: c };
  },
  conferir: (ctx, p, item) => operacaoMontar.conferir(ctx, p as unknown as PropostaGravada<OperacaoMontar>, item),
  aplicar: (ctx, p, item) => operacaoMontar.aplicar(ctx, p as unknown as PropostaGravada<OperacaoMontar>, item),
  localizar: (ctx, p, item) => operacaoMontar.localizar(ctx, p as unknown as PropostaGravada<OperacaoMontar>, item),
};

// ── agente.alterar ───────────────────────────────────────────────────────────

const ferramentas = z.array(z.string().min(1).max(120)).max(27).optional();
/** Número, chave de IA e funis ficam de fora: quem escolhe é a pessoa, na tela do agente. */
export const agenteAlterarSchema = z
  .strictObject({
    agent_id: z.uuid(),
    instrucoes: z
      .strictObject({
        novo_prompt: z.string().min(PROMPT_MIN).max(PROMPT_MAX).optional(),
        substituicoes: z
          .array(z.strictObject({ procurar: z.string().min(1).max(5000), substituir_por: z.string().max(PROMPT_MAX), todas: z.boolean().optional() }))
          .min(1).max(20).optional(),
        anexar_ao_final: z.string().min(1).max(5000).optional(),
      })
      .optional(),
    configuracoes: z
      .strictObject({
        provedor: z.enum(PROVIDERS).optional(),
        modelo: z.string().trim().min(1).max(120).optional(),
        voz_ligada: z.boolean().optional(),
        voz_quando: z.enum(QUANDO_VOZ).optional(),
        ferramentas_adicionar: ferramentas,
        ferramentas_remover: ferramentas,
        materiais_adicionar: materiaisSchema.optional().describe("Ids de trabalho_ver_configuracao com alvo conhecimento."),
        materiais_remover: materiaisSchema.optional(),
        palavras_para_humano: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
        pode_chamar_humano: z.boolean().optional(),
        assunto_juridico_para_humano: z.boolean().optional(),
        dividir_mensagens: z.boolean().optional(),
        tamanho_maximo_da_parte: z.number().int().min(80).max(4000).optional(),
        ver_imagens: z.boolean().optional(),
      })
      .optional(),
  })
  .refine((c) => c.instrucoes || c.configuracoes, "Diga o que muda no agente.");
type AgenteAlterar = z.infer<typeof agenteAlterarSchema>;

export const agenteAlterar: Operacao<AgenteAlterar> = {
  chave: "agente.alterar",
  rotulo: "Alterar um agente",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "admin",
  aceitaMandato: false,
  conteudo: agenteAlterarSchema,

  async prever(ctx, c) {
    const lido = await agenteNoAr(ctx, c.agent_id);
    if (lido.recusa) return impedida(c, { codigo: lido.recusa, onde: "agent_id" });
    const { agente, publicada } = lido;
    let nova: LinhaDaVersao = publicada;
    if (c.instrucoes) {
      const texto = aplicarEdicaoNoPrompt(publicada.system_prompt, c.instrucoes);
      if (!texto.ok) return impedida(c, { codigo: texto.motivo, onde: "instrucoes", ...("procurar" in texto ? { detalhe: texto.procurar.slice(0, 120) } : {}) });
      nova = { ...nova, system_prompt: texto.texto };
    }
    if (c.configuracoes) {
      const { materiais_adicionar = [], materiais_remover = [], ...configuracoes } = c.configuracoes;
      const r = aplicarConfiguracoes(nova, configuracoes);
      if (!r.ok) return impedida(c, { codigo: r.motivo, onde: "configuracoes", detalhe: r.mensagem });
      const ficam = (r.linha.knowledge_source_ids ?? []).filter((id) => !materiais_remover.includes(id));
      nova = { ...r.linha, knowledge_source_ids: [...new Set([...ficam, ...materiais_adicionar])] };
    }
    return preverVersao(ctx, c, { agente, publicada, copiarDe: publicada, nova });
  },
  ...PUBLICACAO,
};

// ── agente.reverter ──────────────────────────────────────────────────────────

export const agenteReverterSchema = z.strictObject({ agent_id: z.uuid(), versao_id: z.uuid() });
type AgenteReverter = z.infer<typeof agenteReverterSchema>;

export const agenteReverter: Operacao<AgenteReverter> = {
  chave: "agente.reverter",
  rotulo: "Voltar um agente a uma versão anterior",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "admin",
  aceitaMandato: false,
  conteudo: agenteReverterSchema,

  async prever(ctx, c) {
    const lido = await agenteNoAr(ctx, c.agent_id);
    if (lido.recusa) return impedida(c, { codigo: lido.recusa, onde: "agent_id" });
    const { agente, publicada } = lido;
    const alvo = await lerVersao(ctx, c.agent_id, c.versao_id);
    if (!alvo) return impedida(c, { codigo: "version_not_found", onde: "versao_id" });
    const nova = { ...alvo, channel_session_id: publicada.channel_session_id };
    return preverVersao(ctx, c, { agente, publicada, copiarDe: alvo, nova });
  },
  ...PUBLICACAO,
};
