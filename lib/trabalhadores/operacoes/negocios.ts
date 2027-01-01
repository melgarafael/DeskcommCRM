import { z } from "zod";

import { moveLeadHandler } from "@/app/api/v1/leads/_handler";
import { criarTarefaHandler } from "@/app/api/v1/tasks/_handler";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { ApiError } from "@/lib/api/types";
import { fluxoPedeAgente } from "@/lib/followup/agent-followup-gate";
import type { TriggerConfig } from "@/lib/followup/api-schemas";
import { enrollFollowupFlow } from "@/lib/followup/enroll";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { lerContatosComInscricaoViva } from "@/lib/followup/inscricao-viva";
import { RITMO_DO_LOTE_PADRAO, ritmoDoLoteSchema, vagaDoLote, type RitmoDoLote } from "@/lib/followup/ritmo-do-lote";
import { camposComAnexo, recusaDeMotivoDoGanho, settingsDoFunil, validaCamposExigidos } from "@/lib/leads/campos-exigidos";
import { decideMotivoDaPerda } from "@/lib/leads/motivo-da-perda";
import { PRIORIDADES_DA_TAREFA } from "@/lib/tarefas/tipos";
import { origemDaMissao } from "@/lib/tarefas/vocabulario-de-origem";
import { fusoUtilizavel, fusoValido } from "@/lib/tempo/fusos";

import { LIMITES } from "../contratos";
import { atorDe, efeitosDaSequencia, idDoItem, itemPrevisto, lerLinha, somarEfeitos } from "./crm-comum";
import { atende, lerAgentesDaSequencia, numeroParaConversaNova } from "./negocios-agente";
import { preverCobrancaMensal, preverEntradaNaEtapa, type EtapaDeDestino } from "./negocios-efeitos";
import { lerGrafo, lerModelosDosPassos, lerNumeros, numeroMudou, retratoDoNumero } from "./negocios-mensagens";
import { foraDoLote, lerParaPrever, lerSituacoes, mudouDesdeAPrevia, retratoDe, type SituacaoDoNegocio } from "./negocios-situacao";
import type { Conferencia, CtxOperacao, EfeitoPrevisto, Impedimento, ItemDaProposta, ItemPrevisto, Operacao } from "./tipos";

const negocioIds = z
  .array(z.uuid())
  .min(1)
  .max(LIMITES.itensPorLote)
  .refine((ids) => new Set(ids).size === ids.length, "O mesmo negócio aparece mais de uma vez.");

const pulado = (motivo: string): Conferencia => ({ ok: false, situacao: "pulado", motivo });

const daSituacao = (id: string, acao: string, s: SituacaoDoNegocio | undefined, motivo: string | null, depois: Record<string, unknown>) =>
  itemPrevisto({
    alvo_tipo: "negocio",
    alvo_id: id,
    acao,
    // De quem fica fora, a proposta não guarda nada.
    antes: s && !motivo ? retratoDe(s) : null,
    depois,
    ...(motivo ? { situacao: "pulado", motivo } : {}),
  });

/** Relido no instante de aplicar: o motivo de sair do lote, ou o negócio como está. */
async function relerParaAplicar(ctx: CtxOperacao, item: ItemDaProposta) {
  const s = (await lerSituacoes(ctx, [item.alvo_id as string])).get(item.alvo_id as string);
  const motivo = foraDoLote(s) ?? mudouDesdeAPrevia(item.antes, s as SituacaoDoNegocio);
  return motivo ? { motivo, s: null } : { motivo: null, s: s as SituacaoDoNegocio };
}

const handlerCtx = (ctx: CtxOperacao) => ({ organization_id: ctx.orgId, actor: atorDe(ctx), requestId: ctx.requestId });

// ── mover ────────────────────────────────────────────────────────────────────

export const negociosMoverSchema = z.strictObject({
  negocio_ids: negocioIds,
  etapa_id: z.uuid(),
  /** Obrigatório quando a etapa é de perda. */
  motivo_da_perda: z.string().trim().min(1).max(200).optional(),
  motivo_do_ganho: z.string().trim().min(1).max(200).optional(),
  /** Fica na linha do tempo do negócio. */
  nota: z.string().trim().max(500).optional(),
});
export type NegociosMover = z.infer<typeof negociosMoverSchema>;

interface DepoisDeMover {
  etapa_id: string;
  motivo_da_perda: string | null;
  motivo_do_ganho: string | null;
  nota: string | null;
}

const lerDestino = (ctx: CtxOperacao, id: string) =>
  lerLinha<EtapaDeDestino>(
    ctx,
    "crm_stages",
    id,
    "id, name, pipeline_id, is_won, is_lost, is_archived, avisar_na_central, agent_id",
  );

/** O que o quadro também recusaria neste negócio. */
async function recusaDoDestino(
  ctx: CtxOperacao,
  s: SituacaoDoNegocio,
  destino: EtapaDeDestino,
  settings: unknown,
  motivoDoGanho: string | undefined,
): Promise<string | null> {
  if (s.etapa_id === destino.id) return "ja_no_destino";
  if (s.funil_id !== destino.pipeline_id) return "outro_funil";
  const { faltando } = validaCamposExigidos({
    lead: s.linha,
    settingsDoFunil: settings,
    camposComAnexo: await camposComAnexo(ctx.admin, settings, ctx.orgId, s.id),
    destino: { stageId: destino.id, desfecho: destino.is_won ? "won" : destino.is_lost ? "lost" : null },
    motivoDeGanho: motivoDoGanho ?? null,
  });
  return faltando.length > 0 ? "campos_exigidos" : null;
}

export const negociosMover: Operacao<NegociosMover> = {
  chave: "negocios.mover",
  rotulo: "Mover negócios de etapa",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: true,
  conteudo: negociosMoverSchema,

  async prever(ctx, c) {
    const impedimentos: Impedimento[] = [];
    const itens: ItemPrevisto[] = [];
    const destino = await lerDestino(ctx, c.etapa_id);
    if (!destino || destino.is_archived) impedimentos.push({ codigo: "etapa_nao_encontrada", onde: "etapa_id" });
    else {
      const settings = await settingsDoFunil(ctx.admin, destino.pipeline_id, ctx.orgId);
      // O motivo vale para o lote inteiro: o que um negócio já tem gravado não entra na conta.
      const perda = decideMotivoDaPerda({ etapaDeDestino: destino, motivo: c.motivo_da_perda, statusAtual: "open" });
      if (!perda.ok) impedimentos.push({ codigo: perda.codigo, onde: "motivo_da_perda", detalhe: perda.mensagem });
      const ganho = destino.is_won && recusaDeMotivoDoGanho({ motivo: c.motivo_do_ganho, settingsDoFunil: settings });
      if (ganho) impedimentos.push({ codigo: ganho.codigo, onde: "motivo_do_ganho", detalhe: ganho.mensagem });

      // Motivo só é gravado na etapa que fecha o negócio: nas outras, nada.
      const depois: DepoisDeMover = {
        etapa_id: destino.id,
        motivo_da_perda: (destino.is_lost && c.motivo_da_perda) || null,
        motivo_do_ganho: (destino.is_won && c.motivo_do_ganho) || null,
        nota: c.nota || null,
      };
      const situacoes = await lerParaPrever(ctx, c.negocio_ids, impedimentos);
      for (const id of c.negocio_ids) {
        const s = situacoes.get(id);
        const motivo = foraDoLote(s) ?? (await recusaDoDestino(ctx, s as SituacaoDoNegocio, destino, settings, c.motivo_do_ganho));
        itens.push(daSituacao(id, "mover", s, motivo, { ...depois }));
      }
      const entram = itens.flatMap((i) => (i.situacao === "pendente" ? [situacoes.get(i.alvo_id as string) as SituacaoDoNegocio] : []));
      const efeitos = await preverEntradaNaEtapa(ctx, destino, entram, c.motivo_da_perda ?? null);
      const cobrancas = await preverCobrancaMensal(ctx, destino, entram);
      for (const item of itens) {
        item.efeitos = efeitos.get(item.alvo_id as string) ?? [];
        const cobranca = cobrancas.get(item.alvo_id as string);
        if (!cobranca) continue;
        // Dinheiro que nasce ou para: a pessoa lê o valor de cada negócio, e nenhuma permissão da tarefa cobre.
        item.antes = { ...item.antes, cobranca_mensal: cobranca.antes };
        item.depois = { ...item.depois, cobranca_mensal: cobranca.depois };
        item.efeitos = [
          ...item.efeitos,
          { classe: "dispara_automacao", codigo: cobranca.depois ? "cria_cobranca_mensal" : "encerra_cobranca_mensal", quantidade: 1 },
        ];
      }
    }
    return {
      conteudo: c,
      base: { etapa_id: c.etapa_id, funil_id: destino?.pipeline_id ?? null },
      itens,
      efeitos: somarEfeitos(itens.flatMap((i) => i.efeitos)),
      impedimentos,
      reversivel: false,
    };
  },

  async conferir(ctx, proposta, item) {
    const c = proposta.conteudo;
    const destino = await lerDestino(ctx, c.etapa_id);
    if (!destino || destino.is_archived || destino.pipeline_id !== proposta.base.funil_id) {
      return { ok: false, situacao: "recusado", motivo: "etapa_nao_encontrada" };
    }
    const { motivo, s } = await relerParaAplicar(ctx, item);
    if (!s) {
      // Já chegou lá por outra mão: não é "mudou de etapa", é nada a fazer.
      if (motivo === "mudou_de_etapa" && (await lerLinha<{ stage_id: string }>(ctx, "crm_leads", item.alvo_id as string, "stage_id"))?.stage_id === destino.id) {
        return pulado("ja_no_destino");
      }
      return pulado(motivo as string);
    }
    const recusa = await recusaDoDestino(ctx, s, destino, await settingsDoFunil(ctx.admin, s.funil_id, ctx.orgId), c.motivo_do_ganho);
    if (recusa) return pulado(recusa);
    const cobranca = (await preverCobrancaMensal(ctx, destino, [s])).get(s.id);
    const vista = { antes: item.antes?.cobranca_mensal ?? null, depois: item.depois.cobranca_mensal ?? null };
    return hashDoCorpo(cobranca ?? { antes: null, depois: null }) === hashDoCorpo(vista)
      ? { ok: true }
      : { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
  },

  async aplicar(ctx, proposta, item) {
    const feito = await negociosMover.localizar(ctx, proposta, item);
    if (feito) return feito;
    const depois = item.depois as unknown as DepoisDeMover;
    const movido = await moveLeadHandler(ctx.admin, handlerCtx(ctx), item.alvo_id as string, {
      to_stage_id: depois.etapa_id,
      expected_stage_id: item.antes?.etapa_id as string,
      ...(depois.nota ? { reason: depois.nota } : {}),
      ...(depois.motivo_da_perda ? { lost_reason: depois.motivo_da_perda } : {}),
      ...(depois.motivo_do_ganho ? { won_reason: depois.motivo_do_ganho } : {}),
    });
    return {
      alvo_tipo: "negocio",
      alvo_id: item.alvo_id,
      versao: movido.updated_at as string,
      detalhe: { etapa_anterior: item.antes?.etapa_id },
    };
  },

  async localizar(ctx, proposta, item) {
    const lead = await lerLinha<{ stage_id: string; updated_at: string }>(ctx, "crm_leads", item.alvo_id as string, "stage_id, updated_at");
    if (lead?.stage_id !== proposta.conteudo.etapa_id) return null;
    return {
      alvo_tipo: "negocio",
      alvo_id: item.alvo_id,
      versao: lead.updated_at,
      detalhe: { etapa_anterior: item.antes?.etapa_id },
    };
  },

  async noAr(ctx, _proposta, item) {
    const lead = await lerLinha<{ stage_id: string }>(ctx, "crm_leads", item.alvo_id as string, "stage_id");
    return !lead || lead.stage_id === item.antes?.etapa_id ? "nada" : "nao_da_para_saber";
  },
};

// ── tarefa ───────────────────────────────────────────────────────────────────

export const negociosTarefaSchema = z.strictObject({
  negocio_ids: negocioIds,
  titulo: z.string().trim().min(1).max(255),
  descricao: z.string().trim().max(5000).optional(),
  vence_em: z.iso.datetime({ offset: true }).optional(),
  prioridade: z.enum(PRIORIDADES_DA_TAREFA).default("medium"),
  /** Vazio: o responsável de cada negócio. */
  responsavel_id: z.uuid().optional(),
});
export type NegociosTarefa = z.infer<typeof negociosTarefaSchema>;

interface DepoisDaTarefa {
  titulo: string;
  descricao: string | null;
  vence_em: string | null;
  prioridade: NegociosTarefa["prioridade"];
  responsavel_id: string | null;
  contato_id: string | null;
}

export const negociosTarefa: Operacao<NegociosTarefa> = {
  chave: "negocios.tarefa",
  rotulo: "Criar tarefa para a equipe em cada negócio",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: true,
  conteudo: negociosTarefaSchema,

  async prever(ctx, c) {
    const impedimentos: Impedimento[] = [];
    if (c.responsavel_id) {
      const { data, error } = await ctx.admin
        .from("user_organizations")
        .select("user_id")
        .eq("organization_id", ctx.orgId)
        .eq("user_id", c.responsavel_id)
        .is("revoked_at", null)
        .maybeSingle();
      if (error) throw new Error(`user_organizations: ${error.message}`);
      if (!data) impedimentos.push({ codigo: "pessoa_fora_da_equipe", onde: "responsavel_id" });
    }
    const situacoes = await lerParaPrever(ctx, c.negocio_ids, impedimentos);
    const itens = c.negocio_ids.map((id) => {
      const s = situacoes.get(id);
      const depois: DepoisDaTarefa = {
        titulo: c.titulo,
        descricao: c.descricao || null,
        vence_em: c.vence_em ?? null,
        prioridade: c.prioridade,
        responsavel_id: c.responsavel_id ?? s?.responsavel_id ?? null,
        contato_id: s?.contato_id ?? null,
      };
      const item = daSituacao(id, "criar_tarefa", s, foraDoLote(s), { ...depois });
      if (item.situacao === "pendente") item.efeitos = [{ classe: "aviso_interno", codigo: "tarefa_para_a_equipe", quantidade: 1 }];
      return item;
    });
    return {
      conteudo: c,
      base: {},
      itens,
      efeitos: somarEfeitos(itens.flatMap((i) => i.efeitos)),
      impedimentos,
      reversivel: false,
    };
  },

  async conferir(ctx, _proposta, item) {
    const { motivo, s } = await relerParaAplicar(ctx, item);
    if (!s) return pulado(motivo as string);
    return s.contato_id === item.depois.contato_id ? { ok: true } : { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
  },

  async aplicar(ctx, proposta, item) {
    const feito = await negociosTarefa.localizar(ctx, proposta, item);
    if (feito) return feito;
    const depois = item.depois as unknown as DepoisDaTarefa;
    const { task } = await criarTarefaHandler(ctx.admin, handlerCtx(ctx), {
      id: idDoItem(item, "tarefa"),
      title: depois.titulo,
      description: depois.descricao,
      due_date: depois.vence_em,
      priority: depois.prioridade,
      status: "pending",
      lead_id: item.alvo_id,
      contact_id: depois.contato_id,
      assigned_to: depois.responsavel_id,
      source_kind: origemDaMissao(proposta.tarefa_id),
    });
    return { alvo_tipo: "tarefa_humana", alvo_id: task.id };
  },

  async localizar(ctx, _proposta, item) {
    const id = idDoItem(item, "tarefa");
    return (await lerLinha(ctx, "crm_tasks", id, "id")) ? { alvo_tipo: "tarefa_humana", alvo_id: id } : null;
  },
};

// ── inscrever em sequência ───────────────────────────────────────────────────

export const negociosInscreverSchema = z.strictObject({
  negocio_ids: negocioIds,
  fluxo_id: z.uuid(),
  /** O número por onde a sequência sai. Vazio: o da última conversa de cada cliente. */
  canal_id: z.uuid().optional(),
  /** Quantos por dia e em que horário, por número de WhatsApp. O primeiro dia é amanhã. */
  ritmo: ritmoDoLoteSchema.optional(),
});
export type NegociosInscrever = z.infer<typeof negociosInscreverSchema>;

interface FluxoParaInscrever {
  id: string;
  name: string;
  status: string;
  surface: string | null;
  active_version_id: string | null;
  trigger_config: TriggerConfig | null;
}
const lerFluxo = (ctx: CtxOperacao, id: string) =>
  lerLinha<FluxoParaInscrever>(ctx, "followup_flow_pointers", id, "id, name, status, surface, active_version_id, trigger_config");

/** Aqui o lote FALA com o cliente: qualquer conversa com uma pessoa já tira, e não só a que mudou de mão. */
function foraDaSequencia(s: SituacaoDoNegocio | undefined, vivos: ReadonlySet<string>, canal: string | undefined): string | null {
  const motivo = foraDoLote(s);
  if (motivo) return motivo;
  const { contato_id, assumido, canais } = s as SituacaoDoNegocio;
  if (!contato_id) return "sem_contato";
  if (canal && !canais.includes(canal)) return "sem_conversa_no_canal";
  if (assumido) return "assumido_por_pessoa";
  return vivos.has(contato_id) ? "ja_em_sequencia" : null;
}

interface DepoisDeInscrever {
  fluxo_id: string;
  contato_id: string | null;
  /** O número por onde sai, já resolvido. */
  canal_id: string | null;
  /** Quem escreve. Nulo só em sequência de texto fixo que nenhum agente usa. */
  agente: string | null;
  ritmo: RitmoDoLote;
  /** Só em quem entra: o lugar dele na fila do número. */
  vaga?: number;
}

export const negociosInscrever: Operacao<NegociosInscrever> = {
  chave: "negocios.inscrever",
  rotulo: "Colocar negócios em uma sequência de retorno",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: false,
  conteudo: negociosInscreverSchema,

  async prever(ctx, c) {
    const impedimentos: Impedimento[] = [];
    const fluxo = await lerFluxo(ctx, c.fluxo_id);
    if (!fluxo) impedimentos.push({ codigo: "fluxo_nao_encontrado", onde: "fluxo_id" });
    else if (fluxo.surface === "atendimento") impedimentos.push({ codigo: "fluxo_e_roteiro_de_atendimento", onde: "fluxo_id" });
    else if (fluxo.status !== "active" || !fluxo.active_version_id) impedimentos.push({ codigo: "fluxo_desligado", onde: "fluxo_id" });

    const desenho = await lerGrafo(ctx, fluxo?.active_version_id);
    const grafo = flowGraphSchema.safeParse(desenho);
    const org = await ctx.admin.from("organizations").select("timezone").eq("id", ctx.orgId).maybeSingle();
    if (org.error) throw new Error(`organizations: ${org.error.message}`);
    if (c.ritmo?.fuso && !fusoValido(c.ritmo.fuso)) impedimentos.push({ codigo: "fuso_invalido", onde: "ritmo.fuso" });
    const ritmo: RitmoDoLote = {
      ...(c.ritmo ?? RITMO_DO_LOTE_PADRAO),
      fuso: fusoUtilizavel(c.ritmo?.fuso, (org.data as { timezone: string | null } | null)?.timezone),
    };

    const situacoes = await lerParaPrever(ctx, c.negocio_ids, impedimentos);
    const contatos = [...situacoes.values()].flatMap((s) => (s.contato_id ? [s.contato_id] : []));
    const vivos = await lerContatosComInscricaoViva(ctx.admin, ctx.orgId, contatos);
    const pedeAgente = grafo.success && fluxoPedeAgente(grafo.data);
    const agentes = await lerAgentesDaSequencia(ctx, c.fluxo_id);
    const semConversa = [...situacoes.values()].some((s) => !s.canal_id);
    const numeroNovo = semConversa && !c.canal_id ? await numeroParaConversaNova(ctx) : null;
    const vagas = new Map<string, number>();
    const itens = c.negocio_ids.map((id) => {
      const s = situacoes.get(id);
      const canal = c.canal_id ?? s?.canal_id ?? numeroNovo;
      const agente = (s && agentes.find((a) => atende(a, canal, s.funil_id))?.id) ?? null;
      const motivo = foraDaSequencia(s, vivos, c.canal_id) ?? (pedeAgente && !agente ? "sem_agente_na_sequencia" : null);
      const depois: DepoisDeInscrever = { fluxo_id: c.fluxo_id, contato_id: s?.contato_id ?? null, canal_id: canal, agente, ritmo };
      if (!motivo && s?.contato_id) {
        // Dois negócios do mesmo cliente são uma conversa só.
        vivos.add(s.contato_id);
        const numero = canal ?? "sem_numero";
        depois.vaga = vagas.get(numero) ?? 0;
        vagas.set(numero, depois.vaga + 1);
      }
      const item = daSituacao(id, "inscrever", s, motivo, { ...depois });
      if (!motivo) {
        const de = { origem: fluxo?.name ?? "", origem_id: c.fluxo_id };
        const efeitos: EfeitoPrevisto[] = [{ classe: "fala_com_cliente", codigo: "entra_na_sequencia", quantidade: 1, ...de }];
        if (grafo.success) efeitos.push(...efeitosDaSequencia(grafo.data, 1, de, fluxo?.trigger_config));
        item.efeitos = efeitos;
      }
      return item;
    });
    const canalDe = (i: ItemPrevisto) => i.depois.canal_id as string | null;
    const modelos = (await lerModelosDosPassos(ctx, desenho, [...new Set(itens.flatMap((i) => canalDe(i) ?? []))])).impressoes;
    const numeros = await lerNumeros(ctx, itens.flatMap((i) => (i.situacao === "pendente" && canalDe(i)) || []));
    for (const i of itens) if (i.situacao === "pendente") i.antes = { ...i.antes, ...retratoDoNumero(numeros.get(canalDe(i) ?? "")) };
    return {
      conteudo: c,
      // Sem modelo citado, a versão da sequência já guarda todo o texto.
      base: { versao_ativa: fluxo?.active_version_id ?? null, ritmo, ...(modelos ? { modelos_de_mensagem: modelos } : {}) },
      itens,
      efeitos: somarEfeitos(itens.flatMap((i) => i.efeitos)),
      impedimentos,
      reversivel: false,
    };
  },

  async conferir(ctx, proposta, item) {
    const fluxo = await lerFluxo(ctx, proposta.conteudo.fluxo_id);
    if (fluxo?.status !== "active") return { ok: false, situacao: "recusado", motivo: "fluxo_desligado" };
    // Outra versão é outro texto: quem aprovou não leu o que sairia agora.
    if (fluxo.active_version_id !== proposta.base.versao_ativa) {
      return { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
    }
    // O modelo mora fora da versão: ele muda sem a sequência mudar.
    const { agente, canal_id } = item.depois as unknown as DepoisDeInscrever;
    const modelos = proposta.base.modelos_de_mensagem as Record<string, string> | undefined;
    if (modelos && canal_id && (await lerModelosDosPassos(ctx, await lerGrafo(ctx, fluxo.active_version_id), [canal_id])).impressoes?.[canal_id] !== modelos[canal_id]) {
      return { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
    }
    const { motivo, s } = await relerParaAplicar(ctx, item);
    if (!s) return pulado(motivo as string);
    if (s.contato_id !== item.depois.contato_id) return { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
    const vivos = await lerContatosComInscricaoViva(ctx.admin, ctx.orgId, s.contato_id ? [s.contato_id] : []);
    const fora = foraDaSequencia(s, vivos, proposta.conteudo.canal_id);
    if (fora) return pulado(fora);
    // Sem conversa, vale o número aprovado, e não o padrão de agora. Sem número gravado, sairia por um que ninguém viu.
    const canal = proposta.conteudo.canal_id ?? s.canal_id ?? canal_id;
    if (!canal) {
      return { ok: false, situacao: "recusado", motivo: (await numeroParaConversaNova(ctx)) ? "mudou_desde_a_previa" : "service_channel_not_found" };
    }
    if (canal !== canal_id) return { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
    if (numeroMudou(item.antes, (await lerNumeros(ctx, [canal_id])).get(canal_id))) {
      return { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
    }
    const segue = agente === null || (await lerAgentesDaSequencia(ctx, fluxo.id)).some((a) => a.id === agente && atende(a, canal_id, s.funil_id));
    return segue ? { ok: true } : { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
  },

  async aplicar(ctx, proposta, item) {
    const feito = await negociosInscrever.localizar(ctx, proposta, item);
    if (feito) return feito;
    const depois = item.depois as unknown as DepoisDeInscrever;
    const r = await enrollFollowupFlow(ctx.admin, {
      organizationId: ctx.orgId,
      pointerId: depois.fluxo_id,
      contactId: depois.contato_id as string,
      channelSessionId: depois.canal_id ?? undefined,
      agentId: depois.agente,
      versaoEsperada: proposta.base.versao_ativa as string,
      actorUserId: ctx.ator.userId,
      requestId: ctx.requestId,
      nextEvalAt: vagaDoLote(depois.ritmo, new Date(), depois.vaga as number).next_eval_at,
    });
    // Entre a conferência e agora: alguém pôs o cliente em um retorno, ou publicou outra versão da sequência.
    if (!r.ok) {
      const motivo = r.code === "conflict" ? "ja_em_sequencia" : r.code === "flow_version_changed" ? "mudou_desde_a_previa" : null;
      throw new ApiError(r.status, r.code, motivo ? { motivo } : undefined, ctx.requestId, r.message);
    }
    return { alvo_tipo: "inscricao", alvo_id: r.enrollment.id as string };
  },

  /** Uma inscrição viva por contato é regra do banco: a deste fluxo, nascida depois da proposta, é a nossa. */
  async localizar(ctx, proposta, item) {
    const { data, error } = await ctx.admin
      .from("followup_enrollments")
      .select("id")
      .eq("organization_id", ctx.orgId)
      .eq("pointer_id", proposta.conteudo.fluxo_id)
      .eq("contact_id", item.depois.contato_id as string)
      .gte("started_at", proposta.created_at)
      .order("started_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`followup_enrollments: ${error.message}`);
    return data ? { alvo_tipo: "inscricao", alvo_id: (data as { id: string }).id } : null;
  },
};
