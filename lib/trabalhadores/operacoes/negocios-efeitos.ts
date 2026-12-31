import { randomUUID } from "node:crypto";

import { selecionarRegrasDoEvento } from "@/lib/automation/engine";
import { configDaEtapaParada } from "@/lib/automation/gatilhos-de-tempo";
import { ACOES_QUE_FALAM_COM_O_CLIENTE } from "@/lib/automation/parada-no-assistido";
import { alcancaEtapa } from "@/lib/automation/prazos-da-etapa-parada";
import { lerAtribuicaoDaVenda } from "@/lib/conversoes/leitura-da-atribuicao";
import { lerRegrasDaEtapa } from "@/lib/conversoes/regras-google";
import { lerRegraMetaDaEtapa } from "@/lib/conversoes/regras-meta";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { CHAVE_DA_COMANDA_NO_GANHO } from "@/lib/financeiro/comanda-do-ganho.handler";
import { diaDoMesDoNegocio, fimDaRecorrencia, valorLancavel } from "@/lib/financeiro/recorrencia-do-negocio";
import { carregaFluxosPorEtapa } from "@/lib/followup/fluxos-da-etapa";
import type { TriggerConfig } from "@/lib/followup/api-schemas";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { createSupabaseSaidaDaEtapaDb } from "@/lib/followup/saida-da-etapa";
import { estadoDoModulo } from "@/lib/instalacao/modulos";
import { recorrenciaNoGanhoLigada } from "@/lib/schemas/settings";

import { efeitosDaSequencia, lerLinha } from "./crm-comum";
import type { SituacaoDoNegocio } from "./negocios-situacao";
import type { ClasseDeEfeito } from "../contratos";
import type { CtxOperacao, EfeitoPrevisto } from "./tipos";

export interface EtapaDeDestino {
  id: string;
  name: string;
  pipeline_id: string;
  is_won: boolean;
  is_lost: boolean;
  is_archived: boolean;
  avisar_na_central: boolean | null;
  agent_id: string | null;
}

/** Só mexe no próprio CRM. Uma ação nova fica fora até alguém decidir: cai em `desconhecido`, que barra. */
export const ACOES_INTERNAS: readonly string[] = [
  "add_tag",
  "remove_tag",
  "assign_owner",
  "create_task",
  "apply_task_plan",
  "set_lead_date_field",
  "define_sector",
  "archive_conversation",
];

export function efeitoDaAcao(tipo: string): ClasseDeEfeito {
  if (tipo === "call_webhook") return "sistema_externo";
  if (ACOES_QUE_FALAM_COM_O_CLIENTE.includes(tipo) || tipo === "request_satisfaction") return "fala_com_cliente";
  if (tipo === "notify_team") return "aviso_interno";
  if (ACOES_INTERNAS.includes(tipo)) return "dispara_automacao";
  // `ai_decide` escolhe na hora, e `create_or_move_lead` leva o negócio a outra etapa, com os efeitos dela.
  return "desconhecido";
}

const GATILHOS = ["lead.stage_changed", "lead.won", "lead.lost"];
const EM_PARALELO = 10;

interface RegraDeConsequencia {
  id: string;
  name: string;
  trigger_event: string;
  trigger_config: unknown;
  actions: Array<{ type: string }>;
}

/**
 * Regras que a mudança só alcança depois: trocar o responsável avisa quem ouve a troca, a data marcada
 * vence, e a etapa nova começa a contar parada. As condições delas não são avaliadas: conta o teto.
 */
async function lerRegrasSeguintes(ctx: CtxOperacao): Promise<RegraDeConsequencia[]> {
  const { data, error } = await ctx.admin
    .from("automation_rules")
    .select("id, name, trigger_event, trigger_config, actions")
    .eq("organization_id", ctx.orgId)
    .eq("is_active", true)
    .in("trigger_event", ["lead.assigned", "lead.date_field_due", "lead.stage_stale"]);
  if (error) throw new Error(`automation_rules: ${error.message}`);
  return data as RegraDeConsequencia[];
}
type ComAcoes = { actions: Array<{ type: string }> };
const classesDe = (regra: ComAcoes) => new Set(regra.actions.map((a) => efeitoDaAcao(a.type)));

const SO_NO_CRM: readonly ClasseDeEfeito[] = ["dispara_automacao", "aviso_interno"];

/**
 * O que uma regra que só dispara depois ainda vai provocar, por etapa parada ou por data. O que sai do CRM
 * aparece classe por classe, e ação desconhecida continua desconhecida, que barra.
 */
export function efeitosDepois(regra: ComAcoes): ClasseDeEfeito[] {
  const fora = [...classesDe(regra)].filter((c) => !SO_NO_CRM.includes(c)).map((c) => (c === "fala_com_cliente" ? "saida_futura" : c));
  return fora.length > 0 ? fora : ["dispara_automacao"];
}

function comecaAContar(regra: RegraDeConsequencia, destino: EtapaDeDestino): boolean {
  const config = regra.trigger_event === "lead.stage_stale" ? configDaEtapaParada(regra.trigger_config) : null;
  return config !== null && alcancaEtapa({ pipelineId: config.pipeline_id, stageId: config.stage_id }, destino.pipeline_id, destino.id);
}

function eventosDaMudanca(ctx: CtxOperacao, s: SituacaoDoNegocio, destino: EtapaDeDestino, motivoDaPerda: string | null): EventRow[] {
  const status = destino.is_won ? "won" : destino.is_lost ? "lost" : "open";
  const evento = (event_type: string, entity_kind: string, payload: Record<string, unknown>): EventRow => ({
    id: randomUUID(),
    organization_id: ctx.orgId,
    event_type,
    entity_kind,
    entity_id: s.id,
    payload,
    metadata: { request_id: ctx.requestId },
    consumed_by: [],
    attempts: 0,
    created_at: new Date().toISOString(),
  });
  return [
    evento("lead.stage_changed", "crm_lead", {
      pipeline_id: s.funil_id,
      from_stage_id: s.etapa_id,
      to_stage_id: destino.id,
      status,
    }),
    ...(destino.is_won ? [evento("lead.won", "lead", { lead_id: s.id, value_cents: s.linha.value_cents ?? null })] : []),
    ...(destino.is_lost ? [evento("lead.lost", "lead", { lead_id: s.id, lost_reason: motivoDaPerda })] : []),
  ];
}

export interface CobrancaMensal {
  valor_cents: number;
  dia_do_mes: number;
  ate: string | null;
}
/** Como a cobrança mensal do negócio está e como fica. Só entra no mapa o negócio em que ela muda. */
export type MudancaNaCobranca = { antes: CobrancaMensal | null; depois: CobrancaMensal | null };

/**
 * Ganhar um negócio com valor mensal cria (ou religa) a cobrança que se repete todo mês, e perder a desliga. As
 * condições são as de `recorrenciaDoNegocio` e `desativaRecorrenciaDoNegocio`; o teste com banco compara as duas.
 */
export async function preverCobrancaMensal(
  ctx: CtxOperacao,
  destino: Pick<EtapaDeDestino, "is_won" | "is_lost">,
  negocios: readonly SituacaoDoNegocio[],
): Promise<Map<string, MudancaNaCobranca>> {
  const muda = new Map<string, MudancaNaCobranca>();
  if (negocios.length === 0 || (!destino.is_won && !destino.is_lost)) return muda;
  if (destino.is_won) {
    // Só o ganho pergunta pelo módulo: a perda desliga a cobrança também com o financeiro suspenso.
    const financeiro = await estadoDoModulo(ctx.admin, "financeiro");
    // Não saber não é "nada muda": a prévia para, em vez de esconder dinheiro.
    if (financeiro === "erro") throw new Error("modulos: o estado do financeiro não pôde ser lido");
    if (financeiro === "desligado") return muda;
  }

  const { data, error } = await ctx.admin
    .from("recurring_entries")
    .select("crm_lead_id, amount_cents, day_of_month, ends_on, is_active, desativada_pela_perda")
    .eq("organization_id", ctx.orgId)
    .in("crm_lead_id", negocios.map((n) => n.id));
  if (error) throw new Error(`recurring_entries: ${error.message}`);
  const cobrancas = new Map(
    (data as Array<{ crm_lead_id: string; amount_cents: number | string; day_of_month: number; ends_on: string | null; is_active: boolean; desativada_pela_perda: boolean }>)
      .map((l) => [l.crm_lead_id, l]),
  );
  if (!destino.is_won) {
    for (const [id, l] of cobrancas) {
      if (l.is_active) muda.set(id, { antes: { valor_cents: Number(l.amount_cents), dia_do_mes: l.day_of_month, ate: l.ends_on }, depois: null });
    }
    return muda;
  }

  const [org, contas] = await Promise.all([
    ctx.admin.from("organizations").select("settings").eq("id", ctx.orgId).maybeSingle(),
    ctx.admin.from("financial_accounts").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("is_active", true),
  ]);
  if (org.error) throw new Error(`organizations: ${org.error.message}`);
  if (contas.error) throw new Error(`financial_accounts: ${contas.error.message}`);
  if (!recorrenciaNoGanhoLigada((org.data as { settings: unknown } | null)?.settings)) return muda;
  for (const { id, linha } of negocios) {
    const valor_cents = valorLancavel(linha.recurring_value_cents);
    const l = cobrancas.get(id);
    // Ligada, segue como está. Desligada pela equipe, o ganho não religa. Nova, precisa de uma conta onde cair.
    if (valor_cents === null || (l ? l.is_active || !l.desativada_pela_perda : !contas.count)) continue;
    const diaDoNegocio = diaDoMesDoNegocio((linha.created_at as string | null) ?? null);
    muda.set(id, {
      antes: null,
      depois: {
        valor_cents,
        dia_do_mes: l?.day_of_month ?? diaDoNegocio,
        ate: fimDaRecorrencia(linha.recurring_months as number | null, diaDoNegocio),
      },
    });
  }
  return muda;
}

/** O crédito de IA e os passos da sequência publicada, por negócio que entra nela. */
async function efeitosDoQueEstaNoAr(ctx: CtxOperacao, fluxo: { id: string; name: string }): Promise<EfeitoPrevisto[]> {
  const ponteiro = await lerLinha<{ active_version_id: string; trigger_config: TriggerConfig | null }>(
    ctx, "followup_flow_pointers", fluxo.id, "active_version_id, trigger_config",
  );
  const versao = ponteiro && (await lerLinha<{ graph: unknown }>(ctx, "followup_flow_versions", ponteiro.active_version_id, "graph"));
  // Sumiu ou não se lê: a prévia para, em vez de esconder o que a sequência faria.
  if (!versao) throw new Error("followup_flow_versions: a sequência da etapa mudou durante a leitura");
  return efeitosDaSequencia(flowGraphSchema.parse(versao.graph), 1, { origem: fluxo.name, origem_id: fluxo.id }, ponteiro.trigger_config);
}

/**
 * Os roteiros de atendimento que a etapa liga: na próxima mensagem do cliente, é por um deles que a IA responde. O
 * fluxo de `carregaFluxosPorEtapa` não os traz, porque ele começa sozinho, e o roteiro espera o cliente.
 */
async function lerRoteirosDaEtapa(ctx: CtxOperacao, etapaId: string): Promise<Array<{ id: string; name: string }>> {
  const { data, error } = await ctx.admin
    .from("followup_flow_pointers")
    .select("id, name, active_version_id")
    .eq("organization_id", ctx.orgId)
    .eq("surface", "atendimento")
    .eq("status", "active");
  if (error) throw new Error(`followup_flow_pointers: ${error.message}`);
  const ativos = (data as Array<{ id: string; name: string; active_version_id: string | null }>).filter((r) => r.active_version_id);
  const ligam = await Promise.all(
    ativos.map(async (r) => {
      const versao = await lerLinha<{ graph: unknown }>(ctx, "followup_flow_versions", r.active_version_id as string, "graph");
      // O que não se lê também não começa: a mesma régua de quem escolhe o roteiro no turno.
      const grafo = flowGraphSchema.safeParse(versao?.graph);
      return grafo.success && (grafo.data.settings?.etapas_do_funil ?? []).includes(etapaId);
    }),
  );
  return ativos.filter((_, i) => ligam[i]).map(({ id, name }) => ({ id, name }));
}

/**
 * O que a entrada de cada negócio no destino põe para rodar, perguntado às mesmas
 * funções que rodam depois. Não escreve nada.
 */
export async function preverEntradaNaEtapa(
  ctx: CtxOperacao,
  destino: EtapaDeDestino,
  negocios: readonly SituacaoDoNegocio[],
  motivoDaPerda: string | null,
): Promise<Map<string, EfeitoPrevisto[]>> {
  const efeitos = new Map<string, EfeitoPrevisto[]>(negocios.map((n) => [n.id, []]));
  if (negocios.length === 0) return efeitos;
  const { admin, orgId } = ctx;

  const aberto = !destino.is_won && !destino.is_lost;
  const [seguintes, regras, funil, fluxos, roteiros, regraMeta, regrasGoogle] = await Promise.all([
    lerRegrasSeguintes(ctx),
    admin
      .from("automation_rules")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("is_active", true)
      .in("trigger_event", GATILHOS),
    admin.from("crm_pipelines").select("settings").eq("id", destino.pipeline_id).eq("organization_id", orgId).maybeSingle(),
    carregaFluxosPorEtapa(admin, orgId),
    // Negócio encerrado não liga roteiro.
    aberto ? lerRoteirosDaEtapa(ctx, destino.id) : [],
    lerRegraMetaDaEtapa(admin, orgId, destino.id),
    lerRegrasDaEtapa(admin, orgId, destino.id),
  ]);
  if (regras.error) throw new Error(`automation_rules: ${regras.error.message}`);
  if (funil.error) throw new Error(`crm_pipelines: ${funil.error.message}`);

  const comConversao = regraMeta?.enabled === true || regrasGoogle.some((r) => r.enabled);
  const comComanda =
    destino.is_won &&
    (funil.data as { settings: Record<string, unknown> | null } | null)?.settings?.[CHAVE_DA_COMANDA_NO_GANHO] === true;
  const sequencias = await Promise.all(
    (fluxos.get(destino.id) ?? []).filter((f) => !f.sem_agente).map(async (f) => ({ ...f, efeitos: await efeitosDoQueEstaNoAr(ctx, f) })),
  );
  const saida = createSupabaseSaidaDaEtapaDb(admin);
  const armadosNaOrigem = new Map<string, string[]>();
  for (const etapa of new Set(negocios.map((n) => n.etapa_id))) {
    armadosNaOrigem.set(etapa, (await saida.carregaPointersDaEtapa(orgId, etapa)).map((p) => p.id));
  }

  const paradas = aberto ? seguintes.filter((r) => comecaAContar(r, destino)) : [];

  const prever = async (n: SituacaoDoNegocio) => {
    const lista = efeitos.get(n.id) as EfeitoPrevisto[];
    const um = (classe: ClasseDeEfeito, codigo: string, origem?: { id: string; name: string }) =>
      lista.push({ classe, codigo, quantidade: 1, ...(origem ? { origem: origem.name, origem_id: origem.id } : {}) });

    if (destino.avisar_na_central) um("aviso_interno", "aviso_de_entrada_na_etapa");
    // O ganho avisa a gestão e o responsável; a perda, só o responsável.
    if (destino.is_won || (destino.is_lost && n.responsavel_id)) um("aviso_interno", "aviso_de_negocio_encerrado");
    if (destino.agent_id && n.com_a_ia && aberto) um("muda_atendimento_da_ia", "agente_da_etapa");
    if (n.contato_id) {
      for (const r of roteiros) um("muda_atendimento_da_ia", "roteiro_da_etapa", r);
      for (const f of sequencias) {
        um("fala_com_cliente", "sequencia_da_etapa", f);
        lista.push(...f.efeitos.map((x) => ({ ...x })));
      }
      const armados = armadosNaOrigem.get(n.etapa_id) ?? [];
      if (armados.length > 0 && (await saida.carregaInscricoesVivas(orgId, n.contato_id, armados)).length > 0) {
        um("dispara_automacao", "encerra_sequencia_da_etapa_anterior");
      }
      const vendaDeAnuncio =
        destino.is_won && (await lerAtribuicaoDaVenda(admin, orgId, n.contato_id, n.linha)).temAtribuicao;
      if (comConversao || vendaDeAnuncio) um("sistema_externo", "conversao_de_anuncio");
    }
    if (comComanda) um("dispara_automacao", "abre_comanda");

    for (const regra of paradas) {
      for (const classe of efeitosDepois(regra)) um(classe, "regra_de_etapa_parada", regra);
    }

    if (!regras.count) return;
    const seguidas = new Set<RegraDeConsequencia>();
    const chegada = { stage_id: destino.id, status: destino.is_won ? "won" : destino.is_lost ? "lost" : "open" };
    for (const evento of eventosDaMudanca(ctx, n, destino, motivoDaPerda)) {
      const selecao = await selecionarRegrasDoEvento(admin, evento, chegada);
      if ("fim" in selecao) {
        if (selecao.fim.status === "error") um("desconhecido", "automacao_nao_lida");
        continue;
      }
      for (const regra of selecao.applicable) {
        // Um efeito por classe e por regra: a pessoa aprova a regra, não cada passo dela.
        for (const classe of classesDe(regra)) um(classe, "regra_de_automacao", regra);
        for (const r of seguintes) {
          if (r.trigger_event === "lead.assigned" && regra.actions.some((a) => a.type === "assign_owner")) seguidas.add(r);
          if (r.trigger_event === "lead.date_field_due" && regra.actions.some((a) => a.type === "set_lead_date_field")) seguidas.add(r);
        }
      }
    }
    for (const r of seguidas) {
      const porData = r.trigger_event === "lead.date_field_due";
      for (const classe of porData ? efeitosDepois(r) : classesDe(r)) um(classe, porData ? "regra_de_data_do_negocio" : "regra_de_automacao", r);
    }
  };
  for (let i = 0; i < negocios.length; i += EM_PARALELO) {
    await Promise.all(negocios.slice(i, i + EM_PARALELO).map(prever));
  }
  return efeitos;
}
