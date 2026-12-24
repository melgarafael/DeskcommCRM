import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, FalhaExplicada } from "@/lib/api/types";

/**
 * O `ApiError` DE STATUS 500 OU MAIOR QUE A FERRAMENTA LANÇA SAI COMO ORIENTAÇÃO.
 *
 * Três ferramentas de teste, uma de cada categoria, chamadas pelo servidor de
 * verdade e, a de escrita, também pelo turno do assistente. O handler lança o
 * que o caso mandar:
 *
 *   - `ApiError` de 500 para cima: a resposta e a auditoria trazem uma das duas
 *     frases de `mensagemDaExcecao`, com o `request_id`; a mensagem do erro está
 *     no log, uma vez, na linha com o nome da ferramenta. Na leitura a frase é
 *     a de tentar de novo; nas outras categorias, a de conferir antes de
 *     repetir. Nenhuma das duas diz de quem é a causa.
 *   - `ApiError` abaixo de 500, `FalhaExplicada`, `Error` comum e o que não é
 *     `Error`: como eram.
 */
// Sem aspas nem barra: o texto tem de ser achável igual dentro de um JSON.
const DETALHE = "detalhe tecnico do teste 9c1e, linha 77";
const REQUEST_ID = "req-5xx-1";
const ORG = "00000000-0000-4000-8000-000000000001";
const LEITURA = "crm_get_lead";
const ESCRITA = "crm_confirm_appointment";
const PASSAGEM = "crm_request_human_handoff";
const LINHA_DA_REGRA = "[mcp] a ferramenta não concluiu";
const FRASE_DE_LEITURA = `não foi possível concluir agora. Tente de novo em instantes; se repetir, informe o request_id ${REQUEST_ID} a quem administra a instalação (o detalhe fica no log do servidor).`;
const FRASE_DAS_OUTRAS = `não foi possível concluir. Daqui não dá para saber se algo foi gravado: antes de repetir, confira o que ficou gravado, para não gravar em dobro. Se repetir, informe o request_id ${REQUEST_ID} a quem administra a instalação (o detalhe fica no log do servidor).`;

const auditSpy = vi.fn();
const logSpy = vi.fn();
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: (e: unknown) => auditSpy(e) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({
  logger: { error: (...a: unknown[]) => logSpy(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

/** O que o handler das três ferramentas lança, do jeito que veio. */
const handler = vi.hoisted(() => ({ lancar: undefined as unknown }));
vi.mock("@/lib/mcp/tools", () => {
  const ferramenta = (name: string, category: "read" | "write" | "handoff") => ({
    name,
    description: "ferramenta de teste",
    inputSchema: {},
    category,
    requiresRole: "agent",
    requiresScope: category === "read" ? "mcp:read" : "mcp:write",
    handler: async () => {
      throw handler.lancar;
    },
  });
  const allTools = [
    ferramenta("crm_get_lead", "read"),
    ferramenta("crm_confirm_appointment", "write"),
    ferramenta("crm_request_human_handoff", "handoff"),
  ];
  return { allTools, getToolByName: (nome: string) => allTools.find((f) => f.name === nome) };
});

const { pickToolsFromMcp } = await import("@/lib/ai/runtime/tools");
const { falhaInterna, mensagemDaExcecao } = await import("@/lib/mcp/falha-interna");
const { createMcpServer } = await import("@/lib/mcp/server");

async function chamar(name: string) {
  const server = createMcpServer(
    {
      organizationId: ORG,
      role: "admin",
      actor: { type: "user", id: "00000000-0000-4000-8000-000000000002" },
      apiTokenId: "tok",
      scopes: ["mcp:read", "mcp:write"],
    },
    REQUEST_ID,
  );
  const [cliente, servidor] = InMemoryTransport.createLinkedPair();
  await server.connect(servidor);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(cliente);
  const resultado = await client.callTool({ name, arguments: {} });
  await client.close();
  return resultado;
}

/** Chamada pelo turno do assistente, como o turno monta a ferramenta. */
async function chamarPeloTurno(nome: string) {
  const ator = { type: "ai_agent", id: "ag-1", role: "ai_operator" };
  const ferramentas = pickToolsFromMcp({
    toolIds: [nome],
    auth: { organizationId: ORG, role: "ai_operator", scopes: ["mcp:read", "mcp:write"], actor: ator, apiTokenId: "tok" },
    ctx: { organizationId: ORG, role: "ai_operator", actor: ator, apiTokenId: "tok", requestId: REQUEST_ID, supabase: {} },
    supabase: {},
    pipelineIds: [],
    handoffToolEnabled: false,
    handoffSignal: { triggered: false },
  } as never);
  return ferramentas[nome]!.execute!({}, { toolCallId: "c1", messages: [] } as never);
}

const textoDe = (resultado: Awaited<ReturnType<typeof chamar>>) =>
  (resultado.content as Array<{ text: string }>)[0]!.text;

/** As linhas de log que `falhaInterna` escreve. */
const linhasDaRegra = () => logSpy.mock.calls.filter((c) => c[0] === LINHA_DA_REGRA).map((c) => c[1]);

/** Resposta e auditoria com o mesmo texto, sem o detalhe; o detalhe no log, uma vez, com a ferramenta e o id. */
function esperaOrientacao(resultado: Awaited<ReturnType<typeof chamar>>, ferramenta: string, code: string) {
  expect(resultado.isError).toBe(true);
  const texto = textoDe(resultado);
  expect(texto).toContain(REQUEST_ID);
  expect(texto).not.toContain(DETALHE);
  expect(auditSpy).toHaveBeenCalledOnce();
  expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ toolName: ferramenta, success: false, errorMessage: texto });
  expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(DETALHE);
  expect(logSpy).toHaveBeenCalledOnce();
  expect(linhasDaRegra()).toEqual([
    { onde: ferramenta, organization_id: ORG, request_id: REQUEST_ID, error: DETALHE, code },
  ]);
  return texto;
}

/** A mensagem que o handler escreveu, inteira, na resposta e na auditoria; nenhuma linha de log. */
async function esperaMensagemInteira(ferramenta: string, mensagem: string) {
  const resultado = await chamar(ferramenta);
  expect(resultado.isError).toBe(true);
  expect(resultado.content).toEqual([{ type: "text", text: mensagem }]);
  expect(auditSpy).toHaveBeenCalledOnce();
  expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ success: false, errorMessage: mensagem });
  expect(logSpy).not.toHaveBeenCalled();
}

beforeEach(() => {
  auditSpy.mockClear();
  logSpy.mockClear();
  handler.lancar = undefined;
});

describe("rota MCP — `ApiError` de status 500 ou maior lançado pela ferramenta", () => {
  it("LEITURA: a resposta e a auditoria trazem a frase de tentar de novo, e a mensagem do erro vai ao log", async () => {
    handler.lancar = new ApiError(500, "internal_error", undefined, REQUEST_ID, DETALHE);

    expect(esperaOrientacao(await chamar(LEITURA), LEITURA, "internal_error")).toBe(FRASE_DE_LEITURA);
  });

  it("ESCRITA: a frase diz que dali não dá para saber se algo foi gravado, e manda conferir antes de repetir", async () => {
    handler.lancar = new ApiError(500, "internal_error", undefined, REQUEST_ID, DETALHE);

    const texto = esperaOrientacao(await chamar(ESCRITA), ESCRITA, "internal_error");

    expect(texto).toBe(FRASE_DAS_OUTRAS);
    expect(texto).not.toMatch(/tente de novo em instantes/i);
    expect(texto).not.toContain("JÁ foi gravada");
  });

  it("PASSAGEM (`category: \"handoff\"`): a mesma frase da escrita", async () => {
    handler.lancar = new ApiError(500, "internal_error", undefined, REQUEST_ID, DETALHE);

    expect(esperaOrientacao(await chamar(PASSAGEM), PASSAGEM, "internal_error")).toBe(FRASE_DAS_OUTRAS);
  });

  it.each([
    [LEITURA, FRASE_DE_LEITURA],
    [ESCRITA, FRASE_DAS_OUTRAS],
    [PASSAGEM, FRASE_DAS_OUTRAS],
  ])("503 com frase, em %s: vale a mesma regra do 500", async (ferramenta, frase) => {
    handler.lancar = new ApiError(503, "upstream_unavailable", undefined, REQUEST_ID, DETALHE);

    expect(esperaOrientacao(await chamar(ferramenta), ferramenta, "upstream_unavailable")).toBe(frase);
  });

  it("503 sem mensagem: a mensagem do erro é o código, e é o código que sai", async () => {
    handler.lancar = new ApiError(503, "upstream_unavailable", undefined, REQUEST_ID);

    const resultado = await chamar(LEITURA);

    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: "upstream_unavailable" }]);
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ success: false, errorMessage: "upstream_unavailable" });
    expect(linhasDaRegra()).toEqual([
      {
        onde: LEITURA,
        organization_id: ORG,
        request_id: REQUEST_ID,
        error: "upstream_unavailable",
        code: "upstream_unavailable",
      },
    ]);
  });
});

describe("turno do assistente — `ApiError` de status 500 ou maior lançado pela ferramenta", () => {
  it("ESCRITA: o modelo recebe `{ error: <frase de conferir antes de repetir> }`, e a auditoria guarda o mesmo texto", async () => {
    handler.lancar = new ApiError(500, "internal_error", undefined, REQUEST_ID, DETALHE);

    expect(await chamarPeloTurno(ESCRITA)).toEqual({ error: FRASE_DAS_OUTRAS });
    expect(auditSpy).toHaveBeenCalledOnce();
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ toolName: ESCRITA, success: false, errorMessage: FRASE_DAS_OUTRAS });
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(DETALHE);
    expect(linhasDaRegra()).toEqual([
      { onde: ESCRITA, organization_id: ORG, request_id: REQUEST_ID, error: DETALHE, code: "internal_error" },
    ]);
  });
});

describe("rota MCP — CONTROLES: o que sai com a própria mensagem", () => {
  it.each([
    [409, "state_conflict", "Alguém assumiu esta conversa agora — recarregue e tente de novo."],
    [422, "validation_failed", "O nome do negócio é obrigatório."],
    [404, "not_found", "Conversa não encontrada."],
  ])("`ApiError` %i com frase sai inteiro, sem linha de log", async (status, code, frase) => {
    handler.lancar = new ApiError(status, code, undefined, REQUEST_ID, frase);

    await esperaMensagemInteira(ESCRITA, frase);
  });

  it.each([
    [500, "internal_error", "Atendimento devolvido, mas o sinal de retomada do acompanhamento falhou — tente de novo."],
    [503, "numero_do_atendente_indisponivel", "Não foi possível conferir o número desta conversa. Nada foi enviado."],
  ])("`FalhaExplicada` %i sai inteira, sem linha de log", async (status, code, frase) => {
    handler.lancar = new FalhaExplicada(status, code, undefined, REQUEST_ID, frase);

    await esperaMensagemInteira(ESCRITA, frase);
  });

  it("`FalhaExplicada` continua sendo `ApiError`, com o mesmo nome, status, código e mensagem", () => {
    const erro = new FalhaExplicada(500, "internal_error", { erro: "x" }, REQUEST_ID, "A etapa continua no quadro.");

    expect(erro).toBeInstanceOf(ApiError);
    expect(erro.name).toBe("ApiError");
    expect(erro).toMatchObject({
      status: 500,
      code: "internal_error",
      details: { erro: "x" },
      requestId: REQUEST_ID,
      message: "A etapa continua no quadro.",
    });
  });

  it("`Error` comum com frase sai inteiro, sem linha de log", async () => {
    handler.lancar = new Error("o negócio 42 não existe mais.");

    await esperaMensagemInteira(LEITURA, "o negócio 42 não existe mais.");
    auditSpy.mockClear();
    await esperaMensagemInteira(ESCRITA, "o negócio 42 não existe mais.");
  });

  it("o que não é `Error` segue como era: o nome atravessa, a frase vira `unknown_error`, e a linha de log é a de sempre", async () => {
    handler.lancar = { code: "P0002", message: "service_channel_not_found" };
    expect((await chamar(ESCRITA)).content).toEqual([{ type: "text", text: "service_channel_not_found" }]);

    handler.lancar = { code: "23505", message: DETALHE };
    expect((await chamar(ESCRITA)).content).toEqual([{ type: "text", text: "unknown_error" }]);

    expect(logSpy.mock.calls.map((c) => c[0])).toEqual([
      "[mcp] a ferramenta lançou um erro que não é Error",
      "[mcp] a ferramenta lançou um erro que não é Error",
    ]);
  });
});

describe("mensagemDaExcecao — as duas frases, e o que sai com a própria mensagem", () => {
  const ctx = { organizationId: ORG, requestId: REQUEST_ID };

  it.each([
    ["read", FRASE_DE_LEITURA],
    ["write", FRASE_DAS_OUTRAS],
    ["handoff", FRASE_DAS_OUTRAS],
  ] as const)("category %s: a frase não diz de quem é a causa, e a mensagem do erro vai ao log uma vez", (category, frase) => {
    const erro = new ApiError(500, "internal_error", undefined, REQUEST_ID, DETALHE);

    const texto = mensagemDaExcecao(ctx, { name: "x", category }, erro);

    expect(texto).toBe(frase);
    expect(texto).not.toMatch(/motivo|seu pedido/);
    expect(linhasDaRegra()).toEqual([
      { onde: "x", organization_id: ORG, request_id: REQUEST_ID, error: DETALHE, code: "internal_error" },
    ]);
  });

  it.each(["read", "write", "handoff"] as const)(
    "category %s: mensagem com forma de nome sai como está, e também vai ao log",
    (category) => {
      const erro = new ApiError(500, "internal_error", undefined, REQUEST_ID, "assignee_not_eligible_member");

      expect(mensagemDaExcecao(ctx, { name: "x", category }, erro)).toBe("assignee_not_eligible_member");
      expect(linhasDaRegra()).toHaveLength(1);
      expect(linhasDaRegra()[0]).toMatchObject({ onde: "x", error: "assignee_not_eligible_member" });
    },
  );

  it("`FalhaExplicada`, `ApiError` abaixo de 500 e `Error` comum: a própria mensagem, sem linha de log", () => {
    const ferramenta = { name: "x", category: "write" } as const;

    expect(mensagemDaExcecao(ctx, ferramenta, new FalhaExplicada(500, "internal_error", undefined, REQUEST_ID, DETALHE))).toBe(DETALHE);
    expect(mensagemDaExcecao(ctx, ferramenta, new ApiError(499, "state_conflict", undefined, REQUEST_ID, DETALHE))).toBe(DETALHE);
    expect(mensagemDaExcecao(ctx, ferramenta, new Error(DETALHE))).toBe(DETALHE);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("as duas frases de `falhaInterna` seguem iguais", () => {
    expect(falhaInterna(ctx, "x", { message: DETALHE })).toBe(
      `não foi possível concluir agora, e o motivo não está no seu pedido. Tente de novo em instantes; se repetir, informe o request_id ${REQUEST_ID} a quem administra a instalação (o detalhe fica no log do servidor).`,
    );
    expect(falhaInterna(ctx, "x", { message: DETALHE }, "pt", true)).toBe(
      `não foi possível concluir, e o motivo não está no seu pedido. Parte da operação JÁ foi gravada: antes de repetir, confira o que ficou gravado, para não gravar em dobro. Para investigar, informe o request_id ${REQUEST_ID} a quem administra a instalação (o detalhe fica no log do servidor).`,
    );
  });
});
