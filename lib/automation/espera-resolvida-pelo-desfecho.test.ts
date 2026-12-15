// @vitest-environment node
/**
 * O DESFECHO SUBSTITUI A ESPERA NA MESMA LINHA (#6184).
 *
 * O defeito: `registrarAdiamento` grava UMA linha `adiado` por regra e evento
 * (#5099), e é ela que a aba Atividade mostra como "Aguardando — nova
 * tentativa em ...". Quando a regra volta e executa de verdade, o desfecho
 * nascia em OUTRA linha, e a espera ficava para sempre na lista: dois cartões
 * para o mesmo evento, um deles prometendo uma tentativa que nunca mais vem.
 *
 * O que este arquivo prova, no motor de verdade:
 *
 *   1. ⭐ a volta que executa CONVERTE a linha da espera — UMA linha, com o
 *      `status` do desfecho (hoje: duas linhas, e é assim que o teste fica
 *      vermelho antes do conserto);
 *   2. a conversão preserva `created_at` (desde quando a regra espera), grava o
 *      recibo final, preenche o `contact_id` e não deixa `retry_at` da espera;
 *   3. a espera do turno da IA (`turno_em_curso`) — a outra origem do adiamento
 *      — também é substituída: a busca do desfecho não exige motivo;
 *   4. a espera AINDA VIVA (retry no futuro, sem desfecho) continua uma linha
 *      `adiado`, com batimento novo — o invariante do #5278 não regride;
 *   5. o desfecho de OUTRA regra no mesmo evento não toca a espera desta;
 *   6. regra que nunca adiou continua com INSERT simples de uma linha;
 *   7. o bloqueio por contato (`uma_vez_por_contato`) também fecha a espera
 *      pendente do par, em vez de deixá-la órfã;
 *   8. duas esperas do mesmo par, nascidas de motivos diferentes (a busca de
 *      `registrarAdiamento` é por motivo), não sobrevivem as duas ao desfecho.
 *
 * O dublê é mínimo e guarda o que o motor grava; o filtro por JSON path
 * (`actions_result->0->detail->>reason`) é aplicado como o PostgREST aplica, que
 * é o que faz a segunda passagem ENCONTRAR a espera da primeira — molde de
 * `lib/automation/batimento-da-espera.test.ts`.
 *
 *     pnpm vitest run lib/automation/espera-resolvida-pelo-desfecho.test.ts
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { registerAction } from "@/lib/automation/actions";
import { runAutomationForEvent } from "@/lib/automation/engine";
import type { EventRow } from "@/lib/event-log/dispatcher";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const LEAD = "33333333-3333-4333-8333-333333333333";
const REGRA = "44444444-4444-4444-8444-444444444444";
const REGRA_VIZINHA = "66666666-6666-4666-8666-666666666666";
const EVENTO = "55555555-5555-4555-8555-555555555555";
const EVENTO_ANTERIOR = "77777777-7777-4777-8777-777777777777";
/** A próxima volta que a ação pede — o `retry_at` da linha de espera. */
const RETRY_AT = "2026-12-01T12:00:00.000Z";
/** O evento nasceu antes da espera; a linha de espera nunca é mais velha que ele. */
const EVENTO_EM = "2026-11-01T09:00:00.000Z";
/** `created_at` de uma espera que já está no banco quando o desfecho chega. */
const ESPERA_EM = "2026-11-01T09:00:05.000Z";

const ACAO_DA_JANELA = "acao_da_janela_de_envio";
const ACAO_SEM_ESPERA = "acao_sem_espera";
const ACAO_DO_TURNO = "acao_do_turno";

/** Quantas vezes a ação de verdade rodou (a espera não pode executá-la). */
let execucoes = 0;
/** Quantas vezes `postponeUntil` foi chamado — a espera só vale na primeira. */
let consultasDeEspera = 0;

registerAction({
  type: ACAO_DA_JANELA,
  // A janela do número: adia só a PRIMEIRA passagem; na volta, executa.
  async postponeUntil() {
    consultasDeEspera += 1;
    return consultasDeEspera === 1 ? RETRY_AT : null;
  },
  async execute() {
    execucoes += 1;
    return { type: ACAO_DA_JANELA, status: "success" };
  },
  espera: {
    reason: "fora_da_janela_de_envio",
    explicacao: "O número envia só dentro da janela; a regra volta quando ela abrir.",
  },
});

registerAction({
  type: ACAO_SEM_ESPERA,
  async execute() {
    execucoes += 1;
    return { type: ACAO_SEM_ESPERA, status: "success" };
  },
});

registerAction({
  type: ACAO_DO_TURNO,
  // O arquivamento que espera o atendimento da IA acabar: adia SEMPRE — é o
  // caso da espera ainda viva.
  async postponeUntil() {
    return RETRY_AT;
  },
  async execute() {
    execucoes += 1;
    return { type: ACAO_DO_TURNO, status: "success" };
  },
  espera: {
    reason: "turno_em_curso",
    explicacao: "O agente ainda está atendendo este contato; nada foi tentado ainda.",
  },
});

type Linha = Record<string, unknown>;
type Filtro = { coluna: string; op: "eq" | "gte" | "in"; valor: unknown };

/** O filtro do PostgREST, aplicado como o banco aplicaria. */
function casa(linha: Linha, filtro: Filtro): boolean {
  // O motor busca a espera pelo motivo gravado no JSON, não por uma coluna:
  // `actions_result->0->detail->>reason`. Sem traduzir isto, a segunda passagem
  // não encontraria a linha da primeira e o teste mediria um INSERT.
  if (filtro.coluna === "actions_result->0->detail->>reason") {
    const primeiro = (linha.actions_result as Array<{ detail?: { reason?: unknown } }> | null)?.[0];
    return primeiro?.detail?.reason === filtro.valor;
  }
  const valor = linha[filtro.coluna];
  if (filtro.op === "eq") return valor === filtro.valor;
  if (filtro.op === "in") return (filtro.valor as unknown[]).includes(valor);
  // `gte`: as datas do teste são ISO em UTC, então comparar texto é comparar
  // instante.
  return typeof valor === "string" && typeof filtro.valor === "string" && valor >= filtro.valor;
}

function bancoFalso(tabelas: Record<string, Linha[]>) {
  let inseridos = 0;
  let atualizados = 0;
  let apagados = 0;
  function consulta(tabela: string) {
    const filtros: Filtro[] = [];
    let limite: number | null = null;
    let inserindo: Linha | null = null;
    let atualizando: Linha | null = null;
    let apagando = false;
    let ordemAsc = true;
    const guardadas = () => (tabelas[tabela] ??= []);
    const casadas = () => guardadas().filter((l) => filtros.every((f) => casa(l, f)));
    async function executar() {
      if (inserindo) {
        inseridos += 1;
        // `created_at` e `last_seen_at` vêm do motor; o que ele não mandar nasce
        // agora, como o DEFAULT do banco faria.
        const linha = {
          id: `run-${inseridos}`,
          created_at: new Date().toISOString(),
          ...inserindo,
        };
        guardadas().push(linha);
        return { data: [linha], error: null };
      }
      if (atualizando) {
        atualizados += 1;
        const alvo = casadas();
        for (const linha of alvo) Object.assign(linha, atualizando);
        return { data: alvo, error: null };
      }
      if (apagando) {
        apagados += 1;
        const alvo = casadas();
        tabelas[tabela] = guardadas().filter((l) => !alvo.includes(l));
        return { data: alvo, error: null };
      }
      // A ordem de verdade é `created_at asc` (a espera mais antiga manda).
      const linhas = [...casadas()].sort((a, b) => {
        const va = String(a.created_at ?? "");
        const vb = String(b.created_at ?? "");
        return ordemAsc ? (va < vb ? -1 : va > vb ? 1 : 0) : va > vb ? -1 : va < vb ? 1 : 0;
      });
      return { data: limite === null ? linhas : linhas.slice(0, limite), error: null };
    }
    const q = {
      select: () => q,
      insert: (linha: Linha) => {
        inserindo = linha;
        return q;
      },
      update: (linha: Linha) => {
        atualizando = linha;
        return q;
      },
      delete: () => {
        apagando = true;
        return q;
      },
      upsert: (linha: Linha) => {
        inserindo = linha;
        return q;
      },
      order: (_coluna?: string, opcoes?: { ascending?: boolean }) => {
        ordemAsc = opcoes?.ascending ?? true;
        return q;
      },
      limit: (n: number) => {
        limite = n;
        return q;
      },
      eq: (coluna: string, valor: unknown) => {
        filtros.push({ coluna, op: "eq", valor });
        return q;
      },
      neq: (coluna: string, valor: unknown) => {
        filtros.push({ coluna, op: "eq", valor });
        return q;
      },
      gte: (coluna: string, valor: unknown) => {
        filtros.push({ coluna, op: "gte", valor });
        return q;
      },
      in: (coluna: string, valor: unknown[]) => {
        filtros.push({ coluna, op: "in", valor });
        return q;
      },
      maybeSingle: async () => {
        const r = await executar();
        return { data: ((r.data ?? []) as Linha[])[0] ?? null, error: null };
      },
      then: (ok: (r: { data: Linha[]; error: null }) => unknown) => executar().then(ok),
    };
    return q;
  }
  return {
    cliente: { from: consulta } as unknown as SupabaseClient,
    tabelas,
    contadores: () => ({ inseridos, atualizados, apagados }),
  };
}

function regra(extra: Linha = {}): Linha {
  return {
    id: REGRA,
    organization_id: ORG,
    trigger_event: "lead.created",
    is_active: true,
    name: "Aviso que espera a janela do número",
    conditions: [],
    actions: [{ type: ACAO_DA_JANELA, config: {} }],
    trigger_config: {},
    created_at: "2026-10-01T00:00:00.000Z",
    ...extra,
  };
}

/** Uma espera como `registrarAdiamento` a deixa: `status` adiado, sem contato. */
function esperaAdiada(extra: Linha = {}): Linha {
  return {
    id: "run-espera",
    organization_id: ORG,
    rule_id: REGRA,
    event_id: EVENTO,
    status: "adiado",
    contact_id: null,
    created_at: ESPERA_EM,
    last_seen_at: ESPERA_EM,
    actions_result: [
      {
        type: ACAO_DA_JANELA,
        status: "postponed",
        detail: {
          reason: "fora_da_janela_de_envio",
          retry_at: RETRY_AT,
          explicacao: "O número envia só dentro da janela; a regra volta quando ela abrir.",
        },
      },
    ],
    ...extra,
  };
}

function mundo(regras: Linha[] = [regra()], execucoesIniciais: Linha[] = []) {
  return bancoFalso({
    automation_rules: regras,
    crm_leads: [{ id: LEAD, organization_id: ORG, contact_id: CONTATO }],
    contacts: [{ id: CONTATO, organization_id: ORG, is_personal: false }],
    automation_rule_runs: execucoesIniciais,
    automation_rule_contact_claims: [],
  });
}

function evento(): EventRow {
  return {
    id: EVENTO,
    organization_id: ORG,
    event_type: "lead.created",
    entity_kind: "crm_lead",
    entity_id: LEAD,
    payload: { lead_id: LEAD },
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: EVENTO_EM,
  } as EventRow;
}

beforeEach(() => {
  execucoes = 0;
  consultasDeEspera = 0;
});

describe("o desfecho resolve a espera do mesmo evento (#6184)", () => {
  it("⭐ a volta que executa substitui a espera: UMA linha, não duas", async () => {
    const { cliente, tabelas } = mundo();

    // Passagem 1: fora da janela, a regra espera e a linha `adiado` nasce.
    const primeira = await runAutomationForEvent(cliente, evento());
    expect(primeira).toEqual({
      consumer_key: "automation-rules",
      status: "retry",
      retry_at: RETRY_AT,
    });
    const espera = tabelas.automation_rule_runs![0]!;
    expect(tabelas.automation_rule_runs).toHaveLength(1);
    expect(espera.status).toBe("adiado");
    const idDaEspera = espera.id;
    const desdeQuandoEspera = espera.created_at;
    expect(execucoes, "a ação não roda enquanto a espera corre").toBe(0);

    // Passagem 2: a janela abriu, a ação executa e o evento chega ao desfecho.
    const desfecho = await runAutomationForEvent(cliente, evento());

    expect(desfecho.status).toBe("ok");
    expect(execucoes).toBe(1);
    const linhas = tabelas.automation_rule_runs!;
    // ⭐ O DEFEITO: no código de antes do conserto, esta contagem é 2 — a espera
    // fica na lista como "Aguardando — nova tentativa em ..." para sempre.
    expect(linhas, "o desfecho deixou a espera pendente na lista").toHaveLength(1);
    // É a MESMA linha: a espera virou o desfecho, não nasceu outra.
    expect(linhas[0]!.id).toBe(idDaEspera);
    expect(linhas[0]!.status).toBe("success");
    // `created_at` continua contando desde quando a regra espera.
    expect(linhas[0]!.created_at).toBe(desdeQuandoEspera);
  });

  it("a conversão grava o recibo final, o contato e o batimento, e some com o retry_at", async () => {
    const { cliente, tabelas } = mundo(
      [regra({ actions: [{ type: ACAO_SEM_ESPERA, config: {} }] })],
      [esperaAdiada()],
    );
    const antes = Date.now();

    const desfecho = await runAutomationForEvent(cliente, evento());
    const depois = Date.now();

    expect(desfecho.status).toBe("ok");
    const linhas = tabelas.automation_rule_runs!;
    expect(linhas).toHaveLength(1);
    const linha = linhas[0]!;
    expect(linha.status).toBe("success");
    expect(linha.created_at).toBe(ESPERA_EM);
    // O contato da execução (#2974) entra na linha convertida: a espera nasce
    // sem ele (`registrarAdiamento` não grava contato).
    expect(linha.contact_id).toBe(CONTATO);
    // O batimento do #5278: a linha foi vista agora.
    const visto = Date.parse(String(linha.last_seen_at));
    expect(visto).toBeGreaterThanOrEqual(antes);
    expect(visto).toBeLessThanOrEqual(depois);
    // O recibo é o do desfecho, não o da espera — e sem `retry_at` sobrando.
    const recibo = (linha.actions_result as Linha[])[0]!;
    expect(recibo.type).toBe(ACAO_SEM_ESPERA);
    expect(recibo.status).toBe("success");
    expect((recibo.detail as Linha | undefined)?.retry_at).toBeUndefined();
    expect(
      JSON.stringify(linha.actions_result),
      "sobrou o motivo da espera no recibo final",
    ).not.toContain("fora_da_janela_de_envio");
  });

  it("a espera do turno da IA (turno_em_curso) também é substituída pelo desfecho", async () => {
    // A outra origem do adiamento: o arquivamento espera o atendimento da IA
    // (`lib/automation/actions/archive-conversation.ts`). A busca do desfecho
    // não exige motivo — é o que faz esta linha também sair da lista.
    const { cliente, tabelas } = mundo(
      [regra({ actions: [{ type: ACAO_SEM_ESPERA, config: {} }] })],
      [
        esperaAdiada({
          actions_result: [
            {
              type: "archive_conversation",
              status: "postponed",
              detail: {
                reason: "turno_em_curso",
                retry_at: RETRY_AT,
                explicacao: "O agente ainda está atendendo este contato; nada foi tentado ainda.",
              },
            },
          ],
        }),
      ],
    );

    const desfecho = await runAutomationForEvent(cliente, evento());

    expect(desfecho.status).toBe("ok");
    const linhas = tabelas.automation_rule_runs!;
    expect(linhas, "a espera do turno ficou pendente ao lado do desfecho").toHaveLength(1);
    expect(linhas[0]!.status).toBe("success");
    expect(JSON.stringify(linhas[0]!.actions_result)).not.toContain("turno_em_curso");
  });

  it("a espera AINDA VIVA continua pendente, com batimento novo (#5278 não regride)", async () => {
    const { cliente, tabelas } = mundo([regra({ actions: [{ type: ACAO_DO_TURNO, config: {} }] })]);

    // Passagem 1: nasce a espera.
    await runAutomationForEvent(cliente, evento());
    const espera = tabelas.automation_rule_runs![0]!;
    expect(espera.status).toBe("adiado");
    const idOriginal = espera.id;
    // A espera começou há quase um mês — o estado que a lista por `created_at`
    // mostrava como "parada".
    espera.created_at = ESPERA_EM;
    espera.last_seen_at = ESPERA_EM;

    // Passagem 2: sem desfecho, o evento volta para a fila de novo.
    const antes = Date.now();
    const desfecho = await runAutomationForEvent(cliente, evento());
    const depois = Date.now();

    expect(desfecho).toEqual({
      consumer_key: "automation-rules",
      status: "retry",
      retry_at: RETRY_AT,
    });
    const linhas = tabelas.automation_rule_runs!;
    // Continua UMA linha e continua `adiado`: nada foi executado.
    expect(linhas).toHaveLength(1);
    expect(linhas[0]!.id).toBe(idOriginal);
    expect(linhas[0]!.status).toBe("adiado");
    expect(linhas[0]!.created_at).toBe(ESPERA_EM);
    // O batimento avança para AGORA: é ele que põe a espera viva acima das
    // execuções antigas na leitura da regra (a ordem da rota é do #5278).
    const visto = Date.parse(String(linhas[0]!.last_seen_at));
    expect(visto).toBeGreaterThanOrEqual(antes);
    expect(visto).toBeLessThanOrEqual(depois);
    expect(execucoes).toBe(0);
  });

  it("o desfecho de OUTRA regra no mesmo evento não toca a espera desta", async () => {
    const vizinha = regra({
      id: REGRA_VIZINHA,
      name: "Aviso vizinho",
      actions: [{ type: ACAO_SEM_ESPERA, config: {} }],
      created_at: "2026-10-02T00:00:00.000Z",
    });
    // A regra que espera está INATIVA nesta passagem: só a vizinha executa.
    const { cliente, tabelas } = mundo([regra({ is_active: false }), vizinha], [esperaAdiada()]);
    const esperaAntes = JSON.stringify(tabelas.automation_rule_runs![0]);

    await runAutomationForEvent(cliente, evento());

    const linhas = tabelas.automation_rule_runs!;
    // A espera da REGRA continua exatamente como estava...
    const daRegra = linhas.filter((l) => l.rule_id === REGRA);
    expect(daRegra).toHaveLength(1);
    expect(JSON.stringify(daRegra[0])).toBe(esperaAntes);
    expect(daRegra[0]!.status).toBe("adiado");
    // ...e o desfecho da vizinha entrou como linha nova, da vizinha.
    const daVizinha = linhas.filter((l) => l.rule_id === REGRA_VIZINHA);
    expect(daVizinha).toHaveLength(1);
    expect(daVizinha[0]!.status).toBe("success");
  });

  it("regra que nunca adiou continua com INSERT simples de uma linha", async () => {
    const { cliente, tabelas, contadores } = mundo([
      regra({ actions: [{ type: ACAO_SEM_ESPERA, config: {} }] }),
    ]);

    const desfecho = await runAutomationForEvent(cliente, evento());

    expect(desfecho.status).toBe("ok");
    const linhas = tabelas.automation_rule_runs!;
    expect(linhas).toHaveLength(1);
    expect(linhas[0]!.status).toBe("success");
    expect(linhas[0]!.contact_id).toBe(CONTATO);
    expect(contadores().inseridos).toBe(1);
  });

  it("o bloqueio por contato fecha a espera pendente do par em vez de deixá-la órfã", async () => {
    // A regra já tem uma execução para ESTE contato — de um evento anterior
    // (`EVENTO_ANTERIOR`). "Uma vez por contato" lê o contato, não o evento, e
    // com isso barra este evento antes de executar: o desfecho é o bloqueio.
    const execucaoAnterior: Linha = {
      id: "run-de-antes",
      organization_id: ORG,
      rule_id: REGRA,
      event_id: EVENTO_ANTERIOR,
      status: "success",
      contact_id: CONTATO,
      created_at: "2026-10-20T10:00:00.000Z",
      last_seen_at: "2026-10-20T10:00:00.000Z",
      actions_result: [],
    };
    const { cliente, tabelas } = mundo(
      [
        regra({
          trigger_config: { uma_vez_por_contato: true },
          actions: [{ type: ACAO_SEM_ESPERA, config: {} }],
        }),
      ],
      [esperaAdiada(), execucaoAnterior],
    );

    const desfecho = await runAutomationForEvent(cliente, evento());

    expect(desfecho.detail).toBe("uma_vez_por_contato");
    const doEvento = tabelas.automation_rule_runs!.filter((l) => l.event_id === EVENTO);
    // Uma linha para o evento, e ela é a espera convertida em bloqueio.
    expect(doEvento, "a espera ficou órfã ao lado do bloqueio").toHaveLength(1);
    expect(doEvento[0]!.id).toBe("run-espera");
    expect(doEvento[0]!.status).toBe("failed");
    expect(doEvento[0]!.contact_id).toBe(CONTATO);
    expect(doEvento[0]!.created_at).toBe(ESPERA_EM);
    // O bloqueio diz POR QUE não rodou — o recibo é o das ações `skipped`.
    const recibo = (doEvento[0]!.actions_result as Linha[])[0]!;
    expect(recibo.status).toBe("skipped");
    expect(recibo.error).toBe("uma_vez_por_contato");
    expect(execucoes).toBe(0);
  });

  it("duas esperas do mesmo par, de motivos diferentes, não sobrevivem as duas ao desfecho", async () => {
    // `registrarAdiamento` procura a espera pelo MOTIVO: a janela abriu, a
    // segunda ação (o turno) continuou adiando, e o par ficou com duas linhas
    // `adiado`. As duas são a mesma espera do mesmo evento.
    const doTurno = esperaAdiada({
      id: "run-espera-turno",
      created_at: "2026-11-01T09:10:00.000Z",
      last_seen_at: "2026-11-01T09:10:00.000Z",
      actions_result: [
        {
          type: ACAO_DO_TURNO,
          status: "postponed",
          detail: { reason: "turno_em_curso", retry_at: RETRY_AT },
        },
      ],
    });
    const { cliente, tabelas } = mundo(
      [regra({ actions: [{ type: ACAO_SEM_ESPERA, config: {} }] })],
      [esperaAdiada(), doTurno],
    );

    const desfecho = await runAutomationForEvent(cliente, evento());

    expect(desfecho.status).toBe("ok");
    const linhas = tabelas.automation_rule_runs!;
    expect(linhas, "sobrou uma espera pendente do mesmo par").toHaveLength(1);
    // A mais antiga é a que fica — é desde quando a regra espera.
    expect(linhas[0]!.id).toBe("run-espera");
    expect(linhas[0]!.created_at).toBe(ESPERA_EM);
    expect(linhas[0]!.status).toBe("success");
  });
});

// ═══ O pulo congelado sobrevive ao bloqueio que fecha a espera (#3813) ═══
//
// A decisão `nao_enviar` tomada durante a espera mora na linha `adiado` da
// regra que adiou (`pular_por_agenda`). Quando essa regra é barrada pelo limite
// por contato na volta, o bloqueio fecha a linha — e a vizinha ainda precisa
// ler o pulo, nesta passagem e em qualquer passagem seguinte do mesmo evento.
const ACAO_NAO_ENVIAR = "acao_nao_enviar_espia";
/** O que a vizinha recebeu como decisão congelada, a cada execução. */
const pulosVistos: unknown[] = [];
/** O que a pré-checagem da vizinha faz, uma entrada por passagem; vazio = não adia. */
let roteiroDaVizinha: Array<"adia" | "lanca"> = [];
registerAction({
  type: ACAO_NAO_ENVIAR,
  async postponeUntil() {
    const passo = roteiroDaVizinha.shift();
    if (passo === "lanca") throw new Error("agenda_read_failed");
    return passo === "adia" ? RETRY_AT : null;
  },
  async execute(ctx) {
    pulosVistos.push(ctx.puloCongeladoPelaAgenda);
    return { type: ACAO_NAO_ENVIAR, status: "success" };
  },
});

describe("o pulo congelado sobrevive ao bloqueio que fecha a espera (#6184)", () => {
  function mundoComPuloCongelado() {
    const execucaoAnterior: Linha = {
      id: "run-de-antes", organization_id: ORG, rule_id: REGRA, event_id: EVENTO_ANTERIOR,
      status: "success", contact_id: CONTATO, created_at: "2026-10-20T10:00:00.000Z",
      last_seen_at: "2026-10-20T10:00:00.000Z", actions_result: [],
    };
    const esperaComPulo = esperaAdiada({
      actions_result: [{ type: ACAO_DA_JANELA, status: "postponed", detail: {
        reason: "fora_da_janela_de_envio", retry_at: RETRY_AT, explicacao: "x",
        pular_por_agenda: { [REGRA_VIZINHA]: "compromisso-1" } } }],
    });
    return mundo(
      [
        regra({ trigger_config: { uma_vez_por_contato: true }, actions: [{ type: ACAO_SEM_ESPERA, config: {} }] }),
        regra({ id: REGRA_VIZINHA, name: "vizinha", actions: [{ type: ACAO_NAO_ENVIAR, config: { quando_ha_compromisso: "nao_enviar" } }] }),
      ],
      [esperaComPulo, execucaoAnterior],
    );
  }

  beforeEach(() => {
    pulosVistos.length = 0;
    roteiroDaVizinha = [];
  });

  it("a vizinha nao_enviar lê a decisão congelada na espera da regra bloqueada", async () => {
    const { cliente } = mundoComPuloCongelado();
    await runAutomationForEvent(cliente, evento());
    expect(pulosVistos).toEqual([{ appointment_id: "compromisso-1" }]);
  });

  it("a passagem que volta a esperar não fecha a espera: a seguinte ainda lê o pulo", async () => {
    const { cliente, tabelas } = mundoComPuloCongelado();
    roteiroDaVizinha = ["adia"];

    const segunda = await runAutomationForEvent(cliente, evento());
    expect(segunda.status).toBe("retry");
    expect(pulosVistos, "a vizinha não roda enquanto espera").toEqual([]);

    await runAutomationForEvent(cliente, evento());
    expect(pulosVistos).toEqual([{ appointment_id: "compromisso-1" }]);
    // Uma linha de bloqueio para a regra barrada — a espera convertida, não uma por passagem.
    const daBarrada = tabelas.automation_rule_runs!.filter((l) => l.rule_id === REGRA && l.event_id === EVENTO);
    expect(daBarrada).toHaveLength(1);
    expect(daBarrada[0]!.id).toBe("run-espera");
    expect(daBarrada[0]!.status, "o bloqueio não fechou a espera na passagem que executou").toBe("failed");
  });

  it("a passagem que falha na pré-checagem não fecha a espera: a repetição ainda lê o pulo", async () => {
    const { cliente } = mundoComPuloCongelado();
    roteiroDaVizinha = ["lanca"];

    await expect(runAutomationForEvent(cliente, evento())).rejects.toThrow("agenda_read_failed");
    expect(pulosVistos).toEqual([]);

    await runAutomationForEvent(cliente, evento());
    expect(pulosVistos).toEqual([{ appointment_id: "compromisso-1" }]);
  });
});
