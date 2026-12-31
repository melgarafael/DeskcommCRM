import { describe, expect, it } from "vitest";

import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import type { TriggerConfig } from "@/lib/followup/api-schemas";
import { diaNoFuso } from "@/lib/followup/condicao-por-data";
import { avancarEnrollmentAtivo, type EnrollmentPatch, type FollowupJobRequest } from "@/lib/followup/engine";
import { flowGraphSchema, type FlowGraph } from "@/lib/followup/graph-schema";
import { comporAdiamento } from "@/lib/followup/janela-de-disparo";
import { evaluateCondition, type EnrollmentEventRef, type EnrollmentRow, type LeadFacts } from "@/lib/followup/node-handlers";
import { applyReactivityEvent, parseCancelOnReply, type ReactivityAdminClient } from "@/lib/followup/reactivity";
import { simularNoTempo, type TrechoNoTempo } from "@/lib/followup/simular-no-tempo";
import { completeTurnForEnrollment, type TurnBridgeAdminClient } from "@/lib/followup/turn-bridge";
import { grafoDoRetorno } from "@/lib/trabalhadores/operacoes/retorno";

/**
 * O que a pessoa lê antes de aprovar é o que o motor faz. De um lado a simulação; do outro uma inscrição que vive de
 * verdade: o motor acorda na hora marcada, o turno envia ou classifica, e a resposta entra pela reatividade.
 */
const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
type Janela = "sem_numero" | "comercial" | "do_agente";
interface Cena {
  fuso: string;
  inicio: string;
  janela: Janela;
}
const adiarEm = ({ fuso, janela }: Cena) => (quando: Date) =>
  comporAdiamento(
    quando,
    {
      knobs: janela === "sem_numero" ? null : { ...PACING_DEFAULTS, timezone: fuso, windowStartHour: 8, windowEndHour: 18, allowSunday: false },
      followup: janela === "do_agente" ? { send_window: { start: "10:00", end: "16:00", weekdays: [2, 3, 4, 5] } } : null,
      fuso: janela === "do_agente" ? fuso : null,
    },
    () => 0,
  );
const hojeEm = ({ inicio, fuso }: Cena) => {
  const d = diaNoFuso(new Date(inicio), fuso);
  return `${d.ano}-${String(d.mes).padStart(2, "0")}-${String(d.dia).padStart(2, "0")}`;
};

interface Vida {
  /** Cada chegada a um passo; na mensagem, a hora em que ela saiu. */
  rota: Array<[string, string]>;
  fim: [string, string, string];
  /** Quantas condições encontrou, e em que ponto da rota o negócio mudou por último. */
  condicoes: number;
  mudou: number;
}
/** Uma pessoa ou outra parte do CRM muda o negócio. */
type Mudanca = (lead: Pick<LeadFacts, "lead_stage" | "lost_reason" | "tags"> & { ai_probability: number | null; custom_fields: Record<string, unknown> }, tarefas: Record<string, string>) => void;
interface Escolha {
  /** O que muda no negócio quando ele chega à primeira condição, à segunda… */
  mudancas?: Array<Mudanca | null>;
  gatilho?: TriggerConfig;
  etapa?: string;
  etiquetas?: string[];
  motivo?: string;
  nota?: number;
  campos?: Record<string, unknown>;
  /** O que o cliente faz ao chegar a este passo. */
  resposta?: { no: string; texto: string; noFimDoPrazo?: boolean };
}

async function viver(grafo: FlowGraph, cena: Cena, { gatilho = { kind: "manual" }, etapa, etiquetas = [], motivo, nota, campos = {}, resposta, mudancas = [] }: Escolha = {}): Promise<Vida> {
  let agora = new Date(cena.inicio);
  let respondeu = false;
  let chegou = 0;
  const lead = { lead_stage: etapa ?? null, lost_reason: motivo ?? null, ai_probability: nota ?? null, tags: [...etiquetas], contact_name: null as string | null, custom_fields: { ...campos } };
  const e = {
    id: "i", organization_id: "o", pointer_id: "p", version_id: "v", contact_id: "c", conversation_id: null,
    current_node_id: grafo.nodes.find((n) => n.type === "trigger")!.id, status: "active", next_eval_at: agora.toISOString(), claimed_until: null,
    attempts: 0, max_attempts: 5, last_error: null, steps_taken: 0, outcome: null, cancel_reason: null, started_at: agora.toISOString(),
    completed_at: null, updated_at: agora.toISOString(), timing_plan: null,
  } as EnrollmentRow;
  const eventos: EnrollmentEventRef[] = [];
  const tarefas: Record<string, string> = {};
  const fila: FollowupJobRequest["payload"][] = [];
  const db: TurnBridgeAdminClient & ReactivityAdminClient = {
    claimDueEnrollments: async () => [],
    loadEnrollmentById: async () => structuredClone(e),
    loadFlowGraph: async () => grafo,
    loadLeadFacts: async () => structuredClone(lead),
    loadFusoDaOrganizacao: async () => cena.fuso,
    loadTarefasDoFluxo: async () => ({ ...tarefas }),
    loadEnrollmentEvents: async () => [...eventos],
    // A resposta de antes desta pergunta não vale de novo.
    loadLastInboundBody: async (_o, _c, _conversa, desde) => (respondeu && (!desde || chegou >= Date.parse(desde)) ? resposta!.texto : null),
    insertEnrollmentEvent: async (ev) => {
      const inserted = !eventos.some((x) => x.idempotency_key === ev.idempotency_key);
      if (inserted) eventos.push(ev);
      return { inserted };
    },
    updateEnrollment: async (_i: string, _o: string, p: EnrollmentPatch) => void Object.assign(e, p),
    loadFlowPointerName: async () => null,
    insertDeadInboxItem: async () => {},
    criarTarefaInterna: async (t) => void (tarefas[t.node_id] = "pending"),
    moverLeadNoFunil: async (m) => void Object.assign(lead, { lead_stage: m.config.stage_id, lost_reason: m.config.lost_reason ?? null }),
    editarTagDoLead: async (m) => void lead.tags.push(...m.config.tags),
    persistirRespostaFollowup: async ({ save_to, value }) =>
      void (save_to.kind === "contact_name" ? (lead.contact_name = value) : (lead.custom_fields[save_to.key] = value)),
    moverCardAoResponder: async ({ etapa_de_origem, etapa_de_destino }) => {
      if (lead.lead_stage !== etapa_de_origem) return { ok: false, motivo: "sem_negocio_na_etapa" };
      lead.lead_stage = etapa_de_destino;
      return { ok: true };
    },
    loadConversationContactId: async () => "c",
    loadContactBlocked: async () => false,
    loadLiveEnrollmentsForContact: async (_o, _c, status = ["active", "waiting_reply"]) =>
      status.includes(e.status) ? [{ ...e, handoff_policy: "pause", trigger_config: gatilho }] : [],
    agoraNoBanco: async () => agora.toISOString(),
  };
  const relogio = () => new Date(agora);
  const concluir = (r: Parameters<typeof completeTurnForEnrollment>[4]) => completeTurnForEnrollment(db, "o", "i", e.current_node_id, r, relogio);
  const rota: Vida["rota"] = [];
  let ultimo = "";
  let passos = -1;
  let condicoes = 0;
  let mudou = -1;
  for (;;) {
    if (e.current_node_id !== ultimo || passos < 0) {
      rota.push([e.current_node_id, agora.toISOString()]);
      if (grafo.nodes.find((n) => n.id === e.current_node_id)?.type === "condition") {
        const mudar = mudancas[condicoes++];
        if (mudar) mudou = rota.length - 1;
        mudar?.(lead, tarefas);
      }
    }
    [ultimo, passos] = [e.current_node_id, e.steps_taken];
    if (e.next_eval_at === null || !["active", "waiting_reply", "dormente"].includes(e.status)) return { rota, fim: [e.status, e.current_node_id, agora.toISOString()], condicoes, mudou };
    if (Date.parse(e.next_eval_at) > agora.getTime()) agora = new Date(e.next_eval_at);
    await avancarEnrollmentAtivo({ db, clock: relogio, enqueueJob: async (j) => void fila.push(j.payload) }, structuredClone(e));
    const job = fila.shift();
    if (job?.purpose === "plan_timing") await concluir({ kind: "planned", propostas: [], modelo: "teste" });
    if (job?.purpose === "classify") await concluir(respondeu && chegou >= Date.parse(rota.at(-1)![1]) ? { kind: "classified", class: resposta!.texto } : { kind: "awaiting_reply" });
    if (job?.purpose === "send_message") {
      const segura = adiarEm(cena)(agora);
      if (segura) {
        await concluir({ kind: "deferred", ...segura });
        agora = segura.until;
      }
      rota[rota.length - 1] = [ultimo, agora.toISOString()];
      await concluir({ kind: "sent" });
    }
    if (resposta && !respondeu && e.current_node_id === resposta.no && e.status === "waiting_reply") {
      respondeu = true;
      if (resposta.noFimDoPrazo) agora = new Date(e.next_eval_at!);
      chegou = agora.getTime();
      await applyReactivityEvent(db, relogio, {
        id: "m", organization_id: "o", event_type: "message.received", created_at: agora.toISOString(),
        payload: { contact_id: "c", body_preview: resposta.texto },
      } as unknown as Parameters<typeof applyReactivityEvent>[2]);
    }
  }
}

const simular = (grafo: FlowGraph, cena: Cena, { gatilho }: Escolha = {}) =>
  simularNoTempo(grafo, new Date(cena.inicio), { fuso: cena.fuso, adiar: adiarEm(cena), gatilho, respostaEncerra: parseCancelOnReply(gatilho) });
const rotaDe = (t: TrechoNoTempo) => t.passos.map((p): [string, string] => [p.no_id, p.em]);

async function principalBate(grafo: FlowGraph, cena: Cena, escolha: Escolha = {}) {
  const hoje = hojeEm(cena);
  const campos = Object.fromEntries(grafo.nodes.flatMap((n) => (n.type === "wait" && n.config.mode === "until_lead_date" ? [[n.config.key, hoje]] : [])));
  const vida = await viver(grafo, cena, { campos, ...escolha });
  const [principal] = await simular(grafo, cena, escolha);
  expect({ rota: rotaDe(principal!), fim: ["completed", principal!.fim.no_id, principal!.fim.em], como: principal!.fim.como }).toEqual({ rota: vida.rota, fim: vida.fim, como: "termina" });
  return vida;
}
/** O trecho da resposta: as mesmas horas, até terminar ou até o passo em que ele se junta a outro. */
async function desvioBate(grafo: FlowGraph, cena: Cena, ligacao: string, escolha: Escolha) {
  const vida = await viver(grafo, cena, escolha);
  const trecho = (await simular(grafo, cena, escolha)).find((t) => t.saida?.ligacao_id === ligacao)!;
  const de = vida.rota.findIndex(([no]) => no === trecho.saida!.no_id) + 1;
  expect(rotaDe(trecho)).toEqual(vida.rota.slice(de, de + trecho.passos.length));
  if (trecho.fim.como === "termina") expect(["completed", trecho.fim.no_id, trecho.fim.em]).toEqual(vida.fim);
  else {
    expect(trecho.fim.como).toBe("junta");
    expect(vida.rota[de + trecho.passos.length]![0]).toBe(trecho.fim.no_id);
  }
  return { vida, trecho };
}

type Liga = [de: string, para: string, condicao?: unknown];
const desenho = (nos: Record<string, [tipo: string, config?: unknown]>, ligacoes: Liga[]) =>
  flowGraphSchema.parse({
    nodes: Object.entries(nos).map(([id, [type, config = {}]]) => ({ id, type, label: id, position: { x: 0, y: 0 }, config })),
    // A ligação repetida entre os mesmos passos ganha um número: cada uma tem o nome dela.
    edges: ligacoes.map(([source, target, condition = { type: "always" }], i) => ({ id: `${source}>${target}${ligacoes.findIndex((l) => l[0] === source && l[1] === target) < i ? `#${i}` : ""}`, source, target, priority: 0, condition })),
  });
const texto = (body: string) => ["action", { mode: "text", body }] as [string, unknown];
const espera = (ms: number, mais = {}) => ["wait", { mode: "fixed", duration_ms: ms, ...mais }] as [string, unknown];
const fim: [string, unknown] = ["end", { outcome: "exhausted" }];
const sim = { type: "cond_result", value: true };
const nao = { type: "cond_result", value: false };
const classe = (value: string) => ({ type: "class_match", value });
const ramo = (branch_id: string) => ({ type: "branch", branch_id });
const se = (check: unknown): [string, unknown] => ["condition", { combinator: "and", checks: [check] }];

const desfecho = desenho(
  {
    a: ["trigger"], m1: texto("Oi"), ia: ["ai_classify", { classes: ["quer", "nao_quer"], grace_timeout_ms: 2 * HORA }],
    c: se({ field: "last_outcome", op: "eq", value: "no_reply" }), m2: texto("Tudo bem?"), w: espera(HORA), fim, m3: texto("Combinado"),
  },
  [["a", "m1"], ["m1", "ia"], ["ia", "c"], ["ia", "w", classe("quer")], ["w", "c"], ["c", "m2", sim], ["c", "m3", nao], ["m2", "fim"], ["m3", "fim"]],
);
const contagem = (n: number) =>
  desenho(
    { a: ["trigger"], m1: texto("Oi"), w: espera(DIA), c: se({ field: "steps_taken", op: "gte", value: n }), m2: texto("De novo"), fim },
    [["a", "m1"], ["m1", "w"], ["w", "c"], ["c", "m2", sim], ["c", "fim", nao], ["m2", "fim"]],
  );
const voltas = desenho(
  { a: ["trigger"], m: texto("Oi"), w: espera(DIA, { ate_o_horario: { start: "09:00", end: "18:00", weekdays: [1, 2, 3, 4, 5] } }), c: se({ field: "steps_taken", op: "gte", value: 12 }), fim },
  [["a", "m"], ["m", "w"], ["w", "c"], ["c", "fim", sim], ["c", "m", nao]],
);
const tarefa = desenho(
  {
    a: ["trigger"], t: ["internal_task", { titulo: "Ligar", vence_em_dias: 1, atribuir_a: "dono_do_lead", prioridade: "medium" }], w: espera(3 * DIA),
    c: se({ field: "task_status", op: "eq", key: "t", value: "nao" }), m: texto("Podemos falar?"), fim,
  },
  [["a", "t"], ["t", "w"], ["w", "c"], ["c", "m", sim], ["c", "fim", nao], ["m", "fim"]],
);
const comData = (offset_dias: number, mais = {}) =>
  desenho(
    { a: ["trigger"], w: ["wait", { mode: "until_lead_date", key: "retomar_em", offset_dias, ...mais }], m1: texto("Chegou o dia"), m2: texto("Sem data"), fim },
    [["a", "w"], ["w", "m1"], ["w", "m2", ramo("sem_data")], ["m1", "fim"], ["m2", "fim"]],
  );
const ETAPA = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const negocio = desenho(
  {
    a: ["trigger"], c0: se({ field: "lead_stage", op: "eq", value: ETAPA }), g: ["edit_lead_tag", { tags: ["frio"] }], v: ["move_lead", { stage_id: OUTRA }],
    c1: se({ field: "tag", op: "eq", value: "frio" }), w: espera(5 * HORA), m: texto("Ainda aqui"), c2: se({ field: "lead_stage", op: "eq", value: OUTRA }), m2: texto("Última"), fim,
  },
  [["a", "c0"], ["c0", "g", sim], ["c0", "fim", nao], ["g", "v"], ["v", "c1"], ["c1", "w", sim], ["c1", "fim", nao], ["w", "m"], ["m", "c2"], ["c2", "m2", sim], ["c2", "fim", nao], ["m2", "fim"]],
);
const escada = grafoDoRetorno({
  escada: { mensagens: [{ texto: "Primeira" }, { texto: "Segunda", depois_de_minutos: 60 }, { texto: "Terceira", depois_de_minutos: 4320 }], espera_da_resposta_minutos: 1440, resposta_de_aceite: "sim" },
});
const comIA = desenho(
  { a: ["trigger"], w: ["wait", { mode: "smart", min_ms: HORA, max_ms: 2 * DIA }], c: se({ field: "steps_taken", op: "gte", value: 4 }), m: texto("Oi"), fim },
  [["a", "w"], ["w", "c"], ["c", "m", sim], ["c", "fim", nao], ["m", "fim"]],
);

const soVip = desenho(
  { a: ["trigger"], c: se({ field: "tag", op: "contains", value: "vip" }), m: texto("Só para você"), fim },
  [["a", "c"], ["c", "m", sim], ["c", "fim", nao], ["m", "fim"]],
);
const moveAoResponder = desenho(
  {
    a: ["trigger"], m1: texto("Oi"), q: ["match_reply", { branches: [{ id: "quer", label: "Sim", op: "eq", pattern: "sim" }], grace_timeout_ms: DIA }],
    c: se({ field: "lead_stage", op: "eq", value: ETAPA }), m2: texto("Ainda aqui"), fim,
  },
  [["a", "m1"], ["m1", "q"], ["q", "c", ramo("quer")], ["q", "fim"], ["c", "m2", sim], ["c", "fim", nao], ["m2", "fim"]],
);
/** O campo já está preenchido: a pergunta é uma mensagem de confirmação, e ela espera a abertura. */
const confirma = desenho(
  {
    a: ["trigger"], d: ["wait", { mode: "until_lead_date", key: "retomar_em" }], w: espera(DIA), m: texto("Combinado"), fim,
    q: ["match_reply", { branches: [{ id: "quer", label: "Sim", op: "eq", pattern: "sim" }], grace_timeout_ms: DIA, if_exists: "confirm", save_to: { kind: "lead_custom", key: "retomar_em" } }],
  },
  [["a", "d"], ["d", "q"], ["q", "w"], ["q", "fim", ramo("no_reply")], ["w", "m"], ["m", "fim"]],
);
/** A mesma pergunta antes de cada mensagem. */
const perguntaDuasVezes = (check: unknown, condicao = se(check)) =>
  desenho(
    { a: ["trigger"], c1: condicao, m1: texto("Primeira"), w: espera(DIA), c2: condicao, m2: texto("Segunda"), fim },
    [["a", "c1"], ["c1", "m1", sim], ["c1", "fim", nao], ["m1", "w"], ["w", "c2"], ["c2", "m2", sim], ["c2", "fim", nao], ["m2", "fim"]],
  );

const cenas: Cena[] = [
  // Sexta de tarde, sexta à noite e sábado, a oeste.
  ...["2027-01-01T17:00:00Z", "2027-01-02T01:00:00Z", "2027-01-02T15:00:00Z"].flatMap((inicio) => [
    { fuso: "America/Sao_Paulo", inicio, janela: "comercial" as const },
    { fuso: "America/Sao_Paulo", inicio, janela: "do_agente" as const },
  ]),
  { fuso: "America/Sao_Paulo", inicio: "2027-01-06T01:30:00Z", janela: "sem_numero" },
  // Véspera das viradas de horário de verão: o dia de 23 horas e o de 25.
  { fuso: "America/New_York", inicio: "2027-03-14T02:30:00Z", janela: "comercial" },
  { fuso: "America/New_York", inicio: "2027-11-06T21:30:00Z", janela: "comercial" },
  { fuso: "Europe/Lisbon", inicio: "2027-03-27T23:30:00Z", janela: "comercial" },
  // A leste, já é o dia seguinte.
  { fuso: "Asia/Tokyo", inicio: "2027-01-07T22:00:00Z", janela: "comercial" },
  { fuso: "Pacific/Auckland", inicio: "2027-04-03T11:30:00Z", janela: "do_agente" },
];

describe.each(cenas)("a simulação dá o mesmo que o motor: $fuso, $inicio, $janela", (cena) => {
  it.each<[string, FlowGraph, Escolha?]>([
    ["o desfecho do passo anterior", desfecho],
    ["a contagem de passos que já deu", contagem(5)],
    ["a contagem de passos que ainda não deu", contagem(6)],
    ["a volta que termina pela contagem", voltas],
    ["a tarefa que o próprio fluxo criou", tarefa],
    ["a data do negócio", comData(-3)],
    ["a data do negócio, só no horário", comData(-2, { ate_o_horario: { start: "09:00", end: "12:00", weekdays: [1, 2, 3, 4, 5] }, immune_to_reply: true })],
    ["a data antes do dia", comData(5)],
    ["etapa e etiqueta que a sequência muda", negocio, { etapa: ETAPA, gatilho: { kind: "stage_change", params: { stage_id: ETAPA } } }],
    ["a escada pronta", escada],
    ["a espera que a IA escolhe, no máximo dela", comIA],
  ])("%s", async (_, grafo, escolha) => {
    await principalBate(grafo, cena, escolha);
  });

  it("quem responde sai na hora, e a condição lê a resposta dele", async () => {
    const { vida } = await desvioBate(desfecho, cena, "ia>w", { resposta: { no: "ia", texto: "quer" } });
    expect(vida.rota.map(([no]) => no)).toEqual(["a", "m1", "ia", "w", "c", "m3", "fim"]);
    const pergunta = escada.nodes.find((n) => n.type === "match_reply")!;
    const aceite = escada.edges.find((l) => l.source === pergunta.id && l.condition.type === "branch" && l.condition.branch_id !== "no_reply")!;
    await desvioBate(escada, cena, aceite.id, { resposta: { no: pergunta.id, texto: "sim" } });
  });

  it.each<[string, TriggerConfig]>([
    ["negócio criado com a etiqueta", { kind: "lead_created", params: { tag: " VIP " } }],
    ["silêncio de quem tem a etiqueta", { kind: "silence", params: { threshold_minutes: 60, segments: ["vip"] } }],
    ["volta de quem tem a etiqueta", { kind: "inbound_after_silence", params: { threshold_minutes: 1440, segments: ["vip"] } }],
  ])("quem entra já tem a etiqueta que o gatilho exige: %s", async (_, gatilho) => {
    const vida = await principalBate(soVip, cena, { gatilho, etiquetas: ["vip"] });
    expect(vida.rota.map(([no]) => no)).toEqual(["a", "c", "m", "fim"]);
  });

  it("a resposta que move o negócio muda a condição que vem depois", async () => {
    const gatilho: TriggerConfig = { kind: "stage_change", params: { stage_id: ETAPA }, move_to_stage_on_reply: OUTRA };
    const { vida } = await desvioBate(moveAoResponder, cena, "q>c", { gatilho, etapa: ETAPA, resposta: { no: "q", texto: "sim" } });
    expect(vida.rota.map(([no]) => no)).toEqual(["a", "m1", "q", "c", "fim"]);
  });

  it("quem responde a uma pergunta que esperou a abertura conta a partir dela", async () => {
    const { vida, trecho } = await desvioBate(confirma, cena, "q>w", { campos: { retomar_em: hojeEm(cena) }, resposta: { no: "q", texto: "sim" } });
    expect([vida.rota.map(([no]) => no), trecho.fim.como]).toEqual([["a", "d", "q", "w", "m", "fim"], "termina"]);
  });

  it.each<[string, unknown, Escolha]>([
    ["etapa", { field: "lead_stage", op: "eq", value: ETAPA }, { etapa: ETAPA }],
    ["etiqueta", { field: "tag", op: "contains", value: "vip" }, { etiquetas: ["vip"] }],
    ["motivo da perda", { field: "lost_reason", op: "eq", value: "price" }, { motivo: "price" }],
    ["nota", { field: "ai_probability", op: "gte", value: 70 }, { nota: 70 }],
    ["data", { field: "lead_date", op: "passou_ha", value: 30, key: "fim_teste" }, { campos: { fim_teste: "2020-01-01" } }],
  ])("a mesma pergunta tem a mesma resposta ao longo do caminho: %s", async (_, check, escolha) => {
    const { vida, trecho } = await desvioBate(perguntaDuasVezes(check), cena, "c1>m1", escolha);
    expect([vida.rota.map(([no]) => no), trecho.fim.como]).toEqual([["a", "c1", "m1", "w", "c2", "m2", "fim"], "termina"]);
  });

  const vip = { field: "tag", op: "contains", value: "vip" };
  const novo = { field: "tag", op: "eq", value: "novo" };
  const nota = { field: "ai_probability", op: "gte", value: 70 };
  it.each<[string, "and" | "or", unknown[], Escolha]>([
    ["uma etiqueta ou outra", "or", [vip, novo], { etiquetas: ["vip"] }],
    ["uma etapa ou outra", "or", [ETAPA, OUTRA].map((value) => ({ field: "lead_stage", op: "eq", value })), { etapa: ETAPA }],
    ["etapa ou etiqueta", "or", [{ field: "lead_stage", op: "eq", value: ETAPA }, vip], { etapa: ETAPA }],
    ["etiqueta ou nota", "or", [vip, nota], { etiquetas: ["vip"] }],
    ["contagem que não deu, ou etiqueta", "or", [{ field: "steps_taken", op: "gte", value: 90 }, vip], { etiquetas: ["vip"] }],
    ["etiqueta e nota", "and", [vip, nota], { etiquetas: ["vip"], nota: 70 }],
    ["duas notas, uma faixa", "and", [{ ...nota, value: 40 }, { ...nota, op: "lte", value: 50 }, { ...nota, op: "neq", value: 40 }], { nota: 45 }],
    ["data entre dois prazos", "and", [{ field: "lead_date", op: "falta_para", value: 2, key: "festa" }, vip], { etiquetas: ["vip"], campos: { festa: "2099-01-01" } }],
  ])("com várias regras, a resposta suposta também vale no caminho todo: %s", async (_, combinator, checks, escolha) => {
    const { vida, trecho } = await desvioBate(perguntaDuasVezes(null, ["condition", { combinator, checks }]), cena, "c1>m1", escolha);
    expect([vida.rota.map(([no]) => no), trecho.fim.como]).toEqual([["a", "c1", "m1", "w", "c2", "m2", "fim"], "termina"]);
  });

  it("a saída por não de todas valem também fica valendo", async () => {
    const todas: [string, unknown] = ["condition", { combinator: "and", checks: [vip, { ...novo, op: "neq" }] }];
    const grafo = desenho(
      { a: ["trigger"], c1: todas, m1: texto("Primeira"), w: espera(DIA), c2: todas, m2: texto("Segunda"), fim },
      [["a", "c1"], ["c1", "m1", nao], ["c1", "fim", sim], ["m1", "w"], ["w", "c2"], ["c2", "m2", nao], ["c2", "fim", sim], ["m2", "fim"]],
    );
    await desvioBate(grafo, cena, "c1>m1", { gatilho: { kind: "lead_created", params: { tag: "vip" } } });
  });

  it("sem data, sai na hora em que chega à espera", async () => {
    const { vida } = await desvioBate(comData(-60), cena, "w>m2", { campos: {} });
    expect(vida.rota.map(([no]) => no)).toEqual(["a", "w", "m2", "fim"]);
  });

  it.each<[string, TriggerConfig]>([
    ["ligado", { kind: "manual", cancel_on_reply: true }],
    ["falta ao horário, sem nada gravado", { kind: "appointment_no_show" }],
  ])("a resposta que encerra não tem caminho depois dela: %s", async (_, gatilho) => {
    const vida = await viver(desfecho, cena, { gatilho, resposta: { no: "ia", texto: "quer" } });
    expect(vida.fim.slice(0, 2)).toEqual(["cancelled", "ia"]);
    const trechos = await simular(desfecho, cena, { gatilho });
    expect(trechos.some((t) => t.saida?.responde)).toBe(false);
    await principalBate(desfecho, cena, { gatilho });
  });
});

describe("o que a simulação mostra", () => {
  const cena: Cena = { fuso: "America/Sao_Paulo", inicio: "2027-01-05T13:00:00Z", janela: "comercial" };

  it("a volta sem fim para na primeira repetição", async () => {
    const semFim = desenho({ a: ["trigger"], m: texto("Oi"), w: espera(DIA) }, [["a", "m"], ["m", "w"], ["w", "m"]]);
    const [principal, ...outros] = await simular(semFim, cena);
    expect([principal!.passos.map((p) => p.no_id), principal!.fim.como, principal!.fim.no_id, outros]).toEqual([["a", "m", "w"], "junta", "m", []]);
  });

  it("com vários segmentos no gatilho, não supõe qual deles o cliente tem", async () => {
    const gatilho: TriggerConfig = { kind: "silence", params: { threshold_minutes: 60, segments: ["vip", "novo"] } };
    expect((await simular(soVip, cena, { gatilho }))[0]!.passos.map((p) => p.no_id)).toEqual(["a", "c", "fim"]);
  });

  it("o que a sequência grava depois vale mais do que a suposição", async () => {
    const naEtapa = { field: "lead_stage", op: "eq", value: ETAPA };
    const grafo = desenho(
      { a: ["trigger"], c1: se(naEtapa), v: ["move_lead", { stage_id: OUTRA }], c2: se(naEtapa), m: texto("Oi"), fim },
      [["a", "c1"], ["c1", "v", sim], ["c1", "fim", nao], ["v", "c2"], ["c2", "m", sim], ["c2", "fim", nao], ["m", "fim"]],
    );
    const { vida } = await desvioBate(grafo, cena, "c1>v", { etapa: ETAPA });
    expect(vida.rota.map(([no]) => no)).toEqual(["a", "c1", "v", "c2", "fim"]);
  });

  it("o que não dá para supor aparece como não simulado, e o que vem depois não some calado", async () => {
    const grafo = desenho(
      { a: ["trigger"], m0: texto("Oi"), c: se({ field: "steps_taken", op: "gte", value: 50 }), m: texto("De novo"), w: espera(DIA), fim },
      [["a", "m0"], ["m0", "c"], ["c", "m", sim], ["c", "fim", nao], ["m", "w"], ["w", "c"]],
    );
    const [, ...outros] = await simular(grafo, cena);
    expect(outros).toEqual([
      { saida: { no_id: "c", ligacao_id: "c>m", responde: false }, passos: [], fim: { como: "nao_simulado", no_id: "c", em: expect.any(String) } },
    ]);
  });

  it.each<[string, FlowGraph, string]>([
    ["regras que se contradizem", perguntaDuasVezes(null, ["condition", { combinator: "and", checks: [{ field: "tag", op: "eq", value: "vip" }, { field: "tag", op: "neq", value: "vip" }] }]), "c1>m1"],
    ["tarefa que o caminho não criou", perguntaDuasVezes({ field: "task_status", op: "eq", key: "t", value: "sim" }), "c1>m1"],
    [
      "a data que uma espera acompanha",
      desenho(
        { a: ["trigger"], w: ["wait", { mode: "until_lead_date", key: "festa" }], c: se({ field: "lead_date", op: "passou_ha", key: "festa", value: 30 }), m: texto("Oi"), fim },
        [["a", "w"], ["w", "c"], ["w", "fim", ramo("sem_data")], ["c", "m", sim], ["c", "fim", nao], ["m", "fim"]],
      ),
      "c>m",
    ],
  ])("não simulado: %s", async (_, grafo, ligacao) => {
    const trecho = (await simular(grafo, cena)).find((t) => t.saida?.ligacao_id === ligacao)!;
    expect([trecho.passos, trecho.fim.como]).toEqual([[], "nao_simulado"]);
  });

  it("duas respostas que seguem pela mesma ligação: a condição seguinte ainda mostra as duas", async () => {
    const grafo = desenho(
      { a: ["trigger"], ia: ["ai_classify", { classes: ["quer", "nao_quer"], grace_timeout_ms: DIA }], c: se({ field: "last_outcome", op: "eq", value: "nao_quer" }), v: se({ field: "lead_stage", op: "eq", value: OUTRA }), m: texto("Até mais"), fim },
      [["a", "ia"], ["ia", "c"], ["c", "v", sim], ["c", "fim", nao], ["v", "m", sim], ["v", "fim", nao], ["m", "fim"]],
    );
    const gatilho: TriggerConfig = { kind: "stage_change", params: { stage_id: ETAPA }, move_to_stage_on_reply: OUTRA };
    const vida = await viver(grafo, cena, { gatilho, etapa: ETAPA, resposta: { no: "ia", texto: "nao_quer" } });
    const trecho = (await simular(grafo, cena, { gatilho })).find((t) => t.saida?.ligacao_id === "c>v")!;
    expect(["a", "ia", "c", ...trecho.passos.map((p) => p.no_id)]).toEqual(vida.rota.map(([no]) => no));
    // Se a resposta encerra a sequência, ninguém chega ali com outro desfecho.
    const encerra = await simular(grafo, cena, { gatilho: { ...gatilho, cancel_on_reply: true } });
    expect(encerra.find((t) => t.saida?.ligacao_id === "c>v")!.fim.como).toBe("nao_simulado");
  });

  it("só supõe o desfecho que traria o cliente até a condição", async () => {
    const pergunta: [string, unknown] = ["ai_classify", { classes: ["quer", "nao_quer"], grace_timeout_ms: DIA }];
    const outroDesfecho = desenho(
      { a: ["trigger"], ia: pergunta, w: espera(HORA), c: se({ field: "last_outcome", op: "eq", value: "nao_quer" }), m: texto("Que pena"), fim, fim1: fim, fim2: fim },
      [["a", "ia"], ["ia", "w", classe("quer")], ["ia", "fim", classe("nao_quer")], ["ia", "fim1"], ["w", "c"], ["c", "m", sim], ["c", "fim2", nao], ["m", "fim"]],
    );
    const semResposta = desenho(
      { a: ["trigger"], ia: pergunta, c: se({ field: "last_outcome", op: "neq", value: "no_reply" }), m: texto("Obrigado"), fim, fim1: fim, fim2: fim },
      [["a", "ia"], ["ia", "fim", classe("quer")], ["ia", "fim1", classe("nao_quer")], ["ia", "c"], ["c", "m", sim], ["c", "fim2", nao], ["m", "fim"]],
    );
    // A primeira condição já separou quem quer: a segunda não o encontra.
    const duasVezes = desenho(
      { a: ["trigger"], ia: pergunta, c1: se({ field: "last_outcome", op: "eq", value: "quer" }), c2: se({ field: "last_outcome", op: "eq", value: "quer" }), m: texto("Oba"), fim, fim1: fim, fim2: fim },
      [["a", "ia"], ["ia", "c1"], ["c1", "fim", sim], ["c1", "c2", nao], ["c2", "m", sim], ["c2", "fim2", nao], ["m", "fim1"]],
    );
    for (const [grafo, ligacao] of [[outroDesfecho, "c>m"], [semResposta, "c>m"], [duasVezes, "c2>m"]] as const) {
      const trechos = await simular(grafo, cena);
      expect([trechos.flatMap((t) => t.passos).some((p) => p.no_id === "m"), trechos.find((t) => t.saida?.ligacao_id === ligacao)?.fim.como]).toEqual([false, "nao_simulado"]);
    }
  });

  it("respostas com ligações próprias que levam ao mesmo passo: a condição adiante ainda mostra cada uma", async () => {
    const grafo = desenho(
      {
        a: ["trigger"], ia: ["ai_classify", { classes: ["quer", "nao_quer"], grace_timeout_ms: DIA }],
        c1: se({ field: "lead_stage", op: "eq", value: ETAPA }), c2: se({ field: "last_outcome", op: "eq", value: "quer" }), m: texto("Oba"), fim, fim1: fim, fim2: fim,
      },
      [["a", "ia"], ["ia", "c1", classe("quer")], ["ia", "c1", classe("nao_quer")], ["ia", "c1", classe("no_reply")], ["ia", "c1"],
        ["c1", "c2", sim], ["c1", "fim", nao], ["c2", "m", sim], ["c2", "fim1", nao], ["m", "fim2"]],
    );
    const mostra = async (gatilho?: TriggerConfig) => (await simular(grafo, cena, gatilho ? { gatilho } : undefined)).flatMap((t) => t.passos).some((p) => p.no_id === "m");
    const resposta = { no: "ia", texto: "quer" };
    expect((await viver(grafo, cena, { etapa: ETAPA, resposta })).rota.map(([no]) => no)).toEqual(["a", "ia", "c1", "c2", "m", "fim2"]);
    expect(await mostra()).toBe(true);
    // A resposta tira o negócio da etapa: quem quer nunca chega à segunda condição.
    const gatilho: TriggerConfig = { kind: "stage_change", params: { stage_id: ETAPA }, move_to_stage_on_reply: OUTRA };
    expect((await viver(grafo, cena, { gatilho, etapa: ETAPA, resposta })).rota.map(([no]) => no)).toEqual(["a", "ia", "c1", "fim"]);
    expect(await mostra(gatilho)).toBe(false);
  });

  it("a saída de segurança da pergunta à IA, que nada usa, não aparece", async () => {
    const grafo = desenho(
      { a: ["trigger"], ia: ["ai_classify", { classes: ["quer", "nao_quer"], grace_timeout_ms: DIA }], fim, fim1: fim, fim2: fim, fim3: fim },
      [["a", "ia"], ["ia", "fim", classe("quer")], ["ia", "fim1", classe("nao_quer")], ["ia", "fim2", classe("no_reply")], ["ia", "fim3"]],
    );
    expect((await simular(grafo, cena)).map((t) => [t.saida?.ligacao_id ?? null, t.fim.como])).toEqual([[null, "termina"], ["ia>fim", "termina"], ["ia>fim1", "termina"]]);
  });

  it("a volta que muda de rumo mostra tudo antes de parar", async () => {
    const grafo = desenho(
      {
        a: ["trigger"], m: texto("Oi"), c: se({ field: "tag", op: "eq", value: "frio" }), g: ["edit_lead_tag", { tags: ["frio"] }], w: espera(DIA),
        m2: texto("Segunda fase"), w2: espera(DIA), c2: se({ field: "lead_stage", op: "eq", value: ETAPA }), fim,
      },
      [["a", "m"], ["m", "c"], ["c", "m2", sim], ["c", "g", nao], ["g", "w"], ["w", "m"], ["m2", "w2"], ["w2", "c2"], ["c2", "fim", sim], ["c2", "m2", nao]],
    );
    const vida = await viver(grafo, cena);
    const [principal] = await simular(grafo, cena);
    expect(principal!.passos.map((p) => p.no_id)).toEqual(["a", "m", "c", "g", "w", "m", "c", "m2", "w2", "c2"]);
    expect([rotaDe(principal!), principal!.fim.como, principal!.fim.no_id]).toEqual([vida.rota.slice(0, 10), "junta", "m2"]);
  });

  it("entre dois jeitos de sair, fica com o que não desdiz a resposta de antes", async () => {
    const vip = { field: "tag", op: "eq", value: "vip" };
    const grafo = desenho(
      { a: ["trigger"], c1: se(vip), c2: ["condition", { combinator: "or", checks: [vip, { ...vip, value: "novo" }] }], c3: se(vip), m: texto("Oi"), n: texto("Olá"), fim },
      [["a", "c1"], ["c1", "fim", sim], ["c1", "c2", nao], ["c2", "c3", sim], ["c2", "fim", nao], ["c3", "m", sim], ["c3", "n", nao], ["m", "fim"], ["n", "fim"]],
    );
    const { vida } = await desvioBate(grafo, cena, "c2>c3", { etiquetas: ["novo"] });
    expect(vida.rota.map(([no]) => no)).toEqual(["a", "c1", "c2", "c3", "n", "fim"]);
  });

  it("o cliente que pede uma volta passa por ela", async () => {
    const grafo = desenho(
      { a: ["trigger"], r: ["repeat", { max_count: 3 }], m: texto("Volta {{volta}}"), fim },
      [["a", "r"], ["r", "m", ramo("body")], ["r", "fim", ramo("done")], ["m", "r"]],
    );
    const trecho = (await simular(grafo, cena)).find((t) => t.saida?.ligacao_id === "r>m")!;
    expect([trecho.passos.map((p) => p.no_id), trecho.fim.como]).toEqual([["m", "r", "fim"], "termina"]);
  });
});

/**
 * Desenhos que ninguém escolheu. Para cada um, todo trecho mostrado tem de ser uma vida de verdade no motor, e toda
 * ligação que se alcança pelo desenho tem de aparecer, nem que seja como não simulada.
 */
describe("desenhos sorteados", () => {
  const sorteio = (semente: number) => () => {
    semente = (semente + 0x6d2b79f5) | 0;
    let t = Math.imul(semente ^ (semente >>> 15), 1 | semente);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const etiqueta = (nome: string, tem: boolean): Mudanca => (lead) => {
    lead.tags = lead.tags.filter((x) => x !== nome);
    if (tem) lead.tags.push(nome);
  };
  /** Cada dado do negócio: as regras que perguntam por ele, e os valores que ele pode ter. */
  const DADOS: Record<string, { regras: unknown[]; valores: Mudanca[] }> = {
    vip: { regras: [{ field: "tag", op: "contains", value: "vip" }, { field: "tag", op: "neq", value: "vip" }], valores: [true, false].map((x) => etiqueta("vip", x)) },
    frio: { regras: [{ field: "tag", op: "eq", value: "frio" }, { field: "tag", op: "neq", value: "frio" }], valores: [true, false].map((x) => etiqueta("frio", x)) },
    etapa: {
      regras: [{ field: "lead_stage", op: "eq", value: ETAPA }, { field: "lead_stage", op: "neq", value: ETAPA }, { field: "lead_stage", op: "eq", value: OUTRA }],
      valores: [ETAPA, OUTRA, "nenhuma das duas", null].map((x) => (lead) => void (lead.lead_stage = x)),
    },
    motivo: {
      regras: [{ field: "lost_reason", op: "eq", value: "price" }, { field: "lost_reason", op: "neq", value: "price" }],
      valores: ["price", "sumiu", null].map((x) => (lead) => void (lead.lost_reason = x)),
    },
    nota: {
      regras: [{ field: "ai_probability", op: "gte", value: 70 }, { field: "ai_probability", op: "lte", value: 30 }, { field: "ai_probability", op: "neq", value: 50 }],
      valores: [10, 40, 50, 90, null].map((x) => (lead) => void (lead.ai_probability = x)),
    },
    data: {
      regras: [{ field: "lead_date", op: "passou_ha", value: 30, key: "festa" }, { field: "lead_date", op: "falta_para", value: 5, key: "festa" }],
      valores: ["2001-01-01", "2090-01-01", null].map((x) => (lead) => void (lead.custom_fields.festa = x)),
    },
    tarefa: {
      regras: ["sim", "nao"].map((value) => ({ field: "task_status", op: "eq", key: "t", value })),
      valores: ["done", "pending"].map((x) => (_, tarefas) => void ("t" in tarefas && (tarefas.t = x))),
    },
  };
  const DESFECHOS = ["eq", "neq"].flatMap((op) => ["quer", "nao_quer", "no_reply"].map((value) => ({ field: "last_outcome", op, value })));
  /** Com IA, as condições perguntam também pelo desfecho. Com volta, a espera repete um pedaço. */
  function sortear(semente: number, { ia = false, volta = false } = {}) {
    const sorte = sorteio(semente);
    const ate = (n: number) => Math.floor(sorte() * n);
    const um = <T,>(lista: readonly T[]) => lista[ate(lista.length)]!;
    const nomes = Object.keys(DADOS);
    const temas = [um(nomes), um(nomes)].map((n) => DADOS[n]!);
    const total = 6 + ate(4);
    const nos: Parameters<typeof desenho>[0] = { a: ["trigger"], t: ["internal_task", { titulo: "Ligar", vence_em_dias: 1, atribuir_a: "dono_do_lead", prioridade: "medium" }] };
    const liga: Liga[] = [["a", sorte() < 0.5 ? "t" : "n0"], ["t", "n0"]];
    let condicoes = 0;
    let pergunta: string | null = null;
    for (let i = 0; i < total; i += 1) {
      const id = `n${i}`;
      const adiante = () => {
        const j = i + 1 + ate(3);
        return j < total ? `n${j}` : "fim";
      };
      const tipo = condicoes < 3 && (i === 0 || sorte() < 0.5) ? "condition" : um(["action", "action", "wait", "tag", "etapa", "pergunta"]);
      if (tipo === "condition") {
        condicoes += 1;
        const porRegra = sorte() < 0.25;
        const regra = () => ia && pergunta !== null && sorte() < 0.6 ? um(DESFECHOS) : um(um(temas).regras);
        const checks = Array.from({ length: 1 + ate(3) }, (_, k) => ({ ...(regra() as object), ...(porRegra ? { id: `r${k}` } : {}) }));
        nos[id] = ["condition", { combinator: um(["and", "or"]), checks, ...(porRegra ? { branching: "per_check" } : {}) }];
        // Cada saída leva a um passo diferente: a rota diz por qual delas a vida passou.
        const saidas = porRegra ? [...checks.map((_, k) => ramo(`r${k}`)), { type: "always" }] : [sim, nao];
        saidas.forEach((condicao, k) => liga.push([id, i + 1 + k < total ? `n${i + 1 + k}` : `fim${k}`, condicao]));
      } else if (ia && pergunta === null && (tipo === "pergunta" || i >= 1)) {
        pergunta = id;
        nos[id] = ["ai_classify", { classes: ["quer", "nao_quer"], grace_timeout_ms: DIA }];
        // Cada resposta tem a ligação dela ou cai na saída comum, que às vezes ninguém usa.
        const saidas = [...["quer", "nao_quer", "no_reply"].filter(() => sorte() < 0.5).map(classe), { type: "always" }];
        saidas.forEach((condicao, k) => liga.push([id, i + 1 + k < total ? `n${i + 1 + k}` : `fim${k}`, condicao]));
      } else if (volta && i >= 2 && tipo === "wait") {
        nos[id] = espera((1 + ate(60)) * HORA);
        liga.push([id, `n${ate(i)}`]);
      } else if (!ia && tipo === "pergunta" && pergunta === null) {
        pergunta = id;
        nos[id] = ["match_reply", { branches: [{ id: "quer", label: "Sim", op: "eq", pattern: "sim" }], grace_timeout_ms: DIA }];
        liga.push([id, `n${i + 1}` in nos || i + 1 < total ? `n${i + 1}` : "fim0", ramo("quer")], [id, i + 2 < total ? `n${i + 2}` : "fim1"]);
      } else {
        nos[id] =
          tipo === "wait" ? espera((1 + ate(60)) * HORA)
          : tipo === "tag" ? ["edit_lead_tag", { tags: ["frio"] }]
          : tipo === "etapa" ? ["move_lead", { stage_id: um([ETAPA, OUTRA]) }]
          : texto(id);
        liga.push([id, adiante()]);
      }
    }
    for (const id of ["fim", "fim0", "fim1", "fim2", "fim3"]) nos[id] = fim;
    // Uma mudança por jeito diferente de responder às regras deste desenho: as outras dariam a mesma vida.
    const regras = temas.flatMap((x) => x.regras) as Parameters<typeof evaluateCondition>[0]["checks"];
    const jeitos = new Map<string, Mudanca>();
    for (const x of temas[0]!.valores) {
      for (const y of temas[1]!.valores) {
        const lead = { lead_stage: null, lost_reason: null, tags: [], ai_probability: null, custom_fields: {} } as Parameters<Mudanca>[0];
        const tarefas = { t: "pending" };
        const mudanca: Mudanca = (l, t) => (x(l, t), y(l, t));
        mudanca(lead, tarefas);
        const fatos = { ...lead, tarefas_do_fluxo: tarefas, steps_taken: 0, last_outcome: null, fuso: "UTC" };
        const chave = regras.map((c) => evaluateCondition({ combinator: "and", checks: [c] }, fatos, new Date("2027-01-01"))).join();
        if (!jeitos.has(chave)) jeitos.set(chave, mudanca);
      }
    }
    return { grafo: desenho(nos, liga), pergunta, ia, mudancas: [...jeitos.values()], cena: um(cenas), comTarefa: temas.includes(DADOS.tarefa!) };
  }

  const LIMITE_DE_VIDAS = 3000;
  /** Vidas do mesmo desenho: primeiro as que não mudam nada, depois uma mudança, duas… */
  async function* vidas({ grafo, pergunta, ia, mudancas, cena }: ReturnType<typeof sortear>) {
    const textos = ia ? ["quer", "nao_quer"] : ["sim"];
    const respostas: Escolha[] = [{}, ...(pergunta ? textos.flatMap((x) => [false, true].map((noFimDoPrazo) => ({ resposta: { no: pergunta, texto: x, noFimDoPrazo } }))) : [])];
    let fila: Array<{ escolha: Escolha; roteiro: Array<Mudanca | null> }> = respostas.map((escolha) => ({ escolha, roteiro: [] }));
    while (fila.length > 0) {
      const proximas: typeof fila = [];
      for (const { escolha, roteiro } of fila) {
        const vida = await viver(grafo, cena, { ...escolha, mudancas: roteiro });
        yield { vida, respondeu: escolha.resposta !== undefined };
        // Numa volta, as condições se repetem: mudar nas seis primeiras basta.
        for (let i = roteiro.length; i < Math.min(vida.condicoes, 6) && proximas.length < LIMITE_DE_VIDAS; i += 1) {
          for (const m of mudancas) proximas.push({ escolha, roteiro: [...roteiro, ...Array<null>(i - roteiro.length).fill(null), m] });
        }
      }
      fila = proximas;
    }
  }
  const ehEsta = (t: TrechoNoTempo, vida: Vida, respondeu: boolean) => {
    if (t.saida!.responde && !respondeu) return false;
    // Numa volta, o caminho pode se abrir na segunda passagem.
    return vida.rota.some(([no], de) => no === t.saida!.no_id && vida.mudou <= de && segue(t, vida, de));
  };
  const segue = (t: TrechoNoTempo, vida: Vida, de: number) => {
    const esperado = [...rotaDe(t), ...(t.fim.como === "junta" ? [[t.fim.no_id, t.fim.em]] : [])];
    const vivido = vida.rota.slice(de + 1);
    // Na mensagem, a rota traz a hora em que ela saiu, e a junção, a da chegada: ali vale o passo.
    return (t.fim.como === "junta" || vivido.length === esperado.length)
      && esperado.every(([no, em], i) => vivido[i]?.[0] === no && (i === t.passos.length || vivido[i]?.[1] === em));
  };

  const POR_LOTE = 50;
  const lotes = [
    ...Array.from({ length: 8 }, (_, lote) => ({ lote, ia: false, volta: false })),
    ...[8, 9, 10, 11].map((lote) => ({ lote, ia: true, volta: false })),
    ...[12, 13].map((lote) => ({ lote, ia: false, volta: true })),
    ...[14, 15].map((lote) => ({ lote, ia: true, volta: true })),
  ];
  it.each(lotes)("lote $lote, com IA $ia, com volta $volta", async ({ lote, ia, volta }) => {
    let mostrados = 0;
    for (let semente = lote * POR_LOTE + 1; semente <= (lote + 1) * POR_LOTE; semente += 1) {
      const caso = sortear(semente, { ia, volta });
      const { grafo, cena } = caso;
      const [principal, ...outros] = await simular(grafo, cena);
      const nada = await viver(grafo, cena);
      expect([rotaDe(principal!), principal!.fim.como], `semente ${semente}: principal`).toEqual(
        principal!.fim.como === "junta" ? [nada.rota.slice(0, principal!.passos.length), "junta"] : [nada.rota, "termina"],
      );
      expect(principal!.fim.como === "junta", `semente ${semente}: só a volta não termina`).toBe(nada.fim[0] === "dead");

      const calados = outros.filter((t) => t.fim.como === "nao_simulado");
      let faltam = outros.filter((t) => t.fim.como !== "nao_simulado");
      mostrados += faltam.length;
      let vividas = 0;
      for await (const { vida, respondeu } of vidas(caso)) {
        vividas += 1;
        faltam = faltam.filter((t) => !ehEsta(t, vida, respondeu));
        // Não simulado é o que nenhuma vida faz. A tarefa e o desfecho ficam fora: só existem por um dos caminhos.
        if (!caso.comTarefa && !ia) {
          const passou = calados.find((t) => vida.rota.some(([no], i) => `${no}>${vida.rota[i + 1]?.[0]}` === t.saida!.ligacao_id));
          expect(passou, `semente ${semente}: dava para simular`).toBeUndefined();
        }
        if (vividas > LIMITE_DE_VIDAS || (faltam.length === 0 && (vividas > 200 || calados.length === 0 || caso.comTarefa || ia))) break;
      }
      expect(faltam, `semente ${semente}: trecho que o motor não faz`).toEqual([]);

      const mostradas = new Set([principal!, ...outros].flatMap((t) => {
        const nos = [...(t.saida ? [t.saida.no_id] : []), ...t.passos.map((p) => p.no_id), ...(t.fim.como === "junta" ? [t.fim.no_id] : [])];
        return [t.saida?.ligacao_id, ...nos.slice(1).map((no, i) => `${nos[i]}>${no}`)];
      }));
      const vistos = new Set(["a"]);
      for (const no of vistos) {
        const saidas = grafo.edges.filter((x) => x.source === no);
        for (const l of saidas) {
          // A saída comum que nenhuma resposta usa: as três têm a ligação delas.
          if (l.condition.type === "always" && saidas.length === 4 && no === caso.pergunta) continue;
          expect(mostradas.has(l.id), `semente ${semente}: ${l.id} sumiu`).toBe(true);
          if (!calados.some((t) => t.saida!.ligacao_id === l.id)) vistos.add(l.target);
        }
      }
    }
    expect(mostrados).toBeGreaterThan(POR_LOTE);
  }, 120_000);
});
