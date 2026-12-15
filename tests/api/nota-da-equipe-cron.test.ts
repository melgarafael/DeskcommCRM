/**
 * GET/POST /api/v1/cron/nota-da-equipe — polo de custo de modelo (#5348).
 *
 * A varredura lê conversa conduzida pela equipe e roda o pipeline de checkpoint
 * de nota: custa modelo e tempo por organização. Organização parada (suspensão
 * administrativa ou de cobrança) não pode entrar nessa conta — o filtro vem
 * antes do corte do ORG_LIMIT, senão a parada gasta a cota da passada e empurra
 * as operantes para a próxima.
 *
 * A cerca estática (`tests/unit/cron-respeita-org-operante.test.ts`) só prova
 * que a rota CHAMA a régua; é este teste que prova o EFEITO: a org parada não
 * chega ao pipeline.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { varreConversasDaEquipe } from "@/lib/leads/nota-da-mao-da-equipe";

vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "dev-secret", INTERNAL_CRON_SECRET: "" } }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({}) }));
vi.mock("@/lib/agent-engine/agent/request-deps", () => ({ requestTurnDeps: () => ({}) }));
vi.mock("@/lib/leads/nota-da-mao-da-equipe", () => ({ varreConversasDaEquipe: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => adminDeTeste()),
}));

const ORG_PARADA = "11111111-1111-4111-8111-111111111111";
const ORG_ATIVA = "22222222-2222-4222-8222-222222222222";
const ORG_SEM_CHAVE = "44444444-4444-4444-8444-444444444444";
const ORG_DESLIGADA = "55555555-5555-4555-8555-555555555555";

interface DublêDoAdmin {
  /** Ids devolvidos por `idsDeOrgsParadas` (`organizations.select("id").neq(...)`). */
  paradas?: Array<{ id: string }>;
  /** Linhas de `organizations.select("id, settings, timezone")` (a chave e o fuso). */
  organizacoes?: Array<{ id: string; settings: unknown; timezone?: string | null }>;
  /** Simula erro na leitura das organizações — a capacidade precisa falhar fechada. */
  erroAoListarOrgs?: { message: string } | null;
  /** Org com negócio aberto (`crm_leads.select("organization_id").eq(...)`). */
  leads?: Array<{ organization_id: string }>;
}

/**
 * Dublê do admin do Supabase para as leituras que a rota faz:
 * - `organizations.select("id").neq(...)` → ids das orgs fora de `active`;
 * - `organizations.select("id, settings, timezone")` → chave e fuso por empresa;
 * - `crm_leads.select("organization_id").eq(...)` → orgs com negócio aberto.
 */
function adminDeTeste(opcoes: DublêDoAdmin = {}) {
  const {
    paradas = [{ id: ORG_PARADA }],
    organizacoes = [
      {
        id: ORG_ATIVA,
        settings: { nota_da_equipe: { enabled: true } },
        timezone: "America/Sao_Paulo",
      },
    ],
    erroAoListarOrgs = null,
    leads = [{ organization_id: ORG_PARADA }, { organization_id: ORG_ATIVA }],
  } = opcoes;
  return {
    from: (tabela: string) => {
      if (tabela === "organizations") {
        return {
          select: (colunas?: string) => {
            if (colunas === "id") {
              return { neq: async () => ({ data: paradas, error: null }) };
            }
            return Promise.resolve({
              data: erroAoListarOrgs ? null : organizacoes,
              error: erroAoListarOrgs,
            });
          },
        };
      }
      return {
        select: () => ({
          eq: async () => ({ data: leads, error: null }),
        }),
      };
    },
  } as unknown as ReturnType<typeof createAdminClient>;
}

const varridas: string[] = [];

function req(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("http://localhost/api/v1/cron/nota-da-equipe", { headers });
}

beforeEach(() => {
  varridas.length = 0;
  vi.mocked(audit).mockClear();
  vi.mocked(varreConversasDaEquipe).mockClear();
  vi.mocked(createAdminClient).mockImplementation(() => adminDeTeste());
  vi.mocked(varreConversasDaEquipe).mockImplementation(async (_pool, _deps, opts) => {
    varridas.push(opts.organizationId);
    return { conversas: 0, analisadas: 0, checkpoints: 0, notas: 0, puladas: 0, falhas: 0 };
  });
});

describe("GET/POST /api/v1/cron/nota-da-equipe", () => {
  it("sem Authorization header → 403 forbidden e nenhuma organização varrida", async () => {
    const { GET } = await import("@/app/api/v1/cron/nota-da-equipe/route");
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(varridas).toEqual([]);
  });

  it("organização parada não consome modelo: só a operante chega ao pipeline", async () => {
    const { GET } = await import("@/app/api/v1/cron/nota-da-equipe/route");
    const res = await GET(req({ authorization: "Bearer dev-secret" }));
    expect(res.status).toBe(200);
    expect(varridas).toEqual([ORG_ATIVA]);
    const body = (await res.json()) as { data: { organizations: number } };
    expect(body.data.organizations).toBe(1);
  });

  it("o filtro é enquanto conjunto, não por acaso de ordem: parada no meio da lista também não entra", async () => {
    vi.mocked(createAdminClient).mockImplementation(() =>
      adminDeTeste({
        paradas: [{ id: ORG_ATIVA }],
        organizacoes: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            settings: { nota_da_equipe: { enabled: true } },
            timezone: "America/Sao_Paulo",
          },
          {
            id: ORG_ATIVA,
            settings: { nota_da_equipe: { enabled: true } },
            timezone: "America/Sao_Paulo",
          },
        ],
        leads: [
          { organization_id: "33333333-3333-4333-8333-333333333333" },
          { organization_id: ORG_ATIVA },
        ],
      }),
    );
    const { GET } = await import("@/app/api/v1/cron/nota-da-equipe/route");
    const res = await GET(req({ authorization: "Bearer dev-secret" }));
    expect(res.status).toBe(200);
    expect(varridas).toEqual(["33333333-3333-4333-8333-333333333333"]);
  });

  it("rodada sem efeito não deixa linha na trilha de auditoria", async () => {
    const { GET } = await import("@/app/api/v1/cron/nota-da-equipe/route");
    const res = await GET(req({ authorization: "Bearer dev-secret" }));
    expect(res.status).toBe(200);
    expect(audit).not.toHaveBeenCalled();
  });

  it("rodada que gravou nota deixa UMA linha na trilha, com a contagem", async () => {
    vi.mocked(varreConversasDaEquipe).mockResolvedValue({
      conversas: 2,
      analisadas: 1,
      checkpoints: 1,
      notas: 1,
      puladas: 1,
      falhas: 0,
    });
    const { GET } = await import("@/app/api/v1/cron/nota-da-equipe/route");
    const res = await GET(req({ authorization: "Bearer dev-secret" }));
    expect(res.status).toBe(200);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "lead.nota_da_equipe_run",
        organizationId: null,
        metadata: expect.objectContaining({ checkpoints: 1, notas: 1 }),
      }),
    );
  });

  it("empresa sem a capacidade, ou com ela false, não é varrida e o contador não sobe", async () => {
    vi.mocked(createAdminClient).mockImplementation(() =>
      adminDeTeste({
        leads: [
          { organization_id: ORG_SEM_CHAVE },
          { organization_id: ORG_DESLIGADA },
          { organization_id: ORG_ATIVA },
        ],
        organizacoes: [
          { id: ORG_SEM_CHAVE, settings: {}, timezone: "America/Sao_Paulo" },
          {
            id: ORG_DESLIGADA,
            settings: { nota_da_equipe: { enabled: false } },
            timezone: "America/Sao_Paulo",
          },
          {
            id: ORG_ATIVA,
            settings: { nota_da_equipe: { enabled: true } },
            timezone: "America/Sao_Paulo",
          },
        ],
      }),
    );
    const { GET } = await import("@/app/api/v1/cron/nota-da-equipe/route");
    const res = await GET(req({ authorization: "Bearer dev-secret" }));
    expect(res.status).toBe(200);
    expect(varridas).toEqual([ORG_ATIVA]);
    expect(varreConversasDaEquipe).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ organizationId: ORG_ATIVA, fuso: "America/Sao_Paulo" }),
    );
    const body = (await res.json()) as {
      data: { organizations: number; analisadas: number; conversas: number };
    };
    expect(body.data).toMatchObject({ organizations: 1, analisadas: 0, conversas: 0 });
    expect(audit).not.toHaveBeenCalled();
  });

  it("erro ao ler a capacidade desliga todas as empresas (fail-closed) e a rodada termina sem ler", async () => {
    vi.mocked(createAdminClient).mockImplementation(() =>
      adminDeTeste({ erroAoListarOrgs: { message: "banco fora" } }),
    );
    const { GET } = await import("@/app/api/v1/cron/nota-da-equipe/route");
    const res = await GET(req({ authorization: "Bearer dev-secret" }));
    expect(res.status).toBe(200);
    expect(varridas).toEqual([]);
    expect(varreConversasDaEquipe).not.toHaveBeenCalled();
    const body = (await res.json()) as { data: { organizations: number } };
    expect(body.data.organizations).toBe(0);
    expect(audit).not.toHaveBeenCalled();
  });
});
