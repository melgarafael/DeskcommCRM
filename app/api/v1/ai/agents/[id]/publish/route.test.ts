/**
 * POST /api/v1/ai/agents/:id/publish — a leitura da versão antes de publicar.
 *
 * A rota lê a versão para conferir as ferramentas dela antes de chamar a
 * publicação. Leitura que não respondeu sai 500 `internal_error`, com o
 * `request_id`, e a causa fica no log; versão que não existe, ou que é de outro
 * assistente, segue 404 `version_not_found`.
 *
 *     pnpm vitest run "app/api/v1/ai/agents/[id]/publish/route.test.ts"
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const deps = vi.hoisted(() => ({ authz: vi.fn(), admin: vi.fn(), publicar: vi.fn() }));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: deps.authz,
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/agents/publish", () => ({ publishAgentVersion: deps.publicar }));

import { logger } from "@/lib/logger";

import { POST } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const AGENTE = "a1a1a1a1-0000-4000-8000-000000000001";
const OUTRO_AGENTE = "a1a1a1a1-0000-4000-8000-000000000009";
const VERSAO = "b2b2b2b2-0000-4000-8000-000000000002";
const DETALHE = "detalhe-sentinela do teste 5f3a, linha 4";

type Leitura = { data: unknown; error: unknown };

/** O banco em que a leitura da versão responde `leitura`. */
function banco(leitura: Leitura) {
  const c: Record<string, unknown> = {};
  for (const metodo of ["from", "select", "eq"]) c[metodo] = () => c;
  c.maybeSingle = async () => leitura;
  return c;
}

/** Chama a rota e devolve o que importa de uma resposta de erro, com o log espiado. */
async function publicar(leitura: Leitura) {
  deps.admin.mockReturnValue(banco(leitura));
  const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});
  const res = await POST(
    new NextRequest(`http://localhost/api/v1/ai/agents/${AGENTE}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version_id: VERSAO }),
    }),
    { params: Promise.resolve({ id: AGENTE }) },
  );
  const body = (await res.json()) as { error: { code: string; message: string } };
  const linhas = noLog.mock.calls.map(([rotulo, campos]) => ({ rotulo, ...(campos as Record<string, unknown>) }));
  noLog.mockRestore();
  return { status: res.status, erro: body.error, corpo: JSON.stringify(body), requestId: res.headers.get("X-Request-Id"), linhas };
}

beforeEach(() => {
  vi.clearAllMocks();
  deps.authz.mockResolvedValue({
    ok: true,
    organizationId: ORG,
    idioma: "pt-BR",
    actor: { type: "user", id: "usuario-1" },
    apiTokenId: null,
  });
});

describe("POST /api/v1/ai/agents/:id/publish — a leitura da versão", () => {
  it("não respondeu: 500 `internal_error` com o request_id, e a causa fica no log", async () => {
    const r = await publicar({ data: null, error: { message: DETALHE, code: "57014" } });

    expect(r.status).toBe(500);
    expect(r.erro.code).toBe("internal_error");
    expect(r.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(r.corpo).not.toContain(DETALHE);
    expect(deps.publicar).not.toHaveBeenCalled();
    expect(r.linhas).toContainEqual({
      rotulo: "[ai_agents/publish] a leitura da versão não concluiu",
      organization_id: ORG,
      agent_id: AGENTE,
      version_id: VERSAO,
      request_id: r.requestId,
      error: DETALHE,
      code: "57014",
    });
  });

  it.each([
    ["a versão que não existe", null],
    ["a versão de outro assistente", { id: VERSAO, agent_id: OUTRO_AGENTE, organization_id: ORG, tool_ids: [], status: "draft" }],
  ])("CONTROLE: %s segue 404 `version_not_found`, sem linha de falha", async (_caso, linha) => {
    const r = await publicar({ data: linha, error: null });

    expect(r.status).toBe(404);
    expect(r.erro.code).toBe("version_not_found");
    expect(deps.publicar).not.toHaveBeenCalled();
    expect(r.linhas).toEqual([]);
  });
});
