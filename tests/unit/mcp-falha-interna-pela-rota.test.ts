import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Consulta from "@/lib/agenda/consulta";
import type * as Agendamento from "@/lib/mcp/tools/agendamento";
import type * as Agentes from "@/lib/mcp/tools/agentes";
import type * as Comercio from "@/lib/mcp/tools/comercio";
import type * as Retencao from "@/lib/mcp/tools/retencao";

/**
 * PELA ROTA MCP, A FALHA INTERNA DIZ O QUE FAZER E LEVA O `request_id`.
 *
 * Uma ferramenta de cada forma de avisar — `throw new Error`, `{ erro, mensagem }`
 * devolvido e `ApiError` — chamada pelo servidor de verdade, com o banco (ou a
 * função de domínio) falhando com um texto técnico conhecido. Em todas:
 *
 *   - a resposta e a linha de auditoria trazem a orientação, não o texto técnico;
 *   - o texto técnico está no log, na mesma linha que o `request_id` da chamada.
 */
// Sem aspas nem barra: o texto tem de ser achável igual dentro de um JSON.
const DETALHE = "detalhe tecnico do teste 7f3a, linha 42";
const REQUEST_ID = "req-falha-1";
const ORG = "00000000-0000-4000-8000-000000000001";
const UUID = "00000000-0000-4000-8000-000000000009";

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

/** O que cada tabela responde; tabela sem linha aqui responde vazio e sem erro. */
const banco = vi.hoisted(() => ({ respostas: {} as Record<string, { data: unknown; error: unknown }> }));

/** Cadeia do cliente do banco: qualquer método devolve a cadeia, e o `await` entrega a resposta da tabela. */
function cadeia(tabela: string): unknown {
  const alvo = {
    then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
      Promise.resolve(banco.respostas[tabela] ?? { data: null, error: null }).then(ok, falha),
  };
  const p: unknown = new Proxy(alvo, {
    get: (t, prop) => (prop === "then" ? t.then : () => p),
  });
  return p;
}
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: (tabela: string) => cadeia(tabela), rpc: (nome: string) => cadeia(nome) }),
}));

// O tipo de atendimento existe: a marcação chega à conferência do convidado.
vi.mock("@/lib/agenda/consulta", async (original) => ({
  ...(await original<typeof Consulta>()),
  idDoTipoPorSlug: async () => "tipo-1",
}));

vi.mock("@/lib/mcp/tools", async () => {
  const { crmListContactOrders } = await vi.importActual<typeof Comercio>("@/lib/mcp/tools/comercio");
  const { crmGetAiAgentTurn } = await vi.importActual<typeof Agentes>("@/lib/mcp/tools/agentes");
  const { crmBookAppointment } = await vi.importActual<typeof Agendamento>("@/lib/mcp/tools/agendamento");
  const { crmEnrollFollowupFlow } = await vi.importActual<typeof Retencao>("@/lib/mcp/tools/retencao");
  return { allTools: [crmListContactOrders, crmGetAiAgentTurn, crmBookAppointment, crmEnrollFollowupFlow] };
});

const { createMcpServer } = await import("@/lib/mcp/server");

async function chamar(name: string, args: Record<string, unknown>) {
  const server = createMcpServer(
    {
      organizationId: ORG,
      role: "admin",
      actor: { type: "user", id: "00000000-0000-4000-8000-000000000002" },
      apiTokenId: "tok",
      // `config:read`: crm_get_ai_agent_turn lê a configuração do assistente.
      scopes: ["mcp:read", "mcp:write", "config:read"],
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

const textoDe = (v: unknown) => JSON.stringify(v);

/** A linha de log que guarda o detalhe técnico, com o `request_id` ao lado. */
function linhaDoDetalhe(): Record<string, unknown> | undefined {
  return logSpy.mock.calls
    .map((c) => c[1] as Record<string, unknown> | undefined)
    .find((ctx) => typeof ctx?.error === "string" && ctx.error.includes(DETALHE));
}

function esperaOrientacaoSemDetalhe(resultado: unknown) {
  // O servidor respondeu e auditou a chamada.
  expect(auditSpy).toHaveBeenCalledOnce();
  // Nem a resposta nem a auditoria carregam o texto técnico…
  expect(textoDe(resultado)).not.toContain(DETALHE);
  expect(textoDe(auditSpy.mock.calls)).not.toContain(DETALHE);
  // …que está no log, achável pelo request_id.
  expect(linhaDoDetalhe()).toMatchObject({ request_id: REQUEST_ID, organization_id: ORG });
}

beforeEach(() => {
  auditSpy.mockClear();
  logSpy.mockClear();
  banco.respostas = {};
});

describe("rota MCP — a falha interna diz o que fazer e leva o request_id", () => {
  it("`throw new Error`: crm_list_contact_orders com a leitura falhando", async () => {
    banco.respostas.orders = { data: null, error: { message: DETALHE, code: "42P01" } };

    const resultado = await chamar("crm_list_contact_orders", { contact_id: UUID });

    expect(resultado.isError).toBe(true);
    const texto = (resultado.content as Array<{ text: string }>)[0]!.text;
    // O código da ferramenta segue; o que vem depois é o que fazer.
    expect(texto).toMatch(/^listar_pedidos_falhou: /);
    expect(texto).toContain("Tente de novo");
    expect(texto).toContain(REQUEST_ID);
    expect(auditSpy.mock.lastCall?.[0].errorMessage).toBe(texto);
    esperaOrientacaoSemDetalhe(resultado);
    expect(linhaDoDetalhe()).toMatchObject({ onde: "listar_pedidos_falhou", code: "42P01" });
  });

  it("`{ erro, mensagem }` devolvido: crm_get_ai_agent_turn com a leitura dos turnos falhando", async () => {
    banco.respostas.conversations = { data: { id: UUID }, error: null };
    banco.respostas.agent_turn_traces = { data: null, error: { message: DETALHE } };

    const resultado = await chamar("crm_get_ai_agent_turn", { conversation_id: UUID });

    expect(resultado.isError).toBe(true);
    const corpo = resultado.structuredContent as { erro: string; mensagem: string };
    expect(corpo.erro).toBe("falha_na_leitura");
    // Esta ferramenta fala inglês, e a orientação acompanha.
    expect(corpo.mensagem).toContain("Try again");
    expect(corpo.mensagem).toContain(REQUEST_ID);
    esperaOrientacaoSemDetalhe(resultado);
    expect(linhaDoDetalhe()).toMatchObject({ onde: "crm_get_ai_agent_turn" });
  });

  it("`ApiError` que sobe: crm_enroll_followup_flow com a leitura do fluxo falhando", async () => {
    banco.respostas.followup_flow_pointers = { data: null, error: { message: DETALHE, code: "57014" } };

    const resultado = await chamar("crm_enroll_followup_flow", { flow_id: UUID, contact_id: UUID });

    expect(resultado.isError).toBe(true);
    const texto = (resultado.content as Array<{ text: string }>)[0]!.text;
    expect(texto).toContain("Tente de novo");
    expect(texto).toContain(REQUEST_ID);
    esperaOrientacaoSemDetalhe(resultado);
    // Quem registra é a inscrição, na origem: a ferramenta repassa a frase dela.
    expect(linhaDoDetalhe()).toMatchObject({ onde: "followup_flow_pointers", code: "57014" });
  });

  it("fluxo ativo sem versão: a frase diz o que há com o fluxo, e não manda tentar de novo", async () => {
    banco.respostas.followup_flow_pointers = {
      data: { id: UUID, status: "active", active_version_id: UUID, surface: "acompanhamento" },
      error: null,
    };
    banco.respostas.contacts = { data: { id: UUID }, error: null };

    const resultado = await chamar("crm_enroll_followup_flow", { flow_id: UUID, contact_id: UUID });

    expect(resultado.isError).toBe(true);
    // Repetir não muda um fluxo sem versão: quem chamou precisa saber o que é.
    expect((resultado.content as Array<{ text: string }>)[0]!.text).toBe("Version ativa do fluxo não encontrada.");
  });

  it("`ApiError` que vira recusa: crm_book_appointment com a conferência do convidado falhando", async () => {
    banco.respostas.user_organizations = { data: null, error: { message: DETALHE } };

    const resultado = await chamar("crm_book_appointment", {
      event_type_slug: "consulta",
      starts_at: "2027-01-10T13:00:00-03:00",
      contact_id: UUID,
      // Domínio de registro real: `.test` e `example.com` são tratados como "sem e-mail".
      guest_email: "consultora@clinica-do-teste.com.br",
    });

    // A recusa da agenda é a de sempre: quem marca não recebe exceção.
    expect(resultado.structuredContent).toMatchObject({ marcado: false, motivo: "internal_error" });
    esperaOrientacaoSemDetalhe(resultado);
    expect(linhaDoDetalhe()).toMatchObject({ onde: "crm_book_appointment.convidado" });
  });

  it("recusa de negócio da inscrição segue como estava: a mensagem é a que o domínio escreveu", async () => {
    // Sem linha em `followup_flow_pointers`: o fluxo não existe nesta organização.
    const resultado = await chamar("crm_enroll_followup_flow", { flow_id: UUID, contact_id: UUID });

    expect(resultado.structuredContent).toEqual({
      inscrito: false,
      motivo: "not_found",
      mensagem: "Fluxo não encontrado.",
    });
    expect(logSpy.mock.calls.filter((c) => (c[1] as { onde?: string } | undefined)?.onde !== undefined)).toEqual([]);
  });
});

describe("falhaInterna — o que segue na resposta", () => {
  const ctx = { organizationId: ORG, requestId: REQUEST_ID };

  it("texto com forma de nome é recusa que uma função nossa escreveu: segue, e também vai ao log", async () => {
    const { falhaInterna } = await import("@/lib/mcp/falha-interna");

    expect(falhaInterna(ctx, "crm_assign_conversation.atribuir", { message: "assignee_not_eligible_member" })).toBe(
      "assignee_not_eligible_member",
    );
    expect(logSpy.mock.lastCall?.[1]).toMatchObject({ request_id: REQUEST_ID, error: "assignee_not_eligible_member" });
  });

  it("frase não segue, venha num objeto de erro, num Error ou solta; sem texto nenhum, ainda orienta", async () => {
    const { falhaInterna } = await import("@/lib/mcp/falha-interna");

    for (const causa of [{ message: DETALHE }, new Error(DETALHE), DETALHE]) {
      const texto = falhaInterna(ctx, "x", causa);
      expect(texto).not.toContain(DETALHE);
      expect(texto).toContain("Tente de novo");
      expect(texto).toContain(REQUEST_ID);
    }
    for (const causa of [undefined, null]) expect(falhaInterna(ctx, "x", causa)).toContain(REQUEST_ID);
    expect(falhaInterna(ctx, "x", { message: DETALHE }, "en")).toContain("Try again");
  });

  it("com parte já gravada, a frase não manda tentar de novo: manda conferir antes de repetir", async () => {
    const { falhaInterna } = await import("@/lib/mcp/falha-interna");

    for (const idioma of ["pt", "en"] as const) {
      const texto = falhaInterna(ctx, "x", { message: DETALHE }, idioma, true);
      expect(texto).not.toMatch(/tente de novo|try again/i);
      expect(texto).toMatch(/JÁ foi gravada|WAS already saved/);
      expect(texto).toContain(REQUEST_ID);
      expect(texto).not.toContain(DETALHE);
    }
    // O detalhe vai ao log do mesmo jeito.
    expect(linhaDoDetalhe()).toMatchObject({ request_id: REQUEST_ID, onde: "x" });
  });
});
