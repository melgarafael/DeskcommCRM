import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { env } from "@/lib/env";
import { MODULOS_OPCIONAIS } from "@/lib/instalacao/modulos";
import type * as Guia from "@/lib/mcp/guia";
import type * as Ferramentas from "@/lib/mcp/tools";
import { CAPACIDADES_DA_ORGANIZACAO } from "@/lib/organizacao/capacidades";

/**
 * ARGUMENTO QUE A FERRAMENTA NÃO DECLARA NÃO É MAIS IGNORADO EM SILÊNCIO.
 *
 * Medido com agente real pela rota MCP: `crm_count_leads` com `created_after` e
 * `periodo`, `crm_list_leads` com filtro de data e `crm_list_at_risk_leads` com
 * `pipeline_id` devolveram o total de sempre, sem erro. O agente pediu "este
 * mês", recebeu o histórico inteiro e contou ao dono como se fosse o mês.
 *
 * A causa não estava em ferramenta nenhuma: o SDK valida ANTES de chamar o
 * nosso código e DESCARTA a chave que o esquema não declara. E a recusa que ele
 * já fazia (valor inválido em campo declarado) voltava sem passar pela nossa
 * auditoria nem pelo teto. Por isso este arquivo varre o CATÁLOGO INTEIRO pelo
 * servidor de verdade, em vez de conferir as três ferramentas da medição.
 *
 * A régua de "nada que funcionava deixou de funcionar" é o SDK SOZINHO, com a
 * forma crua de cada ferramenta: é exatamente o que o servidor fazia até aqui.
 */
const auditSpy = vi.fn();
const tetoSpy = vi.fn(async (..._a: unknown[]): Promise<void> => undefined);
const feitas = vi.hoisted(() => ({ lista: [] as Array<{ nome: string; args: unknown }> }));
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: (e: unknown) => auditSpy(e) }));
vi.mock("@/lib/mcp/rate-limit", () => ({
  verificarTetoMcp: (...a: unknown[]) => tetoSpy(...a),
  // O teto próprio de uma ferramenta (o relatório do funil tem um) vem depois do papel.
  verificarTetoDaFerramenta: async () => {},
}));
// A conversa existe: a escrita que a recebe por id é conferida antes do handler.
vi.mock("@/lib/supabase/admin", () => {
  const conversa = { select: () => conversa, eq: () => conversa, maybeSingle: async () => ({ data: { id: "conversa" }, error: null }) };
  return { createAdminClient: () => ({ from: () => conversa }) };
});
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
// O catálogo é o de VERDADE — nomes, esquemas, papéis e escopos. Só o handler
// é trocado: o que se mede aqui acontece antes dele. Os três dublês do fim
// existem para os casos que nenhuma ferramenta de hoje tem: declarar uma chave
// homônima às que o cliente injeta, lançar de dentro da validação, e um campo
// aberto com valor tipado.
vi.mock("@/lib/mcp/tools", async (original) => {
  const real = await original<typeof Ferramentas>();
  const duble = { description: "dublê do teste", category: "read", requiresRole: "viewer", requiresScope: "mcp:read" };
  const dubles = [
    { ...duble, name: "teste_declara_action", inputSchema: { action: z.enum(["abrir", "fechar"]), nota: z.string().optional() } },
    {
      ...duble,
      name: "teste_refine_que_lanca",
      inputSchema: {
        a: z.string().refine(() => {
          throw new Error("boom-interno");
        }),
      },
    },
    {
      ...duble,
      name: "teste_aninhado",
      inputSchema: {
        cfg: z.strictObject({ modo: z.string().optional() }).optional(),
        itens: z.array(z.strictObject({ n: z.number() })).optional(),
        livre: z.record(z.string(), z.number()).optional(),
      },
    },
  ];
  return {
    ...real,
    allTools: [...real.allTools, ...dubles].map((t) => ({
      ...t,
      motivoDoVazio: undefined,
      handler: async (args: unknown) => {
        feitas.lista.push({ nome: t.name, args });
        return { feito_no_teste: true };
      },
    })),
  };
});

// O manual (`crm_get_guide`) é servido pelo mesmo laço, de fora de `allTools`:
// entra na varredura com o mesmo dublê de handler das demais.
vi.mock("@/lib/mcp/guia", async (importOriginal) => {
  const real = await importOriginal<typeof Guia>();
  return {
    ...real,
    crmGetGuide: {
      ...real.crmGetGuide,
      motivoDoVazio: undefined,
      handler: async (args: unknown) => {
        feitas.lista.push({ nome: real.crmGetGuide.name, args });
        return { feito_no_teste: true };
      },
    },
  };
});

const { createMcpServer } = await import("@/lib/mcp/server");
const { allTools } = await import("@/lib/mcp/tools");
const { crmGetGuide } = await import("@/lib/mcp/guia");
const { catalogEntry } = await import("@/lib/mcp/tools/catalogo");
/**
 * Tudo o que o servidor de fora publica com argumento estrito: o catálogo, menos o que só
 * existe no turno do agente, e o manual. As duas do Protocolo DeskLabs ficam à parte: o
 * protocolo manda ignorar campo desconhecido (`mcp-protocolo-desklabs.test.ts` confere).
 */
const servidas = [...allTools.filter((t) => !catalogEntry(t.name)?.apenasNoTurno), crmGetGuide as unknown as (typeof allTools)[number]];

const AUTH = {
  organizationId: "00000000-0000-4000-8000-00000000000a",
  role: "admin" as const,
  actor: { type: "api_token" as const, id: "tok", role: "admin" as const },
  apiTokenId: "tok",
  // Com os escopos de configuração: a varredura chama o catálogo inteiro.
  scopes: ["mcp:read", "mcp:write", "config:read", "config:write"],
};
const UUID = "00000000-0000-4000-8000-000000000009";
const INVENTADO = "argumento_que_nao_existe";
const VALOR = "VALOR-QUE-NAO-PODE-VOLTAR";
const PREFIXO = "MCP error -32602: Input validation error: Invalid arguments for tool";

type Resposta = { isError: boolean; texto: string };

async function ligar(server: McpServer): Promise<Client> {
  const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
  await server.connect(doServidor);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(doCliente);
  return client;
}

/** `args` ausente = a chamada vai SEM o campo `arguments`. */
async function chamar(
  client: Client,
  name: string,
  args?: Record<string, unknown>,
  meta?: Record<string, unknown>,
): Promise<Resposta> {
  const r = (await client.callTool({ name, ...(args ? { arguments: args } : {}), ...(meta ? { _meta: meta } : {}) })) as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  return { isError: r.isError === true, texto: r.content[0]?.text ?? "" };
}

function linhaDeAuditoria(): Record<string, unknown> {
  expect(auditSpy).toHaveBeenCalledOnce();
  return auditSpy.mock.calls[0]?.[0] as Record<string, unknown>;
}

let cliente: Client;
let soOSdk: Client;

beforeAll(async () => {
  cliente = await ligar(createMcpServer(AUTH, "req-1", MODULOS_OPCIONAIS, CAPACIDADES_DA_ORGANIZACAO));
  const referencia = new McpServer({ name: "so-o-sdk", version: "0" });
  for (const t of servidas) {
    referencia.registerTool(t.name, { description: t.description, inputSchema: t.inputSchema }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
  }
  soOSdk = await ligar(referencia);
});

afterAll(async () => {
  await cliente.close();
  await soOSdk.close();
});

beforeEach(() => {
  auditSpy.mockReset();
  tetoSpy.mockClear();
  feitas.lista.length = 0;
});

afterEach(() => {
  env.MCP_UNKNOWN_ARGUMENTS = "";
});

describe("servidor MCP público — o catálogo inteiro", () => {
  it("a varredura alcança TODA ferramenta do catálogo, e nenhuma declara o argumento inventado", async () => {
    const publicadas = (await cliente.listTools()).tools.map((t) => t.name).sort();
    expect(publicadas).toEqual([...servidas.map((t) => t.name), "desklabs_get_manifest", "desklabs_get_receipt"].sort());
    expect(publicadas.length).toBeGreaterThan(50);
    // Cobrar o cliente só existe dentro do atendimento (ADR-0009): de fora, nem aparece.
    expect(allTools.map((t) => t.name).filter((n) => !publicadas.includes(n))).toEqual(["crm_solicitar_pagamento"]);
    expect(servidas.filter((t) => INVENTADO in t.inputSchema)).toEqual([]);
  });

  it("argumento inventado é recusado em toda ferramenta: com `isError`, o nome dele, os nomes aceitos e linha de falha na auditoria", async () => {
    const falhas: string[] = [];
    for (const t of servidas) {
      auditSpy.mockClear();
      feitas.lista.length = 0;
      const r = await chamar(cliente, t.name, { [INVENTADO]: VALOR });
      const linha = auditSpy.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
      const defeitos = [
        r.isError ? null : "sem isError",
        r.texto.includes(INVENTADO) ? null : "a mensagem não nomeia o argumento",
        Object.keys(t.inputSchema).every((nome) => r.texto.includes(nome)) ? null : "a mensagem não diz o que a ferramenta aceita",
        r.texto.includes(VALOR) ? "o VALOR recebido voltou na mensagem" : null,
        feitas.lista.length === 0 ? null : "a ferramenta rodou",
        auditSpy.mock.calls.length === 1 ? null : `${auditSpy.mock.calls.length} linha(s) de auditoria`,
        linha?.success === false ? null : "a auditoria não gravou falha",
        JSON.stringify(auditSpy.mock.calls).includes(VALOR) ? "o VALOR recebido foi para a auditoria" : null,
      ].filter((d) => d !== null);
      if (defeitos.length > 0) falhas.push(`${t.name}: ${defeitos.join("; ")}`);
    }
    expect(falhas).toEqual([]);
  });

  it("sem argumento a mais a validação é a de antes, em toda ferramenta: `{}` passa onde passava, e onde não passava a recusa tem o MESMO texto", async () => {
    const falhas: string[] = [];
    let passavam = 0;
    for (const t of servidas) {
      feitas.lista.length = 0;
      const antes = await chamar(soOSdk, t.name, {});
      const depois = await chamar(cliente, t.name, {});
      if (antes.isError) {
        if (!depois.isError || depois.texto !== antes.texto) {
          falhas.push(`${t.name}: a recusa mudou — era «${antes.texto}», é «${depois.texto}»`);
        }
        continue;
      }
      passavam++;
      if (depois.isError) falhas.push(`${t.name}: chamada legítima passou a ser recusada — «${depois.texto}»`);
      // O que chega à ferramenta é o que o SDK entregava: defaults aplicados,
      // nada a mais, nada a menos.
      const esperado = JSON.stringify(z.object(t.inputSchema).parse({}));
      const recebido = JSON.stringify(feitas.lista[0]?.args);
      if (feitas.lista.length !== 1 || recebido !== esperado) {
        falhas.push(`${t.name}: a ferramenta recebeu ${recebido}, e o SDK entregava ${esperado}`);
      }
    }
    expect(falhas).toEqual([]);
    // Controle: a varredura não pode ser verde por nenhuma chamada passar.
    expect(passavam).toBeGreaterThan(20);
    expect(passavam).toBeLessThan(servidas.length);
  });

  it("o esquema PUBLICADO de cada ferramenta (`tools/list`) é o mesmo que o SDK publica da forma crua", async () => {
    const nosso = new Map((await cliente.listTools()).tools.map((t) => [t.name, t.inputSchema]));
    for (const t of (await soOSdk.listTools()).tools) {
      expect(nosso.get(t.name), t.name).toEqual(t.inputSchema);
    }
  });

  it("ferramenta que não existe: a mesma resposta que o SDK dava", async () => {
    const antes = await chamar(soOSdk, "crm_nao_existe", {});
    expect(antes.isError).toBe(true);
    expect(await chamar(cliente, "crm_nao_existe", {})).toEqual(antes);
  });
});

describe("servidor MCP público — argumento que a ferramenta não declara", () => {
  it("o caso medido: `crm_count_leads` com `periodo` e `created_after` é recusada, e a mensagem basta para corrigir a chamada", async () => {
    const r = await chamar(cliente, "crm_count_leads", { status: "open", periodo: VALOR, created_after: "2026-12-01" });

    expect(r).toEqual({
      isError: true,
      texto:
        `${PREFIXO} crm_count_leads: unknown argument(s): periodo, created_after. ` +
        "This tool accepts: pipeline_id, stage_id, status, por_etapa.",
    });
    expect(feitas.lista).toEqual([]);
  });

  it("a recusa deixa linha de FALHA na auditoria, só com o nome do campo e o tipo do problema", async () => {
    await chamar(cliente, "crm_count_leads", { status: "open", periodo: VALOR });

    expect(linhaDeAuditoria()).toMatchObject({
      toolName: "crm_count_leads",
      success: false,
      errorMessage: "argumento_desconhecido",
      desfecho: "recusa",
      motivo: "argumento_desconhecido",
      args: { recusados: [{ campo: "periodo", problema: "unrecognized_keys" }] },
    });
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(VALOR);
    // Nem o valor do campo VÁLIDO da mesma chamada: a chamada não foi validada.
    expect(JSON.stringify(linhaDeAuditoria().args)).not.toContain("open");
  });

  it("nome de argumento que não tem forma de nome não volta na mensagem nem vai para a auditoria", async () => {
    const frase = "uma frase inteira, com espaços";
    const r = await chamar(cliente, "crm_count_leads", { [frase]: 1, outro_campo: 2 });

    expect(r.isError).toBe(true);
    expect(r.texto).toContain("unknown argument(s): outro_campo (+1 not shown). This tool accepts:");
    expect(r.texto).not.toContain("frase inteira");
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain("frase inteira");
    expect(linhaDeAuditoria().args).toEqual({
      recusados: [
        { campo: "outro_campo", problema: "unrecognized_keys" },
        { campo: "(não mostrado)", problema: "unrecognized_keys", quantos: 1 },
      ],
    });
  });

  it("ferramenta sem argumento nenhum diz isso", async () => {
    const semArgumento = allTools.find((t) => Object.keys(t.inputSchema).length === 0);
    expect(semArgumento).toBeDefined();
    const r = await chamar(cliente, semArgumento!.name, { [INVENTADO]: 1 });
    expect(r.texto).toBe(
      `${PREFIXO} ${semArgumento!.name}: unknown argument(s): ${INVENTADO}. This tool accepts no arguments.`,
    );
  });

  it("a chamada recusada conta no teto como as demais, e o teto estourado responde antes dela", async () => {
    await chamar(cliente, "crm_count_leads", { periodo: VALOR });
    expect(tetoSpy).toHaveBeenCalledOnce();

    auditSpy.mockClear();
    tetoSpy.mockRejectedValueOnce(new Error("teto_estourado"));
    const r = await chamar(cliente, "crm_count_leads", { periodo: VALOR });
    expect(r).toEqual({ isError: true, texto: "teto_estourado" });
    expect(linhaDeAuditoria()).toMatchObject({ success: false, errorMessage: "teto_estourado" });
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(VALOR);
  });
});

describe("servidor MCP público — valor inválido em campo declarado", () => {
  it("o caso medido: o texto da recusa é o que já saía, e agora ela deixa linha na auditoria", async () => {
    const r = await chamar(cliente, "crm_list_at_risk_leads", { limit: 201 });

    // Literal da medição (resposta 0087 da bancada), não do código.
    expect(r).toEqual({
      isError: true,
      texto:
        "MCP error -32602: Input validation error: Invalid arguments for tool crm_list_at_risk_leads: " +
        "Too big: expected number to be <=200 at limit",
    });
    expect(feitas.lista).toEqual([]);
    expect(tetoSpy).toHaveBeenCalledOnce();
    expect(linhaDeAuditoria()).toMatchObject({
      toolName: "crm_list_at_risk_leads",
      success: false,
      errorMessage: "argumento_invalido",
      desfecho: "recusa",
      motivo: "argumento_invalido",
      args: { recusados: [{ campo: "limit", problema: "too_big" }] },
    });
  });

  it("valor inválido não vai para a auditoria", async () => {
    await chamar(cliente, "crm_count_leads", { pipeline_id: VALOR });
    expect(linhaDeAuditoria().args).toEqual({ recusados: [{ campo: "pipeline_id", problema: "invalid_format" }] });
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(VALOR);
  });

  it("desconhecido e inválido na mesma chamada: os dois aparecem, e o motivo é o desconhecido", async () => {
    const r = await chamar(cliente, "crm_list_at_risk_leads", { limit: 201, pipeline_id: UUID });

    expect(r.texto).toBe(
      `${PREFIXO} crm_list_at_risk_leads: unknown argument(s): pipeline_id. This tool accepts: limit, min_hours.\n` +
        "Too big: expected number to be <=200 at limit",
    );
    expect(linhaDeAuditoria()).toMatchObject({ motivo: "argumento_desconhecido" });
    expect((linhaDeAuditoria().args as { recusados: unknown[] }).recusados).toHaveLength(2);
  });
});

describe("servidor MCP público — o que continua passando", () => {
  it("chamada válida chega à ferramenta e é auditada como sucesso, com os argumentos de sempre", async () => {
    const r = await chamar(cliente, "crm_count_leads", { status: "open" });

    expect(r.isError).toBe(false);
    expect(feitas.lista).toEqual([{ nome: "crm_count_leads", args: { status: "open" } }]);
    expect(linhaDeAuditoria()).toMatchObject({ success: true, args: { status: "open" } });
  });

  it("`_meta` do protocolo viaja FORA de `arguments` e não é confundido com argumento", async () => {
    const r = await chamar(cliente, "crm_count_leads", { status: "open" }, { progressToken: "p-1", "exemplo.com/rastro": "x" });

    expect(r.isError).toBe(false);
    expect(feitas.lista).toEqual([{ nome: "crm_count_leads", args: { status: "open" } }]);
  });

  it("campo que a ferramenta declara ABERTO de propósito (`z.record`) segue aceitando a chave que o dono inventou", async () => {
    const campos = { "Tamanho do terreno": "360 m²", chave_do_dono: 3 };
    const r = await chamar(cliente, "crm_update_lead", { lead_id: UUID, custom_fields: campos });

    expect(r.isError, r.texto).toBe(false);
    expect(feitas.lista).toEqual([{ nome: "crm_update_lead", args: { lead_id: UUID, custom_fields: campos } }]);
  });
});

/**
 * O nó de agente do n8n põe estas quatro chaves em `arguments` de TODA chamada,
 * e quem usa o n8n não tem como desligar. Descartá-las antes de validar é o que
 * mantém essas instalações funcionando depois da recusa do argumento a mais.
 */
describe("servidor MCP público — chaves que o cliente injeta por conta própria", () => {
  const DO_CLIENTE = { sessionId: "sess-1", action: "sendMessage", chatInput: VALOR, toolCallId: "call_1" };
  const UMA_A_UMA = Object.entries(DO_CLIENTE);

  it.each(UMA_A_UMA)("`%s` sozinha: a chamada passa, a ferramenta não a recebe e não há linha de falha", async (chave, valor) => {
    const r = await chamar(cliente, "crm_count_leads", { [chave]: valor });

    expect(r.isError, r.texto).toBe(false);
    expect(feitas.lista).toEqual([{ nome: "crm_count_leads", args: {} }]);
    expect(linhaDeAuditoria()).toMatchObject({ success: true, args: {} });
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(VALOR);
  });

  it.each(UMA_A_UMA)("`%s` junto de argumento válido: só o válido chega à ferramenta", async (chave, valor) => {
    const r = await chamar(cliente, "crm_count_leads", { status: "open", [chave]: valor });

    expect(r.isError, r.texto).toBe(false);
    expect(feitas.lista).toEqual([{ nome: "crm_count_leads", args: { status: "open" } }]);
    expect(linhaDeAuditoria()).toMatchObject({ success: true, args: { status: "open" } });
  });

  it("as quatro juntas, sem e com argumento válido", async () => {
    expect((await chamar(cliente, "crm_count_leads", { ...DO_CLIENTE })).isError).toBe(false);
    expect((await chamar(cliente, "crm_count_leads", { ...DO_CLIENTE, status: "won" })).isError).toBe(false);
    expect(feitas.lista).toEqual([
      { nome: "crm_count_leads", args: {} },
      { nome: "crm_count_leads", args: { status: "won" } },
    ]);
  });

  it("junto de um argumento que NÃO existe: a recusa fala só do que não existe", async () => {
    const r = await chamar(cliente, "crm_count_leads", { ...DO_CLIENTE, periodo: "mes" });

    expect(r).toEqual({
      isError: true,
      texto: `${PREFIXO} crm_count_leads: unknown argument(s): periodo. This tool accepts: pipeline_id, stage_id, status, por_etapa.`,
    });
    expect(linhaDeAuditoria().args).toEqual({ recusados: [{ campo: "periodo", problema: "unrecognized_keys" }] });
  });

  it("a lista é de nomes exatos: outra grafia é argumento desconhecido", async () => {
    const r = await chamar(cliente, "crm_count_leads", { sessionid: "s", ToolCallId: "c" });
    expect(r.texto).toContain("unknown argument(s): sessionid, ToolCallId.");
  });

  it("ferramenta que DECLARA uma dessas chaves: vale o esquema dela, e nada é descartado", async () => {
    const aceita = await chamar(cliente, "teste_declara_action", { action: "abrir", sessionId: "sess-1" });
    expect(aceita.isError, aceita.texto).toBe(false);
    expect(feitas.lista).toEqual([{ nome: "teste_declara_action", args: { action: "abrir" } }]);

    // O valor que o cliente injeta em `action` NÃO some: a ferramenta declara a
    // chave, então ele é conferido — e recusado — pelo esquema dela.
    auditSpy.mockClear();
    const recusada = await chamar(cliente, "teste_declara_action", { action: "sendMessage" });
    expect(recusada).toEqual({
      isError: true,
      texto: `${PREFIXO} teste_declara_action: Invalid option: expected one of "abrir"|"fechar" at action`,
    });
    expect(linhaDeAuditoria()).toMatchObject({ motivo: "argumento_invalido" });
  });
});

describe("servidor MCP público — a válvula MCP_UNKNOWN_ARGUMENTS", () => {
  it.each(["ignore", " Ignore "])("`%s`: o argumento desconhecido volta a ser descartado em silêncio", async (valor) => {
    env.MCP_UNKNOWN_ARGUMENTS = valor;
    const r = await chamar(cliente, "crm_count_leads", { status: "open", periodo: VALOR });

    expect(r.isError, r.texto).toBe(false);
    expect(feitas.lista).toEqual([{ nome: "crm_count_leads", args: { status: "open" } }]);
    expect(linhaDeAuditoria()).toMatchObject({ success: true, args: { status: "open" } });
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(VALOR);
  });

  it("`ignore`: valor INVÁLIDO segue recusado, auditado e contado no teto", async () => {
    env.MCP_UNKNOWN_ARGUMENTS = "ignore";
    const r = await chamar(cliente, "crm_list_at_risk_leads", { limit: 201, pipeline_id: UUID });

    expect(r).toEqual({
      isError: true,
      texto: `${PREFIXO} crm_list_at_risk_leads: Too big: expected number to be <=200 at limit`,
    });
    expect(feitas.lista).toEqual([]);
    expect(tetoSpy).toHaveBeenCalledOnce();
    expect(linhaDeAuditoria()).toMatchObject({
      success: false,
      motivo: "argumento_invalido",
      args: { recusados: [{ campo: "limit", problema: "too_big" }] },
    });
  });

  it.each(["", "reject", "REJECT", "ignorar", "true"])("`%s`: recusa (só `ignore` desliga)", async (valor) => {
    env.MCP_UNKNOWN_ARGUMENTS = valor;
    const r = await chamar(cliente, "crm_count_leads", { periodo: VALOR });

    expect(r.isError).toBe(true);
    expect(feitas.lista).toEqual([]);
  });
});

describe("servidor MCP público — exceção não vira erro do protocolo", () => {
  it("lançada de dentro da VALIDAÇÃO: sai como `isError`, com linha de falha", async () => {
    const r = await chamar(cliente, "teste_refine_que_lanca", { a: "x" });

    expect(r).toEqual({ isError: true, texto: "boom-interno" });
    expect(feitas.lista).toEqual([]);
    expect(linhaDeAuditoria()).toMatchObject({
      toolName: "teste_refine_que_lanca",
      success: false,
      errorMessage: "boom-interno",
      args: {},
    });
  });

  it("nem a auditoria que falha escapa", async () => {
    auditSpy.mockImplementation(() => {
      throw new Error("auditoria fora do ar");
    });
    const r = await chamar(cliente, "crm_count_leads", {});

    expect(r).toEqual({ isError: true, texto: "unknown_error" });
  });
});

/**
 * Nome é texto de quem chamou — o de chave em qualquer profundidade, o de
 * caminho e o de ferramenta. Só volta o que tem forma de nome, dentro do teto.
 */
describe("servidor MCP público — nome que volta na resposta", () => {
  const FRASE = "uma frase inteira, com espaços";

  it("chave desconhecida ANINHADA passa pelo mesmo filtro da raiz", async () => {
    const r = await chamar(cliente, "teste_aninhado", { cfg: { [FRASE]: 1, extra_com_nome: 2 } });

    expect(r).toEqual({
      isError: true,
      texto: `${PREFIXO} teste_aninhado: Unrecognized keys: "extra_com_nome" (+1 not shown) at cfg`,
    });
    expect(linhaDeAuditoria()).toMatchObject({
      motivo: "argumento_invalido",
      args: { recusados: [{ campo: "cfg", problema: "unrecognized_keys" }] },
    });
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain("frase inteira");
  });

  it("chave aninhada e caminho por lista, quando são nomes do esquema: o MESMO texto que o SDK dava", async () => {
    for (const args of [{ cfg: { extra_com_nome: 2 } }, { itens: [{ n: 1 }, { n: "x" }] }, { itens: [{ n: 1, sobra: 2 }] }]) {
      const antes = await chamar(soOSdk, "teste_aninhado", args);
      expect(antes.isError, JSON.stringify(args)).toBe(true);
      expect(await chamar(cliente, "teste_aninhado", args)).toEqual(antes);
    }
  });

  it("o teto de 20 vale para a chave aninhada", async () => {
    const muitas = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`sobra_${i}`, i]));
    const r = await chamar(cliente, "teste_aninhado", { cfg: muitas });

    expect(r.texto).toContain('"sobra_19" (+5 not shown) at cfg');
    expect(r.texto).not.toContain("sobra_20");
  });

  it("caminho só sai até onde é chave do esquema: a chave que o chamador pôs num campo aberto fica de fora", async () => {
    const r = await chamar(cliente, "teste_aninhado", { livre: { [FRASE]: "x" } });

    expect(r).toEqual({
      isError: true,
      texto: `${PREFIXO} teste_aninhado: Invalid input: expected number, received string at livre`,
    });
  });

  it("a válvula `ignore` não afrouxa o filtro da chave aninhada", async () => {
    env.MCP_UNKNOWN_ARGUMENTS = "ignore";
    const r = await chamar(cliente, "teste_aninhado", { cfg: { [FRASE]: 1 } });

    expect(r).toEqual({ isError: true, texto: `${PREFIXO} teste_aninhado: Unrecognized key: (+1 not shown) at cfg` });
  });

  it("os dois tetos da raiz: 20 nomes, 64 caracteres", async () => {
    const com64 = "a".repeat(64);
    const com65 = "b".repeat(65);
    const r1 = await chamar(cliente, "crm_count_leads", { [com64]: 1, [com65]: 2 });
    expect(r1.texto).toContain(`unknown argument(s): ${com64} (+1 not shown). This tool accepts:`);

    auditSpy.mockClear();
    const muitas = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`sobra_${i}`, i]));
    const r2 = await chamar(cliente, "crm_count_leads", muitas);
    expect(r2.texto).toContain("sobra_19 (+5 not shown). This tool accepts:");
    expect(r2.texto).not.toContain("sobra_20");
    const { recusados } = linhaDeAuditoria().args as { recusados: Array<{ campo: string; quantos?: number }> };
    expect(recusados).toHaveLength(21);
    expect(recusados.at(-1)).toEqual({ campo: "(não mostrado)", problema: "unrecognized_keys", quantos: 5 });
  });

  it("todas as chaves sem forma de nome: nenhuma volta", async () => {
    const r = await chamar(cliente, "crm_count_leads", { "a b": 1, "c d": 2 });

    expect(r.texto).toBe(
      `${PREFIXO} crm_count_leads: unknown argument(s): (+2 not shown). This tool accepts: pipeline_id, stage_id, status, por_etapa.`,
    );
    expect(linhaDeAuditoria().args).toEqual({
      recusados: [{ campo: "(não mostrado)", problema: "unrecognized_keys", quantos: 2 }],
    });
  });

  it("nome de FERRAMENTA sem forma de nome não é ecoado", async () => {
    expect(await chamar(cliente, "uma frase inteira, com espaços", {})).toEqual({
      isError: true,
      texto: "MCP error -32602: Tool not found",
    });
    expect(await chamar(cliente, "c".repeat(65), {})).toEqual({ isError: true, texto: "MCP error -32602: Tool not found" });
  });
});

describe("servidor MCP público — chamada legítima chega à ferramenta como chegava", () => {
  it("sem o campo `arguments`: vale como `{}`, com os defaults", async () => {
    expect((await chamar(cliente, "crm_count_leads")).isError).toBe(false);
    expect((await chamar(cliente, "crm_list_at_risk_leads")).isError).toBe(false);
    expect(feitas.lista).toEqual([
      { nome: "crm_count_leads", args: {} },
      { nome: "crm_list_at_risk_leads", args: { limit: 50 } },
    ]);
  });

  // Uma por família, COM valores: default, `trim`, lista de objetos, objeto
  // estrito aninhado com default, campo aberto. O esperado não é escrito à mão:
  // é o que `z.object(shape)` — a validação de antes — entrega para a mesma
  // entrada, e o SDK sozinho tem de aceitá-la.
  const ID = "3f2b8c1e-7a4d-4e9b-9c1a-5d6e7f8a9b0c";
  const VALIDAS: Array<[string, Record<string, unknown>]> = [
    ["crm_count_leads", { status: "won", por_etapa: false }],
    ["crm_list_leads", { status: "open", limit: 5 }],
    ["crm_list_at_risk_leads", { min_hours: 12 }],
    ["crm_search_knowledge", { pergunta: "  prazo de entrega  " }],
    ["crm_search_contacts", { query: "maria" }],
    ["crm_update_lead", { lead_id: ID, tags_adicionar: ["vip"], custom_fields: { "Tamanho do terreno": "360 m²" } }],
    [
      "crm_request_human_handoff",
      {
        conversation_id: ID,
        reason: "pediu para falar com uma pessoa",
        o_que_tentei: [{ o_que: "ofereci o horário de terça", desfecho: "recusou" }, { o_que: "ofereci quinta" }],
        metadata: { origem: "teste", tentativas: 2 },
      },
    ],
    ["crm_create_stage", { pipeline_id: ID, name: "Proposta enviada" }],
    ["crm_list_automation_runs", { rule_id: ID, limit: 100 }],
    ["crm_schedule_followup", { contact_id: ID, in_hours: 24, reason: "aguardando o orçamento", promise: "retorno amanhã" }],
    ["crm_create_task", { title: "Ligar para a Maria", due_date: "2027-01-10T12:00:00Z", priority: "high" }],
    ["crm_set_ignored_device_messages", { channel_session_id: ID, ignorar: [{ texto: "mensagem automática" }] }],
  ];

  it.each(VALIDAS)("%s", async (nome, args) => {
    const tool = allTools.find((t) => t.name === nome);
    expect(tool, nome).toBeDefined();
    const esperado = z.object(tool!.inputSchema).parse(args);

    expect((await chamar(soOSdk, nome, args)).isError).toBe(false);
    const r = await chamar(cliente, nome, args);

    expect(r.isError, r.texto).toBe(false);
    expect(feitas.lista).toEqual([{ nome, args: esperado }]);
  });

  it("a amostra cobre default, `trim` e objeto aninhado de verdade", () => {
    const entregue = (nome: string) =>
      z.object(allTools.find((t) => t.name === nome)!.inputSchema).parse(VALIDAS.find(([n]) => n === nome)![1]);
    expect(entregue("crm_list_at_risk_leads")).toEqual({ limit: 50, min_hours: 12 });
    expect(entregue("crm_search_knowledge")).toEqual({ pergunta: "prazo de entrega", quantidade: 5 });
    expect(entregue("crm_set_ignored_device_messages")).toMatchObject({ ignorar: [{ texto: "mensagem automática", modo: "contem" }] });
  });
});

describe("servidor MCP público — filtro com id que não aponta para registro", () => {
  it.each([
    ["crm_list_conversations", "contact_id"],
    ["crm_list_leads", "owner_user_id"],
    ["crm_count_leads", "pipeline_id"],
  ])("%s com %s de aterro é recusada com o que fazer, sem rodar", async (ferramenta, campo) => {
    const r = await chamar(cliente, ferramenta, { [campo]: "00000000-0000-0000-0000-000000000000" });

    expect(r.isError).toBe(true);
    expect(r.texto).toContain(campo);
    expect(r.texto).toContain("não envie o campo");
    expect(feitas.lista).toEqual([]);
    expect(linhaDeAuditoria()).toMatchObject({
      toolName: ferramenta,
      success: false,
      desfecho: "recusa",
      motivo: "filtro_sem_registro",
    });
  });
});
