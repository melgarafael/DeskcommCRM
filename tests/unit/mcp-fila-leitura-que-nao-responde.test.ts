import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Conversas from "@/lib/mcp/tools/conversations";
import type * as Governanca from "@/lib/mcp/tools/governance";

/**
 * PELA ROTA MCP, A LEITURA DA FILA QUE NÃO RESPONDE AVISA QUEM CHAMOU.
 *
 * As três ferramentas que leem a fila — `crm_get_queue_status`,
 * `crm_list_conversations` e `crm_get_conversation` — chamadas pelo servidor de
 * verdade, com a leitura da fila respondendo de três jeitos:
 *
 *   - com erro: a resposta é a orientação de tentar de novo com o `request_id`,
 *     sem número de fila e sem posição, e o texto do erro está no log, na linha
 *     `[mcp] a ferramenta não concluiu`, com o `onde` da ferramenta;
 *   - sem linha: `queue_size: 0` e `queue_position: null`, como sempre;
 *   - com linhas: o tamanho e a posição saem delas.
 */
// Sem aspas nem barra: o texto tem de ser achável igual dentro de um JSON.
const DETALHE = "detalhe tecnico do teste 4c1e, linha 17";
const REQUEST_ID = "req-fila-1";
const ORG = "00000000-0000-4000-8000-000000000001";
const CONVERSA = "00000000-0000-4000-8000-000000000009";
const OUTRA_CONVERSA = "00000000-0000-4000-8000-000000000008";
const ROTULO = "[mcp] a ferramenta não concluiu";

const auditSpy = vi.fn();
const logSpy = vi.fn();
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: (e: unknown) => auditSpy(e) }));
vi.mock("@/lib/logger", () => ({
  logger: {
    error: (...a: unknown[]) => logSpy(...a),
    warn: (...a: unknown[]) => logSpy(...a),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

type Leitura = { tabela: string; colunas: string | null };
type Resposta = { data: unknown; error: unknown };

/** Quem responde cada leitura; o que o teste não cita responde vazio e sem erro. */
const banco = vi.hoisted(() => ({
  responder: (_leitura: { tabela: string; colunas: string | null }): { data: unknown; error: unknown } | undefined =>
    undefined,
}));

/** Cadeia do cliente do banco: guarda a tabela e as colunas pedidas, e o `await` entrega a resposta. */
function cadeia(tabela: string): unknown {
  const leitura: Leitura = { tabela, colunas: null };
  const alvo = {
    then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
      Promise.resolve(banco.responder(leitura) ?? { data: null, error: null }).then(ok, falha),
  };
  const p: unknown = new Proxy(alvo, {
    get: (t, prop) => {
      if (prop === "then") return t.then;
      if (prop === "select") {
        return (colunas: string) => {
          leitura.colunas = colunas;
          return p;
        };
      }
      return () => p;
    },
  });
  return p;
}
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: (tabela: string) => cadeia(tabela), rpc: (nome: string) => cadeia(nome) }),
}));

vi.mock("@/lib/mcp/tools", async () => {
  const { crmGetQueueStatus } = await vi.importActual<typeof Governanca>("@/lib/mcp/tools/governance");
  const { crmListConversations, crmGetConversation } =
    await vi.importActual<typeof Conversas>("@/lib/mcp/tools/conversations");
  return { allTools: [crmGetQueueStatus, crmListConversations, crmGetConversation] };
});

const { createMcpServer } = await import("@/lib/mcp/server");

async function chamar(name: string, args: Record<string, unknown>) {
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
  const resultado = await client.callTool({ name, arguments: args });
  await client.close();
  return resultado;
}

/** As duas leituras da fila: o tamanho (`awaiting_since`) e as posições (`id`). */
const leituraDaFila = (l: Leitura) =>
  l.tabela === "conversations" && (l.colunas === "awaiting_since" || l.colunas === "id");

/** A conversa que a ferramenta lê antes de pedir a posição: sem dono, esperando uma pessoa. */
const conversaEsperando = {
  id: CONVERSA,
  organization_id: ORG,
  contact_id: "00000000-0000-4000-8000-000000000007",
  channel: "whatsapp",
  status: "open",
  assigned_to_user_id: null,
  assignee_kind: null,
  comando_da_conversa: "aguardando",
  tags: [],
};

/** A fila responde `fila`; a leitura da conversa (lista ou uma só) responde `conversaEsperando`. */
function comAFila(fila: Resposta, lista: boolean) {
  banco.responder = (l) => {
    if (leituraDaFila(l)) return fila;
    if (l.tabela === "conversations") return { data: lista ? [conversaEsperando] : conversaEsperando, error: null };
    return undefined;
  };
}

/** As linhas de log que `falhaInterna` grava: rótulo e campos. */
const linhasDeFalha = () => logSpy.mock.calls.filter((c) => (c[1] as { onde?: string } | undefined)?.onde !== undefined);

function esperaOrientacao(resultado: Awaited<ReturnType<typeof chamar>>, onde: string, campos: Record<string, unknown>) {
  expect(resultado.isError).toBe(true);
  const texto = (resultado.content as Array<{ text: string }>)[0]!.text;
  expect(texto).toContain("Tente de novo");
  expect(texto).toContain(REQUEST_ID);
  // Sem número de fila e sem posição: a resposta é só a orientação.
  expect(resultado.structuredContent).toBeUndefined();
  expect(JSON.stringify(resultado)).not.toMatch(/queue_size|queue_position/);
  // O texto do erro não aparece na resposta nem na auditoria…
  expect(JSON.stringify(resultado)).not.toContain(DETALHE);
  expect(auditSpy).toHaveBeenCalledOnce();
  expect(auditSpy.mock.lastCall?.[0].errorMessage).toBe(texto);
  expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(DETALHE);
  // …e está no log, numa linha só, com o rótulo e o `onde` da ferramenta.
  expect(linhasDeFalha()).toEqual([
    [ROTULO, { onde, organization_id: ORG, request_id: REQUEST_ID, error: DETALHE, ...campos }],
  ]);
}

beforeEach(() => {
  auditSpy.mockClear();
  logSpy.mockClear();
  banco.responder = () => undefined;
});

describe("crm_get_queue_status — a leitura da fila", () => {
  it("leitura da fila com erro: orientação com o request_id, e nenhum número de fila", async () => {
    banco.responder = (l) => (leituraDaFila(l) ? { data: null, error: { message: DETALHE, code: "57014" } } : undefined);

    const resultado = await chamar("crm_get_queue_status", {});

    esperaOrientacao(resultado, "crm_get_queue_status", { code: "57014" });
  });

  it("leitura dos atendentes com erro: a mesma orientação", async () => {
    banco.responder = (l) => {
      if (leituraDaFila(l)) return { data: [], error: null };
      if (l.tabela === "user_organizations") return { data: null, error: { message: DETALHE } };
      return undefined;
    };

    const resultado = await chamar("crm_get_queue_status", {});

    esperaOrientacao(resultado, "crm_get_queue_status", {});
  });

  it("CONTROLE: fila sem conversa responde queue_size 0", async () => {
    banco.responder = (l) => (leituraDaFila(l) ? { data: [], error: null } : undefined);

    const resultado = await chamar("crm_get_queue_status", {});

    expect(resultado.isError).toBeFalsy();
    expect(resultado.structuredContent).toEqual({ queue_size: 0, avg_wait_seconds: 0, online_eligible_count: 0 });
    expect(linhasDeFalha()).toEqual([]);
  });

  it("CONTROLE: fila com duas conversas responde queue_size 2", async () => {
    banco.responder = (l) =>
      leituraDaFila(l) ? { data: [{ awaiting_since: null }, { awaiting_since: null }], error: null } : undefined;

    const resultado = await chamar("crm_get_queue_status", {});

    expect(resultado.structuredContent).toMatchObject({ queue_size: 2 });
  });
});

describe("crm_list_conversations — a leitura das posições da fila", () => {
  const posicoes = (resultado: Awaited<ReturnType<typeof chamar>>) =>
    (resultado.structuredContent as { conversations: Array<{ id: string; queue_position: number | null }> }).conversations.map(
      (c) => [c.id, c.queue_position],
    );

  it("leitura das posições com erro: orientação com o request_id, e nenhuma conversa com posição nula", async () => {
    comAFila({ data: null, error: { message: DETALHE, code: "57014" } }, true);

    const resultado = await chamar("crm_list_conversations", {});

    esperaOrientacao(resultado, "crm_list_conversations.fila", { code: "57014" });
  });

  it("CONTROLE: conversa que a fila não traz segue com queue_position null", async () => {
    comAFila({ data: [{ id: OUTRA_CONVERSA }], error: null }, true);

    const resultado = await chamar("crm_list_conversations", {});

    expect(resultado.isError).toBeFalsy();
    expect(posicoes(resultado)).toEqual([[CONVERSA, null]]);
    expect(linhasDeFalha()).toEqual([]);
  });

  it("CONTROLE: conversa que a fila traz sai com a posição dela", async () => {
    comAFila({ data: [{ id: OUTRA_CONVERSA }, { id: CONVERSA }], error: null }, true);

    const resultado = await chamar("crm_list_conversations", {});

    expect(posicoes(resultado)).toEqual([[CONVERSA, 2]]);
  });
});

describe("crm_get_conversation — a leitura das posições da fila", () => {
  it("leitura das posições com erro: orientação com o request_id, e nenhuma posição nula", async () => {
    comAFila({ data: null, error: { message: DETALHE, code: "57014" } }, false);

    const resultado = await chamar("crm_get_conversation", { conversation_id: CONVERSA });

    esperaOrientacao(resultado, "crm_get_conversation.fila", { code: "57014" });
  });

  it("CONTROLE: conversa que a fila não traz segue com queue_position null", async () => {
    comAFila({ data: [{ id: OUTRA_CONVERSA }], error: null }, false);

    const resultado = await chamar("crm_get_conversation", { conversation_id: CONVERSA });

    expect(resultado.isError).toBeFalsy();
    expect(resultado.structuredContent).toMatchObject({ id: CONVERSA, queue_position: null });
    expect(linhasDeFalha()).toEqual([]);
  });

  it("CONTROLE: conversa que a fila traz sai com a posição dela", async () => {
    comAFila({ data: [{ id: OUTRA_CONVERSA }, { id: CONVERSA }], error: null }, false);

    const resultado = await chamar("crm_get_conversation", { conversation_id: CONVERSA });

    expect(resultado.structuredContent).toMatchObject({ id: CONVERSA, queue_position: 2 });
  });
});
