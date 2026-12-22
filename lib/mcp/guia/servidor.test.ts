/**
 * O MANUAL CHEGA A QUEM CONECTA — medido pelo protocolo, não pelo handler.
 *
 * O bilhete só existe para o cliente se sair no `initialize`, e o tópico
 * inexistente só é erro para o cliente se voltar com `isError`. As duas coisas
 * são do invólucro de `lib/mcp/server.ts`, então o teste liga um cliente MCP de
 * verdade ao servidor (transporte em memória), como
 * `tests/unit/mcp-servidor-recusa-nao-e-sucesso.test.ts`.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auditSpy = vi.fn();
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: (e: unknown) => auditSpy(e) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/mcp/tools", () => ({ allTools: [] }));

const { createMcpServer } = await import("@/lib/mcp/server");
const { INSTRUCOES } = await import("./index");

async function conectar(scopes: string[] = ["mcp:read"]) {
  const server = createMcpServer(
    {
      organizationId: "00000000-0000-4000-8000-000000000001",
      role: "agent",
      actor: { type: "user", id: "00000000-0000-4000-8000-000000000002" },
      apiTokenId: "tok",
      scopes,
    },
    "req-1",
  );
  const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
  await server.connect(doServidor);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(doCliente);
  return client;
}

type Resultado = { isError?: boolean; content: Array<{ type: string; text: string }>; structuredContent?: unknown };

beforeEach(() => auditSpy.mockClear());
afterEach(() => vi.unstubAllEnvs());

describe("servidor MCP — o manual chega na conexão", () => {
  it("o initialize devolve o bilhete, igual à constante, e a versão da imagem", async () => {
    vi.stubEnv("APP_VERSION", "9.8.7");
    const client = await conectar();
    expect(client.getInstructions()).toBe(INSTRUCOES);
    expect(client.getServerVersion()?.version).toBe("9.8.7");
    await client.close();
  });

  it("crm_get_guide aparece na lista, como leitura", async () => {
    const client = await conectar();
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "crm_get_guide")?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    await client.close();
  });

  it("o índice volta como resultado normal e a leitura é auditada", async () => {
    const client = await conectar();
    const r = (await client.callTool({ name: "crm_get_guide", arguments: {} })) as Resultado;
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as { roteiros: unknown[] }).roteiros.length).toBeGreaterThan(0);
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({ toolName: "crm_get_guide", success: true }));
    await client.close();
  });

  it("tópico inexistente volta com isError, texto legível, e é auditado como falha", async () => {
    const client = await conectar();
    const r = (await client.callTool({ name: "crm_get_guide", arguments: { topico: "nao-existe" } })) as Resultado;
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toMatch(/^roteiro_nao_encontrado/);
    expect(r.content[0]?.text).toContain("inventario");
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "crm_get_guide",
        success: false,
        args: { topico: "nao-existe" },
        errorMessage: expect.stringContaining("roteiro_nao_encontrado"),
      }),
    );
    await client.close();
  });

  it("chave sem o escopo de leitura é recusada, como em qualquer ferramenta", async () => {
    const client = await conectar(["mcp:write"]);
    const r = (await client.callTool({ name: "crm_get_guide", arguments: {} })) as Resultado;
    expect(r.isError).toBe(true);
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({ toolName: "crm_get_guide", success: false }));
    await client.close();
  });
});
