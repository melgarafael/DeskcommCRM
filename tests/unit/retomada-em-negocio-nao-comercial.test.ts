// @vitest-environment node
/**
 * NEGÓCIO NÃO COMERCIAL NÃO RECEBE «RETOMAR CONTATO» (#4191).
 *
 * O Radar já exclui o negócio que a equipe marcou como golpe ou spam. O observador
 * de risco não excluía: propunha retomar o contato no card, e aceitar agendava um
 * turno de follow-up para aquele contato.
 *
 * O worker, a classificação e a rota rodam de verdade sobre um banco em memória que
 * aplica os filtros e devolve só as colunas pedidas. O INSERT da proposta vai pela
 * porta SQL; o dublê dela obedece às guardas que estão escritas no SQL recebido.
 */
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const VENDA = "00000000-0000-4000-8000-000000000011";
const GOLPE = "00000000-0000-4000-8000-000000000012";
const PROP_VENDA = "00000000-0000-4000-8000-000000000021";
const PROP_GOLPE = "00000000-0000-4000-8000-000000000022";
const AGORA = new Date("2026-12-24T12:00:00.000Z");
/** 60 dias antes de AGORA. */
const PARADO = "2026-10-25T12:00:00.000Z";
const MARCADO = "2026-11-01T09:00:00.000Z";
const FUTURO = "2099-01-01T00:00:00.000Z";

type Linha = Record<string, unknown>;
type Resposta = { data: unknown; error: null; count: number | null };

const h = vi.hoisted(() => ({
  tabelas: {} as Record<string, Array<Record<string, unknown>>>,
  /** Roda antes do INSERT da proposta: é a janela da corrida. */
  antesDoInsert: null as null | (() => void),
  /** Roda logo depois de a proposta ser decidida na rota. */
  depoisDeDecidir: null as null | (() => void),
  inserts: 0,
}));

function linhas(tabela: string): Linha[] {
  return (h.tabelas[tabela] ??= []);
}

function banco(): SupabaseClient {
  const from = (tabela: string) => {
    let patch: Linha | null = null;
    let colunas: string[] | null = null;
    let faixa: [number, number] | null = null;
    const filtros: Array<(l: Linha) => boolean> = [];
    const executar = (): Linha[] => {
      const casadas = linhas(tabela).filter((l) => filtros.every((f) => f(l)));
      if (patch) {
        for (const l of casadas) Object.assign(l, patch);
        if (tabela === "crm_lead_reactivations" && casadas.length > 0) h.depoisDeDecidir?.();
      }
      const pedidas = colunas;
      const saida = pedidas
        ? casadas.map((l) => Object.fromEntries(pedidas.map((c) => [c, l[c] ?? null])))
        : casadas;
      return faixa ? saida.slice(faixa[0], faixa[1] + 1) : saida;
    };
    const q = {
      select: (c: string) => ((colunas = c.split(",").map((x) => x.trim())), q),
      update: (p: Linha) => ((patch = p), q),
      insert: (l: Linha) => (linhas(tabela).push({ ...l }), q),
      upsert: (l: Linha) => {
        const existente = linhas(tabela).find((x) => x.lead_id === l.lead_id);
        if (existente) Object.assign(existente, l);
        else linhas(tabela).push({ ...l });
        return q;
      },
      eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
      is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), q),
      in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), q),
      gt: (c: string, v: string) => (filtros.push((l) => String(l[c]) > v), q),
      order: () => q,
      limit: () => q,
      range: (de: number, ate: number) => ((faixa = [de, ate]), q),
      maybeSingle: async () => ({ data: executar()[0] ?? null, error: null }),
      then: (ok: (r: Resposta) => unknown) => {
        const data = executar();
        return Promise.resolve({ data, error: null, count: data.length } as Resposta).then(ok);
      },
    };
    return q;
  };
  return { from } as unknown as SupabaseClient;
}

vi.mock("@/lib/db", () => ({
  portaDaAplicacao: () => ({
    queryOne: async (sql: string, [leadId, orgId, expira]: string[]) => {
      h.antesDoInsert?.();
      const alvo = linhas("crm_leads").find(
        (l) =>
          l.id === leadId &&
          l.organization_id === orgId &&
          (!sql.includes("l.status = 'open'") || l.status === "open") &&
          (!sql.includes("l.nao_comercial_em is null") || l.nao_comercial_em === null),
      );
      if (!alvo) return null;
      const nova = {
        id: `proposta-${++h.inserts}`,
        lead_id: leadId,
        organization_id: orgId,
        status: "pending",
        decided_at: null,
        expires_at: expira,
      };
      linhas("crm_lead_reactivations").push(nova);
      return { id: nova.id };
    },
  }),
}));
vi.mock("@/lib/agenda/protecao-followup", () => ({
  protecaoAgendaSupabase: vi.fn(async () => new Map()),
}));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco() }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    supabase: banco(),
    organizationId: ORG,
    actor: { type: "user", id: USER },
    idioma: "pt-BR",
  })),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

import { POST } from "@/app/api/v1/leads/[id]/reactivation/route";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import {
  classificaNegocioComoNaoComercial,
  reverteClassificacaoNaoComercial,
} from "@/lib/leads/classificacao-comercial";
import { propoeReativacao } from "@/lib/leads/reactivation";
import { observaTravessias } from "@/lib/leads/risk-worker";

const negocio = (id: string, naoComercialEm: string | null = null): Linha => ({
  id,
  organization_id: ORG,
  stage_id: "etapa-1",
  contact_id: `contato-de-${id}`,
  status: "open",
  last_activity_at: PARADO,
  created_at: PARADO,
  nao_comercial_em: naoComercialEm,
  nao_comercial_motivo: naoComercialEm ? "golpe" : null,
  nao_comercial_por: naoComercialEm ? USER : null,
});
const pendente = (id: string, leadId: string): Linha => ({
  id,
  lead_id: leadId,
  organization_id: ORG,
  status: "pending",
  decided_at: null,
  expires_at: FUTURO,
});
const estado = (leadId: string, bucket: string): Linha => ({
  lead_id: leadId,
  organization_id: ORG,
  bucket,
});
const marcar = () =>
  classificaNegocioComoNaoComercial(banco(), {
    organizationId: ORG,
    leadId: GOLPE,
    motivo: "golpe",
    actorUserId: USER,
    requestId: "req-1",
  });
const desmarcar = () =>
  reverteClassificacaoNaoComercial(banco(), {
    organizationId: ORG,
    leadId: GOLPE,
    actorUserId: USER,
    requestId: "req-2",
  });
const marcaNoBanco = () => {
  linhas("crm_leads").find((l) => l.id === GOLPE)!.nao_comercial_em = MARCADO;
};
const statusDe = (id: string) => linhas("crm_lead_reactivations").find((p) => p.id === id)?.status;
const vivas = () =>
  linhas("crm_lead_reactivations")
    .filter((p) => p.status === "pending")
    .map((p) => p.lead_id);

beforeEach(() => {
  vi.clearAllMocks();
  h.tabelas = {};
  h.antesDoInsert = null;
  h.depoisDeDecidir = null;
  h.inserts = 0;
});

describe("o observador de risco não propõe retomar negócio não comercial", () => {
  it("dois negócios parados há 60 dias, um marcado: uma proposta, a do comercial", async () => {
    h.tabelas.crm_leads = [negocio(VENDA), negocio(GOLPE, MARCADO)];

    const r = await observaTravessias(banco(), ORG, AGORA);

    expect(r).toMatchObject({ avaliados: 1, esfriaram: 1, propostas: 1, falhasDeProposta: 0 });
    expect(vivas()).toEqual([VENDA]);
    expect(linhas("crm_lead_risk_states").map((e) => [e.lead_id, e.bucket])).toEqual([
      [VENDA, "critico"],
    ]);
    expect(vi.mocked(emitLeadActivity).mock.calls.map((c) => c[1].leadId)).toEqual([VENDA]);
  });

  it("nenhum marcado: os dois recebem proposta, como antes", async () => {
    h.tabelas.crm_leads = [negocio(VENDA), negocio(GOLPE)];
    const r = await observaTravessias(banco(), ORG, AGORA);
    expect(r.propostas).toBe(2);
    expect(vivas()).toEqual([VENDA, GOLPE]);
  });

  it("esfriou enquanto estava marcado: desmarcar devolve a proposta, uma vez só", async () => {
    h.tabelas.crm_leads = [negocio(GOLPE, MARCADO)];
    h.tabelas.crm_lead_risk_states = [estado(GOLPE, "em_dia")];

    await observaTravessias(banco(), ORG, AGORA);
    expect(vivas()).toEqual([]);
    expect(linhas("crm_lead_risk_states")[0]!.bucket).toBe("em_dia");

    expect((await desmarcar()).ok).toBe(true);
    await observaTravessias(banco(), ORG, AGORA);
    await observaTravessias(banco(), ORG, AGORA);
    expect(vivas()).toEqual([GOLPE]);
  });

  it("já tinha esfriado antes de marcar: desmarcar não ressuscita a proposta encerrada", async () => {
    h.tabelas.crm_leads = [negocio(GOLPE)];
    h.tabelas.crm_lead_risk_states = [estado(GOLPE, "critico")];
    h.tabelas.crm_lead_reactivations = [pendente(PROP_GOLPE, GOLPE)];

    await marcar();
    await desmarcar();
    await observaTravessias(banco(), ORG, AGORA);

    expect(statusDe(PROP_GOLPE)).toBe("expired");
    expect(vivas()).toEqual([]);
  });
});

describe("propoeReativacao recusa o negócio não comercial", () => {
  const propor = () =>
    propoeReativacao(banco() as never, {
      organizationId: ORG,
      leadId: GOLPE,
      coldHours: 24,
      now: AGORA,
    });

  it("marcado na leitura: não chega ao INSERT", async () => {
    h.tabelas.crm_leads = [negocio(GOLPE, MARCADO)];
    const antes = vi.fn();
    h.antesDoInsert = antes;
    expect(await propor()).toBeNull();
    expect(antes).not.toHaveBeenCalled();
  });

  it("marcado ENTRE a leitura e o INSERT: a guarda do SQL não deixa nascer", async () => {
    h.tabelas.crm_leads = [negocio(GOLPE)];
    h.antesDoInsert = marcaNoBanco;
    expect(await propor()).toBeNull();
    expect(vivas()).toEqual([]);
  });
});

describe("marcar como não comercial encerra a proposta viva", () => {
  it("só a daquele negócio, com data e sem segunda linha na timeline", async () => {
    h.tabelas.crm_leads = [negocio(VENDA), negocio(GOLPE)];
    h.tabelas.crm_lead_reactivations = [pendente(PROP_VENDA, VENDA), pendente(PROP_GOLPE, GOLPE)];

    expect(await marcar()).toMatchObject({ ok: true, jaEstava: false });

    expect(statusDe(PROP_GOLPE)).toBe("expired");
    expect(linhas("crm_lead_reactivations")[1]!.decided_at).toEqual(expect.any(String));
    expect(statusDe(PROP_VENDA)).toBe("pending");
    expect(vi.mocked(emitLeadActivity).mock.calls.map((c) => c[1].type)).toEqual([
      "demand_classified",
    ]);
  });

  it("classificação recusada não mexe na proposta", async () => {
    h.tabelas.crm_leads = [{ ...negocio(GOLPE), status: "won" }];
    h.tabelas.crm_lead_reactivations = [pendente(PROP_GOLPE, GOLPE)];
    expect((await marcar()).ok).toBe(false);
    expect(statusDe(PROP_GOLPE)).toBe("pending");
  });
});

describe("decidir uma proposta que já estava pendente", () => {
  const decidir = async (decision: "accept" | "dismiss", leadId: string, proposalId: string) => {
    const res = await POST(
      new NextRequest(`http://localhost/api/v1/leads/${leadId}/reactivation`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision, proposal_id: proposalId }),
      }),
      { params: Promise.resolve({ id: leadId }) },
    );
    return { status: res.status, body: await res.json() };
  };

  it("aceitar em negócio não comercial: 409 com o motivo, e nada é agendado", async () => {
    h.tabelas.crm_leads = [negocio(GOLPE, MARCADO)];
    h.tabelas.crm_lead_reactivations = [pendente(PROP_GOLPE, GOLPE)];

    const { status, body } = await decidir("accept", GOLPE, PROP_GOLPE);

    expect(status).toBe(409);
    expect(body.error.message).toBe(
      "Esta sugestão já foi encerrada porque o negócio foi classificado como não comercial.",
    );
    expect(statusDe(PROP_GOLPE)).toBe("expired");
    expect(linhas("cron_jobs")).toEqual([]);
  });

  it("descartar em negócio não comercial continua valendo", async () => {
    h.tabelas.crm_leads = [negocio(GOLPE, MARCADO)];
    h.tabelas.crm_lead_reactivations = [pendente(PROP_GOLPE, GOLPE)];
    expect((await decidir("dismiss", GOLPE, PROP_GOLPE)).status).toBe(200);
    expect(statusDe(PROP_GOLPE)).toBe("dismissed");
  });

  it("marcado no instante seguinte ao aceite: nada é agendado", async () => {
    h.tabelas.crm_leads = [negocio(GOLPE)];
    h.tabelas.crm_lead_reactivations = [pendente(PROP_GOLPE, GOLPE)];
    h.depoisDeDecidir = marcaNoBanco;

    const { status, body } = await decidir("accept", GOLPE, PROP_GOLPE);

    expect(status).toBe(200);
    expect(body.data.envio_agendado).toBe(false);
    expect(linhas("cron_jobs")).toEqual([]);
  });

  it("aceitar em negócio comercial agenda o turno, como antes", async () => {
    h.tabelas.crm_leads = [negocio(VENDA)];
    h.tabelas.crm_lead_reactivations = [pendente(PROP_VENDA, VENDA)];

    const { status, body } = await decidir("accept", VENDA, PROP_VENDA);

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ status: "accepted", envio_agendado: true });
    expect(linhas("cron_jobs")).toEqual([
      expect.objectContaining({ contact_id: `contato-de-${VENDA}`, job_kind: "followup_turn" }),
    ]);
  });
});
