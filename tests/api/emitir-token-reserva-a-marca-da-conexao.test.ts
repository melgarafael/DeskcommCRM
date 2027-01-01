/**
 * A TELA DE TOKENS NÃO EMITE OS ESCOPOS RESERVADOS.
 *
 * Quatro marcas de `api_tokens.scopes` têm emissor próprio, e `POST
 * /api/v1/settings/api-tokens` recusa cada uma com 422, antes do banco:
 *   - `aud:mcp`: a conexão por autorização, emitida pelo banco na troca do
 *     código do OAuth do MCP. É por ela que `lib/mcp/alcance-de-configuracao.ts`
 *     reconhece a conexão;
 *   - `actor:module:…`: o token de módulo conectado;
 *   - `integration:…`: a chave de integração do provisionamento;
 *   - `trabalhador…:`: o acesso de uma execução de trabalhador, emitido pelo servidor.
 */
import { beforeEach, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  support: vi.fn(),
  role: vi.fn(),
  audit: vi.fn(),
  insert: vi.fn(),
  single: vi.fn(),
}));

// A regra de acesso permanente é a real; só a guarda que lê a sessão é dublê.
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: deps.support,
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      insert: (linha: unknown) => {
        deps.insert(linha);
        return { select: () => ({ single: deps.single }) };
      },
    }),
  }),
}));

import { POST } from "@/app/api/v1/settings/api-tokens/route";
import { traduzir } from "@/lib/i18n/dicionario";
import { ESCOPO_SO_MCP } from "@/lib/mcp/auth";
import { NextRequest } from "next/server";

const emitir = (scopes: string[]): Promise<Response> =>
  POST(
    new NextRequest("http://localhost/api/v1/settings/api-tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "integracao", scopes }),
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  deps.support.mockResolvedValue(null);
  deps.role.mockResolvedValue({
    ok: true,
    user: { id: "human", idioma: "pt-BR" },
    org: { orgId: "org-1" },
  });
  deps.single.mockResolvedValue({ data: { id: "tok-1", name: "integracao", prefix: "dsk_abcd1234" }, error: null });
});

const RESERVADO_A_CONEXAO = "O escopo aud:mcp é reservado às conexões por autorização.";
const RESERVADO_AOS_TRABALHADORES = "O escopo trabalhador é reservado às tarefas dos trabalhadores de IA.";

it.each([
  [[ESCOPO_SO_MCP], RESERVADO_A_CONEXAO],
  [["mcp:read", "mcp:write", "role:admin", ESCOPO_SO_MCP], RESERVADO_A_CONEXAO],
  [["mcp:read", "actor:module:acme/comanda"], "O escopo actor:module é reservado aos módulos conectados."],
  [["mcp:read", "integration:hostgator"], "O escopo integration é reservado às chaves de integração."],
  [["mcp:read", "trabalhador:agir"], RESERVADO_AOS_TRABALHADORES],
  [["mcp:read", "trabalhador_run:00000000-0000-4000-8000-00000000000c"], RESERVADO_AOS_TRABALHADORES],
])("escopos %j → 422 com a frase do escopo reservado, sem gravar token nem auditar", async (scopes, frase) => {
  const res = await emitir(scopes);

  expect(res.status).toBe(422);
  const corpo = (await res.json()) as { error: { code: string; message: string } };
  expect(corpo.error).toMatchObject({ code: "validation_failed", message: frase });
  expect(deps.insert).not.toHaveBeenCalled();
  expect(deps.audit).not.toHaveBeenCalled();
});

it("a marca reservada é a que `lib/mcp/auth.ts` exporta", () => {
  expect(ESCOPO_SO_MCP).toBe("aud:mcp");
});

it("os escopos que a tela oferece, com os dois de configuração, são gravados como vieram", async () => {
  const scopes = ["mcp:read", "mcp:write", "role:admin", "config:read", "config:write"];

  const res = await emitir(scopes);

  expect(res.status).toBe(201);
  expect(deps.insert).toHaveBeenCalledOnce();
  expect(deps.insert.mock.lastCall?.[0]).toMatchObject({ organization_id: "org-1", scopes });
});

it("a frase da recusa tem tradução", () => {
  expect(traduzir(RESERVADO_A_CONEXAO, "es")).toBe("El alcance aud:mcp está reservado a las conexiones por autorización.");
  expect(traduzir(RESERVADO_AOS_TRABALHADORES, "es")).toBe("El alcance trabalhador está reservado a las tareas de los trabajadores de IA.");
});
