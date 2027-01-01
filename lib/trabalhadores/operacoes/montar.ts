import { z } from "zod";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { createMcpAgentDraft } from "@/lib/ai/agents/create-draft";
import { capacidadesPadraoDoOnboarding } from "@/lib/ai/agents/capacidades-padrao";
import { agentMcpCreateSchema, type VersionInput } from "@/lib/ai/agents/validation";
import { materiaisParaATela, type LinhaDoAcervo } from "@/lib/ai/knowledge/leitura-sem-preparo";
import { provedorOferecido } from "@/lib/ai/pontos/provedores-oferecidos";
import { audit } from "@/lib/audit";
import { triggerConfigSchema, type TriggerConfig } from "@/lib/followup/api-schemas";
import { conferirFluxoParaPublicar } from "@/lib/followup/publicar-fluxo";
import { AgentSetupError, resolveSetupModel } from "@/lib/prospecting/agent-setup";

import { agendaJornada, agendaJornadaSchema, agendaTipo, agendaTipoSchema } from "./agenda";
import { conferirContato, textosDe } from "./contato-no-texto";
import { chaveLocalSchema, idDoItem, impedimentosDe, itemPrevisto, lerLinha, somarEfeitos } from "./crm-comum";
import { funilCriar, funilCriarSchema } from "./funil";
import { conteudoDoRetorno, efeitosDoGatilho, grafoDoRetorno, nomeDeFluxoLivre, PADRAO_DO_FLUXO, retornoFluxo, UM_CAMINHO } from "./retorno";
import type { Conferencia, CtxOperacao, Impedimento, ItemDaProposta, ItemPrevisto, Operacao, PropostaGravada, Recibo } from "./tipos";

const retornoDaPlanta = z
  .strictObject({
    ...conteudoDoRetorno,
    /** `entrou_na_etapa` cita uma etapa do funil desta mesma planta, pela chave dela. */
    gatilho: z
      .union([
        z.strictObject({ kind: z.literal("entrou_na_etapa"), etapa: chaveLocalSchema }),
        triggerConfigSchema,
      ])
      .default({ kind: "manual" }),
  })
  .refine((c) => Boolean(c.grafo) !== Boolean(c.escada), UM_CAMINHO);

export const materiaisSchema = z.array(z.uuid().toLowerCase()).max(50);

/** A planta de uma operação, e o formato dos modelos por segmento. */
export const operacaoMontarSchema = z
  .strictObject({
    funil: funilCriarSchema.optional(),
    tipos_de_agendamento: z.array(agendaTipoSchema.options[0]).max(20).default([]),
    jornadas: z.array(agendaJornadaSchema.shape.jornadas.element).max(50).default([]),
    /** Nasce como rascunho, pausado e sem número: alguém revisa, liga e publica. */
    agente: z
      .strictObject({
        nome: z.string().trim().min(2).max(80),
        descricao: z.string().trim().max(500).optional(),
        instrucoes: z.string().trim().min(10).max(20_000),
        /** Vazio: as mesmas que o primeiro agente de uma instalação recebe. */
        capacidades: z.array(z.string().min(1).max(80)).max(25).optional(),
        materiais: materiaisSchema
          .optional()
          .describe("Ids do que o agente consulta antes de responder, de trabalho_ver_configuracao com alvo conhecimento. Com chunks_count 0 ainda não dá para usar. Sem nenhum, ele não consulta nada."),
      })
      .optional(),
    retornos: z.array(retornoDaPlanta).max(20).default([]),
  })
  .refine(
    (c) => c.funil || c.agente || c.tipos_de_agendamento.length + c.jornadas.length + c.retornos.length > 0,
    "A planta está vazia.",
  );
export type OperacaoMontar = z.infer<typeof operacaoMontarSchema>;

const dentroDe = (onde: string) => (i: Impedimento): Impedimento => ({ ...i, onde: i.onde ? `${onde}.${i.onde}` : onde });

/** As partes cujo item se aplica sozinho: tudo o que precisam está no próprio item. */
const PARTES: Record<string, Pick<Operacao, "conferir" | "aplicar" | "localizar" | "noAr">> = {
  funil: funilCriar,
  tipo_de_agendamento: agendaTipo,
  jornada: agendaJornada,
  fluxo_de_retorno: retornoFluxo,
};

/** Troca a etapa citada pela chave pelo id que o recibo do funil trouxe. */
function comReferencias(proposta: PropostaGravada<OperacaoMontar>, item: ItemDaProposta): ItemDaProposta | null {
  const chave = item.depois.etapa_da_planta;
  if (typeof chave !== "string") return item;
  const funil = proposta.itens.find((i) => i.alvo_tipo === "funil" && i.ordem < item.ordem);
  const etapa = (funil?.recibo?.detalhe?.etapas as Record<string, string> | undefined)?.[chave];
  if (!etapa) return null;
  const { etapa_da_planta: _chave, ...depois } = item.depois;
  return { ...item, depois: { ...depois, gatilho: { kind: "stage_change", params: { stage_id: etapa } } } };
}

export const operacaoMontar: Operacao<OperacaoMontar> = {
  chave: "operacao.montar",
  rotulo: "Montar a operação",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "admin",
  aceitaMandato: false,
  conteudo: operacaoMontarSchema as z.ZodType<OperacaoMontar>,

  async prever(ctx, c) {
    const itens: ItemPrevisto[] = [];
    const impedimentos: Impedimento[] = [];
    const juntar = (onde: string, p: { itens: ItemPrevisto[]; impedimentos: Impedimento[] }) => {
      itens.push(...p.itens);
      impedimentos.push(...p.impedimentos.map(dentroDe(onde)));
    };

    const etapas = new Set<string>();
    if (c.funil) {
      const p = await funilCriar.prever(ctx, c.funil);
      juntar("funil", p);
      for (const e of p.itens[0]?.depois.etapas as Array<{ chave: string }>) etapas.add(e.chave);
    }
    const nomes = new Set<string>();
    for (const [i, tipo] of c.tipos_de_agendamento.entries()) {
      const nome = tipo.criar.name.toLowerCase();
      if (nomes.has(nome)) impedimentos.push({ codigo: "nome_de_tipo_repetido", onde: `tipos_de_agendamento.${i}`, detalhe: tipo.criar.name });
      nomes.add(nome);
      juntar(`tipos_de_agendamento.${i}`, await agendaTipo.prever(ctx, tipo));
    }
    let jornadas = c.jornadas;
    if (jornadas.length > 0) {
      const p = await agendaJornada.prever(ctx, { jornadas });
      juntar("jornadas", p);
      jornadas = p.conteudo.jornadas;
    }

    for (const [i, r] of c.retornos.entries()) juntar(`retornos.${i}`, await preverRetorno(ctx, r, etapas));
    const repetidos = c.retornos.filter((r, i) => c.retornos.findIndex((x) => x.nome === r.nome) !== i);
    for (const r of repetidos) impedimentos.push({ codigo: "nome_de_fluxo_repetido", onde: "retornos", detalhe: r.nome });

    if (c.agente) juntar("agente", await preverAgente(ctx, c.agente, c.funil?.nome ?? null));
    return {
      conteudo: { ...c, jornadas },
      base: {},
      itens,
      efeitos: somarEfeitos(itens.flatMap((i) => i.efeitos)),
      impedimentos,
      reversivel: false,
    };
  },

  async conferir(ctx, proposta, item): Promise<Conferencia> {
    if (item.alvo_tipo === "agente") {
      // Sem o funil da planta ele nasceria atendendo todos, e não o que a pessoa leu.
      if (item.depois.funil && !funilDaPlanta(proposta)) return { ok: false, situacao: "pulado", motivo: "depende_do_funil" };
      const nome = await nomeDeAgenteLivre(ctx, item.depois.nome as string, idDoItem(item, "agente"));
      if (!nome) return { ok: false, situacao: "recusado", motivo: "nome_de_agente_repetido" };
      return conferirMateriais(ctx, item.depois.knowledge_source_ids);
    }
    const pronto = comReferencias(proposta, item);
    if (!pronto) return { ok: false, situacao: "pulado", motivo: "depende_do_funil" };
    return parteDe(item).conferir(ctx, proposta, pronto);
  },

  async aplicar(ctx, proposta, item) {
    if (item.alvo_tipo === "agente") return criarAgente(ctx, proposta, item);
    const pronto = comReferencias(proposta, item);
    if (!pronto) throw new Error("depende_do_funil");
    return parteDe(item).aplicar(ctx, proposta, pronto);
  },

  async localizar(ctx, proposta, item) {
    if (item.alvo_tipo === "agente") return localizarAgente(ctx, item);
    const pronto = comReferencias(proposta, item);
    return pronto ? parteDe(item).localizar(ctx, proposta, pronto) : null;
  },

  async noAr(ctx, proposta, item) {
    // O agente nasce numa transação só.
    return (item.alvo_tipo !== "agente" && (await parteDe(item).noAr?.(ctx, proposta, item))) || "nada";
  },
};

function parteDe(item: ItemDaProposta) {
  const parte = PARTES[item.alvo_tipo];
  if (!parte) throw new Error(`parte desconhecida: ${item.alvo_tipo}`);
  return parte;
}

async function preverRetorno(ctx: CtxOperacao, r: OperacaoMontar["retornos"][number], etapas: ReadonlySet<string>) {
  if (r.gatilho.kind !== "entrou_na_etapa") {
    return retornoFluxo.prever(ctx, { ...r, gatilho: r.gatilho });
  }
  // A etapa ainda não existe: confere-se o fluxo sem o gatilho, e a chave contra a planta.
  const impedimentos: Impedimento[] = [];
  const { etapa } = r.gatilho;
  if (!etapas.has(etapa)) impedimentos.push({ codigo: "etapa_nao_encontrada", onde: "gatilho", detalhe: etapa });
  if (!(await nomeDeFluxoLivre(ctx, r.nome, null))) impedimentos.push({ codigo: "nome_de_fluxo_repetido", onde: "nome", detalhe: r.nome });
  const grafo = grafoDoRetorno(r);
  const contato = await conferirContato(ctx, textosDe(grafo), "", "mensagens", "saida_futura");
  impedimentos.push(...contato.impedimentos);
  impedimentos.push(
    ...(await impedimentosDe(() =>
      conferirFluxoParaPublicar(ctx.admin, ctx, {
        id: idDoItem({ id: ctx.orgId }, "fluxo-em-previa"),
        draft_graph: grafo,
        trigger_config: { kind: "manual" },
      }),
    )),
  );
  const gatilho: TriggerConfig = { kind: "stage_change", params: { stage_id: idDoItem({ id: ctx.orgId }, etapa) } };
  return {
    impedimentos,
    itens: [
      itemPrevisto({
        alvo_tipo: "fluxo_de_retorno",
        acao: "criar",
        depois: { ...PADRAO_DO_FLUXO, is_active: r.publicar !== false, nome: r.nome, grafo, etapa_da_planta: etapa, ao_assumir: r.ao_assumir ?? "pause" },
        efeitos: [...(r.publicar === false ? [] : await efeitosDoGatilho(ctx, gatilho, grafo, { nome: r.nome })), ...contato.avisos],
      }),
    ],
  };
}

// ── agente ───────────────────────────────────────────────────────────────────

type AgenteDaPlanta = NonNullable<OperacaoMontar["agente"]>;

async function nomeDeAgenteLivre(ctx: CtxOperacao, nome: string, excetoId: string | null): Promise<boolean> {
  const { data, error } = await ctx.admin
    .from("ai_agents")
    .select("id")
    .eq("organization_id", ctx.orgId)
    .eq("name", nome)
    .is("archived_at", null)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`ai_agents: ${error.message}`);
  return !data || (data as { id: string }).id === excetoId;
}

/** Dos materiais sem trechos, os que a leitura direta também não abre: a mesma regra do aviso da tela do agente. */
async function semLeituraDireta(ctx: CtxOperacao, linhas: Omit<LinhaDoAcervo, "pares">[]): Promise<string[]> {
  const comPares = await Promise.all(
    linhas.map(async (l) => {
      const { data, error } = await ctx.admin.from("ai_faq_items").select("id").eq("organization_id", ctx.orgId).eq("knowledge_source_id", l.id).limit(1);
      if (error) throw new Error(`ai_faq_items: ${error.message}`);
      return { ...l, pares: data as { id: string }[] };
    }),
  );
  return materiaisParaATela(comPares, ctx.orgId).filter((m) => !m.lido_sem_preparo).map((m) => m.id);
}

/** Os materiais que o agente não acharia: de outra empresa, arquivados ou, entre os `novos`, ainda sem preparo. */
export async function impedimentosDosMateriais(
  ctx: CtxOperacao, ids: readonly string[], novos: readonly string[], onde: string, leituraDireta = false,
): Promise<Impedimento[]> {
  if (ids.length === 0) return [];
  const { data, error } = await ctx.admin
    .from("ai_knowledge_sources")
    .select("id, name, source_type, chunks_count, last_index_status, source_metadata")
    .eq("organization_id", ctx.orgId)
    .eq("is_active", true)
    .in("id", ids);
  if (error) throw new Error(`ai_knowledge_sources: ${error.message}`);
  const achados = data as Omit<LinhaDoAcervo, "pares">[];
  const ausentes = ids.filter((id) => !achados.some((m) => m.id === id));
  const semTrechos = achados.filter((m) => novos.includes(m.id) && !m.chunks_count);
  const semPreparo = leituraDireta ? await semLeituraDireta(ctx, semTrechos) : semTrechos.map((m) => m.id);
  return [
    ...(ausentes.length > 0 ? [{ codigo: "material_nao_encontrado", onde, detalhe: ausentes.join(", ") }] : []),
    ...(semPreparo.length > 0 ? [{ codigo: "material_sem_preparo", onde, detalhe: semPreparo.join(", ") }] : []),
  ];
}

/** Na hora de aplicar: material arquivado depois da prévia não entra. */
export async function conferirMateriais(ctx: CtxOperacao, ids: unknown): Promise<Conferencia> {
  const [falta] = await impedimentosDosMateriais(ctx, (ids as string[] | undefined) ?? [], [], "materiais");
  return falta ? { ok: false, situacao: "recusado", motivo: falta.codigo } : { ok: true };
}

interface Modelo {
  provider: string;
  model: string;
  credential_id: string | null;
}
interface DepoisDoAgente extends Record<string, unknown> {
  nome: string;
  descricao: string | null;
  instrucoes: string;
  capacidades: string[];
  modelo: Modelo | null;
  knowledge_source_ids: string[];
  pausado: true;
  com_numero: false;
  /** O funil desta planta, que ainda não tem id. */
  funil?: string;
}

/** O pedido de criação a partir do que a pessoa leu: o que não tem nome próprio já está com o nome da coluna. */
const corpoDoAgente = (
  {
    nome, descricao, instrucoes, capacidades, modelo, pausado: _pausado, com_numero: _numero, funil: _funil,
    multimodal_input: _midia, video_frames_enabled: _video, ...configuracoes
  }: DepoisDoAgente,
  modeloEscolhido: Modelo,
  funilIds: string[],
) => ({
  name: nome,
  ...(descricao ? { description: descricao } : {}),
  version: {
    ...configuracoes,
    system_prompt: instrucoes,
    ...(modelo ?? modeloEscolhido),
    channel_session_id: null,
    tool_ids: capacidades,
    pipeline_ids: funilIds,
  },
});

/** Todo o resto da versão, com o padrão de quem ninguém configurou. */
function padraoDoAgente(versao: VersionInput): Record<string, unknown> {
  const { system_prompt: _texto, provider: _p, model: _m, credential_id: _c, channel_session_id: _n, tool_ids: _t, pipeline_ids: _f, ...resto } = versao;
  // Os quatro últimos o banco preenche: ninguém os manda, e a pessoa os lê antes.
  return { ...resto, inbound_debounce_ms: null, reply_min_interval_ms: null, multimodal_input: true, video_frames_enabled: false };
}

const funilDaPlanta = (proposta: PropostaGravada<OperacaoMontar>) =>
  proposta.itens.find((i) => i.alvo_tipo === "funil")?.recibo?.alvo_id ?? null;

async function escolherModelo(ctx: CtxOperacao) {
  const oferecido = await provedorOferecido(ctx.admin);
  const db = await getRequestPool().connect();
  try {
    const { provider, model, credential_id } = await resolveSetupModel(db, ctx.orgId, null, oferecido);
    return { provider, model, credential_id };
  } catch (erro) {
    if (erro instanceof AgentSetupError) return null;
    throw erro;
  } finally {
    db.release();
  }
}

async function preverAgente(ctx: CtxOperacao, a: AgenteDaPlanta, funil: string | null) {
  const impedimentos: Impedimento[] = [];
  if (!(await nomeDeAgenteLivre(ctx, a.nome, null))) impedimentos.push({ codigo: "nome_de_agente_repetido", onde: "nome", detalhe: a.nome });
  const contato = await conferirContato(ctx, `${a.descricao ?? ""}\n${a.instrucoes}`, "", "instrucoes");
  impedimentos.push(...contato.impedimentos);
  const materiais = [...new Set(a.materiais)];
  impedimentos.push(...(await impedimentosDosMateriais(ctx, materiais, materiais, "materiais")));
  const modelo = await escolherModelo(ctx);
  let depois: DepoisDoAgente = {
    nome: a.nome,
    descricao: a.descricao || null,
    instrucoes: a.instrucoes,
    capacidades: a.capacidades ?? capacidadesPadraoDoOnboarding(),
    modelo,
    knowledge_source_ids: materiais,
    pausado: true,
    com_numero: false,
    ...(funil ? { funil } : { pipeline_ids: [] }),
  };
  if (modelo) {
    const corpo = agentMcpCreateSchema.safeParse(corpoDoAgente({ ...depois, trigger_config: {} }, modelo, []));
    if (corpo.success) depois = { ...depois, ...padraoDoAgente(corpo.data.version) };
    else {
      impedimentos.push(...corpo.error.issues.map((e) => ({ codigo: "agente_recusado", onde: e.path.join("."), detalhe: e.message })));
    }
  }
  // Sem chave de IA o resto da operação ainda se monta; só o agente fica de fora, dizendo por quê.
  const item = itemPrevisto({
    alvo_tipo: "agente",
    acao: "criar",
    depois,
    efeitos: contato.avisos,
    ...(modelo ? {} : { situacao: "pulado", motivo: "sem_modelo_de_ia" }),
  });
  return { itens: [item], impedimentos };
}

const reciboDoAgente = (item: ItemDaProposta): Recibo => ({
  alvo_tipo: "agente",
  alvo_id: idDoItem(item, "agente"),
  versao: 1,
  detalhe: { versao_id: idDoItem(item, "versao") },
});

async function localizarAgente(ctx: CtxOperacao, item: ItemDaProposta): Promise<Recibo | null> {
  return (await lerLinha(ctx, "ai_agents", idDoItem(item, "agente"), "id")) ? reciboDoAgente(item) : null;
}

async function criarAgente(ctx: CtxOperacao, proposta: PropostaGravada<OperacaoMontar>, item: ItemDaProposta): Promise<Recibo> {
  const feito = await localizarAgente(ctx, item);
  if (feito) return feito;
  const funil = funilDaPlanta(proposta);
  const depois = item.depois as DepoisDoAgente;
  const agentId = idDoItem(item, "agente");
  const db = await getRequestPool().connect();
  try {
    await db.query("begin");
    await createMcpAgentDraft(
      db,
      { orgId: ctx.orgId, userId: ctx.ator.userId },
      corpoDoAgente(depois, depois.modelo as Modelo, funil ? [funil] : []),
      { agentId, versionId: idDoItem(item, "versao"), pausedAt: new Date() },
    );
    await db.query("commit");
  } catch (erro) {
    await db.query("rollback");
    throw erro;
  } finally {
    db.release();
  }
  await audit({
    action: "ai_agent.created",
    actorUserId: ctx.ator.userId,
    organizationId: ctx.orgId,
    resourceType: "ai_agent",
    resourceId: agentId,
    requestId: ctx.requestId,
    metadata: { source: "trabalhadores", draft: true },
  });
  return reciboDoAgente(item);
}
