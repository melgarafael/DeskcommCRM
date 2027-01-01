// @vitest-environment node
/**
 * O que é do servidor passa pelo cliente de serviço, com a organização no filtro.
 *
 * `lead_state` e `cron_jobs` são escritas só pelo servidor, e `webhook_events_log` é
 * lida só por ele (migration 9790). A rota confere o papel e a linha com o cliente de
 * quem chamou; a parte do servidor vai pelo de serviço. O dublê da sessão recusa essas
 * tabelas como o banco recusa: `42501`.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const LEAD = "00000000-0000-4000-8000-000000000011";
const PROP = "00000000-0000-4000-8000-000000000021";
const CONTATO = "00000000-0000-4000-8000-000000000031";
const FONTE = "00000000-0000-4000-8000-000000000041";

interface Chamada {
  quem: "sessao" | "servico";
  tabela: string;
  op: "select" | "insert" | "update";
  valores?: Record<string, unknown>;
  filtros: Record<string, unknown>;
}

const estado = vi.hoisted(() => ({ chamadas: [] as unknown[] }));
const chamadas = () => estado.chamadas as Chamada[];

const LINHAS: Record<string, unknown> = {
  crm_leads: { id: LEAD, organization_id: ORG, contact_id: CONTATO, status: "open" },
  lead_state: { next_action: "Ligar amanhã", next_action_seq: 3 },
  crm_lead_reactivations: { id: PROP, expires_at: null },
  webhook_sources: { path_token: "endereco-da-fonte" },
};
const DO_SERVIDOR = { lead_state: ["update"], cron_jobs: ["insert"], webhook_events_log: ["select"] } as Record<string, string[]>;

/** O que a consulta de envios já marcados responde. */
let marcados: { data: unknown; error: unknown } = { data: [], error: null };

function banco(quem: Chamada["quem"]) {
  return {
    from(tabela: string) {
      const c: Chamada = { quem, tabela, op: "select", filtros: {} };
      estado.chamadas.push(c);
      const recusado = () => quem === "sessao" && (DO_SERVIDOR[tabela] ?? []).includes(c.op);
      const responder = (data: unknown) =>
        recusado() ? { data: null, error: { code: "42501", message: "permission denied" } } : { data, error: null };
      const b = {
        select: () => b,
        insert: (v: Record<string, unknown>) => ((c.op = "insert"), (c.valores = v), b),
        update: (v: Record<string, unknown>) => ((c.op = "update"), (c.valores = v), b),
        eq: (k: string, v: unknown) => ((c.filtros[k] = v), b),
        gt: () => b,
        order: () => b,
        limit: () => b,
        maybeSingle: async () => responder(LINHAS[tabela] ?? null),
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve(tabela === "cron_jobs" && c.op === "select" ? marcados : responder([])).then(ok),
      };
      return b;
    },
  };
}

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    supabase: banco("sessao"),
    organizationId: ORG,
    actor: { type: "user", id: USER },
    idioma: "pt-BR",
  })),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({ ok: true, user: { id: USER, idioma: "pt-BR" }, org: { orgId: ORG } })),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => banco("sessao")) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => banco("servico")) }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/leads/activity-write-failure", () => ({ registraFalhaDeAtividade: vi.fn(async () => undefined) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

import { POST as decidirProximaAcao } from "@/app/api/v1/leads/[id]/next-action/route";
import { POST as decidirRetomada } from "@/app/api/v1/leads/[id]/reactivation/route";
import { GET as lerRecebimentos } from "@/app/api/v1/webhook-sources/[id]/events/route";
import { GET as listarFontes } from "@/app/api/v1/webhook-sources/route";

const post = (corpo: unknown) =>
  new NextRequest("http://local/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
const doServidor = (tabela: string, op: Chamada["op"]) => chamadas().filter((c) => c.tabela === tabela && c.op === op);

beforeEach(() => {
  estado.chamadas = [];
  marcados = { data: [], error: null };
});

describe("a parte do servidor vai pelo cliente de serviço", () => {
  it("decidir a próxima ação limpa a proposta em lead_state", async () => {
    const res = await decidirProximaAcao(post({ decision: "dismiss", approved_seq: 3 }), {
      params: Promise.resolve({ id: LEAD }),
    });
    expect(res.status).toBe(200);
    expect(doServidor("lead_state", "update")).toEqual([
      expect.objectContaining({
        quem: "servico",
        valores: { next_action: null },
        filtros: { organization_id: ORG, contact_id: CONTATO },
      }),
    ]);
  });

  it("aceitar a retomada agenda o envio em cron_jobs", async () => {
    const res = await decidirRetomada(post({ decision: "accept", proposal_id: PROP }), {
      params: Promise.resolve({ id: LEAD }),
    });
    expect(res.status).toBe(200);
    // A pergunta "já há envio marcado?" também é do servidor: não depende de quem clicou.
    expect(doServidor("cron_jobs", "select")).toEqual([
      expect.objectContaining({ quem: "servico", filtros: expect.objectContaining({ organization_id: ORG, contact_id: CONTATO }) }),
    ]);
    const agendados = doServidor("cron_jobs", "insert");
    expect(agendados.map((c) => c.quem)).toEqual(["servico"]);
    expect(agendados[0]!.valores).toMatchObject({ organization_id: ORG, contact_id: CONTATO, job_kind: "followup_turn" });
  });

  it.each([
    ["dois envios marcados", { data: [{ id: "a" }, { id: "b" }], error: null }],
    ["a consulta que falha", { data: null, error: { message: "fora do ar" } }],
  ])("%s: aceitar a retomada não agenda outro", async (_caso, resposta) => {
    marcados = resposta;
    const res = await decidirRetomada(post({ decision: "accept", proposal_id: PROP }), {
      params: Promise.resolve({ id: LEAD }),
    });
    expect(res.status).toBe(200);
    expect(doServidor("cron_jobs", "insert")).toEqual([]);
  });

  it("os recebimentos da fonte são lidos com a organização e o endereço da fonte no filtro", async () => {
    const res = await lerRecebimentos(new Request("http://local/x"), { params: Promise.resolve({ id: FONTE }) });
    expect(res.status).toBe(200);
    expect(doServidor("webhook_events_log", "select")).toEqual([
      expect.objectContaining({
        quem: "servico",
        filtros: { organization_id: ORG, webhook_path_token: "endereco-da-fonte" },
      }),
    ]);
    expect(chamadas().find((c) => c.tabela === "webhook_sources")).toMatchObject({
      quem: "sessao",
      filtros: { id: FONTE, organization_id: ORG },
    });
  });
  it("a lista das fontes de captação é lida com a organização no filtro", async () => {
    // Os segredos da fonte são lidos só pelo servidor (9794); a resposta diz se existem.
    const res = await listarFontes();
    expect(res.status).toBe(200);
    expect(chamadas().filter((c) => c.tabela === "webhook_sources")).toEqual([
      expect.objectContaining({ quem: "servico", op: "select", filtros: { organization_id: ORG } }),
    ]);
  });
});
