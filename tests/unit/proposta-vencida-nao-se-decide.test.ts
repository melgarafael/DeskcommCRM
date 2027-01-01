// @vitest-environment node
/**
 * O PRAZO DA SUGESTÃO VALE NO CLIQUE.
 *
 * A varredura que vence sugestão roda de tempos em tempos. Entre o prazo e a
 * passada dela a linha continua `pending`, e as rotas conferiam só o status. O
 * banco falso APLICA `eq` e `gt`: tirar o filtro de prazo reprova aqui.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;

const ORG = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const ALVO = "00000000-0000-4000-8000-000000000011";
const PROP = "00000000-0000-4000-8000-000000000021";
const AGORA = new Date("2026-12-24T12:00:00.000Z");
const VENCIDA = "2026-12-24T11:59:00.000Z";
const NO_PRAZO = "2026-12-24T12:01:00.000Z";

const h = vi.hoisted(() => ({
  tabelas: {} as Record<string, Array<Record<string, unknown>>>,
  gravacoes: [] as unknown[],
  aoLerFunil: null as null | (() => void),
}));

function banco() {
  const from = (tabela: string) => {
    const linhas = (h.tabelas[tabela] ??= []);
    const filtros: Array<(l: Linha) => boolean> = [];
    let patch: Linha | null = null;
    const executar = () => {
      const casadas = linhas.filter((l) => filtros.every((f) => f(l)));
      if (patch) casadas.forEach((l) => Object.assign(l, patch));
      return casadas;
    };
    const q = {
      select: () => q,
      order: () => q,
      limit: () => q,
      update: (p: Linha) => ((patch = p), q),
      insert: (l: Linha) => (linhas.push(l), q),
      eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
      gt: (c: string, v: string) => (filtros.push((l) => String(l[c]) > v), q),
      maybeSingle: async () => ({ data: executar()[0] ?? null, error: null }),
      then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: executar(), error: null }).then(ok),
    };
    return q;
  };
  return { from };
}

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({
    ok: true,
    via: "sessao",
    supabase: banco(),
    organizationId: ORG,
    actor: { type: "user", id: USER },
    idioma: "pt-BR",
  }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco() }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: async () => ({ ok: true }) }));
vi.mock("@/lib/leads/campos-exigidos", () => ({
  settingsDoFunil: async () => {
    h.aoLerFunil?.();
    return { fields: [{ key: "destino", label: "Destino", type: "text" }] };
  },
}));
vi.mock("@/app/api/v1/leads/_handler", () => ({
  updateLeadHandler: async (...a: unknown[]) => void h.gravacoes.push(a[3]),
}));
vi.mock("@/app/api/v1/contacts/_handler", () => ({
  patchContactHandler: async (...a: unknown[]) => void h.gravacoes.push(a[3]),
}));

import { POST as decidirCampo } from "@/app/api/v1/leads/[id]/field-proposals/[pid]/route";
import { POST as decidirRetomada } from "@/app/api/v1/leads/[id]/reactivation/route";
import { GET as listarRetomadas } from "@/app/api/v1/leads/reactivations/route";
import { POST as decidirDado } from "@/app/api/v1/contacts/[id]/proposals/[proposal_id]/route";
import { GET as listarDados } from "@/app/api/v1/contacts/[id]/proposals/route";

const pedido = (corpo?: unknown) =>
  new NextRequest("http://localhost/api/v1/x", {
    method: corpo ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    ...(corpo ? { body: JSON.stringify(corpo) } : {}),
  });
const lido = async (r: Response) => ({
  status: r.status,
  corpo: (await r.json()) as { data?: { items: unknown[] }; error?: { message: string } },
});

function semear(expires_at: string) {
  const comum = { id: PROP, organization_id: ORG, status: "pending", decided_at: null, expires_at };
  h.tabelas = {
    contact_field_proposals: [
      { ...comum, contact_id: ALVO, campo: "nome", valor_proposto: "Nome Novo", valor_anterior: null },
    ],
    crm_lead_reactivations: [{ ...comum, lead_id: ALVO }],
    lead_field_proposals: [
      { ...comum, lead_id: ALVO, campo: "destino", valor_proposto: "Lisboa", attachment_id: null },
    ],
    crm_leads: [
      { id: ALVO, organization_id: ORG, contact_id: "c", pipeline_id: "p", status: "open", nao_comercial_em: null },
    ],
    cron_jobs: [],
  };
}

const dado = (decision: string) =>
  decidirDado(pedido({ decision }), { params: Promise.resolve({ id: ALVO, proposal_id: PROP }) }).then(lido);
const retomada = (decision: string) =>
  decidirRetomada(pedido({ decision, proposal_id: PROP }), { params: Promise.resolve({ id: ALVO }) }).then(lido);
const campo = (decision: string) =>
  decidirCampo(pedido({ decision }), { params: Promise.resolve({ id: ALVO, pid: PROP }) }).then(lido);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: AGORA });
  h.gravacoes = [];
  h.aoLerFunil = null;
});
afterEach(() => vi.useRealTimers());

describe("dado do contato", () => {
  it.each(["accept", "dismiss"])("vencida e ainda não varrida: %s responde 409 e nada muda", async (decision) => {
    semear(VENCIDA);
    const { status, corpo } = await dado(decision);
    expect(status).toBe(409);
    expect(corpo.error?.message).toBe("Esta sugestão venceu pelo prazo.");
    expect(h.gravacoes).toEqual([]);
    // Continua pendente: quem encerra e avisa a Central é a varredura.
    expect(h.tabelas.contact_field_proposals?.[0]?.status).toBe("pending");
  });

  it("no prazo: aceita e grava", async () => {
    semear(NO_PRAZO);
    expect((await dado("accept")).status).toBe(200);
    expect(h.gravacoes).toHaveLength(1);
  });

  it("a lista não oferece a vencida", async () => {
    const listar = () => listarDados(pedido(), { params: Promise.resolve({ id: ALVO }) }).then(lido);
    semear(VENCIDA);
    expect((await listar()).corpo.data?.items).toEqual([]);
    semear(NO_PRAZO);
    expect((await listar()).corpo.data?.items).toHaveLength(1);
  });
});

describe("retomada de contato", () => {
  it.each(["accept", "dismiss"])("vencida e ainda não varrida: %s responde 409 e nada é agendado", async (d) => {
    semear(VENCIDA);
    const { status, corpo } = await retomada(d);
    expect(status).toBe(409);
    expect(corpo.error?.message).toBe("Esta sugestão já foi encerrada pelo prazo.");
    expect(h.tabelas.cron_jobs).toEqual([]);
    expect(h.tabelas.crm_lead_reactivations?.[0]?.status).toBe("pending");
  });

  it("no prazo: aceita e agenda", async () => {
    semear(NO_PRAZO);
    expect((await retomada("accept")).status).toBe(200);
    expect(h.tabelas.cron_jobs).toHaveLength(1);
  });

  it("a lista não oferece a vencida", async () => {
    semear(VENCIDA);
    expect((await listarRetomadas(pedido()).then(lido)).corpo.data?.items).toEqual([]);
    semear(NO_PRAZO);
    expect((await listarRetomadas(pedido()).then(lido)).corpo.data?.items).toHaveLength(1);
  });
});

describe("campo do negócio", () => {
  it("vence enquanto a rota confere o funil: não grava", async () => {
    semear(NO_PRAZO);
    h.aoLerFunil = () => vi.setSystemTime(new Date("2026-12-24T12:02:00.000Z"));
    const { status, corpo } = await campo("accept");
    expect(status).toBe(409);
    expect(corpo.error?.message).toBe("Esta sugestão venceu pelo prazo.");
    expect(h.gravacoes).toEqual([]);
  });

  it("no prazo: aceita e grava", async () => {
    semear(NO_PRAZO);
    expect((await campo("accept")).status).toBe(200);
    expect(h.gravacoes).toHaveLength(1);
  });
});
