// @vitest-environment node
/**
 * #2486 — ferramenta externa genérica (API HTTP) configurável por organização.
 *
 * O servidor HTTP deste arquivo é um socket de verdade em `127.0.0.1`: é a
 * única forma de provar que a URL montada, o método, o cabeçalho com o segredo
 * e o corpo saem no fio — e que o segredo não volta no resultado nem no audit.
 * A guarda anti-SSRF continua valendo no default; o stub local só é alcançado
 * pela junta de teste (`fetch` injetado), como nas remotas MCP.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const auditSpy = vi.fn();
vi.mock("@/lib/audit", () => ({ audit: (e: unknown) => auditSpy(e) }));

vi.hoisted(() => {
  process.env.AI_CRED_AES_KEY = "iBc1Z2gYaAH4rEHs1dHQ2dvNQ6t4OfrdE1/Y6OSvtZY=";
});

import { pickToolsFromMcp } from "@/lib/ai/runtime/tools";
import type { McpAuthResult } from "@/lib/mcp/auth";
import type { McpContext } from "@/lib/mcp/types";

import { abrirSegredoHttp, cifrarSegredoHttp } from "./cifra";
import { executarFerramentaHttp } from "./execucao";
import { definirFerramentasHttp } from "./ferramentas";
import { escolhasHttpExternas, toolIdHttpExterno } from "./ids";
import { criarFerramentaHttpSchema } from "./schemas";
import type { DefinicaoFerramentaHttp } from "./tipos";

const ORG = "bcc12320-f555-4fef-8d90-38a0ac5950e0";
const SEGREDO = "segredo-super-secreto-do-erp-2486";

let servidor: Server;
let base = "";
let chamadas: Array<{
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}> = [];

beforeAll(async () => {
  servidor = createServer((req, res) => {
    let corpo = "";
    req.on("data", (pedaco: Buffer) => {
      corpo += pedaco.toString("utf8");
    });
    req.on("end", () => {
      const url = req.url ?? "";
      chamadas.push({
        method: req.method ?? "",
        url,
        headers: req.headers,
        body: corpo,
      });
      if (url.startsWith("/pedidos")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            pedido: 42,
            eco_autorizacao: req.headers.authorization ?? null,
            eco_chave: req.headers["x-api-key"] ?? null,
            corpo_recebido: corpo,
          }),
        );
        return;
      }
      if (url.startsWith("/erro")) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ mensagem: "falha do legado", segredo: SEGREDO }));
        return;
      }
      if (url.startsWith("/redireciona")) {
        res.writeHead(302, { Location: `${base}/interno` });
        res.end();
        return;
      }
      if (url.startsWith("/grande")) {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("x".repeat(2000));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
  const endereco = servidor.address() as AddressInfo;
  base = `http://127.0.0.1:${endereco.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => servidor.close(() => resolve()));
});

beforeEach(() => {
  chamadas = [];
  auditSpy.mockClear();
});

function definicao(baseUrl: string, extra: Partial<DefinicaoFerramentaHttp> = {}): DefinicaoFerramentaHttp {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    organizationId: ORG,
    slug: "loja_pedidos",
    description: "Consulta um pedido no sistema da loja",
    method: "GET",
    urlTemplate: `${baseUrl}/pedidos/{id}?telefone={telefone}`,
    params: [
      { nome: "id", tipo: "string", obrigatorio: true, local: "path" },
      { nome: "telefone", tipo: "string", obrigatorio: false, local: "query" },
    ],
    authType: "bearer",
    authHeader: null,
    category: "read",
    timeoutMs: 5000,
    segredo: SEGREDO,
    ...extra,
  };
}

function validacao(extra: Record<string, unknown> = {}) {
  return criarFerramentaHttpSchema.safeParse({
    slug: "loja_pedidos",
    description: "Consulta pedidos da loja",
    method: "GET",
    url_template: "https://api.exemplo.com.br/pedidos/{id}",
    params: [{ nome: "id", tipo: "string", obrigatorio: true, local: "path" }],
    auth_type: "bearer",
    secret: SEGREDO,
    ...extra,
  });
}

describe("cadastro/validação da ferramenta externa HTTP (#2486)", () => {
  it("aceita URL pública com variável no caminho e segredo bearer", () => {
    const parsed = validacao();
    expect(parsed.success).toBe(true);
  });

  it("recusa esquema descontrolado, literal privado e variável no host", () => {
    expect(validacao({ url_template: "file:///etc/passwd" }).success).toBe(false);
    expect(validacao({ url_template: "http://127.0.0.1/x" }).success).toBe(false);
    expect(validacao({ url_template: "http://169.254.169.254/latest/meta-data/" }).success).toBe(false);
    expect(validacao({ url_template: "https://{host}/pedidos/{id}" }).success).toBe(false);
  });

  it("recusa placeholder não declarado, parâmetro de caminho ausente e corpo em GET", () => {
    expect(
      validacao({
        url_template: "https://api.exemplo.com.br/pedidos/{id}?x={outro}",
      }).success,
    ).toBe(false);
    expect(
      validacao({
        url_template: "https://api.exemplo.com.br/pedidos",
      }).success,
    ).toBe(false);
    expect(
      validacao({
        params: [{ nome: "id", tipo: "string", obrigatorio: true, local: "body" }],
      }).success,
    ).toBe(false);
  });

  it("recusa combinações de autenticação incoerentes", () => {
    expect(validacao({ auth_type: "bearer", secret: undefined }).success).toBe(false);
    expect(validacao({ auth_type: "none", secret: SEGREDO }).success).toBe(false);
    expect(
      validacao({
        url_template: "https://api.exemplo.com.br/pedidos",
        params: [],
        auth_type: "api_key",
        auth_header: "Host",
        secret: SEGREDO,
      }).success,
    ).toBe(false);
  });

  it("cifra o segredo em AES-GCM e não o devolve quando a coluna falta", () => {
    const cifrado = cifrarSegredoHttp(SEGREDO);
    expect(cifrado.secret_encrypted).not.toContain(SEGREDO);
    expect(cifrado.secret_last4).toBe(SEGREDO.slice(-4));
    expect(abrirSegredoHttp({ ...cifrado })).toBe(SEGREDO);
    expect(abrirSegredoHttp({ ...cifrado, secret_tag: null })).toBeNull();
  });
});

describe("execução da ferramenta externa HTTP (#2486)", () => {
  it("chama o stub com path/query, Bearer no cabeçalho e devolve dado com aviso", async () => {
    const resposta = await executarFerramentaHttp(
      definicao(base),
      { id: "42", telefone: "+5511999999999" },
      { fetch },
    );
    expect(resposta.ok).toBe(true);
    expect(resposta.status).toBe(200);
    expect(resposta.aviso).toMatch(/dado|informação/i);
    const dados = resposta.dados as Record<string, unknown>;
    expect(dados.pedido).toBe(42);
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.method).toBe("GET");
    expect(chamadas[0]!.url).toBe("/pedidos/42?telefone=%2B5511999999999");
    expect(chamadas[0]!.headers.authorization).toBe(`Bearer ${SEGREDO}`);
    // O stub ecoou o Authorization; o segredo é redigido ANTES de virar dado.
    expect(dados.eco_autorizacao).toBe("Bearer [redacted]");
    expect(JSON.stringify(resposta)).not.toContain(SEGREDO);
  });

  it("manda API key em cabeçalho configurado e corpo JSON só com parâmetros de body", async () => {
    const def = definicao(`${base}/pedidos`, {
      method: "POST",
      urlTemplate: `${base}/pedidos`,
      params: [
        { nome: "observacao", tipo: "string", obrigatorio: true, local: "body" },
        { nome: "telefone", tipo: "string", obrigatorio: false, local: "query" },
      ],
      authType: "api_key",
      authHeader: "X-Api-Key",
    });
    const resposta = await executarFerramentaHttp(
      def,
      { observacao: "sem cebola", telefone: "+5511888888888" },
      { fetch },
    );
    expect(resposta.ok).toBe(true);
    expect(chamadas[0]!.method).toBe("POST");
    expect(chamadas[0]!.url).toBe("/pedidos?telefone=%2B5511888888888");
    expect(chamadas[0]!.headers["x-api-key"]).toBe(SEGREDO);
    expect(chamadas[0]!.body).toBe(JSON.stringify({ observacao: "sem cebola" }));
    expect(JSON.stringify(resposta)).not.toContain(SEGREDO);
  });

  it("erro externo volta como erro_externo sem vazar o segredo", async () => {
    const def = definicao(`${base}/erro`, {
      urlTemplate: `${base}/erro`,
      params: [],
    });
    const resposta = await executarFerramentaHttp(def, {}, { fetch });
    expect(resposta.erro).toBe("erro_externo");
    expect(resposta.status).toBe(500);
    expect(resposta.mensagem).toContain("500");
    expect(JSON.stringify(resposta)).not.toContain(SEGREDO);
  });

  it("redirecionamento não é seguido (não alcança /interno)", async () => {
    const def = definicao(`${base}/redireciona`, {
      urlTemplate: `${base}/redireciona`,
      params: [],
    });
    const resposta = await executarFerramentaHttp(def, {}, { fetch });
    expect(resposta.erro).toBe("redirecionamento_bloqueado");
    expect(chamadas.map((c) => c.url)).toEqual(["/redireciona"]);
  });

  it("resposta grande é truncada", async () => {
    const def = definicao(`${base}/grande`, {
      urlTemplate: `${base}/grande`,
      params: [],
      authType: "none",
      segredo: null,
    });
    const resposta = await executarFerramentaHttp(def, {}, { fetch, maxResponseBytes: 100 });
    expect(resposta.ok).toBe(true);
    expect(resposta.truncado).toBe(true);
    expect(String(resposta.texto).length).toBe(100);
  });

  it("sem a junta de teste, loopback e metadata são bloqueados antes de qualquer byte", async () => {
    for (const url of [`${base}/pedidos/1`, "http://169.254.169.254/latest/meta-data/"]) {
      const def = definicao(url, { urlTemplate: url, params: [] });
      const resposta = await executarFerramentaHttp(def, {});
      expect(resposta.erro).toBe("destino_bloqueado");
      expect(JSON.stringify(resposta)).not.toContain(SEGREDO);
    }
    expect(chamadas).toEqual([]);
  });
});

function bancoDeMentira() {
  const cadeia: Record<string, unknown> = {
    select: () => cadeia,
    eq: () => cadeia,
    maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
  };
  return { from: () => cadeia };
}

const auth = {
  organizationId: ORG,
  role: "ai_operator",
  actor: { type: "ai_agent", id: "ag-1", role: "ai_operator" },
  apiTokenId: "d7ba0e68-0000-4000-8000-000000000001",
  scopes: ["mcp:read", "mcp:write"],
} as unknown as McpAuthResult;

function contexto(): McpContext {
  return {
    organizationId: ORG,
    role: auth.role,
    actor: auth.actor,
    apiTokenId: auth.apiTokenId,
    requestId: "3f7c1e50-0000-4000-8000-000000000248",
    supabase: bancoDeMentira() as never,
  } as unknown as McpContext;
}

describe("o agente enxerga e chama a ferramenta externa HTTP (#2486)", () => {
  it("o id http_externo:<slug> é lido como escolha explícita", () => {
    expect(escolhasHttpExternas(["crm_search_products", toolIdHttpExterno("loja_pedidos")])).toEqual([
      "loja_pedidos",
    ]);
    expect(toolIdHttpExterno("loja_pedidos")).toBe("http_externo:loja_pedidos");
  });

  it("monta crm_ext_<slug>, chama o stub e audita a chamada com args redigidos", async () => {
    const def = definicao(`${base}/pedidos/{id}`, {
      urlTemplate: `${base}/pedidos/{id}`,
      params: [{ nome: "id", tipo: "string", obrigatorio: true, local: "path" }],
    });
    const supabase = bancoDeMentira();
    const montadas = pickToolsFromMcp({
      supabase: supabase as never,
      ctx: contexto(),
      auth,
      toolIds: ["crm_search_products", toolIdHttpExterno("loja_pedidos")],
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      ferramentasHttp: [def],
      ferramentasHttpFetch: fetch,
    });

    expect(Object.keys(montadas).sort()).toEqual(["crm_ext_loja_pedidos", "crm_search_products"]);
    const ferramenta = montadas.crm_ext_loja_pedidos as unknown as {
      execute: (a: unknown) => Promise<unknown>;
    };
    const resposta = await ferramenta.execute({ id: "42" });
    expect(resposta).toMatchObject({ ok: true, status: 200 });
    expect(JSON.stringify(resposta)).not.toContain(SEGREDO);

    await new Promise((resolve) => setTimeout(resolve, 0));
    const auditoria = auditSpy.mock.calls.at(-1)?.[0] as {
      action?: string;
      metadata?: Record<string, unknown>;
    };
    expect(auditoria.action).toBe("mcp.tool_called");
    expect(auditoria.metadata).toMatchObject({
      tool_name: "crm_ext_loja_pedidos",
      success: true,
      desfecho: "ok",
      conexao: "http_externo:loja_pedidos",
    });
    expect(JSON.stringify(auditoria)).not.toContain(SEGREDO);
    expect(auditoria.metadata?.args).toEqual({ id: "[redacted]" });
  });

  it("erro externo entra no audit como falha, não como sucesso", async () => {
    const def = definicao(`${base}/erro`, { urlTemplate: `${base}/erro`, params: [] });
    const supabase = bancoDeMentira();
    const montadas = pickToolsFromMcp({
      supabase: supabase as never,
      ctx: contexto(),
      auth,
      toolIds: [toolIdHttpExterno("loja_pedidos")],
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      ferramentasHttp: [def],
      ferramentasHttpFetch: fetch,
    });
    const ferramenta = montadas.crm_ext_loja_pedidos as unknown as {
      execute: (a: unknown) => Promise<unknown>;
    };
    const resposta = await ferramenta.execute({});
    expect(resposta).toMatchObject({ error: expect.stringContaining("sistema externo") });

    await new Promise((resolve) => setTimeout(resolve, 0));
    const auditoria = auditSpy.mock.calls.at(-1)?.[0] as { metadata?: Record<string, unknown> };
    expect(auditoria.metadata).toMatchObject({
      tool_name: "crm_ext_loja_pedidos",
      success: false,
      desfecho: "erro_externo",
    });
    expect(JSON.stringify(auditoria)).not.toContain(SEGREDO);
  });

  it("cadastrar sem escolher em tool_ids não monta nada; escrita é descartada em turno só-leitura", () => {
    const def = definicao(`${base}/pedidos/{id}`, {
      urlTemplate: `${base}/pedidos/{id}`,
      params: [{ nome: "id", tipo: "string", obrigatorio: true, local: "path" }],
      category: "write",
    });
    const supabase = bancoDeMentira();
    const semEscolha = pickToolsFromMcp({
      supabase: supabase as never,
      ctx: contexto(),
      auth,
      toolIds: ["crm_search_products"],
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      ferramentasHttp: [def],
    });
    expect(Object.keys(semEscolha)).toEqual(["crm_search_products"]);

    const soLeitura = pickToolsFromMcp({
      supabase: supabase as never,
      ctx: contexto(),
      auth,
      toolIds: [toolIdHttpExterno("loja_pedidos")],
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      ferramentasHttp: [def],
      remotasSoLeitura: true,
    });
    expect(soLeitura.crm_ext_loja_pedidos).toBeUndefined();
  });

  it("nome que colide com ferramenta já montada é descartado (o compilado vence)", () => {
    const def = definicao(base, { slug: "loja_pedidos" });
    const montadas = definirFerramentasHttp(
      [def],
      new Set(["crm_ext_loja_pedidos"]),
      ["loja_pedidos"],
      { fetch },
    );
    expect(montadas).toEqual([]);
  });
});
