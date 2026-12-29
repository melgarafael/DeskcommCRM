import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/cron/risk-watcher/route";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import type { EstadoCalculado } from "@/lib/leads/risk-seed";
import { observaTravessias } from "@/lib/leads/risk-worker";

/**
 * UMA PROPOSTA QUE O BANCO RECUSA CUSTA UMA PROPOSTA (#6737).
 *
 * `propoeReativacao` passou a gravar pela porta SQL, que LANÇA quando o banco
 * falha (o PostgREST devolvia `{error}`). Sem tratamento na chamada, a exceção
 * subia até o `catch` por organização da rota DEPOIS do upsert do balde: o
 * `lead_cooled` daquele negócio se perdia para sempre (o próximo tick vê o
 * balde igual), e as travessias seguintes da org não eram avaliadas.
 *
 * O negócio que falha vem PRIMEIRO de propósito: sem o `try`, o segundo nunca
 * seria avaliado — é a ordem que faz o teste distinguir.
 */

const ORG = "00000000-0000-4000-8000-000000000001";
const AGORA = new Date("2026-12-20T12:00:00Z");
const RECUSA = "timeout exceeded when trying to connect";

vi.mock("@/lib/env", () => ({
  env: { INTERNAL_CRON_SECRET: "segredo", INTERNAL_SECRET: "" },
}));

const logado = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: logado }));

vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));

let estados: EstadoCalculado[] = [];
vi.mock("@/lib/leads/risk-seed", () => ({
  calculaBucketsAtuais: async () => estados,
}));

let recusarLead: string | null = null;
vi.mock("@/lib/leads/reactivation", () => ({
  propoeReativacao: async (_admin: unknown, input: { leadId: string }) => {
    if (input.leadId === recusarLead) throw new Error(RECUSA);
    return { id: `proposta-${input.leadId}`, leadId: input.leadId, expiresAt: AGORA };
  },
  venceReativacoes: async () => ({ vencidas: 0, itensDeCaixa: 0, falhasDeAtividade: 0 }),
  encerraPropostaDeReativacao: async () => false,
}));

function adminDuble() {
  return {
    from(tabela: string) {
      if (tabela === "crm_leads") {
        return {
          select: () => ({ eq: async () => ({ data: [{ organization_id: ORG }], error: null }) }),
        };
      }
      if (tabela === "crm_lead_risk_states") {
        return {
          select: () => ({
            eq: () => ({
              in: () => ({
                order: () => ({ range: async () => ({ data: [], error: null, count: 0 }) }),
              }),
            }),
          }),
          upsert: async () => ({ error: null }),
        };
      }
      throw new Error(`tabela não modelada no dublê: ${tabela}`);
    },
  };
}
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminDuble() }));

function esfria(leadId: string): EstadoCalculado {
  return { leadId, contactId: null, bucket: "em_risco", since: AGORA, coldHours: 72 };
}

function requisicaoAutorizada(): Parameters<typeof GET>[0] {
  return { headers: new Headers({ authorization: "Bearer segredo" }) } as never;
}

function esfriamentosEmitidos(): string[] {
  return vi
    .mocked(emitLeadActivity)
    .mock.calls.filter(([, a]) => a.type === "lead_cooled")
    .map(([, a]) => a.leadId);
}

beforeEach(() => {
  estados = [esfria("lead-recusado"), esfria("lead-seguinte")];
  recusarLead = "lead-recusado";
  vi.mocked(emitLeadActivity).mockClear();
  for (const f of Object.values(logado)) f.mockClear();
});

describe("observador de risco: a proposta que o banco recusa", () => {
  it("⛔ não perde o `lead_cooled` do negócio nem para a passada", async () => {
    const r = await observaTravessias(adminDuble() as never, ORG, AGORA);
    expect(esfriamentosEmitidos()).toEqual(["lead-recusado", "lead-seguinte"]);
    expect(r.esfriaram).toBe(2);
    expect(r.propostas).toBe(1);
  });

  it("⛔ é CONTADA e registrada com o negócio e o motivo", async () => {
    const r = await observaTravessias(adminDuble() as never, ORG, AGORA);
    expect(r.falhasDeProposta).toBe(1);
    expect(logado.error).toHaveBeenCalledWith(
      "reativacao.proposta_falhou",
      expect.objectContaining({ organizationId: ORG, leadId: "lead-recusado", motivo: RECUSA }),
    );
  });
});

describe("cron risk-watcher: a contagem chega a quem lê a rodada", () => {
  it("⛔ a recusa aparece em `propostas_falhas`, e a org não vai para `organizations_com_erro`", async () => {
    const resposta = await GET(requisicaoAutorizada());
    expect(resposta.status).toBe(200);
    const { data } = (await resposta.json()) as { data: Record<string, number> };
    expect(data.organizations_com_erro).toBe(0);
    expect(data.propostas_falhas).toBe(1);
    expect(data.propostas_criadas).toBe(1);
  });

  it("CONTROLE: rodada sem recusa responde zero falhas e duas propostas", async () => {
    recusarLead = null;
    const resposta = await GET(requisicaoAutorizada());
    const { data } = (await resposta.json()) as { data: Record<string, number> };
    expect(data.propostas_falhas).toBe(0);
    expect(data.propostas_criadas).toBe(2);
    expect(logado.error).not.toHaveBeenCalledWith("reativacao.proposta_falhou", expect.anything());
  });
});
