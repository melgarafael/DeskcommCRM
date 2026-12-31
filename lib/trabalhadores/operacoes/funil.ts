import { z } from "zod";

import { lerFunis } from "@/app/api/v1/pipelines/_funis";
import { ApiError } from "@/lib/api/types";
import {
  JANELA_MAX_H,
  JANELA_MIN_H,
  TETO_DA_DESCRICAO_DA_ETAPA,
  slugDeNome,
  validarNomeDeEtapa,
  type EtapaEditavel,
} from "@/lib/leads/stage-editing";
import { atualizarEtapa, criarEtapa, lerFunil, type PedidoDeEdicao } from "@/lib/leads/stage-operations";
import { criarFunil, type EtapaDeNascimento } from "@/lib/pipelines/criar-funil";
import { ETAPAS_INICIAIS, validarNomeDeFunil } from "@/lib/pipelines/pipeline-editing";

import { atorDe, camposNoAr, chaveLocalSchema, idDoItem, itemPrevisto, lerLinha, somarEfeitos } from "./crm-comum";
import type { CtxOperacao, EfeitoPrevisto, Impedimento, ItemDaProposta, ItemPrevisto, Operacao, Recibo } from "./tipos";

const nome = z.string().trim().min(1).max(80);
const camposDaEtapa = {
  /** Quando um negócio entra aqui. A IA lê este texto. */
  descricao: z.string().trim().max(TETO_DA_DESCRICAO_DA_ETAPA).nullable().optional(),
  probabilidade: z.number().int().min(0).max(100).nullable().optional(),
  /** Depois de quantas horas o negócio esfria nesta etapa. */
  horas: z.number().int().min(JANELA_MIN_H).max(JANELA_MAX_H).nullable().optional(),
};

export const funilCriarSchema = z.strictObject({
  nome,
  descricao: z.string().trim().max(500).optional(),
  /** Vazio: nasce com Novo, Em andamento, Ganho e Perdido. */
  etapas: z
    .array(
      z.strictObject({
        chave: chaveLocalSchema.optional(),
        nome,
        tipo: z.enum(["aberta", "ganho", "perda"]).default("aberta"),
        ...camposDaEtapa,
      }),
    )
    .max(30)
    .default([]),
});
export type FunilCriar = z.infer<typeof funilCriarSchema>;

/** O que a etapa nova traz quando ninguém diz outra coisa. */
const PADRAO_DA_ETAPA = {
  description: null as string | null,
  win_probability: null as number | null,
  expected_duration_hours: null as number | null,
  avisar_na_central: false,
  agent_id: null,
};
type EtapaGravada = EtapaDeNascimento & typeof PADRAO_DA_ETAPA & { chave: string };
/** Como o funil novo chama as coisas. O banco preenche; aqui é para a pessoa ler antes. */
const NOMES_DO_FUNIL_NOVO = ["Contato", "Contatos", "Negócio", "Negócios", "Etapa", "Etapas", "Ganho", "Perdido"];

const temFunilAtivo = (funis: Awaited<ReturnType<typeof lerFunis>>) => funis.some((f) => !f.is_archived);

function etapasDeNascimento(c: FunilCriar): { etapas: EtapaGravada[]; impedimentos: Impedimento[] } {
  if (c.etapas.length === 0) {
    return { etapas: ETAPAS_INICIAIS.map((e) => ({ ...PADRAO_DA_ETAPA, ...e, chave: e.slug })), impedimentos: [] };
  }
  const impedimentos: Impedimento[] = [];
  const etapas: EtapaGravada[] = [];
  for (const [i, e] of c.etapas.entries()) {
    const anteriores = etapas.map((x) => ({ id: x.slug, name: x.name, is_archived: false }) as EtapaEditavel);
    const nomeLivre = validarNomeDeEtapa(e.nome, anteriores, null);
    if (!nomeLivre.ok) impedimentos.push({ codigo: "nome_de_etapa_repetido", onde: `etapas.${i}`, detalhe: nomeLivre.erro });
    const slug = slugDeNome(e.nome, etapas.map((x) => x.slug));
    const chave = e.chave ?? slug;
    if (etapas.some((x) => x.chave === chave)) impedimentos.push({ codigo: "chave_repetida", onde: `etapas.${i}`, detalhe: chave });
    etapas.push({
      ...PADRAO_DA_ETAPA,
      chave,
      name: e.nome,
      slug,
      is_won: e.tipo === "ganho",
      is_lost: e.tipo === "perda",
      description: e.descricao || null,
      win_probability: e.probabilidade ?? null,
      expected_duration_hours: e.horas ?? null,
    });
  }
  if (etapas.filter((e) => e.is_won).length !== 1) impedimentos.push({ codigo: "falta_etapa_de_ganho", onde: "etapas" });
  if (etapas.filter((e) => e.is_lost).length !== 1) impedimentos.push({ codigo: "falta_etapa_de_perda", onde: "etapas" });
  return { etapas, impedimentos };
}

export const funilCriar: Operacao<FunilCriar> = {
  chave: "funil.criar",
  rotulo: "Criar funil",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: false,
  conteudo: funilCriarSchema,

  async prever(ctx, c) {
    const { etapas, impedimentos } = etapasDeNascimento(c);
    const funis = await lerFunis(ctx.admin, ctx.orgId);
    const livre = validarNomeDeFunil(c.nome, funis, null);
    if (!livre.ok) impedimentos.unshift({ codigo: "nome_de_funil_recusado", onde: "nome", detalhe: livre.erro });
    const depois = { nome: c.nome, descricao: c.descricao || null, is_default: !temFunilAtivo(funis), vocabulary: NOMES_DO_FUNIL_NOVO, etapas };
    return {
      conteudo: c,
      base: {},
      itens: [itemPrevisto({ alvo_tipo: "funil", acao: "criar", depois })],
      efeitos: [],
      impedimentos,
      reversivel: false,
    };
  },

  async conferir(ctx, _proposta, item) {
    // Completar refaz o funil do zero: só o que está como nasceu, sem etapa nem edição de ninguém.
    const id = idDoItem(item, "funil");
    const sobra = await lerLinha<{ created_at: string; updated_at: string }>(ctx, "crm_pipelines", id, "created_at, updated_at");
    if (sobra && (sobra.updated_at !== sobra.created_at || (await contarEtapas(ctx, id)) > 0)) {
      return { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
    }
    const outros = (await lerFunis(ctx.admin, ctx.orgId)).filter((f) => f.id !== id);
    const livre = validarNomeDeFunil(String(item.depois.nome), outros, null);
    if (!livre.ok) return { ok: false, situacao: "recusado", motivo: "nome_de_funil_recusado" };
    return item.depois.is_default === !temFunilAtivo(outros) ? { ok: true } : { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
  },

  async aplicar(ctx, proposta, item) {
    const feito = await funilCriar.localizar(ctx, proposta, item);
    if (feito) return feito;
    // Sobra de uma queda entre as duas escritas: sem etapa, não recebeu negócio nenhum.
    const { error } = await ctx.admin
      .from("crm_pipelines")
      .delete()
      .eq("id", idDoItem(item, "funil"))
      .eq("organization_id", ctx.orgId);
    if (error) throw new Error(`crm_pipelines: ${error.message}`);
    const depois = item.depois as { nome: string; descricao: string | null; etapas: EtapaGravada[] };
    await criarFunil(
      ctx.admin,
      { organizationId: ctx.orgId, actor: atorDe(ctx), requestId: ctx.requestId },
      {
        id: idDoItem(item, "funil"),
        name: depois.nome,
        description: depois.descricao,
        etapas: depois.etapas.map(({ chave, ...e }) => ({ id: idDoItem(item, `etapa:${chave}`), ...e })),
      },
    );
    return reciboDoFunil(item);
  },

  /** Funil e etapas são duas escritas: sem nenhuma etapa da proposta, o efeito ficou pela metade. */
  async localizar(ctx, _proposta, item) {
    const recibo = reciboDoFunil(item);
    return (await contarEtapas(ctx, recibo.alvo_id as string, Object.values(recibo.detalhe!.etapas as Record<string, string>))) > 0 ? recibo : null;
  },

  /** O que existe e não foi reconhecido inteiro é parte. */
  async noAr(ctx, _proposta, item) {
    return (await lerLinha(ctx, "crm_pipelines", idDoItem(item, "funil"), "id")) ? "parte" : "nada";
  },
};

async function contarEtapas(ctx: CtxOperacao, funilId: string, ids?: string[]): Promise<number> {
  const doFunil = ctx.admin.from("crm_stages").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("pipeline_id", funilId);
  const { count, error } = await (ids ? doFunil.in("id", ids) : doFunil);
  if (error) throw new Error(`crm_stages: ${error.message}`);
  return count ?? 0;
}

function reciboDoFunil(item: { id: string; depois: Record<string, unknown> }): Recibo {
  const etapas = item.depois.etapas as EtapaGravada[];
  return {
    alvo_tipo: "funil",
    alvo_id: idDoItem(item, "funil"),
    detalhe: { etapas: Object.fromEntries(etapas.map((e) => [e.chave, idDoItem(item, `etapa:${e.chave}`)])) },
  };
}

const ajustesDaEtapa = {
  ...camposDaEtapa,
  avisar_equipe: z.boolean().optional(),
  /** Quem atende as conversas dos negócios que entram nesta etapa. */
  agente_id: z.uuid().nullable().optional(),
};

/**
 * Criar e ajustar. Arquivar etapa e trocar qual é a de ganho ou perda ficam na tela:
 * os dois mexem em negócios que ninguém listou na proposta.
 */
export const funilEtapasSchema = z.strictObject({
  funil_id: z.uuid(),
  criar: z
    .array(
      z.strictObject({
        chave: chaveLocalSchema.optional(),
        nome,
        /** Etapa que fica logo antes; vazio, entra no começo do funil. */
        depois_de: z.uuid().nullable().default(null),
        ...ajustesDaEtapa,
      }),
    )
    .max(20)
    .default([]),
  alterar: z
    .array(z.strictObject({ etapa_id: z.uuid(), nome: nome.optional(), ...ajustesDaEtapa }))
    .max(30)
    .default([]),
});
export type FunilEtapas = z.infer<typeof funilEtapasSchema>;

function pedidoDeEdicao(e: FunilEtapas["alterar"][number] | FunilEtapas["criar"][number]): PedidoDeEdicao {
  return {
    ...(e.nome !== undefined ? { name: e.nome } : {}),
    ...(e.descricao !== undefined ? { description: e.descricao || null } : {}),
    ...(e.probabilidade !== undefined ? { win_probability: e.probabilidade } : {}),
    ...(e.horas !== undefined ? { expected_duration_hours: e.horas } : {}),
    ...(e.avisar_equipe !== undefined ? { avisar_na_central: e.avisar_equipe } : {}),
    ...(e.agente_id !== undefined ? { agent_id: e.agente_id } : {}),
  };
}

type EtapaLida = NonNullable<Awaited<ReturnType<typeof lerFunil>>>[number];

/** O valor atual só dos campos pedidos: é com ele que se confere e se desfaz. */
function comoEsta(etapa: EtapaLida, pedido: PedidoDeEdicao): Record<string, unknown> {
  const linha = etapa as unknown as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(pedido)
      .filter((campo) => campo !== "depois_de")
      .map((campo) => [campo, campo === "avisar_na_central" ? linha[campo] === true : (linha[campo] ?? null)]),
  );
}

/** Como texto: a coluna numérica pode voltar "48" onde a proposta guardou 48. */
const iguais = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  Object.keys(b).every((k) => String(a[k] ?? "") === String(b[k] ?? ""));

function efeitosDoAjuste(pedido: PedidoDeEdicao, etapa: EtapaLida | null): EfeitoPrevisto[] {
  const efeitos: EfeitoPrevisto[] = [];
  if (pedido.agent_id !== undefined && pedido.agent_id !== (etapa?.agent_id ?? null)) {
    // Só a entrada na etapa troca o agente: quem já está nela segue com o de hoje, e quem vai entrar não se conta antes.
    efeitos.push({ classe: "muda_atendimento_da_ia", codigo: "agente_da_etapa", quantidade: null });
  }
  if (pedido.avisar_na_central === true && etapa?.avisar_na_central !== true) {
    efeitos.push({ classe: "aviso_interno", codigo: "aviso_de_entrada_na_etapa", quantidade: null });
  }
  return efeitos;
}

export const funilEtapas: Operacao<FunilEtapas> = {
  chave: "funil.etapas",
  rotulo: "Ajustar etapas do funil",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: false,
  conteudo: funilEtapasSchema,

  async prever(ctx, c) {
    const impedimentos: Impedimento[] = [];
    const itens: ItemPrevisto[] = [];
    const etapas = await lerFunil(ctx.admin, ctx.orgId, c.funil_id);
    const recusar = (codigo: string, onde: string, detalhe?: string) =>
      impedimentos.push({ codigo, onde, ...(detalhe ? { detalhe } : {}) });
    if (!etapas) recusar("funil_nao_encontrado", "funil_id");
    else {
      if (c.criar.length + c.alterar.length === 0) recusar("nada_a_fazer", "etapas");
      const vivas = etapas.filter((e) => !e.is_archived);
      const agentes = [...c.alterar, ...c.criar].flatMap((e) => (e.agente_id ? [e.agente_id] : []));
      for (const id of new Set(agentes)) {
        const agente = await lerLinha<{ archived_at: string | null }>(ctx, "ai_agents", id, "archived_at");
        if (!agente || agente.archived_at) recusar("agente_nao_encontrado", id);
      }
      // Os nomes se conferem no funil como ele vai ficando, na ordem em que a aplicação grava.
      let comoFica: EtapaEditavel[] = etapas;
      for (const [i, e] of c.alterar.entries()) {
        const onde = `alterar.${i}`;
        const etapa = vivas.find((x) => x.id === e.etapa_id);
        if (!etapa) {
          recusar("etapa_nao_encontrada", onde);
          continue;
        }
        if (e.nome) {
          const livre = validarNomeDeEtapa(e.nome, comoFica, etapa.id);
          if (!livre.ok) recusar("nome_de_etapa_repetido", onde, livre.erro);
          comoFica = comoFica.map((x) => (x.id === etapa.id ? { ...x, name: e.nome as string } : x));
        }
        const pedido = pedidoDeEdicao(e);
        // O mesmo campo duas vezes: a segunda entrada só seria recusada depois de aprovada. Campos diferentes valem.
        const repete = c.alterar.slice(0, i).some((x) => x.etapa_id === etapa.id && Object.keys(pedidoDeEdicao(x)).some((k) => k in pedido));
        if (repete) recusar("chave_repetida", onde, etapa.name);
        const antes = comoEsta(etapa, pedido);
        const igual = iguais(antes, pedido as Record<string, unknown>);
        itens.push(
          itemPrevisto({
            alvo_tipo: "etapa",
            alvo_id: etapa.id,
            acao: "alterar",
            antes,
            depois: { ...pedido },
            efeitos: igual ? [] : efeitosDoAjuste(pedido, etapa),
            ...(igual ? { situacao: "pulado", motivo: "ja_esta_assim" } : {}),
          }),
        );
      }
      for (const [i, e] of c.criar.entries()) {
        const onde = `criar.${i}`;
        const livre = validarNomeDeEtapa(e.nome, comoFica, null);
        if (!livre.ok) recusar("nome_de_etapa_repetido", onde, livre.erro);
        if (e.depois_de && !vivas.some((x) => x.id === e.depois_de)) recusar("etapa_nao_encontrada", onde);
        comoFica = [...comoFica, { id: onde, name: e.nome, is_archived: false } as EtapaEditavel];
        const pedido = { ...PADRAO_DA_ETAPA, ...pedidoDeEdicao(e) };
        itens.push(
          itemPrevisto({
            alvo_tipo: "etapa",
            acao: "criar",
            depois: { ...pedido, depois_de: e.depois_de },
            efeitos: efeitosDoAjuste(pedido, null),
          }),
        );
      }
    }
    return {
      conteudo: c,
      base: { funil_id: c.funil_id },
      itens,
      efeitos: somarEfeitos(itens.flatMap((i) => i.efeitos)),
      impedimentos,
      reversivel: c.criar.length === 0,
    };
  },

  async conferir(ctx, proposta, item) {
    const etapas = await lerFunil(ctx.admin, ctx.orgId, proposta.conteudo.funil_id);
    if (!etapas) return { ok: false, situacao: "recusado", motivo: "funil_nao_encontrado" };
    if (item.acao === "criar") {
      const nova = await etapaNova(ctx, proposta.conteudo.funil_id, item);
      if (nova?.estado === "mexida") return { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
      const vizinha = nova?.estado === "metade" ? nova.pedido.depois_de : item.depois.depois_de;
      // Sem a vizinha, a etapa nasceria e o ajuste seria recusado: metade.
      return !vizinha || etapas.some((e) => e.id === vizinha && !e.is_archived)
        ? { ok: true }
        : { ok: false, situacao: "recusado", motivo: "etapa_nao_encontrada" };
    }
    const etapa = etapas.find((e) => e.id === item.alvo_id && !e.is_archived);
    if (!etapa) return { ok: false, situacao: "recusado", motivo: "etapa_nao_encontrada" };
    const agora = comoEsta(etapa, item.depois as PedidoDeEdicao);
    if (iguais(agora, item.depois)) return { ok: false, situacao: "pulado", motivo: "ja_esta_assim" };
    return iguais(agora, item.antes ?? {}) ? { ok: true } : { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
  },

  async aplicar(ctx, proposta, item) {
    const deps = { supabase: ctx.admin, organizationId: ctx.orgId, actor: atorDe(ctx), requestId: ctx.requestId };
    const pipelineId = proposta.conteudo.funil_id;
    let pedido = item.depois as PedidoDeEdicao;
    const stageId = item.acao === "criar" ? idDoItem(item, "etapa") : (item.alvo_id as string);
    const recibo = { alvo_tipo: "etapa", alvo_id: stageId, ...(item.antes ? { detalhe: { antes: item.antes } } : {}) };
    if (item.acao === "criar") {
      // Criar são duas escritas: a queda no meio se completa aqui, só com o que falta.
      const nova = await etapaNova(ctx, pipelineId, item);
      if (nova?.estado === "pronta") return recibo;
      if (nova?.estado === "mexida") throw new ApiError(409, "state_conflict", { motivo: "mudou_desde_a_previa" }, ctx.requestId);
      if (nova) pedido = nova.pedido;
      else await criarEtapa(deps, { id: stageId, pipelineId, nome: pedido.name as string });
    }
    await atualizarEtapa(deps, { pipelineId, stageId, pedido });
    return recibo;
  },

  async localizar(ctx, proposta, item) {
    if (item.acao === "criar") {
      const nova = await etapaNova(ctx, proposta.conteudo.funil_id, item);
      return nova?.estado === "pronta" ? { alvo_tipo: "etapa", alvo_id: idDoItem(item, "etapa") } : null;
    }
    const etapa = (await lerFunil(ctx.admin, ctx.orgId, proposta.conteudo.funil_id))?.find((e) => e.id === item.alvo_id);
    if (!etapa || !iguais(comoEsta(etapa, item.depois as PedidoDeEdicao), item.depois)) return null;
    return { alvo_tipo: "etapa", alvo_id: etapa.id, ...(item.antes ? { detalhe: { antes: item.antes } } : {}) };
  },

  async noAr(ctx, proposta, item) {
    if (item.acao === "criar") return (await etapaNova(ctx, proposta.conteudo.funil_id, item)) ? "parte" : "nada";
    const etapa = (await lerFunil(ctx.admin, ctx.orgId, proposta.conteudo.funil_id))?.find((e) => e.id === item.alvo_id);
    return etapa ? camposNoAr(comoEsta(etapa, item.depois as PedidoDeEdicao), item.antes ?? {}, item.depois, iguais) : "nada";
  },

  async reverter(ctx, proposta, item) {
    await atualizarEtapa(
      { supabase: ctx.admin, organizationId: ctx.orgId, actor: atorDe(ctx), requestId: ctx.requestId },
      { pipelineId: proposta.conteudo.funil_id, stageId: item.alvo_id as string, pedido: item.antes as PedidoDeEdicao },
    );
    return { alvo_tipo: "etapa", alvo_id: item.alvo_id, detalhe: { antes: item.depois } };
  },
};

/**
 * A etapa nasce só com o nome, no fim do quadro, e os ajustes vêm juntos na escrita seguinte. `metade`: nenhum entrou, e
 * `pedido` é o que falta escrever, sem o nome nem o lugar que alguém já trocou. `mexida`: alguém editou os próprios
 * campos, e escrever por cima apagaria a edição.
 */
async function etapaNova(
  ctx: CtxOperacao, pipelineId: string, item: ItemDaProposta,
): Promise<{ estado: "pronta" } | { estado: "mexida" } | { estado: "metade"; pedido: PedidoDeEdicao } | null> {
  const { data, error } = await ctx.admin
    .from("crm_stages")
    .select("id, position, created_at, updated_at, is_archived, description, win_probability, expected_duration_hours, avisar_na_central, agent_id")
    .eq("organization_id", ctx.orgId)
    .eq("pipeline_id", pipelineId)
    .order("position", { ascending: true });
  if (error) throw new Error(`crm_stages: ${error.message}`);
  const quadro = (data ?? []) as unknown as Array<EtapaLida & { created_at: string; updated_at: string }>;
  const etapa = quadro.find((e) => e.id === idDoItem(item, "etapa"));
  if (!etapa) return null;
  const nascimento: Record<string, unknown> = PADRAO_DA_ETAPA;
  const ajustes = Object.fromEntries(
    Object.keys(nascimento).flatMap((c) => (iguais(item.depois, { [c]: nascimento[c] }) ? [] : [[c, item.depois[c]]])),
  );
  const campos = Object.keys(ajustes);
  const agora = comoEsta(etapa, ajustes);
  if (campos.length > 0 && iguais(agora, ajustes)) return { estado: "pronta" };
  if (etapa.is_archived || campos.some((c) => !iguais(agora, { [c]: nascimento[c] }))) return { estado: "mexida" };
  const vizinha = (item.depois.depois_de as string | null) ?? null;
  const ativas = quadro.filter((e) => !e.is_archived);
  const noLugar = (ativas[ativas.indexOf(etapa) - 1]?.id ?? null) === vizinha;
  // Ela nasce depois de todas: se uma mais antiga vem depois dela, alguém já a pôs onde queria.
  const semLugar = !noLugar && !quadro.some((e) => e.position > etapa.position && Date.parse(e.created_at) < Date.parse(etapa.created_at));
  if (campos.length === 0 && !semLugar) return { estado: "pronta" };
  if (campos.length === 0 && etapa.updated_at !== etapa.created_at) return { estado: "mexida" };
  return { estado: "metade", pedido: { ...ajustes, ...(semLugar ? { depois_de: vizinha } : {}) } };
}
