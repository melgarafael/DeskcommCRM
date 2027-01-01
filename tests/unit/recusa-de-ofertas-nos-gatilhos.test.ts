/**
 * #6433 — quem respondeu PARAR a uma oferta fica sem `is_blocked`: só recusa Marketing.
 * Cada gatilho automático de follow-up é uma porta de inscrição própria, e todas têm de
 * perguntar antes de inscrever. Os sete passam pela MESMA tabela de casos, contra o
 * adaptador real de cada um e um banco em memória que aplica os filtros.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";
const CONTATO = "77777777-7777-4777-8777-777777777777";
const CONVERSA = "88888888-8888-4888-8888-888888888888";
const FLUXO = "44444444-4444-4444-8444-444444444444";
const VERSAO = "55555555-5555-4555-8555-555555555555";
const COBRANCA = "66666666-6666-4666-8666-666666666666";
const CASO = "99999999-9999-4999-8999-999999999999";
const EVENTO = "11111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({ admin: null as unknown, abriuAtendimento: 0 }));

const FRONTEIRA = {
  organization_id: ORG,
  contact_id: CONTATO,
  conversation_id: CONVERSA,
  service_revision: 1,
  demanda_id: null,
  demanda_revision: null,
};

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/atendimento/origem", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/origem")>()),
  serviceForEvent: async () => FRONTEIRA,
  assertServiceBoundarySupabase: async () => undefined,
}));
vi.mock("@/lib/followup/fronteira-do-enrollment", () => ({
  fronteiraDoEnrollment: async () => {
    h.abriuAtendimento += 1;
    return FRONTEIRA;
  },
}));
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<typeof import("@/lib/instalacao/modulos")>()),
  moduloLigado: async () => true,
}));
vi.mock("@/lib/agenda/protecao-followup", async (original) => ({
  ...(await original<typeof import("@/lib/agenda/protecao-followup")>()),
  protecaoAgendaSupabase: async () => new Map(),
}));

import { createSupabaseGatilhoCasoDb } from "@/lib/followup/gatilho-caso";
import { createSupabaseGatilhoEtapaDb } from "@/lib/followup/gatilho-etapa";
import { createSupabaseGatilhoLeadDb } from "@/lib/followup/gatilho-lead";
import { aplicaGatilhoDePagamento, EVENTO_COBRANCA_ENVIADA } from "@/lib/followup/gatilho-pagamento";
import { followupGatilhoPresencaHandler } from "@/lib/followup/gatilho-presenca.handler";
import { createSupabaseGatilhoRetornoDb } from "@/lib/followup/gatilho-retorno";
import { createSupabaseSilenceSweepDb } from "@/lib/followup/silence-sweep";

type Linha = Record<string, unknown>;

/** PostgREST em memória: `eq`/`in` sobre coluna própria filtram; o resto encadeia. */
class BancoFalso {
  constructor(
    readonly tabelas: Record<string, Linha[]>,
    readonly quebrada: string | null = null,
  ) {}

  from(tabela: string) {
    const linhas = (this.tabelas[tabela] ??= []);
    const filtros: Array<(l: Linha) => boolean> = [];
    let nova: Linha | null = null;
    let mudanca: Linha | null = null;
    const executa = () => {
      if (tabela === this.quebrada) return { data: null, error: { message: `falha lendo ${tabela}` }, count: null };
      if (nova) {
        linhas.push(nova);
        return { data: [nova], error: null, count: 1 };
      }
      const achadas = linhas.filter((l) => filtros.every((f) => f(l)));
      if (mudanca) for (const l of achadas) Object.assign(l, mudanca);
      return { data: achadas, error: null, count: achadas.length };
    };
    const uma = async () => {
      const r = executa();
      return { ...r, data: r.data?.[0] ?? null };
    };
    const consulta: Record<string, unknown> = {
      insert: (l: Linha) => ((nova = { id: `${tabela}-${linhas.length + 1}`, status: "active", ...l }), consulta),
      update: (l: Linha) => ((mudanca = l), consulta),
      eq: (c: string, v: unknown) => (c.includes(".") || filtros.push((l) => l[c] === v), consulta),
      in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), consulta),
      maybeSingle: uma,
      single: uma,
      then: (ok: (r: unknown) => unknown, falha?: (e: unknown) => unknown) =>
        Promise.resolve(executa()).then(ok, falha),
    };
    for (const m of ["select", "not", "order", "limit", "or", "gte", "is"]) consulta[m] = () => consulta;
    return consulta;
  }

  /** `fn_appointment_recover`: inscreve dentro do banco, sem olhar a recusa. */
  async rpc(nome: string) {
    if (nome !== "fn_appointment_recover") throw new Error(`rpc inesperada: ${nome}`);
    const inscricoes = this.tabelas.followup_enrollments!;
    if (inscricoes.length === 0) {
      inscricoes.push({
        id: "inscricao-da-falta",
        organization_id: ORG,
        pointer_id: FLUXO,
        contact_id: CONTATO,
        status: "active",
        current_node_id: "gatilho",
      });
    }
    return { data: { result: "started", enrollment_id: "inscricao-da-falta" }, error: null };
  }

  /** Inscrições que ainda vão falar com o contato. */
  get vivas() {
    return this.tabelas.followup_enrollments!.filter((l) => l.status === "active");
  }
}

const RECUSOU = { marketing: { granted: false, revoked_at: "2026-12-20T10:00:00.000Z" } };

function banco(opcoes: { consent: unknown; categoria: string | null; quebrada?: string }) {
  const ha3Horas = new Date(Date.now() - 3 * 3_600_000).toISOString();
  return new BancoFalso(
    {
      contacts: [{ id: CONTATO, organization_id: ORG, consent: opcoes.consent }],
      followup_flow_pointers: [
        {
          id: FLUXO,
          organization_id: ORG,
          status: "active",
          surface: "followup",
          active_version_id: VERSAO,
          categoria: opcoes.categoria,
          trigger_config: { kind: "payment_link_sent" },
        },
      ],
      followup_flow_versions: [
        {
          id: VERSAO,
          organization_id: ORG,
          graph: {
            nodes: [
              { id: "gatilho", type: "trigger", label: "Início", position: { x: 0, y: 0 }, config: {} },
              { id: "fim", type: "end", label: "Fim", position: { x: 0, y: 1 }, config: { outcome: "exhausted" } },
            ],
            edges: [{ id: "a", source: "gatilho", target: "fim", priority: 0, condition: { type: "always" } }],
          },
        },
      ],
      followup_enrollments: [],
      followup_enrollment_events: [],
      agent_cases: [{ id: CASO, organization_id: ORG, context_snapshot: { service_boundary: FRONTEIRA } }],
      pagamento_recebimentos: [
        { id: COBRANCA, organization_id: ORG, contact_id: CONTATO, status: "pendente", gateway_id: "conta" },
      ],
      organizations: [{ id: ORG, status: "active", settings: {} }],
      conversations: [
        {
          id: CONVERSA,
          organization_id: ORG,
          created_at: ha3Horas,
          contact_id: CONTATO,
          service_revision: 1,
          current_demanda_id: null,
          demandas: null,
          status: "open",
          last_inbound_at: ha3Horas,
          last_outbound_at: null,
          channel_session_id: null,
          contacts: { tags: [], is_blocked: false, force_human: false, ai_opt_out: false },
          sessao: { metadata: {} },
          messages: [{ ...FRONTEIRA, sent_at: ha3Horas }],
        },
      ],
    },
    opcoes.quebrada ?? null,
  );
}

const entrada = {
  organization_id: ORG,
  pointer_id: FLUXO,
  version_id: VERSAO,
  contact_id: CONTATO,
  lead_id: null,
  current_node_id: "gatilho",
  event_id: EVENTO,
  agent_id: null,
};

function evento(tipo: string, payload: Linha = {}) {
  return {
    id: EVENTO,
    organization_id: ORG,
    event_type: tipo,
    entity_kind: "x",
    entity_id: CONTATO,
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

/** Cada porta devolve o que ela relata; `falhou` é o evento que volta para a fila. */
const GATILHOS: Array<[string, (admin: SupabaseClient) => Promise<unknown>]> = [
  ["negócio entrou na etapa", (a) => createSupabaseGatilhoEtapaDb(a).insereEnrollment(entrada as never)],
  ["negócio criado", (a) => createSupabaseGatilhoLeadDb(a).insereEnrollment(entrada as never)],
  ["cliente voltou", (a) => createSupabaseGatilhoRetornoDb(a).insereEnrollment(entrada as never)],
  [
    "caso aberto",
    (a) => {
      const { event_id: _evento, ...resto } = entrada;
      return createSupabaseGatilhoCasoDb(a).insereEnrollment({ ...resto, source_case_id: CASO } as never);
    },
  ],
  [
    "cliente em silêncio",
    async (a) => {
      const db = createSupabaseSilenceSweepDb(a);
      const silenciosos = await db.loadSilentContactIds(ORG, new Date(Date.now() - 3_600_000).toISOString(), []);
      expect(silenciosos).toEqual([CONTATO]);
      const { event_id: _evento, lead_id: _lead, ...resto } = entrada;
      return db.insertEnrollment({ ...resto, next_eval_at: new Date().toISOString() });
    },
  ],
  [
    "cobrança enviada",
    (a) => aplicaGatilhoDePagamento(a, evento(EVENTO_COBRANCA_ENVIADA, { recebimento_id: COBRANCA }) as never),
  ],
  [
    "falta ao compromisso",
    async (a) => {
      h.admin = a;
      const r = await followupGatilhoPresencaHandler.handle(evento("appointment.outcome_confirmed") as never);
      if (r.status === "error") throw new Error(r.detail);
      return r;
    },
  ],
];

beforeEach(() => {
  h.abriuAtendimento = 0;
});

describe.each(GATILHOS)("recusa de ofertas no gatilho: %s", (_nome, dispara) => {
  it.each([["marketing"], [null]])("contato que recusou, fluxo de categoria %s: ninguém é inscrito", async (categoria) => {
    const db = banco({ consent: RECUSOU, categoria });
    const relato = await dispara(db as unknown as SupabaseClient);
    expect(db.vivas).toEqual([]);
    // Não cala: quem olha o evento descobre por que não nasceu.
    expect(JSON.stringify(relato)).toContain("recusou_ofertas");
    // E a conversa não é reaberta para uma inscrição que não vai existir.
    expect(h.abriuAtendimento).toBe(0);
  });

  it("contato que recusou, fluxo de Serviço: inscreve", async () => {
    const db = banco({ consent: RECUSOU, categoria: "servico" });
    await dispara(db as unknown as SupabaseClient);
    expect(db.vivas).toHaveLength(1);
  });

  it("contato que não recusou, fluxo de Marketing: inscreve", async () => {
    const db = banco({ consent: {}, categoria: "marketing" });
    await dispara(db as unknown as SupabaseClient);
    expect(db.vivas).toHaveLength(1);
  });

  it("a leitura da recusa falha: lança, e o evento volta para a fila", async () => {
    const db = banco({ consent: RECUSOU, categoria: "marketing", quebrada: "contacts" });
    await expect(dispara(db as unknown as SupabaseClient)).rejects.toThrow("falha lendo contacts");
  });
});

it("falta ao compromisso: a inscrição encerrada fica na linha do tempo com o motivo", async () => {
  const db = banco({ consent: RECUSOU, categoria: "marketing" });
  h.admin = db;
  await followupGatilhoPresencaHandler.handle(evento("appointment.outcome_confirmed") as never);
  expect(db.tabelas.followup_enrollments![0]).toMatchObject({
    status: "cancelled",
    outcome: "opted_out",
    next_eval_at: null,
  });
  expect(db.tabelas.followup_enrollment_events).toHaveLength(1);
});
