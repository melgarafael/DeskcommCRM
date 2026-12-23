/**
 * QUANDO O ACESSO NÃO PÔDE SER CONFERIDO, A RESPOSTA DIZ O QUE FAZER.
 *
 * Antes de qualquer ferramenta, o `/api/mcp` confere o token. Se essa
 * conferência não pôde ser feita por falha nossa (a leitura do token não
 * respondeu, o cliente do banco não se construiu), quem chama precisa saber
 * duas coisas: que o token dele não foi recusado e que vale tentar de novo. O
 * detalhe técnico é de quem administra, e fica no log, na mesma linha que o
 * `request_id` que a resposta devolve em `X-Request-Id`.
 *
 * Mede pela rota de verdade (`POST /api/mcp`) com a validação de verdade
 * (`validateBearerToken`): só o banco é dublê. A mesma validação serve às
 * rotas da API que aceitam token; o último bloco mede por elas.
 *
 *     pnpm vitest run tests/unit/mcp-acesso-nao-validado-diz-o-que-fazer.test.ts
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const logSpy = vi.hoisted(() => vi.fn());
/** O que a leitura de `api_tokens` devolve, ou o erro que construir o cliente lança. */
const banco = vi.hoisted(() => ({ resposta: { data: null, error: null } as unknown, lanca: null as Error | null }));

vi.mock("@/lib/logger", () => ({ logger: { error: logSpy, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    if (banco.lanca) throw banco.lanca;
    const c: Record<string, unknown> = {};
    c.select = () => c;
    c.eq = () => c;
    c.maybeSingle = async () => banco.resposta;
    return { from: () => c };
  },
}));
// O teto de tentativas lê cabeçalhos do pedido do Next; aqui ele só precisa deixar passar.
vi.mock("@/lib/auth/rate-limit", () => ({
  tokenFailureLimited: async () => false,
  registrarFalhaDeToken: async () => {},
}));
// A rota não chega ao servidor nestes casos: o dublê só evita carregar as ferramentas.
vi.mock("@/lib/mcp/server", () => ({ createMcpServer: vi.fn() }));

const { POST } = await import("@/app/api/mcp/route");

const DETALHE = "detalhe tecnico do teste 9c1e, linha 7";
const ORIENTACAO = "Could not validate access right now. Try again in a moment.";

async function chamar() {
  const resposta = await POST(
    new Request("http://crm.local/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer dsk_abcd_tokendoteste", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }) as never,
  );
  const cabecalhos = [...resposta.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n");
  const corpo = await resposta.text();
  return { resposta, cabecalhos, corpo, erro: (JSON.parse(corpo) as { error: { code: number; message: string } }).error };
}

/** A linha de log que guarda o detalhe técnico. */
const linhaDoDetalhe = () =>
  logSpy.mock.calls.map((c) => c[1] as Record<string, unknown>).find((ctx) => String(ctx?.error).includes(DETALHE));

beforeEach(() => {
  logSpy.mockClear();
  banco.resposta = { data: null, error: null };
  banco.lanca = null;
});

describe("POST /api/mcp — a conferência do acesso não pôde ser feita", () => {
  it("a leitura do token falha: 500 com a orientação, e o detalhe no log com o request_id", async () => {
    banco.resposta = { data: null, error: { message: DETALHE, code: "57014" } };

    const { resposta, cabecalhos, corpo, erro } = await chamar();

    // Status e formato de sempre; só a frase é outra.
    expect(resposta.status).toBe(500);
    expect(erro).toEqual({ code: -32603, message: ORIENTACAO });
    expect(corpo).not.toContain(DETALHE);
    expect(cabecalhos).not.toContain(DETALHE);
    // O detalhe está no log, achável pelo id que a resposta devolve.
    const requestId = resposta.headers.get("X-Request-Id");
    expect(requestId).toBeTruthy();
    expect(linhaDoDetalhe()).toMatchObject({ request_id: requestId, error: DETALHE, code: "57014" });
  });

  it("a validação lança por outro motivo: a mesma orientação, e o detalhe no log com o request_id", async () => {
    banco.lanca = new TypeError(DETALHE);

    const { resposta, cabecalhos, corpo, erro } = await chamar();

    expect(resposta.status).toBe(500);
    expect(erro).toEqual({ code: -32603, message: ORIENTACAO });
    expect(corpo).not.toContain(DETALHE);
    expect(cabecalhos).not.toContain(DETALHE);
    expect(linhaDoDetalhe()).toMatchObject({ request_id: resposta.headers.get("X-Request-Id"), error: DETALHE });
  });

  it("CONTROLE: token que não existe segue recusado com a frase de sempre, sem linha de falha", async () => {
    const { resposta, erro } = await chamar();

    expect(resposta.status).toBe(401);
    expect(erro).toEqual({ code: -32001, message: "Token not recognized." });
    expect(logSpy).not.toHaveBeenCalled();
  });
});

describe("rotas da API que aceitam token — a conferência do acesso não pôde ser feita", () => {
  const pedido = (url: string) => new NextRequest(url, { headers: { authorization: "Bearer dsk_abcd_tokendoteste" } });

  it("autenticação por sessão OU token: 500 com a orientação, e o detalhe no log com o request_id do pedido", async () => {
    banco.resposta = { data: null, error: { message: DETALHE, code: "57014" } };
    const { resolveAuthDual } = await import("@/lib/api/auth-dual");

    const auth = await resolveAuthDual(pedido("http://crm.local/api/v1/leads"), {
      requestId: "req-da-api-1",
      resource: "leads",
      role: "viewer",
      scope: "leads:read",
    });

    expect(auth.ok).toBe(false);
    if (auth.ok) return;
    expect(auth.response.status).toBe(500);
    const corpo = await auth.response.text();
    expect(corpo).toContain(ORIENTACAO);
    expect(corpo).not.toContain(DETALHE);
    expect(linhaDoDetalhe()).toMatchObject({ request_id: "req-da-api-1", error: DETALHE, code: "57014" });
  });

  it("GET /api/v1/contacts: a mesma resposta, e o log leva o id que a resposta devolve", async () => {
    banco.resposta = { data: null, error: { message: DETALHE, code: "57014" } };
    const { GET } = await import("@/app/api/v1/contacts/route");

    const resposta = await GET(pedido("http://crm.local/api/v1/contacts"));

    expect(resposta.status).toBe(500);
    const corpo = await resposta.text();
    expect(corpo).toContain(ORIENTACAO);
    expect(corpo).not.toContain(DETALHE);
    const requestId = resposta.headers.get("X-Request-Id");
    expect(requestId).toBeTruthy();
    expect(linhaDoDetalhe()).toMatchObject({ request_id: requestId, error: DETALHE });
  });
});
