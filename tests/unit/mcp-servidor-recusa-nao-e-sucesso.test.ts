import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { recusaDaChamada, type RecusaDaChamada } from "@/lib/mcp/desfecho-da-chamada";

/**
 * PELA ROTA MCP EXTERNA, RECUSA SEM EFEITO NÃO É `success: true` (#4343).
 *
 * Medido na prova do #3328: `crm_create_lead` recusou com `sem_destino` pela
 * rota MCP real, nenhum negócio nasceu, e a linha de `api_audit_log` gravou
 * `success: true`. A trilha afirmava uma mutação que não aconteceu.
 *
 * O caminho comum é o mesmo do ingresso do agente: `lib/mcp/desfecho-da-chamada.ts`.
 * A auditoria passa a gravar `success: false` com o CÓDIGO da recusa.
 */
const auditSpy = vi.fn();
const logSpy = vi.fn();
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: (e: unknown) => auditSpy(e) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({
  logger: { error: (...a: unknown[]) => logSpy(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

/**
 * `lancar` é o que o handler LANÇA, do jeito que veio — inclusive o que não é
 * `Error`. A bandeira `lanca` existe porque `undefined` também se lança.
 */
const resposta = vi.hoisted(() => ({ atual: {} as unknown, lanca: false, lancar: undefined as unknown }));
vi.mock("@/lib/mcp/tools", () => ({
  allTools: [
    {
      name: "crm_create_lead",
      description: "cria negócio",
      inputSchema: { pipeline_id: z.string().uuid() },
      category: "write",
      requiresRole: "agent",
      requiresScope: "mcp:write",
      handler: async () => {
        if (resposta.lanca) throw resposta.lancar;
        if (resposta.atual instanceof Error) throw resposta.atual;
        return resposta.atual;
      },
    },
  ],
}));

const { createMcpServer } = await import("@/lib/mcp/server");

async function chamar() {
  const server = createMcpServer(
    {
      organizationId: "00000000-0000-4000-8000-000000000001",
      role: "admin",
      actor: { type: "user", id: "00000000-0000-4000-8000-000000000002" },
      apiTokenId: "tok",
      scopes: ["mcp:write"],
    },
    "req-1",
  );
  const [cliente, servidor] = InMemoryTransport.createLinkedPair();
  await server.connect(servidor);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(cliente);
  const resultado = await client.callTool({
    name: "crm_create_lead",
    arguments: { pipeline_id: "00000000-0000-4000-8000-000000000009" },
  });
  await client.close();
  return resultado;
}

function lancar(valor: unknown) {
  resposta.lanca = true;
  resposta.lancar = valor;
}

beforeEach(() => {
  auditSpy.mockClear();
  logSpy.mockClear();
  resposta.atual = {};
  resposta.lanca = false;
  resposta.lancar = undefined;
});

describe("servidor MCP público — recusa sem efeito não é sucesso (#4343)", () => {
  it("`{ erro: 'sem_destino', mensagem }` é auditado como success:false, com o código", async () => {
    resposta.atual = {
      erro: "sem_destino",
      mensagem: "esta receita não aponta para nenhum funil — nenhum negócio foi criado.",
    };
    await chamar();

    expect(auditSpy).toHaveBeenCalledOnce();
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        errorMessage: expect.stringContaining("sem_destino"),
        desfecho: "recusa",
        motivo: "sem_destino",
      }),
    );
  });

  it("CONTROLE POSITIVO: negócio criado continua success:true e sem desfecho de recusa", async () => {
    resposta.atual = { lead: { id: "33333333-3333-4333-8333-333333333333" } };
    const resultado = await chamar();

    expect(auditSpy).toHaveBeenCalledOnce();
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(auditSpy.mock.lastCall?.[0]).not.toHaveProperty("desfecho");
    // Sucesso NÃO ganha a marca: quem trata `isError` como exceção só pode cair
    // nesse ramo quando a chamada recusou.
    expect(resultado).not.toHaveProperty("isError");
    expect(resultado.structuredContent).toEqual(resposta.atual);
  });
});

/**
 * A RECUSA VOLTA MARCADA — não só auditada.
 *
 * A régua já sabia (a linha de auditoria saía `success: false`), mas a resposta
 * era montada sem consultá-la, e o agente de fora contava ao dono que "deu
 * certo". O corpo NÃO muda: quem já lia `motivo`/`mensagem` em `content` ou em
 * `structuredContent` continua lendo o mesmo objeto.
 *
 * ⚠️ O DESFECHO INCERTO FICA DE FORA. `resultado_incerto: true` é "talvez tenha
 * sido feito" (o Amigo confirmou e a leitura local ainda não chegou): a marca
 * do protocolo é binária, e `isError` convidaria o cliente a REPETIR uma
 * escrita que pode ter acontecido. Ele continua auditado como não-sucesso.
 *
 * A tabela é `satisfies Record<origem, …>` DE PROPÓSITO: origem nova na régua
 * sem linha aqui reprova o typecheck, em vez de passar calada por uma lista
 * fixa. Quem acrescentar decide, na mesma hora, se ela leva a marca.
 */
const POR_ORIGEM = {
  erro: {
    marca: true,
    corpos: [{ erro: "sem_destino", mensagem: "esta receita não aponta para nenhum funil." }],
  },
  permitido: {
    marca: true,
    corpos: [{ permitido: false, motivo: "fora_do_escopo", mensagem: "este funil não é seu." }],
  },
  error: {
    marca: true,
    corpos: [{ error: "lead_not_found" }, { error: { code: "not_found", message: "negócio não encontrado" } }],
  },
  ok: {
    marca: true,
    corpos: [{ ok: false, motivo: "janela_fechada" }],
  },
  incerto: {
    marca: false,
    corpos: [
      { resultado_incerto: true, mensagem: "não sei se o pedido foi gravado." },
      // O formato do Amigo: casa com `error` E com `resultado_incerto` — o incerto vence.
      { error: "amigo_resultado_pendente", resultado_incerto: true, state: "confirmed", operation_id: "op-1" },
      // O formato da agenda: `<verbo>: false` + `motivo` + `resultado_incerto`.
      { marcado: false, motivo: "agenda_amigo_unconfirmed", resultado_incerto: true, provider: "amigo" },
    ],
  },
} satisfies Record<RecusaDaChamada["origem"], { marca: boolean; corpos: Array<Record<string, unknown>> }>;

const CASOS = Object.entries(POR_ORIGEM).flatMap(([origem, { marca, corpos }]) =>
  corpos.map((corpo) => ({ origem, marca, corpo, nome: `${origem}: ${JSON.stringify(corpo)}` })),
);

describe("servidor MCP público — a recusa volta marcada com isError, e o corpo é o de antes", () => {
  it.each(CASOS.filter((c) => c.marca))("$nome", async ({ origem, corpo }) => {
    // A linha só vale enquanto a régua disser que ela é recusa DESTA origem.
    expect(recusaDaChamada(corpo)?.origem).toBe(origem);
    resposta.atual = corpo;

    const resultado = await chamar();

    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: JSON.stringify(corpo) }]);
    expect(resultado.structuredContent).toEqual(corpo);
  });
});

describe("servidor MCP público — desfecho incerto NÃO leva a marca (repetir pode duplicar a escrita)", () => {
  it.each(CASOS.filter((c) => !c.marca))("$nome", async ({ origem, corpo }) => {
    expect(recusaDaChamada(corpo)?.origem).toBe(origem);
    resposta.atual = corpo;

    const resultado = await chamar();

    expect(resultado).not.toHaveProperty("isError");
    expect(resultado.content).toEqual([{ type: "text", text: JSON.stringify(corpo) }]);
    expect(resultado.structuredContent).toEqual(corpo);
    // A auditoria NÃO muda: incerto nunca foi sucesso.
    expect(auditSpy).toHaveBeenCalledOnce();
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, desfecho: "recusa", motivo: "resultado_incerto" }),
    );
  });
});

/**
 * O ERRO DO BANCO NÃO É `Error`.
 *
 * `if (error) throw error` com o retorno do supabase-js lança o objeto do
 * PostgREST (`{ code, message, details, hint }`). O laço respondia
 * `unknown_error` para tudo que não fosse `Error`: medido em
 * `crm_schedule_followup`, com `service_channel_not_found` no log do Postgres e
 * nenhuma linha no log do app.
 */
describe("servidor MCP público — erro-objeto do banco sai com o NOME, e só com ele", () => {
  it("`{ code, message: 'service_channel_not_found', details, hint }` devolve o nome, sem details nem hint", async () => {
    lancar({
      code: "P0002",
      message: "service_channel_not_found",
      details: 'Key (phone)=(+5511999990000) is not present in table "channel_sessions".',
      hint: "confira a constraint channel_sessions_org_fkey",
    });

    const resultado = await chamar();

    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: "service_channel_not_found" }]);
    const corpo = JSON.stringify(resultado);
    expect(corpo).not.toContain("unknown_error");
    expect(corpo).not.toContain("5511999990000");
    expect(corpo).not.toContain("channel_sessions");
    expect(corpo).not.toContain("confira a constraint");
    expect(auditSpy).toHaveBeenCalledOnce();
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, errorMessage: "service_channel_not_found" }),
    );
    // O log TAMBÉM é escrito quando o nome atravessa — não só quando ele é retido.
    expect(logSpy).toHaveBeenCalledOnce();
    expect(logSpy.mock.lastCall?.[1]).toEqual({
      tool_name: "crm_create_lead",
      organization_id: "00000000-0000-4000-8000-000000000001",
      request_id: "req-1",
      error: "service_channel_not_found",
      code: "P0002",
    });
  });

  it("`message` que é FRASE não atravessa: nem tabela, nem constraint, nem o valor da linha", async () => {
    lancar({
      code: "23505",
      message: 'duplicate key value violates unique constraint "contacts_org_phone_key"',
      details: "Key (organization_id, phone)=(00000000-0000-4000-8000-000000000001, +5511999990000) already exists.",
      hint: null,
    });

    const resultado = await chamar();

    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: "unknown_error" }]);
    const paraFora = JSON.stringify(resultado) + JSON.stringify(auditSpy.mock.calls);
    expect(paraFora).not.toContain("contacts_org_phone_key");
    expect(paraFora).not.toContain("duplicate key");
    expect(paraFora).not.toContain("5511999990000");
  });

  it("a falha vai para o log do servidor, com o id que a auditoria também grava — e sem details", async () => {
    lancar({
      code: "23505",
      message: 'duplicate key value violates unique constraint "contacts_org_phone_key"',
      details: "Key (organization_id, phone)=(00000000-0000-4000-8000-000000000001, +5511999990000) already exists.",
      hint: "veja a tabela contacts",
    });

    await chamar();

    expect(logSpy).toHaveBeenCalledOnce();
    expect(logSpy.mock.lastCall?.[1]).toEqual({
      tool_name: "crm_create_lead",
      organization_id: "00000000-0000-4000-8000-000000000001",
      request_id: "req-1",
      error: 'duplicate key value violates unique constraint "contacts_org_phone_key"',
      code: "23505",
    });
    const log = JSON.stringify(logSpy.mock.calls);
    expect(log).not.toContain("5511999990000");
    expect(log).not.toContain("veja a tabela");
  });

  /**
   * SÓ OBJETO COM `message` DE TEXTO VIRA NOME. `throw null`, `throw undefined`
   * (ou `Promise.reject()` sem motivo), booleano, número e string solta não são
   * nome de erro nenhum: `String(null)` é `"null"`, que TEM forma de nome e
   * atravessaria disfarçado — para a resposta e para a auditoria.
   */
  it.each([
    ["null", null],
    ["undefined", undefined],
    ["true", true],
    ["42", 42],
    ['a string "timeout"', "timeout"],
    ["objeto sem message", { code: "P0002" }],
    ["objeto com message que não é texto", { message: 404 }],
  ])("lançar %s sai como unknown_error, na resposta E na auditoria", async (_nome, valor) => {
    lancar(valor);

    const resultado = await chamar();

    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: "unknown_error" }]);
    expect(auditSpy).toHaveBeenCalledOnce();
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({ success: false, errorMessage: "unknown_error" }));
    // Continua indo para o log: é o único lugar que diz o que foi lançado.
    expect(logSpy).toHaveBeenCalledOnce();
  });

  it("CONTROLE: `Error` de verdade segue como era — a mensagem INTEIRA, e nenhuma linha de log nova", async () => {
    // Uma FRASE, de propósito: `lead_not_found` tem forma de nome e passaria
    // igual se alguém aplicasse o filtro de nome também a este ramo.
    lancar(new Error("o negócio 42 não existe mais."));

    const resultado = await chamar();

    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: "o negócio 42 não existe mais." }]);
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, errorMessage: "o negócio 42 não existe mais." }),
    );
    expect(logSpy).not.toHaveBeenCalled();
  });
});
