/**
 * GET /api/v1/messages/[id] — status de entrega, por sessão OU token `dsk_` com
 * `mcp:read`. Usa o `resolveAuthDual` de verdade: só a validação do token, o
 * papel da sessão e o banco são substituídos.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ID = "11111111-1111-4111-8111-111111111111";
const ORG = "org-1";

const state = vi.hoisted(() => ({
  /** Linhas por organização: a rota só pode enxergar a da organização resolvida. */
  linhas: [] as Array<Record<string, unknown>>,
  filtros: [] as Array<[string, unknown]>,
  erro: null as { message: string } | null,
  sessao: "ok" as "ok" | "sem-credencial",
  token: { scopes: ["mcp:read"], role: "viewer", organizationId: "org-1" },
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => state.sessao === "ok"
    ? { ok: true, user: { id: "usuario-1", idioma: "pt-BR" }, org: { orgId: ORG, role: "viewer" } }
    : {
      ok: false,
      response: Response.json(
        { error: { code: "unauthenticated", message: "Não autenticado." } },
        { status: 401 },
      ),
    },
}));
vi.mock("@/lib/mcp/auth", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  validateBearerToken: async () => ({
    organizationId: state.token.organizationId,
    role: state.token.role,
    scopes: state.token.scopes,
    apiTokenId: "token-1",
    actor: { type: "api_token", id: "token-1" },
  }),
}));

function banco() {
  return {
    from: () => {
      const filtros: Array<[string, unknown]> = [];
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => { filtros.push([coluna, valor]); state.filtros.push([coluna, valor]); return q; },
        maybeSingle: async () => {
          if (state.erro) return { data: null, error: state.erro };
          const linha = state.linhas.find((l) => filtros.every(([c, v]) => l[c] === v));
          return { data: linha ?? null, error: null };
        },
      };
      return q;
    },
  };
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => banco() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco() }));

import { GET } from "./route";

const MENSAGEM = {
  id: ID, organization_id: ORG, conversation_id: "conversa-1", direction: "outbound", type: "text",
  status: "delivered", ack: 2, error_code: null, error_message: null, external_id: "ext-1",
  sent_at: "2026-12-28T10:00:00Z", delivered_at: "2026-12-28T10:00:02Z", read_at: null,
  created_at: "2026-12-28T10:00:00Z", updated_at: "2026-12-28T10:00:02Z",
  // Campos que NÃO podem sair na resposta:
  body: "texto privado", media_url: "https://x/y", contact_id: "contato-1",
};

function chamar(id: string, bearer?: string) {
  const req = new NextRequest(`http://localhost/api/v1/messages/${id}`, {
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
  });
  return GET(req, { params: Promise.resolve({ id }) });
}

describe("GET /api/v1/messages/[id]", () => {
  beforeEach(() => {
    state.linhas = [MENSAGEM];
    state.filtros = [];
    state.erro = null;
    state.sessao = "ok";
    state.token = { scopes: ["mcp:read"], role: "viewer", organizationId: ORG };
  });

  it("200: devolve só os campos de entrega, filtrando por organization_id", async () => {
    const res = await chamar(ID, "dsk_valido");
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toMatchObject({ id: ID, status: "delivered", ack: 2, external_id: "ext-1" });
    expect(data).not.toHaveProperty("body");
    expect(data).not.toHaveProperty("media_url");
    expect(data).not.toHaveProperty("contact_id");
    expect(state.filtros).toContainEqual(["organization_id", ORG]);
  });

  it("200 também pela sessão do navegador", async () => {
    const res = await chamar(ID);
    expect(res.status).toBe(200);
  });

  it("404: mensagem de OUTRA organização é igual a inexistente", async () => {
    state.token = { scopes: ["mcp:read"], role: "viewer", organizationId: "org-2" };
    const res = await chamar(ID, "dsk_de_outra_org");
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("not_found");
  });

  it("422: id que não é UUID", async () => {
    const res = await chamar("nao-e-uuid", "dsk_valido");
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("validation_failed");
  });

  it("401: sem credencial", async () => {
    state.sessao = "sem-credencial";
    const res = await chamar(ID);
    expect(res.status).toBe(401);
  });

  it("403: token sem o escopo mcp:read", async () => {
    state.token = { scopes: ["mcp:write"], role: "viewer", organizationId: ORG };
    const res = await chamar(ID, "dsk_sem_leitura");
    expect(res.status).toBe(403);
  });

  it("500: falha do banco não vaza a mensagem do banco", async () => {
    state.erro = { message: "detalhe interno" };
    const res = await chamar(ID, "dsk_valido");
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("detalhe interno");
  });
});
