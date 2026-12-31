import { z } from "zod";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { triggerConfigSchema, type TriggerConfig } from "@/lib/followup/api-schemas";
import { flowGraphSchema, type FlowGraph } from "@/lib/followup/graph-schema";
import { lerContatosComInscricaoViva } from "@/lib/followup/inscricao-viva";
import { montarEscada } from "@/lib/followup/modelos/escada";
import { conferirFluxoParaPublicar, reverterFluxo } from "@/lib/followup/publicar-fluxo";
import { createSupabaseSilenceSweepDb } from "@/lib/followup/silence-sweep";

import { emTransacao } from "../propostas/comum";
import { conferirContato, textosDe } from "./contato-no-texto";
import { camposNoAr, efeitosDaSequencia, idDoItem, impedimentosDe, itemPrevisto, lerLinha } from "./crm-comum";
import type { CtxOperacao, EfeitoPrevisto, Impedimento, ItemDaProposta, Operacao, Recibo } from "./tipos";

const MINUTO = 60_000;

export const conteudoDoRetorno = {
  nome: z.string().trim().min(1).max(80),
  /** O fluxo inteiro, como o construtor grava. Use `escada` quando forem só mensagens em sequência. */
  grafo: flowGraphSchema.optional(),
  escada: z
    .strictObject({
      mensagens: z
        .array(
          z.strictObject({
            /** Tempo de espera antes desta mensagem. */
            depois_de_minutos: z.number().int().min(5).max(129_600).optional(),
            texto: z.string().trim().min(1).max(2000),
          }),
        )
        .min(1)
        .max(8),
      /** Quanto se espera a resposta antes da próxima. */
      espera_da_resposta_minutos: z.number().int().min(15).max(43_200).default(1440),
      /** O que o cliente escreve quando aceita. */
      resposta_de_aceite: z.string().trim().min(1).max(80).default("sim"),
    })
    .optional(),
  /** O que acontece com a sequência quando alguém da equipe assume a conversa. */
  ao_assumir: z.enum(["pause", "cancel", "allow"]).optional(),
  publicar: z
    .boolean()
    .optional()
    .describe("false guarda uma sequência nova só como rascunho. Para publicar depois, outra proposta de retorno.fluxo com fluxo_id e nome, sem grafo nem escada."),
};
const umCaminho = (c: { grafo?: unknown; escada?: unknown }) => Boolean(c.grafo) !== Boolean(c.escada);
export const UM_CAMINHO = "Mande o grafo ou a escada, um dos dois.";

export const retornoFluxoSchema = z
  .strictObject({
    /** Vazio cria um fluxo novo. Com `fluxo_id` e sem `grafo` nem `escada`, publica o rascunho que está guardado. */
    fluxo_id: z.uuid().optional(),
    ...conteudoDoRetorno,
    /** Vazio: fluxo novo nasce manual, e o que já existe mantém o gatilho dele. */
    gatilho: triggerConfigSchema.optional(),
  })
  .refine((c) => umCaminho(c) || (Boolean(c.fluxo_id) && !c.grafo && !c.escada), UM_CAMINHO)
  .refine((c) => c.publicar !== false || !c.fluxo_id, "Só uma sequência nova pode ficar em rascunho.");
export type RetornoFluxo = z.infer<typeof retornoFluxoSchema>;

export function grafoDoRetorno(c: Pick<RetornoFluxo, "grafo" | "escada">): FlowGraph {
  if (c.grafo) return c.grafo;
  const escada = c.escada as NonNullable<RetornoFluxo["escada"]>;
  return montarEscada({
    toques: escada.mensagens.map((m, i) => ({
      texto: m.texto,
      rotulo: `Mensagem ${i + 1}`,
      ...(m.depois_de_minutos ? { esperaAntesMs: m.depois_de_minutos * MINUTO } : {}),
    })),
    prazoDeRespostaMs: escada.espera_da_resposta_minutos * MINUTO,
    sim: { rotulo: "Aceitou", padrao: escada.resposta_de_aceite },
    notaDeResposta: "O cliente respondeu. O atendimento segue na conversa.",
  });
}

/** O que a publicação deste gatilho põe para sair. Manual não põe nada: alguém escolhe quem entra. */
export async function efeitosDoGatilho(
  ctx: CtxOperacao,
  gatilho: TriggerConfig,
  grafo: FlowGraph,
  origem: { nome: string; id?: string },
): Promise<EfeitoPrevisto[]> {
  if (gatilho.kind === "manual") return [];
  const de = { origem: origem.nome, ...(origem.id ? { origem_id: origem.id } : {}) };
  const efeitos: EfeitoPrevisto[] = [];
  if (gatilho.kind === "silence") {
    // A varredura do minuto seguinte alcança quem JÁ está em silêncio. É o teto: ela
    // ainda deixa de fora quem está com uma pessoa, com retorno marcado ou em pausa.
    const { threshold_minutes: minimo, max_silence_minutes: maximo, segments } = gatilho.params;
    const ha = (minutos: number) => new Date(Date.now() - minutos * MINUTO).toISOString();
    const calados = await createSupabaseSilenceSweepDb(ctx.admin).loadSilentContactIds(
      ctx.orgId,
      ha(minimo),
      segments ?? [],
      maximo && maximo > minimo ? ha(maximo) : undefined,
    );
    const vivos = await lerContatosComInscricaoViva(ctx.admin, ctx.orgId, calados);
    const quantidade = calados.filter((id) => !vivos.has(id)).length;
    if (quantidade > 0) efeitos.push({ classe: "fala_com_cliente", codigo: "alcanca_quem_ja_esta_em_silencio", quantidade, ...de });
  }
  efeitos.push({ classe: "saida_futura", codigo: `gatilho_${gatilho.kind}`, quantidade: null, ...de });
  efeitos.push(...efeitosDaSequencia(grafo, null, de, gatilho));
  return efeitos;
}

interface Ponteiro {
  id: string;
  name: string;
  status: string;
  surface: string | null;
  active_version_id: string | null;
  trigger_config: TriggerConfig | null;
  handoff_policy: string;
  draft_graph: unknown;
  updated_at: string;
}
const lerPonteiro = (ctx: CtxOperacao, id: string) =>
  lerLinha<Ponteiro>(
    ctx,
    "followup_flow_pointers",
    id,
    "id, name, status, surface, active_version_id, trigger_config, handoff_policy, draft_graph, updated_at",
  );

export async function nomeDeFluxoLivre(ctx: CtxOperacao, nome: string, excetoId: string | null): Promise<boolean> {
  const { data, error } = await ctx.admin
    .from("followup_flow_pointers")
    .select("id")
    .eq("organization_id", ctx.orgId)
    .eq("name", nome)
    .maybeSingle();
  if (error) throw new Error(`followup_flow_pointers: ${error.message}`);
  return !data || (data as { id: string }).id === excetoId;
}

interface FluxoPronto {
  nome: string;
  grafo: FlowGraph;
  gatilho: TriggerConfig;
  ao_assumir: "pause" | "cancel" | "allow";
  /** Publicar liga, também o que estava desligado. Falso: fica em rascunho. */
  is_active: boolean;
}
/** O que o fluxo novo traz sem ninguém pedir. */
export const PADRAO_DO_FLUXO = { is_active: true, send_when_assigned: false };

const reciboDoFluxo = (item: Pick<ItemDaProposta, "antes">, id: string, versao: string | null): Recibo => ({
  alvo_tipo: "fluxo_de_retorno",
  alvo_id: id,
  ...(versao ? { versao } : {}),
  ...(item.antes ? { detalhe: { antes: item.antes } } : {}),
});

/** A versão de antes no ar, ou nenhuma sequência, é como era. Uma terceira não diz por onde a sequência passou. */
const versaoDeAntesNoAr = (atual: { active_version_id: string | null } | null, item: ItemDaProposta) =>
  !atual || atual.active_version_id === item.antes?.versao_ativa;

export const retornoFluxo: Operacao<RetornoFluxo> = {
  chave: "retorno.fluxo",
  rotulo: "Sequência de retorno",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: false,
  conteudo: retornoFluxoSchema,

  async prever(ctx, c) {
    const impedimentos: Impedimento[] = [];
    const atual = c.fluxo_id ? await lerPonteiro(ctx, c.fluxo_id) : null;
    const guardado = c.grafo || c.escada ? null : flowGraphSchema.safeParse(atual?.draft_graph);
    if (guardado && !guardado.success) {
      const codigo = atual ? "rascunho_nao_pode_ser_lido" : "fluxo_nao_encontrado";
      return { conteudo: c, base: {}, itens: [], efeitos: [], impedimentos: [{ codigo, onde: "fluxo_id" }], reversivel: false };
    }
    const grafo = guardado?.data ?? grafoDoRetorno(c);
    const publicar = c.publicar !== false;
    if (c.fluxo_id && !atual) impedimentos.push({ codigo: "fluxo_nao_encontrado", onde: "fluxo_id" });
    if (atual?.surface === "atendimento") impedimentos.push({ codigo: "fluxo_e_roteiro_de_atendimento", onde: "fluxo_id" });
    if (!(await nomeDeFluxoLivre(ctx, c.nome, c.fluxo_id ?? null))) {
      impedimentos.push({ codigo: "nome_de_fluxo_repetido", onde: "nome", detalhe: c.nome });
    }
    const depois: FluxoPronto = {
      nome: c.nome,
      grafo,
      gatilho: c.gatilho ?? atual?.trigger_config ?? { kind: "manual" },
      ao_assumir: c.ao_assumir ?? (atual?.handoff_policy as FluxoPronto["ao_assumir"] | undefined) ?? "pause",
      is_active: publicar,
    };
    impedimentos.push(
      ...(await impedimentosDe(() =>
        conferirFluxoParaPublicar(ctx.admin, ctx, {
          id: c.fluxo_id ?? idDoItem({ id: ctx.orgId }, "fluxo-em-previa"),
          draft_graph: grafo,
          trigger_config: depois.gatilho,
        }),
      )),
    );
    const noAr = atual?.active_version_id
      ? await lerLinha<{ graph: unknown }>(ctx, "followup_flow_versions", atual.active_version_id, "graph")
      : null;
    const contato = await conferirContato(ctx, textosDe(grafo), textosDe([atual?.draft_graph, noAr?.graph]), "mensagens", "saida_futura");
    impedimentos.push(...contato.impedimentos);
    const efeitos = [
      ...(publicar ? await efeitosDoGatilho(ctx, depois.gatilho, grafo, { nome: c.nome, id: c.fluxo_id }) : []),
      ...contato.avisos,
    ];
    return {
      conteudo: c,
      // A situação e o rascunho são o que publicar troca sem a pessoa pedir: desfazer precisa deles como estavam.
      base: { versao_ativa: atual?.active_version_id ?? null, situacao: atual?.status ?? null, rascunho: atual?.draft_graph ?? null },
      itens: [
        itemPrevisto({
          alvo_tipo: "fluxo_de_retorno",
          alvo_id: c.fluxo_id ?? null,
          acao: atual ? "alterar" : "criar",
          antes: atual && {
            nome: atual.name,
            gatilho: atual.trigger_config,
            ao_assumir: atual.handoff_policy,
            is_active: atual.status === "active",
            versao_ativa: atual.active_version_id,
            atualizado_em: atual.updated_at,
          },
          depois: { ...(atual ? {} : PADRAO_DO_FLUXO), ...depois },
          efeitos,
        }),
      ],
      efeitos,
      impedimentos,
      // Sem versão anterior não há para onde voltar: o fluxo novo se desliga na tela.
      reversivel: Boolean(atual?.active_version_id),
    };
  },

  async conferir(ctx, _proposta, item) {
    const id = item.acao === "criar" ? idDoItem(item, "fluxo") : (item.alvo_id as string);
    if (!(await nomeDeFluxoLivre(ctx, String(item.depois.nome), id))) {
      return { ok: false, situacao: "recusado", motivo: "nome_de_fluxo_repetido" };
    }
    if (item.acao === "criar") return { ok: true };
    const atual = await lerPonteiro(ctx, id);
    if (!atual) return { ok: false, situacao: "recusado", motivo: "fluxo_nao_encontrado" };
    return atual.updated_at === item.antes?.atualizado_em ? { ok: true } : { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
  },

  async aplicar(ctx, proposta, item) {
    const feito = await retornoFluxo.localizar(ctx, proposta, item);
    if (feito) return feito;
    const depois = item.depois as unknown as FluxoPronto;
    const criar = item.acao === "criar";
    const id = criar ? idDoItem(item, "fluxo") : (item.alvo_id as string);
    const { graph } = await conferirFluxoParaPublicar(ctx.admin, ctx, { id, draft_graph: depois.grafo, trigger_config: depois.gatilho });
    const valores = [ctx.orgId, id, depois.nome, JSON.stringify(depois.grafo), JSON.stringify(depois.gatilho), depois.ao_assumir];
    // Gravar e publicar entram juntos ou não entram: a sequência nunca fica com o gatilho novo e o texto velho.
    const versao = await emTransacao(getRequestPool(), async (db) => {
      if (criar) await db.query(CRIAR, valores).catch((erro: unknown) => recusarNomeRepetido(ctx, erro));
      else {
        // Só por cima do que a pessoa viu: o rascunho que a equipe salvou no meio fica.
        const { rowCount } = await db.query(ALTERAR, [...valores, item.antes?.atualizado_em]).catch((erro: unknown) => recusarNomeRepetido(ctx, erro));
        if (!rowCount) throw new ApiError(409, "state_conflict", { motivo: "mudou_desde_a_previa" }, ctx.requestId);
      }
      if (!depois.is_active) return null;
      const { rows } = await db.query<{ versao: string }>("select public.fn_publish_followup_flow_version($1, $2, $3, $4) as versao", [
        ctx.orgId, id, JSON.stringify(graph), ctx.ator.userId,
      ]);
      return rows[0]!.versao;
    });
    if (criar) auditarFluxo(ctx, "followup_flow.created", id, { name: depois.nome });
    else auditarFluxo(ctx, "followup_flow.updated", id, { fields: ["name", "draft_graph", "trigger_config", "handoff_policy"] });
    if (versao) auditarFluxo(ctx, "followup_flow.published", id, { version_id: versao });
    return reciboDoFluxo(item, id, versao);
  },

  /**
   * Quem responde é a versão publicada: desligar a sequência, ou trocar o nome e o gatilho dela, não tira do ar o texto
   * que entrou. Criar é uma transação só: se a sequência existe, entrou inteira.
   */
  async localizar(ctx, proposta, item) {
    const id = item.acao === "criar" ? idDoItem(item, "fluxo") : (item.alvo_id as string);
    const atual = await lerPonteiro(ctx, id);
    if (!atual) return null;
    if (item.acao === "criar") return reciboDoFluxo(item, id, atual.active_version_id);
    if (item.recibo) return atual.active_version_id === item.recibo.versao ? item.recibo : null;
    const { data, error } = await ctx.admin
      .from("followup_flow_versions")
      .select("id, graph")
      .eq("organization_id", ctx.orgId)
      .eq("pointer_id", id)
      .gte("created_at", proposta.created_at)
      .order("created_at", { ascending: true });
    if (error) throw new Error(`followup_flow_versions: ${error.message}`);
    const aprovado = hashDoCorpo(item.depois.grafo);
    const iguais = ((data ?? []) as Array<{ id: string; graph: unknown }>).filter(
      (v) => v.id !== item.antes?.versao_ativa && hashDoCorpo(v.graph) === aprovado,
    );
    const nossa = iguais.find((v) => v.id === atual.active_version_id) ?? iguais[0];
    return nossa ? reciboDoFluxo(item, id, nossa.id) : null;
  },

  /** Desfazer troca numa escrita só o texto, o nome, o começo e o que fazer ao assumir: algum deles ainda novo diz que ela não aconteceu. */
  async noAr(ctx, _proposta, item) {
    // Aplicar também é uma transação só, e guarda a versão: não achá-la é não ter entrado.
    if (!item.recibo) return "nada";
    const atual = await lerPonteiro(ctx, item.alvo_id as string);
    if (!atual || versaoDeAntesNoAr(atual, item)) return "nada";
    const agora = { nome: atual.name, gatilho: atual.trigger_config, ao_assumir: atual.handoff_policy };
    const { nome, gatilho, ao_assumir } = item.depois;
    const iguais = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(b).every((c) => hashDoCorpo(a[c]) === hashDoCorpo(b[c]));
    return camposNoAr(agora, item.antes ?? {}, { nome, gatilho, ao_assumir }, iguais) === "parte" ? "parte" : "nao_da_para_saber";
  },

  /**
   * Volta tudo o que a publicação trocou, inclusive ligado ou desligado: só a versão deixaria o gatilho novo com o
   * texto velho, e a sequência que a pessoa tinha desligado continuaria no ar. O nome, o rascunho e o resto só voltam se
   * ainda forem o que a proposta gravou: o que a equipe mudou depois fica. Gatilho trocado para tudo: ele e o texto valem juntos.
   */
  async reverter(ctx, proposta, item) {
    const antes = item.antes as { nome: string; gatilho: TriggerConfig; ao_assumir: string; versao_ativa: string };
    const id = item.alvo_id as string;
    const atual = await lerPonteiro(ctx, id);
    if (!atual) throw new ApiError(409, "state_conflict", { motivo: "fluxo_nao_encontrado" }, ctx.requestId);
    const depois = item.depois as unknown as FluxoPronto;
    if (atual.active_version_id !== item.recibo?.versao || hashDoCorpo(atual.trigger_config) !== hashDoCorpo(depois.gatilho)) {
      throw new ApiError(409, "state_conflict", { motivo: "mudou_desde_a_aplicacao" }, ctx.requestId);
    }
    const semEdicao = hashDoCorpo(atual.draft_graph) === hashDoCorpo(depois.grafo);
    const versao = await lerLinha<{ pointer_id: string }>(ctx, "followup_flow_versions", antes.versao_ativa, "pointer_id");
    if (versao?.pointer_id !== id) throw new ApiError(409, "state_conflict", { motivo: "versao_nao_encontrada" }, ctx.requestId);
    // Uma escrita só, e só se ninguém salvou depois desta leitura.
    const campos = {
      ...(atual.name === depois.nome ? { name: antes.nome } : {}),
      trigger_config: antes.gatilho,
      ...(atual.handoff_policy === depois.ao_assumir ? { handoff_policy: antes.ao_assumir } : {}),
      ...(atual.status === "active" ? { status: proposta.base.situacao } : {}),
      active_version_id: antes.versao_ativa,
      ...(semEdicao ? { draft_graph: proposta.base.rascunho } : {}),
    };
    const { data, error } = await ctx.admin
      .from("followup_flow_pointers")
      .update({ ...campos, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("organization_id", ctx.orgId)
      .eq("updated_at", atual.updated_at)
      .select("id")
      .maybeSingle();
    if (error) throw new Error(`followup_flow_pointers: ${error.message}`);
    if (!data) throw new ApiError(409, "state_conflict", { motivo: "mudou_desde_a_aplicacao" }, ctx.requestId);
    auditarFluxo(ctx, "followup_flow.updated", id, { fields: Object.keys(campos) });
    auditarFluxo(ctx, "followup_flow.rolled_back", id, { version_id: antes.versao_ativa });
    return { alvo_tipo: "fluxo_de_retorno", alvo_id: id, versao: antes.versao_ativa };
  },
};

const CRIAR = `insert into public.followup_flow_pointers (organization_id, id, name, draft_graph, trigger_config, handoff_policy)
  values ($1, $2, $3, $4, $5, $6)`;
const ALTERAR = `update public.followup_flow_pointers
    set name = $3, draft_graph = $4, trigger_config = $5, handoff_policy = $6, updated_at = clock_timestamp()
  where organization_id = $1 and id = $2 and updated_at = $7::timestamptz`;

/** O nome foi pego entre a conferência e a escrita. */
function recusarNomeRepetido(ctx: CtxOperacao, erro: unknown): never {
  if ((erro as { code?: string }).code !== "23505") throw erro;
  throw new ApiError(409, "conflict", { motivo: "nome_de_fluxo_repetido" }, ctx.requestId, "Já existe um fluxo com este nome.");
}

const auditarFluxo = (ctx: CtxOperacao, action: `followup_flow.${"created" | "updated" | "published" | "rolled_back"}`, id: string, metadata: Record<string, unknown>) =>
  void audit({
    action,
    actorUserId: ctx.ator.userId,
    organizationId: ctx.orgId,
    resourceType: "followup_flow_pointer",
    resourceId: id,
    requestId: ctx.requestId,
    metadata,
  });

export const retornoReverterSchema = z.strictObject({ fluxo_id: z.uuid(), versao_id: z.uuid() });
export type RetornoReverter = z.infer<typeof retornoReverterSchema>;

export const retornoReverter: Operacao<RetornoReverter> = {
  chave: "retorno.reverter",
  rotulo: "Voltar a sequência de retorno para uma versão anterior",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: false,
  conteudo: retornoReverterSchema,

  async prever(ctx, c) {
    const impedimentos: Impedimento[] = [];
    const atual = await lerPonteiro(ctx, c.fluxo_id);
    const versao = await lerLinha<{ pointer_id: string; graph: unknown }>(
      ctx,
      "followup_flow_versions",
      c.versao_id,
      "pointer_id, graph",
    );
    if (!atual) impedimentos.push({ codigo: "fluxo_nao_encontrado", onde: "fluxo_id" });
    else if (!versao || versao.pointer_id !== c.fluxo_id) impedimentos.push({ codigo: "versao_nao_encontrada", onde: "versao_id" });
    const grafo = flowGraphSchema.safeParse(versao?.graph);
    const ligado = atual?.status === "active" && atual.trigger_config && grafo.success;
    const igual = atual?.active_version_id === c.versao_id;
    const efeitos =
      ligado && !igual
        ? await efeitosDoGatilho(ctx, atual.trigger_config as TriggerConfig, grafo.data, { nome: atual.name, id: atual.id })
        : [];
    return {
      conteudo: c,
      base: { versao_ativa: atual?.active_version_id ?? null },
      itens: [
        itemPrevisto({
          alvo_tipo: "fluxo_de_retorno",
          alvo_id: c.fluxo_id,
          acao: "reverter",
          antes: { versao_ativa: atual?.active_version_id ?? null },
          // O texto que volta ao ar, e não só o código da versão.
          depois: { versao_id: c.versao_id, grafo: grafo.success ? grafo.data : null },
          efeitos,
          ...(igual ? { situacao: "pulado", motivo: "ja_esta_assim" } : {}),
        }),
      ],
      efeitos,
      impedimentos,
      reversivel: Boolean(atual?.active_version_id),
    };
  },

  async conferir(ctx, _proposta, item) {
    const atual = await lerPonteiro(ctx, item.alvo_id as string);
    if (!atual) return { ok: false, situacao: "recusado", motivo: "fluxo_nao_encontrado" };
    if (atual.active_version_id === item.depois.versao_id) return { ok: false, situacao: "pulado", motivo: "ja_esta_assim" };
    return atual.active_version_id === item.antes?.versao_ativa
      ? { ok: true }
      : { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
  },

  async aplicar(ctx, _proposta, item) {
    const versao = item.depois.versao_id as string;
    await reverterFluxo(ctx.admin, { ...ctx, userId: ctx.ator.userId }, { pointerId: item.alvo_id as string, versionId: versao });
    return reciboDoFluxo(item, item.alvo_id as string, versao);
  },

  async localizar(ctx, _proposta, item) {
    const versao = item.depois.versao_id as string;
    const atual = await lerPonteiro(ctx, item.alvo_id as string);
    return atual?.active_version_id === versao ? reciboDoFluxo(item, atual.id, versao) : null;
  },

  async noAr(ctx, _proposta, item) {
    return versaoDeAntesNoAr(await lerPonteiro(ctx, item.alvo_id as string), item) ? "nada" : "nao_da_para_saber";
  },

  async reverter(ctx, _proposta, item) {
    const versao = item.antes?.versao_ativa as string;
    await reverterFluxo(ctx.admin, { ...ctx, userId: ctx.ator.userId }, { pointerId: item.alvo_id as string, versionId: versao });
    return { alvo_tipo: "fluxo_de_retorno", alvo_id: item.alvo_id, versao };
  },
};
