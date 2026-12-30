/**
 * AS ROTAS DE TAREFA POR TOKEN (#4516), na BORDA.
 *
 * O que se prova aqui é o que o handler NÃO pode provar sozinho: a rota
 * identifica o token, cobra o escopo `mcp:*` e passa a organização da LINHA DO
 * TOKEN para o handler. O resto (idempotência de verdade, isolamento por
 * organização) vive em `tests/unit/tarefas-por-token-4516.test.ts`, com o
 * `_handler` real.
 *
 * A régua é a do #4391, decidida pelo mantenedor no doc 376 (1A): `mcp:read`
 * para ler, `mcp:write` para escrever. Não há escopo próprio de tarefa — um
 * token só com `tasks:*` leva 403, como qualquer token sem o escopo da rota.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { GET as listarTarefas } from "./route";
import { fail } from "@/lib/api/wrappers";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { requireRole } from "@/lib/auth/require-role";
import { isPublicPath } from "@/lib/auth/public-paths";
import type { AuthUser } from "@/lib/auth/types";
import type * as AutenticacaoMcp from "@/lib/mcp/auth";
import { McpAuthError } from "@/lib/mcp/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { criarTarefaHandler, excluirTarefaHandler, listarTarefasHandler } from "./_handler";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("./_handler", () => ({
  LIMITE_MAXIMO_DA_LISTA: 500,
  listarTarefasHandler: vi.fn(async () => ({ tasks: [] })),
  criarTarefaHandler: vi.fn(async () => ({ task: { id: "t-1" } })),
  editarTarefaHandler: vi.fn(async () => ({ task: { id: "t-1", status: "done" } })),
  excluirTarefaHandler: vi.fn(async () => ({ deleted: true })),
}));

vi.mock("@/lib/mcp/auth", async () => {
  const real = await vi.importActual<typeof AutenticacaoMcp>("@/lib/mcp/auth");
  return { ...real, validateBearerToken: vi.fn() };
});

const { validateBearerToken } = await import("@/lib/mcp/auth");

const ORG_ID = "22222222-4516-4222-8222-222222222222";
const USER_ID = "11111111-4516-4111-8111-111111111111";
const CHAVE = "33333333-4516-4333-8333-333333333333";

/** A guarda por endereço (`lib/api/recurso-pessoal.ts`) lê a linha antes da rota: ela existe e não é pessoal. */
const LINHA_COMUM = {
  select: () => LINHA_COMUM,
  eq: () => LINHA_COMUM,
  maybeSingle: async () => ({ data: { id: "linha" }, error: null }),
};
const FAKE_ADMIN_CLIENT = { admin: true, from: () => LINHA_COMUM } as never;
const FAKE_SESSION_CLIENT = { session: true } as never;

function tokenOk(scopes: string[]): void {
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: ORG_ID,
    role: "agent" as never,
    actor: { type: "api_token", id: "tok-4516", role: "agent" as never },
    apiTokenId: "tok-4516",
    scopes,
  });
}

function sessaoOk(): void {
  const user: AuthUser = {
    id: USER_ID,
    email: "a@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR" as const,
    organizations: [{ organization_id: ORG_ID, organization_name: "Org", role: "agent" }],
  };
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user,
    org: { orgId: ORG_ID, name: "Org", role: "agent" },
  } as never);
}

function req(
  metodo: string,
  caminho = "/api/v1/tasks",
  corpo?: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(`http://localhost${caminho}`, {
    method: metodo,
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
    headers: { "content-type": "application/json", ...headers },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createClient).mockResolvedValue(FAKE_SESSION_CLIENT);
  vi.mocked(createAdminClient).mockReturnValue(FAKE_ADMIN_CLIENT);
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true } as never);
});

it("relê somente a tarefa pedida na organização da sessão e rejeita ID inválido", async () => {
  sessaoOk();
  const resultado = await listarTarefas(req("GET", "/api/v1/tasks?id=" + CHAVE));
  expect(resultado.status).toBe(200);
  expect(listarTarefasHandler).toHaveBeenCalledWith(
    FAKE_SESSION_CLIENT,
    expect.objectContaining({ organization_id: ORG_ID }),
    expect.objectContaining({ id: CHAVE }),
  );
  const invalido = await listarTarefas(req("GET", "/api/v1/tasks?id=invalido"));
  expect(invalido.status).toBe(422);
  expect(listarTarefasHandler).toHaveBeenCalledTimes(1);
});

describe("#4516 — GET /api/v1/tasks aceita Bearer com `mcp:read`", () => {
  it("token sem `mcp:read` → 403, handler não roda", async () => {
    tokenOk(["mcp:write"]);
    const { GET } = await import("./route");

    const res = await GET(
      req("GET", "/api/v1/tasks", undefined, { authorization: "Bearer dsk_a_b" }),
    );

    expect(res.status).toBe(403);
    expect(listarTarefasHandler).not.toHaveBeenCalled();
  });

  it("token só com `tasks:read` → 403: o escopo da rota é `mcp:read`", async () => {
    tokenOk(["tasks:read"]);
    const { GET } = await import("./route");

    const res = await GET(
      req("GET", "/api/v1/tasks", undefined, { authorization: "Bearer dsk_a_b" }),
    );

    expect(res.status).toBe(403);
    expect(listarTarefasHandler).not.toHaveBeenCalled();
  });

  it("token com `mcp:read` → 200, e a organização vem do TOKEN", async () => {
    tokenOk(["mcp:read"]);
    const { GET } = await import("./route");

    const res = await GET(
      req("GET", "/api/v1/tasks?aberto=true", undefined, { authorization: "Bearer dsk_a_b" }),
    );

    expect(res.status).toBe(200);
    expect(requireRole).not.toHaveBeenCalled();
    expect(vi.mocked(listarTarefasHandler).mock.calls[0]?.[0]).toBe(FAKE_ADMIN_CLIENT);
    expect(vi.mocked(listarTarefasHandler).mock.calls[0]?.[1]).toMatchObject({
      organization_id: ORG_ID,
      apiTokenId: "tok-4516",
      actor: { type: "api_token", id: "tok-4516" },
    });
  });

  it("`assigned_to=me` por token → 422 nomeado, em vez de lista vazia silenciosa", async () => {
    // Não há pessoa na linha do token. Resolver `me` para o id do token
    // devolveria zero tarefas e o cliente acharia que a equipe não tem nada.
    tokenOk(["mcp:read"]);
    const { GET } = await import("./route");

    const res = await GET(
      req("GET", "/api/v1/tasks?assigned_to=me", undefined, { authorization: "Bearer dsk_a_b" }),
    );

    expect(res.status).toBe(422);
    expect(listarTarefasHandler).not.toHaveBeenCalled();
  });

  it("a sessão de navegador continua entrando por cookie, com `assigned_to=me` resolvido", async () => {
    sessaoOk();
    const { GET } = await import("./route");

    const res = await GET(req("GET", "/api/v1/tasks?assigned_to=me"));

    expect(res.status).toBe(200);
    expect(validateBearerToken).not.toHaveBeenCalled();
    expect(vi.mocked(listarTarefasHandler).mock.calls[0]?.[1]).toMatchObject({
      organization_id: ORG_ID,
      actor: { type: "user", id: USER_ID },
    });
  });

  /**
   * A FORMA CANÔNICA DA LISTA (#6022): `{ data: { tasks } }`.
   *
   * O painel do Cold Call lia `data` como se fosse a lista e estourava
   * `TypeError: tarefas.map is not a function` — com o contato sem tarefa. O
   * defeito estava no consumidor, não na rota, e este caso congela a decisão:
   * `ok()` embrulha em `{ data }` o `{ tasks }` do handler, sem desembrulhar
   * duas vezes. Quem consome lê `data.tasks` — o `useTasks` é a porta única.
   */
  it("⭐ a lista sai como `{ data: { tasks } }`, com as tarefas do contato pedido", async () => {
    sessaoOk();
    const { GET } = await import("./route");
    const CONTATO = "44444444-4444-4444-8444-444444444444";
    const TAREFA = { id: "t-1", title: "Ligar de volta", contact_id: CONTATO, status: "pending" };
    vi.mocked(listarTarefasHandler).mockResolvedValueOnce({ tasks: [TAREFA] } as never);

    const res = await GET(req("GET", `/api/v1/tasks?contact_id=${CONTATO}`));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { tasks: [TAREFA] } });
    expect(vi.mocked(listarTarefasHandler).mock.calls[0]?.[2]).toMatchObject({
      contact_id: CONTATO,
    });
  });
});

describe("#4516 — POST /api/v1/tasks aceita Bearer com `mcp:write`", () => {
  const CORPO = { title: "Ligar de volta para a Ana" };

  it("token com `mcp:read` e SEM `mcp:write` → 403, handler não roda", async () => {
    tokenOk(["mcp:read"]);
    const { POST } = await import("./route");

    const res = await POST(
      req("POST", "/api/v1/tasks", CORPO, { authorization: "Bearer dsk_a_b" }),
    );

    expect(res.status).toBe(403);
    expect(criarTarefaHandler).not.toHaveBeenCalled();
  });

  it("token só com `tasks:write` → 403: o escopo da rota é `mcp:write`", async () => {
    tokenOk(["tasks:write"]);
    const { POST } = await import("./route");

    const res = await POST(
      req("POST", "/api/v1/tasks", CORPO, { authorization: "Bearer dsk_a_b" }),
    );

    expect(res.status).toBe(403);
    expect(criarTarefaHandler).not.toHaveBeenCalled();
  });

  it("token com `mcp:write` e Idempotency-Key → 201, chave e procedência chegam ao handler", async () => {
    tokenOk(["mcp:write"]);
    const { POST } = await import("./route");

    const res = await POST(
      req("POST", "/api/v1/tasks", CORPO, {
        authorization: "Bearer dsk_a_b",
        "Idempotency-Key": CHAVE,
      }),
    );

    expect(res.status).toBe(201);
    expect(vi.mocked(criarTarefaHandler).mock.calls[0]?.[1]).toMatchObject({
      organization_id: ORG_ID,
      idempotencyKey: CHAVE,
      apiTokenId: "tok-4516",
    });
  });

  it("Idempotency-Key que não é UUID → 400, antes de qualquer escrita", async () => {
    tokenOk(["mcp:write"]);
    const { POST } = await import("./route");

    const res = await POST(
      req("POST", "/api/v1/tasks", CORPO, {
        authorization: "Bearer dsk_a_b",
        "Idempotency-Key": "nao-e-uuid",
      }),
    );

    expect(res.status).toBe(400);
    expect(criarTarefaHandler).not.toHaveBeenCalled();
  });

  it("token sem escopo de escrita não passa nem com sessão inválida na mesma requisição", async () => {
    // O caminho do Bearer é EXCLUSIVO: se o token está presente, quem decide é
    // ele. Um cookie esquecido no cliente não pode rebaixar a checagem.
    tokenOk(["mcp:read"]);
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: fail("unauthenticated", "Auth required.", 401, {}),
    } as never);
    const { POST } = await import("./route");

    const res = await POST(
      req("POST", "/api/v1/tasks", CORPO, { authorization: "Bearer dsk_a_b" }),
    );

    expect(res.status).toBe(403);
    expect(requireRole).not.toHaveBeenCalled();
  });

  it("Bearer inválido → 401, nenhuma chamada ao handler", async () => {
    vi.mocked(validateBearerToken).mockRejectedValue(
      new McpAuthError(-32001, 401, "Token not recognized."),
    );
    const { POST } = await import("./route");

    const res = await POST(
      req("POST", "/api/v1/tasks", CORPO, { authorization: "Bearer dsk_x_y" }),
    );

    expect(res.status).toBe(401);
    expect(criarTarefaHandler).not.toHaveBeenCalled();
  });
});

/**
 * APAGAR POR TOKEN É PAPEL DE GERÊNCIA (#4516).
 *
 * A régua vem da Spec 33/R2 e da decisão da fatia 5 (#4391): apagar recurso da
 * organização por token é `manager`, mesmo que a escrita de rotina baste `agent`.
 * Sem esta prova, baixar `tokenRole` para `agent` não deixaria nenhum vermelho.
 */
describe("#4516 — DELETE /api/v1/tasks/[id] exige token `manager`", () => {
  const ID = "55555555-4516-4555-8555-555555555555";

  function tokenCom(role: "agent" | "manager"): void {
    vi.mocked(validateBearerToken).mockResolvedValue({
      organizationId: ORG_ID,
      role: role as never,
      actor: { type: "api_token", id: "tok-4516", role: role as never },
      apiTokenId: "tok-4516",
      scopes: ["mcp:write"],
    });
  }

  it("token `agent` com `mcp:write` → 403, e nada é apagado", async () => {
    tokenCom("agent");
    const { DELETE } = await import("./[id]/route");

    const res = await DELETE(
      req("DELETE", `/api/v1/tasks/${ID}`, undefined, { authorization: "Bearer dsk_a_b" }),
      { params: Promise.resolve({ id: ID }) },
    );

    expect(res.status).toBe(403);
    expect(excluirTarefaHandler).not.toHaveBeenCalled();
  });

  it("token `manager` com `mcp:write` → 200", async () => {
    tokenCom("manager");
    const { DELETE } = await import("./[id]/route");

    const res = await DELETE(
      req("DELETE", `/api/v1/tasks/${ID}`, undefined, { authorization: "Bearer dsk_a_b" }),
      { params: Promise.resolve({ id: ID }) },
    );

    expect(res.status).toBe(200);
    expect(vi.mocked(excluirTarefaHandler).mock.calls[0]?.[1]).toMatchObject({
      organization_id: ORG_ID,
      apiTokenId: "tok-4516",
    });
  });
});

/**
 * ⭐ SEM ESTAS LINHAS O BEARER NUNCA CHEGA À ROTA.
 *
 * `proxy.ts` roda ANTES de qualquer handler e só reconhece cookie: um Bearer
 * válido recebia `401 unauthenticated` do proxy, e a rota — com autenticação
 * dupla perfeita — nunca era executada. É o mesmo modo de falha medido em
 * `/api/v1/contacts` (#3417) e em `/api/v1/agenda/agendamentos`.
 */
describe("#4516 — os caminhos de tarefa são alcançáveis sem cookie (proxy)", () => {
  const ID = "55555555-4516-4555-8555-555555555555";

  it("a coleção e o item estão na lista de caminhos que o proxy não decide", () => {
    expect(isPublicPath("/api/v1/tasks")).toBe(true);
    expect(isPublicPath(`/api/v1/tasks/${ID}`)).toBe(true);
  });

  it("nada mais nasce público de carona", () => {
    // O segmento do id é FORMA DE UUID, e a âncora fecha o caminho: um irmão
    // futuro (`/api/v1/tasks/export`, `/api/v1/tasks/<id>/comentarios`) não é
    // "público" sem alguém decidir isso.
    expect(isPublicPath("/api/v1/tasks/export")).toBe(false);
    expect(isPublicPath(`/api/v1/tasks/${ID}/comentarios`)).toBe(false);
    expect(isPublicPath("/api/v1/tasks/")).toBe(false);
  });
});
