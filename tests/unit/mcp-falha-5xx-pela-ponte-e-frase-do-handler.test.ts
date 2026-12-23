import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as HandlerDeConversas from "@/app/api/v1/conversations/_handler";
import type * as Retomada from "@/lib/escalacao/retomada";

/**
 * O `ApiError` DE STATUS 500 OU MAIOR DE UM HANDLER COMPARTILHADO, PELAS
 * FERRAMENTAS DE VERDADE.
 *
 *   - `crm_get_conversation`, com a leitura da conversa respondendo 500: pelo
 *     servidor MCP e pelo turno do assistente, quem chamou recebe a orientação
 *     com o `request_id`, e a mensagem do erro está no log.
 *   - `crm_archive_stage`, com a mudança dos negócios falhando: a frase que diz
 *     em que estado a etapa ficou (`FalhaExplicada`) sai inteira pelo servidor
 *     MCP, e a rota de arquivar responde o mesmo status, código e mensagem.
 *   - a rota `reactivate-bot`, com a retomada respondendo 500: status, código e
 *     mensagem do handler.
 *   - `crm_get_channel_status`, com a leitura dos canais falhando: a orientação
 *     sai na resposta e o detalhe é gravado uma vez.
 *   - a lista de mensagens do aparelho a ignorar: a leitura que falha sai com a
 *     frase de leitura, e a gravação que falha sai com a frase do handler.
 */
// Sem aspas nem barra: o texto tem de ser achável igual dentro de um JSON.
const DETALHE = "detalhe tecnico do teste 4b8d, linha 19";
const REQUEST_ID = "req-5xx-2";
const ORG = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const CONV = "00000000-0000-4000-8000-000000000009";
const FUNIL = "00000000-0000-4000-8000-000000000010";
const ETAPA = "00000000-0000-4000-8000-000000000011";
const DESTINO = "00000000-0000-4000-8000-000000000012";
const CANAL = "00000000-0000-4000-8000-000000000014";
const LINHA_DA_REGRA = "[mcp] a ferramenta não concluiu";
const ETAPA_CONTINUA = "Não consegui mover os negócios de «Proposta». A etapa continua no quadro — tente de novo.";
const SINAL_FALHOU = "Atendimento devolvido, mas o sinal de retomada do acompanhamento falhou — tente de novo.";
const LISTA_NAO_SALVA = "Não foi possível salvar a lista. Verifique se o banco está atualizado.";
const FRASE_DE_LEITURA = `não foi possível concluir agora. Tente de novo em instantes; se repetir, informe o request_id ${REQUEST_ID} a quem administra a instalação (o detalhe fica no log do servidor).`;
const CONTATO_ILEGIVEL = "Não foi possível conferir o contato desta conversa — nada foi alterado. Tente de novo.";

const auditSpy = vi.fn();
const logSpy = vi.fn();
const sessao = vi.hoisted(() => ({ atual: null as unknown }));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => false }));
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: (e: unknown) => auditSpy(e) }));
vi.mock("@/lib/logger", () => ({
  logger: { error: (...a: unknown[]) => logSpy(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => sessao.atual),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

/**
 * O que cada tabela responde; tabela sem linha aqui responde vazio e sem erro.
 * A chave `<tabela>:update` responde a gravação, quando difere da leitura.
 */
const banco = vi.hoisted(() => ({
  respostas: {} as Record<string, { data: unknown; error: unknown; count?: number }>,
}));

/** Cadeia do cliente do banco: qualquer método devolve a cadeia, e o `await` entrega a resposta da tabela. */
function cadeia(tabela: string): unknown {
  let chave = tabela;
  const alvo = {
    then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
      Promise.resolve(banco.respostas[chave] ?? { data: null, error: null }).then(ok, falha),
  };
  const p: unknown = new Proxy(alvo, {
    get: (t, prop) => {
      if (prop === "then") return t.then;
      return () => {
        if (prop === "update" && `${tabela}:update` in banco.respostas) chave = `${tabela}:update`;
        return p;
      };
    },
  });
  return p;
}
const supabase = {
  from: (tabela: string) => cadeia(tabela),
  rpc: (nome: string) => cadeia(nome),
  auth: { admin: { getUserById: () => Promise.resolve({ data: { user: null }, error: null }) } },
};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => supabase }));

vi.mock("@/app/api/v1/conversations/_handler", async (original) => ({
  ...(await original<typeof HandlerDeConversas>()),
  getConversationHandler: vi.fn(),
}));
vi.mock("@/lib/escalacao/retomada", async (original) => ({
  ...(await original<typeof Retomada>()),
  devolverAtendimentoAoAgente: vi.fn(),
}));

const { getConversationHandler } = await import("@/app/api/v1/conversations/_handler");
const { devolverAtendimentoAoAgente } = await import("@/lib/escalacao/retomada");
const { POST: retomarPelaRota } = await import("@/app/api/v1/conversations/[id]/reactivate-bot/route");
const { DELETE: arquivarPelaRota } = await import("@/app/api/v1/pipelines/[id]/stages/[stageId]/route");
const { ApiError } = await import("@/lib/api/types");
const { pickToolsFromMcp } = await import("@/lib/ai/runtime/tools");
const { createMcpServer } = await import("@/lib/mcp/server");

/** Chamada pelo servidor MCP, com um token de integração como autor. */
async function chamarPeloMcp(name: string, args: Record<string, unknown>) {
  const server = createMcpServer(
    {
      organizationId: ORG,
      role: "admin",
      actor: { type: "api_token", id: "tok", role: "admin" },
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

/** Chamada pelo turno do assistente, como o turno monta a ferramenta. */
async function chamarPeloTurno(nome: string, args: Record<string, unknown>) {
  const ator = { type: "ai_agent", id: "ag-1", role: "ai_operator" };
  const ferramentas = pickToolsFromMcp({
    toolIds: [nome],
    auth: { organizationId: ORG, role: "ai_operator", scopes: ["mcp:read", "mcp:write"], actor: ator, apiTokenId: "tok" },
    ctx: { organizationId: ORG, role: "ai_operator", actor: ator, apiTokenId: "tok", requestId: REQUEST_ID, supabase },
    supabase,
    pipelineIds: [],
    handoffToolEnabled: false,
    handoffSignal: { triggered: false },
  } as never);
  return ferramentas[nome]!.execute!(args, { toolCallId: "c1", messages: [] } as never);
}

/** A sessão de uma pessoa da equipe, para as rotas. */
function entrarComo(role: string) {
  sessao.atual = {
    ok: true,
    organizationId: ORG,
    actor: { type: "user", id: USER, role },
    supabase,
    idioma: "pt-BR",
    via: "session",
  };
}

const textoDe = (resultado: Awaited<ReturnType<typeof chamarPeloMcp>>) =>
  (resultado.content as Array<{ text: string }>)[0]!.text;

/** As linhas de log que `falhaInterna` escreve. */
const linhasDaRegra = () => logSpy.mock.calls.filter((c) => c[0] === LINHA_DA_REGRA).map((c) => c[1]);

beforeEach(() => {
  auditSpy.mockClear();
  logSpy.mockClear();
  banco.respostas = {};
  sessao.atual = null;
  vi.mocked(getConversationHandler).mockReset();
  vi.mocked(devolverAtendimentoAoAgente).mockReset();
});

describe("crm_get_conversation — a leitura da conversa responde 500", () => {
  beforeEach(() => {
    vi.mocked(getConversationHandler).mockRejectedValue(
      new ApiError(500, "internal_error", undefined, REQUEST_ID, DETALHE),
    );
  });

  it("pelo servidor MCP: a resposta e a auditoria trazem a orientação, e a mensagem do erro vai ao log", async () => {
    const resultado = await chamarPeloMcp("crm_get_conversation", { conversation_id: CONV });

    expect(resultado.isError).toBe(true);
    const texto = textoDe(resultado);
    expect(texto).toBe(FRASE_DE_LEITURA);
    expect(auditSpy).toHaveBeenCalledOnce();
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ success: false, errorMessage: texto });
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(DETALHE);
    expect(linhasDaRegra()).toEqual([
      { onde: "crm_get_conversation", organization_id: ORG, request_id: REQUEST_ID, error: DETALHE, code: "internal_error" },
    ]);
  });

  it("pelo turno do assistente: o modelo recebe `{ error: <orientação> }`, e a auditoria guarda o mesmo texto", async () => {
    const resultado = (await chamarPeloTurno("crm_get_conversation", { conversation_id: CONV })) as { error: string };

    expect(resultado).toEqual({ error: FRASE_DE_LEITURA });
    expect(auditSpy).toHaveBeenCalledOnce();
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ success: false, errorMessage: resultado.error });
    expect(JSON.stringify(auditSpy.mock.calls)).not.toContain(DETALHE);
    expect(linhasDaRegra()).toEqual([
      { onde: "crm_get_conversation", organization_id: ORG, request_id: REQUEST_ID, error: DETALHE, code: "internal_error" },
    ]);
  });

  it("CONTROLE, pelo turno do assistente: o 404 da mesma leitura chega ao modelo com a mensagem do handler", async () => {
    vi.mocked(getConversationHandler).mockRejectedValue(
      new ApiError(404, "not_found", undefined, REQUEST_ID, "Conversa não encontrada."),
    );

    expect(await chamarPeloTurno("crm_get_conversation", { conversation_id: CONV })).toEqual({
      error: "Conversa não encontrada.",
    });
    expect(linhasDaRegra()).toEqual([]);
  });
});

describe("crm_archive_stage — a mudança dos negócios da etapa falha", () => {
  const etapa = (id: string, name: string, position: number) => ({
    id,
    name,
    slug: name.toLowerCase(),
    position,
    is_won: false,
    is_lost: false,
    is_archived: false,
    agent_stage_hint: null,
    last_change_actor_kind: null,
    last_change_at: null,
  });

  beforeEach(() => {
    banco.respostas = {
      crm_pipelines: { data: { id: FUNIL }, error: null },
      crm_stages: { data: [etapa(ETAPA, "Proposta", 1), etapa(DESTINO, "Fechamento", 2)], error: null },
      crm_leads: { data: [{ id: "00000000-0000-4000-8000-000000000013", contact_id: null }], count: 1, error: null },
      "crm_leads:update": { data: null, error: { message: DETALHE, code: "57014" } },
    };
  });

  it("pelo servidor MCP: a frase do handler sai inteira, na resposta e na auditoria", async () => {
    const resultado = await chamarPeloMcp("crm_archive_stage", {
      pipeline_id: FUNIL,
      stage_id: ETAPA,
      move_leads_to_stage_id: DESTINO,
    });

    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: ETAPA_CONTINUA }]);
    expect(auditSpy).toHaveBeenCalledOnce();
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({
      toolName: "crm_archive_stage",
      success: false,
      errorMessage: ETAPA_CONTINUA,
    });
    expect(linhasDaRegra()).toEqual([]);
  });

  it("pela rota de arquivar a etapa: status 500, código `internal_error` e a mesma frase", async () => {
    entrarComo("manager");

    const resposta = await arquivarPelaRota(
      new NextRequest(`http://localhost/api/v1/pipelines/${FUNIL}/stages/${ETAPA}?destino=${DESTINO}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: FUNIL, stageId: ETAPA }) },
    );

    expect(resposta.status).toBe(500);
    expect(await resposta.json()).toMatchObject({ error: { code: "internal_error", message: ETAPA_CONTINUA } });
  });
});

describe("rota reactivate-bot — a retomada responde 500 com a frase que diz em que estado a conversa ficou", () => {
  it.each([
    ["resume_signal_failed", SINAL_FALHOU],
    ["contact_state_unreadable", CONTATO_ILEGIVEL],
  ])("%s: status 500, código `internal_error` e a frase do handler", async (erro, frase) => {
    banco.respostas.conversations = {
      data: {
        id: CONV,
        organization_id: ORG,
        contact_id: null,
        channel_session_id: null,
        status: "open",
        assigned_to_user_id: null,
        assignee_kind: "queue",
        service_revision: 1,
        bot_silenced_until: "infinity",
        metadata: {},
      },
      error: null,
    };
    vi.mocked(devolverAtendimentoAoAgente).mockResolvedValue({ ok: false, erro, detalhe: DETALHE } as never);
    entrarComo("agent");

    const resposta = await retomarPelaRota(
      new NextRequest(`http://localhost/api/v1/conversations/${CONV}/reactivate-bot`, { method: "POST" }),
      { params: Promise.resolve({ id: CONV }) },
    );

    expect(devolverAtendimentoAoAgente).toHaveBeenCalledOnce();
    expect(resposta.status).toBe(500);
    expect(await resposta.json()).toEqual({ error: { code: "internal_error", message: frase } });
  });
});

describe("crm_get_channel_status — a leitura dos canais falha", () => {
  it("pelo servidor MCP: a orientação sai na resposta, e o detalhe é gravado uma vez, pela ferramenta", async () => {
    banco.respostas.channel_sessions = { data: null, error: { message: DETALHE, code: "XX000" } };

    const resultado = await chamarPeloMcp("crm_get_channel_status", {});

    expect(resultado.isError).toBe(true);
    const texto = textoDe(resultado);
    expect(texto).toContain("Tente de novo em instantes");
    expect(texto).toContain(REQUEST_ID);
    expect(texto).not.toContain(DETALHE);
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ success: false, errorMessage: texto });
    expect(linhasDaRegra()).toEqual([
      { onde: "crm_get_channel_status", organization_id: ORG, request_id: REQUEST_ID, error: DETALHE, code: "XX000" },
    ]);
  });
});

describe("lista de mensagens do aparelho a ignorar — a leitura e a gravação falham", () => {
  it("crm_get_ignored_device_messages pelo servidor MCP: a frase de leitura, e a mensagem do handler vai ao log", async () => {
    banco.respostas.channel_sessions = { data: null, error: { message: DETALHE, code: "XX000" } };

    const resultado = await chamarPeloMcp("crm_get_ignored_device_messages", { channel_session_id: CANAL });

    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: FRASE_DE_LEITURA }]);
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({ success: false, errorMessage: FRASE_DE_LEITURA });
    expect(linhasDaRegra()).toEqual([
      {
        onde: "crm_get_ignored_device_messages",
        organization_id: ORG,
        request_id: REQUEST_ID,
        error: "Não foi possível ler a lista do canal.",
        code: "internal_error",
      },
    ]);
  });

  it("crm_set_ignored_device_messages pelo servidor MCP: a frase do handler sai inteira, na resposta e na auditoria", async () => {
    banco.respostas.fn_configurar_mensagens_do_aparelho_ignoradas = {
      data: null,
      error: { message: DETALHE, code: "42883" },
    };

    const resultado = await chamarPeloMcp("crm_set_ignored_device_messages", {
      channel_session_id: CANAL,
      ignorar: [{ texto: "Acabamos de receber seu contato", modo: "contem" }],
    });

    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: LISTA_NAO_SALVA }]);
    expect(auditSpy.mock.lastCall?.[0]).toMatchObject({
      toolName: "crm_set_ignored_device_messages",
      success: false,
      errorMessage: LISTA_NAO_SALVA,
    });
    expect(linhasDaRegra()).toEqual([]);
  });
});
