import { normalizarTag } from "@/lib/contacts/tag-normalizada";
import { FAIXA_LIMITES } from "@/lib/kanban/score-band";
import { BANDAS_DA_NOTA } from "@/lib/leads/score-writer";

import type { TriggerConfig } from "./api-schemas";
import { aplicarRespostaInbound, avancarEnrollmentAtivo, type FollowupJobRequest, type TickDeps } from "./engine";
import type { FlowEdge, FlowGraph, FlowNode } from "./graph-schema";
import { NO_REPLY_BRANCH_ID, SEM_DATA_BRANCH_ID } from "./graph-schema";
import type { AdiamentoPorJanela } from "./janela-de-disparo";
import { diaNoFuso } from "./condicao-por-data";
import {
  classEdgeMatch, evaluateCondition, selectEdge, ultimoDesfechoDe, type EdgeMatch, type EnrollmentEventRef, type EnrollmentRow, type LeadFacts,
} from "./node-handlers";
import { completeTurnForEnrollment, type TurnBridgeAdminClient } from "./turn-bridge";

/** Quando cada passo aconteceria. Os nomes saem do grafo: quem mostra já o tem. */
export interface PassoNoTempo {
  no_id: string;
  tipo: FlowNode["type"];
  rotulo: string;
  em: string;
  /** Até quando este passo segura a sequência: a espera, ou o prazo da resposta. */
  ate: string | null;
  /** A mensagem estava pronta antes e esperou a abertura: horário do número, ou do agente. */
  adiado: string | null;
  /** O tempo real pode ser outro: a IA escolhe até este máximo, ou depende da data gravada no negócio. */
  varia: "a_ia_escolhe" | "data_do_negocio" | null;
}
export interface TrechoNoTempo {
  /** A ligação que abre este trecho; nula no caminho principal: ninguém responde, e o negócio só tem o que a própria sequência grava. */
  saida: { no_id: string; ligacao_id: string; responde: boolean } | null;
  passos: PassoNoTempo[];
  /**
   * `junta`: daqui em diante é igual ao passo `no_id`, já contado. `parou`: o desenho não diz para onde seguir.
   * `nao_simulado`: nenhum negócio que a simulação sabe supor sai por esta ligação, e o que vem depois não foi visto.
   */
  fim: { como: "termina" | "junta" | "parou" | "nao_simulado"; no_id: string; em: string };
}

/** Uma inscrição só na memória, com o que a própria sequência grava pelo caminho. */
interface Estado {
  grafo: FlowGraph;
  agora: Date;
  inscricao: EnrollmentRow;
  eventos: EnrollmentEventRef[];
  negocio: Omit<LeadFacts, "fuso" | "steps_taken" | "last_outcome"> & { custom_fields: Record<string, unknown>; tarefas_do_fluxo: Record<string, string> };
  /** O que o cliente escreveu por último, para o passo que conta voltas. */
  escrito: string | null;
  /** Por qual ligação este caminho saiu de cada condição. */
  respondidas: Record<string, string>;
  /** Os desfechos da última pergunta à IA que também trariam o cliente até aqui. */
  desfechos: string[];
}
type ComResposta = Extract<FlowNode, { type: "ai_classify" | "match_reply" }>;
type Condicao = Extract<FlowNode, { type: "condition" }>;
type Pergunta = Condicao["config"]["checks"][number];
/** O que uma regra precisa responder. */
type Pedido = { check: Pergunta; vale: boolean };
interface Regras {
  fuso: string | null;
  adiar: (quando: Date) => AdiamentoPorJanela | null;
  gatilho: TriggerConfig | null;
  respostaEncerra: boolean;
}
type Desvio = { saida: NonNullable<TrechoNoTempo["saida"]>; estado: Estado };
type Parada = "termina" | "parou" | "sem_fim";

const ID = "simulacao";
const MENSAGEM_QUALQUER = "…";
const dataEm = (quando: Date, fuso: string | null, dias = 0) => {
  const { ano, mes, dia } = diaNoFuso(quando, fuso);
  return new Date(Date.UTC(ano, mes - 1, dia + dias)).toISOString().slice(0, 10);
};
const perguntaAoCliente = (no: FlowNode): no is ComResposta => no.type === "ai_classify" || no.type === "match_reply";

/**
 * Percorre a sequência com o relógio na mão. Quem decide cada passo é o próprio motor (`avancarEnrollmentAtivo` e
 * `completeTurnForEnrollment`), com esta inscrição no lugar do banco: nada é lido nem gravado fora daqui. O horário de
 * envio é a conta de `adiar`. Cada ligação abre no máximo um trecho, e cada trecho cabe no limite de passos do motor.
 */
export async function simularNoTempo(
  grafo: FlowGraph,
  inicio: Date,
  { fuso, adiar, gatilho = null, respostaEncerra = false }: {
    fuso: string | null;
    adiar: (quando: Date) => AdiamentoPorJanela | null;
    /** Quem entra já tem a etapa ou a etiqueta que o gatilho exige, e a resposta move o negócio quando ele manda. */
    gatilho?: TriggerConfig | null;
    /** A primeira resposta encerra a sequência: não há caminho depois dela. */
    respostaEncerra?: boolean;
  },
): Promise<TrechoNoTempo[]> {
  const primeiro = grafo.nodes.find((n) => n.type === "trigger");
  if (!primeiro) return [];
  const regras: Regras = { fuso, adiar, gatilho, respostaEncerra };
  // A data que uma espera acompanha cai no dia do começo, no calendário da empresa.
  const hoje = dataEm(inicio, fuso);
  const datas = grafo.nodes.flatMap((n) => (n.type === "wait" && n.config.mode === "until_lead_date" && n.config.key ? [[n.config.key, hoje]] : []));
  const comeco: Estado = {
    grafo, agora: inicio, eventos: [], escrito: null, respondidas: {}, desfechos: [],
    negocio: {
      lead_stage: gatilho?.kind === "stage_change" ? gatilho.params.stage_id : null, tags: etiquetasDoGatilho(gatilho),
      lost_reason: null, contact_name: null, custom_fields: Object.fromEntries(datas), tarefas_do_fluxo: {},
    },
    inscricao: {
      id: ID, organization_id: ID, pointer_id: ID, version_id: ID, contact_id: ID, conversation_id: null,
      current_node_id: primeiro.id, status: "active", next_eval_at: inicio.toISOString(), claimed_until: null,
      attempts: 0, max_attempts: 1, last_error: null, steps_taken: 0, outcome: null, cancel_reason: null,
      started_at: inicio.toISOString(), completed_at: null, updated_at: inicio.toISOString(),
    },
  };

  const trechos: TrechoNoTempo[] = [];
  const mostrados: string[][] = [];
  const percorridas = new Set<string>();
  const chegadas = new Map<string, string>();
  // Quem responde vem antes: a condição que a resposta decide aparece no caminho dela, e não como suposição.
  const respostas: Desvio[] = [];
  const suposicoes: Desvio[] = [];
  let atual: { saida: TrechoNoTempo["saida"]; estado: Estado } | undefined = { saida: null, estado: comeco };
  while (atual) {
    const { saida, estado } = atual;
    const visitas: Array<{ no_id: string; chegou: Date; passo: PassoNoTempo | null }> = [];
    const usadas = new Set<string>();
    /** Quantos passos até a última ligação que ainda não tinha aparecido neste caminho. */
    let novidade = 0;
    let parada: Parada | null = null;
    while (!parada) {
      const no = estado.grafo.nodes.find((n) => n.id === estado.inscricao.current_node_id);
      if (!no) {
        parada = "parou";
        break;
      }
      const antes = structuredClone(estado);
      if (!chegadas.has(no.id)) chegadas.set(no.id, antes.agora.toISOString());
      const andou = await passar(estado, no, fuso, adiar);
      parada = andou.parada;
      visitas.push({ no_id: no.id, chegou: antes.agora, passo: andou.enviou === false ? null : passoDe(no, antes.agora, estado.agora, andou.adiado) });

      const natural = parada ? null : ligacaoUsada(no, antes, estado, andou.esperando !== null, fuso);
      if (natural) {
        percorridas.add(natural.id);
        if (!usadas.has(natural.id)) novidade = visitas.length;
        usadas.add(natural.id);
        if (no.type === "ai_classify") estado.desfechos = desfechosAte(grafo, no, natural.target);
        if (no.type === "condition") {
          estado.respondidas[no.id] = natural.id;
          estado.desfechos = desfechosQueSaemPor(antes, no, natural, regras);
        }
      }
      for (const ligacao of grafo.edges) {
        if (ligacao.source !== no.id || ligacao === natural || percorridas.has(ligacao.id)) continue;
        const responde = perguntaAoCliente(no);
        if (responde && respostaEncerra) continue;
        const desviado = responde
          ? andou.esperando && (await responder(andou.esperando, no, ligacao, fuso, gatilho))
          : await supor(antes, no, ligacao, regras);
        if (!desviado) continue;
        // A suposição ainda pode aparecer por conta própria num caminho de resposta.
        if (responde) percorridas.add(ligacao.id);
        (responde ? respostas : suposicoes).push({ saida: { no_id: no.id, ligacao_id: ligacao.id, responde }, estado: desviado });
      }
    }

    // O caminho sem fim para onde só há repetição: tudo o que ele ainda faria já está mostrado.
    const volta = visitas[novidade];
    const semFim = parada === "sem_fim" && volta !== undefined && visitas.slice(0, novidade).some((v) => v.no_id === volta.no_id);
    const vistas = semFim ? visitas.slice(0, novidade) : visitas;
    const ultimo = semFim ? volta : { no_id: estado.inscricao.current_node_id, chegou: estado.agora };
    const como = semFim ? "junta" : parada === "termina" ? "termina" : "parou";
    // O resto que outro trecho já mostrou não se repete. O fim sozinho, sim: ler que termina é melhor do que procurá-lo.
    const rota = [...vistas.map((v) => v.no_id), `${como} ${ultimo.no_id}`];
    const igual = vistas.findIndex((_, i) => (i < vistas.length - 1 || como !== "termina") && mostrados.some((m) => rota.length - i <= m.length && rota.slice(i).every((x, k) => x === m[m.length - rota.length + i + k])));
    mostrados.push(rota);
    trechos.push({
      saida,
      passos: (igual < 0 ? vistas : vistas.slice(0, igual)).flatMap((v) => v.passo ?? []),
      fim: igual < 0
        ? { como, no_id: ultimo.no_id, em: ultimo.chegou.toISOString() }
        : { como: "junta", no_id: vistas[igual]!.no_id, em: vistas[igual]!.chegou.toISOString() },
    });

    atual = respostas.shift();
    while (!atual && suposicoes.length > 0) {
      const suposta = suposicoes.shift()!;
      if (percorridas.has(suposta.saida.ligacao_id)) continue;
      percorridas.add(suposta.saida.ligacao_id);
      atual = suposta;
    }
  }
  // Nenhuma ligação some calada: a que ninguém percorreu aparece, e diz que não foi simulada.
  for (const [no_id, em] of chegadas) {
    const no = grafo.nodes.find((n) => n.id === no_id)!;
    const responde = perguntaAoCliente(no);
    if (responde && respostaEncerra) continue;
    for (const ligacao of grafo.edges) {
      const { id, source } = ligacao;
      if (source !== no_id || percorridas.has(id)) continue;
      // A saída de segurança: a IA só escolhe entre as respostas da lista, e o prazo vencido tem a ligação dele.
      if (no.type === "ai_classify" && desfechosPor(grafo, no, ligacao).length === 0) continue;
      trechos.push({ saida: { no_id, ligacao_id: id, responde }, passos: [], fim: { como: "nao_simulado", no_id, em } });
    }
  }
  return trechos;
}

/** Com um segmento só, quem entra tem aquela etiqueta. Com vários, não dá para saber qual. */
function etiquetasDoGatilho(gatilho: TriggerConfig | null): string[] {
  if (gatilho?.kind === "lead_created") return gatilho.params?.tag ? [normalizarTag(gatilho.params.tag)] : [];
  const segmentos = gatilho?.kind === "silence" || gatilho?.kind === "inbound_after_silence" ? new Set(gatilho.params.segments) : null;
  return segmentos?.size === 1 ? [...segmentos] : [];
}

/** O banco que o motor enxerga: só esta inscrição. */
function banco(e: Estado, fuso: string | null): TurnBridgeAdminClient {
  return {
    claimDueEnrollments: async () => [],
    loadEnrollmentById: async () => ({ ...e.inscricao }),
    loadFlowGraph: async () => e.grafo,
    loadFusoDaOrganizacao: async () => fuso,
    loadLeadFacts: async () => e.negocio,
    loadTarefasDoFluxo: async () => e.negocio.tarefas_do_fluxo,
    loadEnrollmentEvents: async () => [...e.eventos],
    loadLastInboundBody: async () => e.escrito,
    insertEnrollmentEvent: async (evento) => {
      if (e.eventos.some((x) => x.idempotency_key === evento.idempotency_key)) return { inserted: false };
      e.eventos.push(evento);
      return { inserted: true };
    },
    updateEnrollment: async (_id, _org, mudou) => void Object.assign(e.inscricao, mudou),
    loadFlowPointerName: async () => null,
    insertDeadInboxItem: async () => {},
    criarTarefaInterna: async ({ node_id }) => void (e.negocio.tarefas_do_fluxo[node_id] = "pending"),
    moverLeadNoFunil: async ({ config }) => {
      e.negocio.lead_stage = config.stage_id;
      e.negocio.lost_reason = config.lost_reason?.trim() || null;
    },
    editarTagDoLead: async ({ config }) => void e.negocio.tags.push(...config.tags),
    persistirRespostaFollowup: async ({ save_to, value }) => {
      if (save_to.kind === "contact_name") e.negocio.contact_name = value;
      else e.negocio.custom_fields[save_to.key] = value;
    },
  };
}

function motor(e: Estado, fuso: string | null) {
  const turnos: FollowupJobRequest["payload"][] = [];
  const db = banco(e, fuso);
  const clock = () => new Date(e.agora);
  const deps: TickDeps = { db, clock, enqueueJob: async ({ payload }) => void turnos.push(payload) };
  return {
    turnos,
    avancar: () => avancarEnrollmentAtivo(deps, { ...e.inscricao }),
    chegouMensagem: (texto: string) => aplicarRespostaInbound(deps, { ...e.inscricao }, texto),
    concluir: (resultado: Parameters<typeof completeTurnForEnrollment>[4]) =>
      completeTurnForEnrollment(db, ID, ID, e.inscricao.current_node_id, resultado, clock),
  };
}

/** Leva a inscrição até sair do passo, sem ninguém escrever: a IA que envia ou planeja conclui, e a espera vence. */
async function passar(e: Estado, no: FlowNode, fuso: string | null, adiar: (quando: Date) => AdiamentoPorJanela | null) {
  const m = motor(e, fuso);
  let adiado: string | null = null;
  let esperando: Estado | null = null;
  /** Só para mensagem: falso quando o motor resolveu não mandar. */
  let enviou = no.type === "action" ? false : null;
  const resultado = (parada: Parada | null) => ({ parada, adiado, esperando, enviou });
  for (;;) {
    await m.avancar();
    const turno = m.turnos.pop();
    if (turno?.purpose === "plan_timing") {
      // Sem proposta da IA, cada espera vale o tempo máximo dela.
      await m.concluir({ kind: "planned", propostas: [], modelo: ID });
    } else if (turno?.purpose === "send_message") {
      const segura = adiar(e.agora);
      if (segura) {
        await m.concluir({ kind: "deferred", ...segura });
        adiado = segura.reason;
        e.agora = segura.until;
      }
      if (no.type === "action") {
        enviou = true;
        if (!selectEdge(e.grafo.edges, no.id, { type: "always" })) return resultado("parou");
        await m.concluir({ kind: "sent" });
      }
    }
    const { status, attempts, current_node_id, next_eval_at } = e.inscricao;
    if (status === "completed") return resultado("termina");
    if (status === "dead") return resultado("sem_fim");
    if (attempts > 0) return resultado("parou");
    if (current_node_id !== no.id) return resultado(null);
    if (perguntaAoCliente(no)) esperando ??= structuredClone(e);
    if (next_eval_at && Date.parse(next_eval_at) > e.agora.getTime()) e.agora = new Date(next_eval_at);
  }
}

/** A resposta move o negócio antes de a sequência seguir, e só o que ainda está na etapa do gatilho. */
const depoisDaResposta = (negocio: Estado["negocio"], gatilho: TriggerConfig | null): Estado["negocio"] =>
  gatilho?.kind === "stage_change" && gatilho.move_to_stage_on_reply && negocio.lead_stage === gatilho.params.stage_id
    ? { ...negocio, lead_stage: gatilho.move_to_stage_on_reply }
    : negocio;

/** A resposta do cliente que sai por esta ligação, assim que a pergunta chega. Nula: nenhuma resposta sai por ela. */
async function responder(
  esperando: Estado, no: ComResposta, ligacao: FlowEdge, fuso: string | null, gatilho: TriggerConfig | null,
): Promise<Estado | null> {
  const e = structuredClone(esperando);
  e.negocio = depoisDaResposta(e.negocio, gatilho);
  const m = motor(e, fuso);
  if (no.type === "ai_classify") {
    e.desfechos = desfechosAte(e.grafo, no, ligacao.target);
    const classe = desfechosPor(e.grafo, no, ligacao).find((c) => c !== NO_REPLY_BRANCH_ID);
    if (classe === undefined) return null;
    e.eventos.push({ node_id: no.id, event_type: "inbound_woke", idempotency_key: `${no.id}:${e.inscricao.steps_taken}:wake`, payload: {} });
    await m.avancar();
    await m.concluir({ kind: "classified", class: classe });
  } else {
    const { condition } = ligacao;
    const ramo = condition.type === "branch" ? no.config.branches.find((b) => b.id === condition.branch_id) : null;
    if (ramo === undefined) return null;
    await m.chegouMensagem(ramo?.pattern || MENSAGEM_QUALQUER);
  }
  return e.inscricao.current_node_id === ligacao.target ? e : null;
}

/** O negócio que sairia por esta ligação: o que a condição pergunta passa a valer, a data some, o cliente pede uma volta. */
async function supor(antes: Estado, no: FlowNode, ligacao: FlowEdge, regras: Regras): Promise<Estado | null> {
  let e = structuredClone(antes);
  if (no.type === "condition") {
    const suposto = negocioQueSaiPor(antes, no, ligacao, regras);
    if (!suposto) return null;
    e = structuredClone(suposto);
    e.respondidas[no.id] = ligacao.id;
    e.desfechos = desfechosQueSaemPor(suposto, no, ligacao, regras);
  } else if (no.type === "wait" && no.config.mode === "until_lead_date" && no.config.key) {
    delete e.negocio.custom_fields[no.config.key];
  } else if (no.type === "repeat") {
    e.escrito = "1";
  } else {
    return null;
  }
  const { parada } = await passar(e, no, regras.fuso, regras.adiar);
  e.escrito = null;
  return parada === null && e.inscricao.current_node_id === ligacao.target ? e : null;
}

/** O que o motor lê na condição. */
const fatosDe = (e: Estado, fuso: string | null): LeadFacts =>
  ({ ...e.negocio, fuso, steps_taken: e.inscricao.steps_taken, last_outcome: ultimoDesfechoDe(e.eventos) });
const responde = (e: Estado, check: Pergunta, fuso: string | null) =>
  evaluateCondition({ combinator: "and", checks: [check] }, fatosDe(e, fuso), e.agora);

function saidaDaCondicao(e: Estado, { id, config }: Condicao, fuso: string | null): string | undefined {
  const regra = config.branching === "per_check" ? config.checks.find((c) => c.id !== undefined && responde(e, c, fuso)) : undefined;
  const saida: EdgeMatch =
    config.branching !== "per_check" ? { type: "cond_result", value: evaluateCondition(config, fatosDe(e, fuso), e.agora) }
    : regra ? { type: "branch", branch_id: regra.id! }
    : { type: "always" };
  return selectEdge(e.grafo.edges, id, saida)?.id;
}

/** Os desfechos com que o motor sai da pergunta por esta ligação. */
const desfechosPor = (grafo: FlowGraph, no: Extract<FlowNode, { type: "ai_classify" }>, ligacao: FlowEdge): string[] =>
  [...no.config.classes, NO_REPLY_BRANCH_ID].filter((c) => selectEdge(grafo.edges, no.id, classEdgeMatch(no, c))?.id === ligacao.id);
/** Os que levam da pergunta a este passo, cada um pela ligação dele. */
const desfechosAte = (grafo: FlowGraph, no: Extract<FlowNode, { type: "ai_classify" }>, passo: string): string[] =>
  grafo.edges.filter((l) => l.source === no.id && l.target === passo).flatMap((l) => desfechosPor(grafo, no, l));

/** O mesmo caminho, com outro desfecho gravado na última pergunta. */
function comDesfecho(e: Estado, classe: string): Estado {
  const i = e.eventos.findLastIndex((x) => typeof x.payload?.class === "string");
  const evento = e.eventos[i];
  return evento ? { ...e, eventos: e.eventos.with(i, { ...evento, payload: { ...evento.payload, class: classe } }) } : e;
}
/** Quem responde pode ter mudado de etapa antes de chegar aqui. */
const comResposta = (e: Estado, classe: string, gatilho: TriggerConfig | null): Estado =>
  ({ ...comDesfecho(e, classe), negocio: classe === NO_REPLY_BRANCH_ID ? e.negocio : depoisDaResposta(e.negocio, gatilho) });
const desfechosQueSaemPor = (e: Estado, no: Condicao, ligacao: FlowEdge, { fuso, gatilho }: Pick<Regras, "fuso" | "gatilho">) =>
  e.desfechos.filter((c) => saidaDaCondicao(comResposta(e, c, gatilho), no, fuso) === ligacao.id);

/** Cada saída da condição, e os jeitos de as regras responderem para o motor usá-la. */
function jeitosDeSair({ checks, combinator, branching }: Condicao["config"]): Array<{ saida: EdgeMatch; jeitos: Pedido[][] }> {
  const todas = (vale: boolean, quais = checks): Pedido[] => quais.map((check) => ({ check, vale }));
  if (branching === "per_check") {
    // A primeira que vale é a que manda: as de cima não valeram.
    return [
      ...checks.map((check, i) => ({
        saida: { type: "branch" as const, branch_id: check.id! }, jeitos: [[...todas(false, checks.slice(0, i)), { check, vale: true }]],
      })),
      { saida: { type: "always" }, jeitos: [todas(false)] },
    ];
  }
  return [true, false].map((value) => ({
    saida: { type: "cond_result", value },
    // "Todas valem" com sim, e "qualquer uma vale" com não, pedem todas. No contrário, basta uma.
    jeitos: (combinator === "and") === value ? [todas(value)] : todas(value).map((uma) => [uma]),
  }));
}

/**
 * O negócio que responde assim à condição, com a mudança gravada nele: a mesma pergunta tem a mesma resposta mais adiante,
 * enquanto nada o mudar. Quem confere é a função do motor. Nulo: nenhum dado que dê para supor sai por esta ligação.
 */
function negocioQueSaiPor(antes: Estado, no: Condicao, ligacao: FlowEdge, regras: Regras): Estado | null {
  const { fuso } = regras;
  const outras = antes.grafo.nodes.filter(
    (n): n is Condicao => n.type === "condition" && n.id !== no.id && n.id in antes.respondidas && saidaDaCondicao(antes, n, fuso) === antes.respondidas[n.id],
  );
  /** O que o caminho já respondeu continua valendo, sempre que houver um jeito. */
  const mantem = (e: Estado) => outras.every((n) => saidaDaCondicao(e, n, fuso) === antes.respondidas[n.id]);
  let contraria: Estado | null = null;
  for (const { saida, jeitos } of jeitosDeSair(no.config)) {
    if (selectEdge(antes.grafo.edges, no.id, saida)?.id !== ligacao.id) continue;
    for (const pedidos of jeitos) {
      const porDado = new Map<string, Pedido[]>();
      // O desfecho vem primeiro: a resposta que ele supõe pode mover o negócio.
      for (const p of [...pedidos].sort((a, b) => Number(b.check.field === "last_outcome") - Number(a.check.field === "last_outcome"))) {
        porDado.set(dadoDe(p.check), [...(porDado.get(dadoDe(p.check)) ?? []), p]);
      }
      let e: Estado | undefined = antes;
      for (const grupo of porDado.values()) {
        const servem: Estado[] = [e, ...valoresPossiveis(e, grupo.map((p) => p.check), regras)].filter((x) =>
          grupo.every(({ check, vale }) => responde(x, check, fuso) === vale),
        );
        e = servem.find(mantem) ?? servem[0];
        if (!e) break;
      }
      if (!e || saidaDaCondicao(e, no, fuso) !== ligacao.id) continue;
      if (mantem(e)) return e;
      contraria ??= e;
    }
  }
  return contraria;
}

/** Regras sobre o mesmo dado se resolvem juntas: um valor só responde a todas. */
const dadoDe = ({ field, key, value }: Pergunta) =>
  field === "tag" ? `tag ${value}` : field.startsWith("ai_probability") ? "nota" : `${field} ${key?.trim() ?? ""}`;

/** Os valores que este dado poderia ter. Vazio: não há o que supor, como na contagem de passos. */
function valoresPossiveis(e: Estado, checks: Pergunta[], { fuso, gatilho, respostaEncerra }: Regras): Estado[] {
  const { field, key = "" } = checks[0]!;
  const n = e.negocio;
  const pedidos = checks.map((c) => String(c.value));
  const com = (mudou: Partial<Estado["negocio"]>): Estado => ({ ...e, negocio: { ...n, ...mudou } });
  switch (field) {
    case "lead_stage":
      return [...pedidos, ID, null].map((lead_stage) => com({ lead_stage }));
    case "lost_reason":
      return [...pedidos, ID, null].map((lost_reason) => com({ lost_reason }));
    case "tag":
      return [[...n.tags, pedidos[0]!], n.tags.filter((x) => x !== pedidos[0])].map((tags) => com({ tags }));
    case "ai_probability":
    case "ai_probability_band":
      // Só os pares de nota e faixa que o banco aceita.
      return [
        ...Array.from({ length: 101 }, (_, nota) => nota).flatMap((nota) =>
          BANDAS_DA_NOTA.filter((b) => nota >= FAIXA_LIMITES[b].min && nota <= FAIXA_LIMITES[b].max)
            .map((faixa) => com({ ai_probability: nota, ai_probability_band: faixa })),
        ),
        com({ ai_probability: null, ai_probability_band: null }),
      ];
    case "task_status": {
      const tarefa = key.trim();
      // A tarefa que o caminho não criou não tem situação nenhuma.
      return tarefa in n.tarefas_do_fluxo ? ["done", "pending"].map((s) => com({ tarefas_do_fluxo: { ...n.tarefas_do_fluxo, [tarefa]: s } })) : [];
    }
    case "lead_date": {
      // A data que uma espera acompanha fica: a tela diz que ela é a do começo.
      if (!key || e.grafo.nodes.some((x) => x.type === "wait" && x.config.mode === "until_lead_date" && x.config.key === key)) return [];
      const prazos = pedidos.map((v) => Math.ceil(Number(v))).filter((v) => v >= 0 && v < 1_000_000);
      // Longe primeiro: assim a resposta não muda só porque os dias passaram.
      const longe = Math.max(0, ...prazos) + 3650;
      const { [key]: _, ...semData } = n.custom_fields;
      return [
        com({ custom_fields: semData }),
        ...[-longe, longe, ...prazos.flatMap((v) => [-v, 1 - v, v, v - 1])].map((dias) => com({ custom_fields: { ...n.custom_fields, [key]: dataEm(e.agora, fuso, dias) } })),
      ];
    }
    case "last_outcome":
      // Só outra resposta que também chegaria até aqui.
      return respostaEncerra ? [] : e.desfechos.filter((c) => c !== NO_REPLY_BRANCH_ID).map((c) => comResposta(e, c, gatilho));
    default:
      return [];
  }
}

/** Por qual ligação o motor acabou de sair. Só há dúvida quando duas levam ao mesmo passo. */
function ligacaoUsada(no: FlowNode, antes: Estado, { inscricao }: Estado, esperou: boolean, fuso: string | null): FlowEdge | null {
  const semData = no.type === "wait" && no.config.mode === "until_lead_date" && !antes.negocio.custom_fields[no.config.key ?? ""];
  const provavel =
    perguntaAoCliente(no) && esperou ? selectEdge(antes.grafo.edges, no.id, classEdgeMatch(no, NO_REPLY_BRANCH_ID))
    : no.type === "wait" ? selectEdge(antes.grafo.edges, no.id, semData ? { type: "branch", branch_id: SEM_DATA_BRANCH_ID } : { type: "always" })
    : no.type === "condition" ? antes.grafo.edges.find((l) => l.id === saidaDaCondicao(antes, no, fuso))
    : null;
  return provavel ?? antes.grafo.edges.find((l) => l.source === no.id && l.target === inscricao.current_node_id) ?? null;
}

const passoDe = (no: FlowNode, chegou: Date, saiu: Date, adiado: string | null): PassoNoTempo => ({
  no_id: no.id,
  tipo: no.type,
  rotulo: no.label,
  em: (no.type === "action" ? saiu : chegou).toISOString(),
  ate: no.type !== "action" && saiu > chegou ? saiu.toISOString() : null,
  adiado,
  varia: no.type !== "wait" || no.config.mode === "fixed" ? null : no.config.mode === "smart" ? "a_ia_escolhe" : "data_do_negocio",
});
