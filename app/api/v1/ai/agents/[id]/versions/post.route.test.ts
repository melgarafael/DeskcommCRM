import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    organizationId: "11111111-1111-4111-8111-111111111111",
    actor: { type: "user", id: "55555555-5555-4555-8555-555555555555" },
    apiTokenId: null,
  })),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/ai/agents/aviso-de-rascunho-por-aplicativo", () => ({
  avisaRascunhoPorAplicativo: vi.fn(async () => false),
}));
vi.mock("@/lib/ai/agents/escopo", () => ({
  validarEscopoDaVersao: vi.fn(async () => ({ ok: true })),
  codigoDoEscopo: () => "escopo_invalido",
  mensagemDoEscopo: () => "Escopo inválido.",
}));

import { createAdminClient } from "@/lib/supabase/admin";

import { POST } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const AGENTE = "33333333-3333-4333-8333-333333333333";
const PUBLICADA = "44444444-4444-4444-8444-444444444444";

type Resposta = { data: unknown; error: unknown };

const ANTIGA = "55555555-5555-4555-8555-555555555555";
const LISTA = [{ id: PUBLICADA, version_number: 4, status: "published" }];
const SEM_PUBLICADA = [
  { id: PUBLICADA, version_number: 2, status: "superseded" },
  { id: ANTIGA, version_number: 4, status: "superseded" },
];

function banco(publicada: string | null, reserva: Resposta, versoes: Resposta = { data: LISTA, error: null }) {
  const criadas: Array<Record<string, unknown>> = [];
  const consultas: Array<{ colunas: string; filtros: Record<string, unknown> }> = [];
  vi.mocked(createAdminClient).mockReturnValue({
    from: (tabela: string) => {
      const consulta = { colunas: "", filtros: {} as Record<string, unknown> };
      consultas.push(consulta);
      const c: Record<string, unknown> = {};
      for (const metodo of ["order", "limit"]) c[metodo] = () => c;
      c.select = (colunas: string) => {
        consulta.colunas = colunas;
        return c;
      };
      c.eq = (coluna: string, valor: unknown) => {
        consulta.filtros[coluna] = valor;
        return c;
      };
      c.insert = (linha: Record<string, unknown>) => {
        criadas.push(linha);
        return c;
      };
      c.maybeSingle = async () => {
        if (tabela === "ai_agents") {
          return { data: { id: AGENTE, kind: "mcp_agent", archived_at: null, published_version_id: publicada }, error: null };
        }
        return consulta.colunas === "version_number" ? { data: { version_number: 4 }, error: null } : reserva;
      };
      c.single = async () => ({ data: { id: "nova" }, error: null });
      c.then = (ok: (v: Resposta) => unknown) => Promise.resolve(versoes).then(ok);
      return c;
    },
  } as never);
  return { criadas, consultas };
}

function criar() {
  return POST(
    new NextRequest(`http://localhost/api/v1/ai/agents/${AGENTE}/versions`, {
      method: "POST",
      body: JSON.stringify({
        system_prompt: "Você é a recepção da clínica. Atenda com educação.",
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        credential_id: "66666666-6666-4666-8666-666666666666",
        channel_session_id: "77777777-7777-4777-8777-777777777777",
      }),
    }),
    { params: Promise.resolve({ id: AGENTE }) },
  );
}

beforeEach(() => vi.mocked(createAdminClient).mockReset());

describe("POST /api/v1/ai/agents/:id/versions — a reserva de modelo", () => {
  const RESERVA = { reserve_provider: "openai", reserve_model: "gpt-5-mini" };
  const SEM_RESERVA = { reserve_provider: null, reserve_model: null };

  it("a publicada tem reserva: a versão criada grava as duas colunas", async () => {
    const db = banco(PUBLICADA, { data: RESERVA, error: null });

    expect((await criar()).status).toBe(201);
    expect(db.criadas).toEqual([expect.objectContaining(RESERVA)]);
    expect(db.consultas).toContainEqual({
      colunas: "reserve_provider, reserve_model",
      filtros: { id: PUBLICADA, organization_id: ORG, agent_id: AGENTE },
    });
  });

  it("a publicada não tem reserva: as duas colunas ficam nulas", async () => {
    const db = banco(PUBLICADA, { data: SEM_RESERVA, error: null });

    expect((await criar()).status).toBe(201);
    expect(db.criadas).toEqual([expect.objectContaining(SEM_RESERVA)]);
  });

  it("com um rascunho aberto mais novo, a reserva continua vindo da publicada", async () => {
    const db = banco(PUBLICADA, { data: RESERVA, error: null }, {
      data: [...LISTA, { id: ANTIGA, version_number: 5, status: "draft" }],
      error: null,
    });

    expect((await criar()).status).toBe(201);
    expect(db.consultas).toContainEqual({
      colunas: "reserve_provider, reserve_model",
      filtros: { id: PUBLICADA, organization_id: ORG, agent_id: AGENTE },
    });
  });

  it("sem versão publicada: herda a reserva da última versão", async () => {
    const db = banco(null, { data: RESERVA, error: null }, { data: SEM_PUBLICADA, error: null });

    expect((await criar()).status).toBe(201);
    expect(db.criadas).toEqual([expect.objectContaining(RESERVA)]);
    expect(db.consultas).toContainEqual({
      colunas: "reserve_provider, reserve_model",
      filtros: { id: ANTIGA, organization_id: ORG, agent_id: AGENTE },
    });
  });

  it("a lista de versões não respondeu: responde 500 e nada é gravado", async () => {
    const db = banco(null, { data: null, error: null }, { data: null, error: { code: "57014", message: "timeout" } });

    expect((await criar()).status).toBe(500);
    expect(db.criadas).toEqual([]);
  });

  it("sem versão nenhuma: as duas colunas ficam nulas", async () => {
    const db = banco(null, { data: null, error: null }, { data: [], error: null });

    expect((await criar()).status).toBe(201);
    expect(db.criadas).toEqual([expect.objectContaining(SEM_RESERVA)]);
  });

  it("a leitura da reserva não respondeu: responde 500 e nada é gravado", async () => {
    const db = banco(PUBLICADA, { data: null, error: { code: "57014", message: "timeout" } });

    expect((await criar()).status).toBe(500);
    expect(db.criadas).toEqual([]);
  });
});
