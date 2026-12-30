import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type * as Handler from "@/app/api/v1/agenda/agendamentos/_handler";
import type * as Consulta from "@/lib/agenda/consulta";
import type * as Agendamento from "@/lib/mcp/tools/agendamento";
import type * as Pagamentos from "@/lib/mcp/tools/pagamentos";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import type { McpAuthResult } from "@/lib/mcp/auth";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";

/**
 * O PROTOCOLO DESKLABS PELO SERVIDOR MCP: contexto na entrada, recibo na saída.
 *
 * As três ferramentas de agenda e o `comIdempotencia` são os de verdade; o que é
 * dublê é o efeito (a marcação em si) e a tabela, em memória, com o índice único.
 * Assim o recibo é medido contra a forma que a ferramenta devolve hoje, e não
 * contra um corpo escrito neste arquivo.
 *
 * O defeito que o arquivo existe para impedir é um só: o recibo afirmar
 * `not_applied` quando uma tentativa anterior, com a mesma chave, pode ter gravado.
 */
const CONTEXTO = "desklabs.protocol/context";
const RECIBO = "desklabs.protocol/receipt";
const ERRO = "desklabs.protocol/error";
const ORG = "a1000000-0000-4000-8000-000000000001";
const OUTRA_ORG = "a1000000-0000-4000-8000-000000000002";
const TOKEN = "a1000000-0000-4000-8000-000000000003";
const CHAVE = "a1000000-0000-4000-8000-000000000004";
const OUTRA_CHAVE = "a1000000-0000-4000-8000-000000000005";
const CORRELACAO = "a1000000-0000-4000-8000-000000000006";
const CAUSA = "a1000000-0000-4000-8000-000000000007";
const INSTALACAO = "a1000000-0000-4000-8000-000000000008";
const CONTATO = "a1000000-0000-4000-8000-000000000009";
const COMPROMISSO = "a1000000-0000-4000-8000-00000000000a";
const REQUEST_ID = "a1000000-0000-4000-8000-00000000000b";
const MARCAR = "/api/v1/agenda/agendamentos";
const REMARCAR = "/api/v1/agenda/agendamentos/:id";

type Linha = Record<string, unknown>;
const banco = vi.hoisted(() => ({ tabelas: {} as Record<string, Linha[]>, leituraFalha: false, reservaFalha: false }));
const agenda = vi.hoisted(() => ({ falha: false }));
const efeito = vi.hoisted(() => ({ vezes: 0, remarcacaoReal: false, fazer: (): Record<string, unknown> => ({}) }));
const auditSpy = vi.hoisted(() => vi.fn());

vi.mock("@/lib/audit", () => ({ audit: async (e: unknown) => auditSpy(e) }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/mcp/rate-limit", () => ({ verificarTetoMcp: async () => {}, verificarTetoDaFerramenta: async () => {} }));

/** `from()` em memória: filtro, inserção com o índice único da chave e atualização. */
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const linhas = (banco.tabelas[tabela] ??= []);
      const filtros: Array<(l: Linha) => boolean> = [];
      let patch: Linha | null = null;
      const achadas = () => linhas.filter((l) => filtros.every((f) => f(l)));
      const rodar = () => {
        if (patch === null && banco.leituraFalha) return { data: null, error: { message: "conexao caiu" } };
        const alvo = achadas();
        if (patch) for (const l of alvo) Object.assign(l, patch);
        return { data: alvo, error: null };
      };
      const cadeia = {
        select: () => cadeia,
        limit: () => cadeia,
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), cadeia),
        gt: (c: string, v: string) => (filtros.push((l) => String(l[c]) > v), cadeia),
        update: (p: Linha) => ((patch = p), cadeia),
        insert: async (nova: Linha) => {
          if (banco.reservaFalha) return { error: { code: "PGRST000", message: "conexao caiu" } };
          const repetida = linhas.some((l) => ["organization_id", "key", "endpoint"].every((c) => l[c] === nova[c]));
          if (repetida) return { error: { code: "23505" } };
          linhas.push({ id: crypto.randomUUID(), ...nova });
          return { error: null };
        },
        maybeSingle: async () => {
          const r = rodar();
          return { data: r.data?.[0] ?? null, error: r.error };
        },
        then: (ok: (v: unknown) => unknown) => Promise.resolve(rodar()).then(ok),
      };
      return cadeia;
    },
  }),
}));

vi.mock("@/lib/agenda/consulta", async (original) => ({
  ...(await original<typeof Consulta>()),
  idDoTipoPorSlug: async () => ({ id: "tipo-1" }),
  // Agenda sem vaga nenhuma: é o que a repetição encontra quando o horário já é dela.
  horariosLivresDaOrg: async () =>
    agenda.falha
      ? { ok: false, codigo: "erro_interno", motivoParaOperador: "conexao caiu", motivoParaCliente: "Não consegui consultar a agenda agora." }
      : {
          ok: true,
          slots: [],
          fusoDaRegra: "America/Sao_Paulo",
          publicouHorarios: true,
          fusoSuposto: false,
          fontesDefasadas: [],
          agendaExternaNuncaLida: false,
          googleCoberturaParcial: false,
        },
}));

/** Só o EFEITO é dublê: a chave, a recusa guardada e o recibo passam pelo código de verdade. */
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", async (original) => {
  const { comIdempotencia, ENDPOINT_IDEMPOTENCIA_ALTERACAO } = await import("@/lib/api/idempotency");
  const real = await original<typeof Handler>();
  const fazer = () => {
    efeito.vezes += 1;
    return efeito.fazer();
  };
  return {
    ...real,
    // A ferramenta já reservou a chave quando chama o handler (`marcarComChave`).
    marcarAgendamentoHandler: async () => fazer(),
    alterarAgendamentoHandler: async (...args: Parameters<typeof real.alterarAgendamentoHandler>) => {
      if (efeito.remarcacaoReal) return real.alterarAgendamentoHandler(...args);
      const [, ctx, input] = args;
      if (ctx.idempotencyKey === undefined) return fazer();
      const d = await comIdempotencia({
        organizationId: ctx.organization_id,
        endpoint: ENDPOINT_IDEMPOTENCIA_ALTERACAO,
        chave: ctx.idempotencyKey,
        corpo: input,
        executar: async () => ({ resposta: fazer(), status: 200 }),
      });
      return d.tipo === "executou" || d.tipo === "replay" ? d.resposta : {};
    },
  };
});

vi.mock("@/lib/mcp/tools", async () => {
  const a = await vi.importActual<typeof Agendamento>("@/lib/mcp/tools/agendamento");
  const { crmSolicitarPagamento } = await vi.importActual<typeof Pagamentos>("@/lib/mcp/tools/pagamentos");
  return {
    allTools: [
      // Só existe no turno do agente (ADR-0009): o servidor de fora não a publica nem
      // a anuncia no manifesto, com módulo e capacidade ligados (teste em "desklabs_get_manifest").
      crmSolicitarPagamento,
      a.crmBookAppointment,
      a.crmFindAndBookAppointment,
      a.crmRescheduleAppointment,
      {
        name: "crm_create_task",
        description: "escrita que não honra a chave",
        inputSchema: { titulo: z.string() },
        category: "write",
        requiresRole: "agent",
        requiresScope: "mcp:write",
        handler: async () => {
          efeito.vezes += 1;
          return { id: COMPROMISSO };
        },
      },
      {
        // O nome é o de verdade: é por ele que o catálogo diz que só existe no turno do agente.
        name: "crm_solicitar_pagamento",
        description: "só existe no turno do agente",
        inputSchema: {},
        category: "write",
        requiresRole: "agent",
        requiresScope: "mcp:write",
        handler: async () => ({}),
      },
    ],
  };
});

const { createMcpServer } = await import("@/lib/mcp/server");
const { ApiError } = await import("@/lib/api/types");

type Resposta = {
  isError?: boolean;
  content: Array<{ text: string }>;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
};
type Recibo = Record<string, unknown> & { error?: Record<string, unknown> };

const contexto = (over: Record<string, unknown> = {}) => ({
  protocol_version: "0.1.0",
  idempotency_key: CHAVE,
  correlation_id: CORRELACAO,
  causation_id: CAUSA,
  hop: 1,
  actor: { product: "deskvoice", installation_id: INSTALACAO, agent: "recepcao", execution_id: OUTRA_CHAVE },
  ...over,
});

/** O que a instalação e a organização têm ligado; ausente vale nenhum, como no servidor. */
type Ligados = { modulos?: readonly ModuloOpcional[]; capacidades?: readonly CapacidadeDaOrganizacao[] };

async function chamar(
  name: string,
  args: Record<string, unknown>,
  o: { contexto?: unknown; cabecalho?: string; auth?: Partial<McpAuthResult> } & Ligados = {},
): Promise<Resposta> {
  const server = createMcpServer(
    {
      organizationId: ORG,
      role: "ai_operator",
      actor: { type: "api_token", id: TOKEN, role: "ai_operator" },
      apiTokenId: TOKEN,
      scopes: ["mcp:read", "mcp:write"],
      ...o.auth,
    },
    REQUEST_ID,
    o.modulos ?? [],
    o.capacidades ?? [],
    o.cabecalho,
  );
  const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
  await server.connect(doServidor);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(doCliente);
  const r = await client.callTool({
    name,
    arguments: args,
    ...(o.contexto === undefined ? {} : { _meta: { [CONTEXTO]: o.contexto } }),
  });
  await client.close();
  return r as Resposta;
}

const PEDIDO = { event_type_slug: "consulta", starts_at: "2027-03-01T17:00:00.000Z", contact_id: CONTATO };
const marcar = (o: Parameters<typeof chamar>[2] = { contexto: contexto() }) => chamar("crm_book_appointment", PEDIDO, o);
const recibo = (r: Resposta) => r._meta?.[RECIBO] as Recibo;
const erro = (r: Resposta) => r._meta?.[ERRO] as Record<string, unknown>;
const metadata = () => (auditSpy.mock.lastCall?.[0] as { metadata: Record<string, unknown> }).metadata;
const reserva = (over: Linha = {}): Linha => ({
  id: "r1",
  organization_id: ORG,
  key: CHAVE,
  endpoint: MARCAR,
  request_hash: "\\x00",
  status_code: null,
  response_body: null,
  expires_at: new Date(Date.now() + 30_000).toISOString(),
  ...over,
});
const gravado = (over: Linha = {}): Linha =>
  reserva({
    status_code: 201,
    response_body: { id: COMPROMISSO, status: "confirmed", notes: "nome do cliente", contact_id: CONTATO },
    expires_at: new Date(Date.now() + 23 * 3_600_000).toISOString(),
    ...over,
  });

beforeEach(() => {
  auditSpy.mockClear();
  banco.tabelas = {};
  banco.leituraFalha = false;
  banco.reservaFalha = false;
  agenda.falha = false;
  efeito.vezes = 0;
  efeito.remarcacaoReal = false;
  efeito.fazer = () => ({ id: COMPROMISSO, status: "confirmed", starts_at: PEDIDO.starts_at });
});

describe("sem contexto, tudo como antes", () => {
  it("a resposta não ganha `_meta` e a auditoria não ganha correlação", async () => {
    const r = await marcar({ cabecalho: CHAVE });
    expect(r.structuredContent).toMatchObject({ marcado: true });
    expect(r).not.toHaveProperty("_meta");
    expect(metadata()).not.toHaveProperty("correlation_id");
    expect(metadata()).not.toHaveProperty("hop");
    // A chave do cabeçalho segue valendo sozinha.
    expect(banco.tabelas.idempotency_keys?.[0]?.key).toBe(CHAVE);
  });
});

describe("com contexto, o recibo volta em `_meta` e o corpo não muda", () => {
  it("efeito feito: completed/applied, com o compromisso, e a chave do contexto vale sem o cabeçalho", async () => {
    const semContexto = await marcar({ cabecalho: OUTRA_CHAVE });
    const r = await marcar();
    expect(r.structuredContent).toEqual(semContexto.structuredContent);
    expect(r.content).toEqual(semContexto.content);
    expect(recibo(r)).toEqual({
      protocol_version: "0.1.0",
      receipt_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      idempotency_key: CHAVE,
      correlation_id: CORRELACAO,
      state: "completed",
      outcome: "applied",
      deduplicated: false,
      occurred_at: expect.any(String),
      resource: { type: "appointment", id: COMPROMISSO },
    });
    expect(banco.tabelas.idempotency_keys?.map((l) => l.key)).toContain(CHAVE);
  });

  it("repetição: o efeito roda uma vez, deduplicated, mesmo recibo e a hora do efeito", async () => {
    const primeira = recibo(await marcar());
    await new Promise((ok) => setTimeout(ok, 15));
    const segunda = recibo(await marcar());
    expect(efeito.vezes).toBe(1);
    expect(segunda).toMatchObject({ outcome: "applied", deduplicated: true, receipt_id: primeira.receipt_id });
    const distancia = Date.parse(String(segunda.occurred_at)) - Date.parse(String(primeira.occurred_at));
    expect(Math.abs(distancia)).toBeLessThan(10);
  });

  it("compromisso que aguarda a equipe diz isso no recibo", async () => {
    efeito.fazer = () => ({ id: COMPROMISSO, status: "pending" });
    expect(recibo(await marcar()).approval).toEqual({ required: true, state: "pending" });
  });

  it("remarcar também devolve recibo, no recurso certo", async () => {
    const r = await chamar(
      "crm_reschedule_appointment",
      { appointment_id: COMPROMISSO, new_starts_at: PEDIDO.starts_at },
      { contexto: contexto() },
    );
    expect(recibo(r)).toMatchObject({ outcome: "applied", resource: { type: "appointment", id: COMPROMISSO } });
    expect(banco.tabelas.idempotency_keys?.[0]?.endpoint).toBe(REMARCAR);
  });

  it("remarcar o que ainda aguarda a equipe diz isso no recibo, na resposta e na consulta", async () => {
    efeito.fazer = () => ({ id: COMPROMISSO, status: "pending" });
    const approval = { required: true, state: "pending" };
    const r = await chamar(
      "crm_reschedule_appointment",
      { appointment_id: COMPROMISSO, new_starts_at: PEDIDO.starts_at },
      { contexto: contexto() },
    );
    expect(recibo(r)).toMatchObject({ outcome: "applied", approval });
    expect((await chamar("desklabs_get_receipt", { idempotency_key: CHAVE })).structuredContent).toMatchObject({ receipt: { approval } });
  });

  it("ferramenta que não honra a chave roda, é auditada com a correlação e não promete recibo", async () => {
    const r = await chamar("crm_create_task", { titulo: "x" }, { contexto: contexto() });
    expect(efeito.vezes).toBe(1);
    expect(r).not.toHaveProperty("_meta");
    expect(metadata()).toMatchObject({ correlation_id: CORRELACAO, hop: 1 });
  });
});

describe("o desfecho que o recibo afirma", () => {
  const lanca = (status: number, codigo: string, detalhes?: Record<string, unknown>) => () => {
    throw new ApiError(status, codigo as never, detalhes, REQUEST_ID, "x");
  };

  it("recusa de negócio: rejected/not_applied, com o motivo da ferramenta em `detail`", async () => {
    efeito.fazer = lanca(422, "agenda_horario_indisponivel");
    const r = recibo(await marcar());
    expect(r).toMatchObject({ state: "rejected", outcome: "not_applied", deduplicated: false });
    expect(r.error).toMatchObject({ detail: "agenda_horario_indisponivel", retry: "after_fix", outcome: "not_applied" });
    expect(r).not.toHaveProperty("resource");
  });

  it.each([
    ["sistema de fora não confirmou", lanca(409, "agenda_amigo_unconfirmed"), "outcome_unknown"],
    ["falha interna", lanca(500, "internal_error"), "outcome_unknown"],
    [
      "exceção que não é recusa",
      () => {
        throw new Error("caiu no meio");
      },
      "outcome_unknown",
    ],
  ])("%s: unknown, nunca not_applied", async (_caso, fazer, code) => {
    efeito.fazer = fazer;
    const r = recibo(await marcar());
    expect(r).toMatchObject({ state: "working", outcome: "unknown", error: { code, retry: "same_key", outcome: "unknown" } });
  });

  it("primeira tentativa ainda em curso: working/unknown, idempotency_in_progress, sem segundo efeito", async () => {
    let soltar = () => {};
    const { comIdempotencia } = await import("@/lib/api/idempotency");
    const primeira = comIdempotencia<{ id: string }>({
      organizationId: ORG,
      endpoint: MARCAR,
      chave: CHAVE,
      corpo: PEDIDO,
      executar: () => new Promise((ok) => (soltar = () => ok({ resposta: { id: COMPROMISSO }, status: 201 }))),
    });
    await vi.waitFor(() => expect(banco.tabelas.idempotency_keys).toHaveLength(1));
    const r = recibo(await marcar());
    expect(r).toMatchObject({ state: "working", outcome: "unknown", error: { code: "idempotency_in_progress", retry: "same_key" } });
    expect(efeito.vezes).toBe(0);
    soltar();
    await primeira;
  });

  it("mesma chave com outro pedido: conflito só como erro, porque o recibo da chave é o da outra operação", async () => {
    await marcar();
    const r = await chamar("crm_book_appointment", { ...PEDIDO, title: "outro" }, { contexto: contexto() });
    expect(r.isError).toBe(true);
    expect(r._meta).not.toHaveProperty([RECIBO]);
    expect(erro(r)).toMatchObject({ code: "idempotency_conflict", retry: "never", outcome: "not_applied" });
    expect(efeito.vezes).toBe(1);
  });

  it("a mesma chave na outra ação é conflito, e nada acontece", async () => {
    await marcar();
    const r = await chamar(
      "crm_reschedule_appointment",
      { appointment_id: COMPROMISSO, new_starts_at: PEDIDO.starts_at },
      { contexto: contexto() },
    );
    expect(erro(r)).toMatchObject({ code: "idempotency_conflict", outcome: "not_applied" });
    expect(r._meta).not.toHaveProperty([RECIBO]);
    expect(efeito.vezes).toBe(1);
    // E a consulta continua sabendo de qual operação se fala.
    expect((await chamar("desklabs_get_receipt", { idempotency_key: CHAVE })).structuredContent).toMatchObject({ found: true });
  });

  it("a recusa encerra a chave: a repetição devolve a mesma, sem tentar de novo", async () => {
    efeito.fazer = lanca(422, "agenda_horario_indisponivel");
    const primeira = await marcar();
    // O horário vagou entre uma e outra. Quem já leu `not_applied` pode ter marcado em outro lugar.
    efeito.fazer = () => ({ id: COMPROMISSO, status: "confirmed" });
    const segunda = await marcar();
    expect(efeito.vezes).toBe(1);
    expect(segunda.structuredContent).toEqual(primeira.structuredContent);
    expect(recibo(segunda)).toMatchObject({
      receipt_id: recibo(primeira).receipt_id,
      state: "rejected",
      outcome: "not_applied",
      deduplicated: true,
      error: { detail: "agenda_horario_indisponivel" },
    });
    expect((await chamar("desklabs_get_receipt", { idempotency_key: CHAVE })).structuredContent).toMatchObject({
      found: true,
      receipt: { state: "rejected", outcome: "not_applied" },
    });
  });

  it("a remarcação recusada também encerra a chave", async () => {
    efeito.remarcacaoReal = true;
    const remarcar = () =>
      chamar(
        "crm_reschedule_appointment",
        { appointment_id: COMPROMISSO, new_starts_at: PEDIDO.starts_at },
        { contexto: contexto() },
      );
    const primeira = await remarcar();
    expect(recibo(primeira)).toMatchObject({ state: "rejected", outcome: "not_applied", deduplicated: false, error: { detail: "not_found" } });
    const segunda = await remarcar();
    expect(segunda.structuredContent).toEqual(primeira.structuredContent);
    expect(recibo(segunda)).toMatchObject({ outcome: "not_applied", deduplicated: true });
  });

  it("sem contexto, a recusa libera a chave como sempre", async () => {
    efeito.fazer = lanca(422, "agenda_horario_indisponivel");
    await marcar({ cabecalho: CHAVE });
    efeito.fazer = () => ({ id: COMPROMISSO, status: "confirmed" });
    expect((await marcar({ cabecalho: CHAVE })).structuredContent).toMatchObject({ marcado: true });
  });

  it("incerto não leva isError, que convida o cliente genérico a repetir", async () => {
    efeito.fazer = () => {
      throw new Error("caiu no meio");
    };
    const r = await marcar();
    expect(recibo(r)).toMatchObject({ outcome: "unknown" });
    expect(r.isError).toBeUndefined();
    expect((await marcar({ cabecalho: OUTRA_CHAVE })).isError).toBe(true);
  });

  // A agenda do dublê está sempre cheia: o que muda é o que se sabe da chave.
  const conferirEMarcar = () =>
    chamar(
      "crm_find_and_book_appointment",
      { event_type_slug: "consulta", dia: "2027-03-01", horario: "14:00", contact_id: CONTATO },
      { contexto: contexto() },
    );

  it.each([
    ["chave nunca vista", [], "horario_indisponivel", "not_applied", "invalid_request"],
    ["tentativa em curso", [reserva()], "idempotency_in_progress", "unknown", "idempotency_in_progress"],
    ["tentativa que morreu sem recibo", [reserva({ expires_at: new Date(Date.now() - 1000).toISOString() })], "horario_indisponivel", "unknown", "outcome_unknown"],
    ["recibo de outra organização", [reserva({ organization_id: OUTRA_ORG })], "horario_indisponivel", "not_applied", "invalid_request"],
  ])("horário ocupado, %s", async (_caso, linhas, motivo, outcome, code) => {
    banco.tabelas.idempotency_keys = linhas;
    const r = await conferirEMarcar();
    expect(r.structuredContent).toMatchObject({ marcado: false, motivo });
    expect(recibo(r)).toMatchObject({ outcome, error: { code } });
  });

  it("a agenda que não pôde ser lida não é recusa: nada fica gravado, e a chave continua servindo", async () => {
    agenda.falha = true;
    const r = await conferirEMarcar();
    expect(r.structuredContent).toMatchObject({ marcado: false, motivo: "erro_interno" });
    expect(recibo(r)).toMatchObject({ outcome: "unknown", error: { retry: "same_key" } });
    expect(banco.tabelas.idempotency_keys).toMatchObject([{ status_code: null }]);
  });

  it("sem conseguir ler a chave, a recusa não vira prova de que nada foi feito", async () => {
    banco.leituraFalha = true;
    expect(recibo(await conferirEMarcar())).toMatchObject({ outcome: "unknown" });
  });

  it("sem conseguir reservar a chave, não marca, e a repetição com a mesma chave marca uma vez", async () => {
    banco.reservaFalha = true;
    const r = await marcar();
    expect(efeito.vezes).toBe(0);
    expect(recibo(r)).toMatchObject({ outcome: "unknown", error: { retry: "same_key" } });
    expect(JSON.stringify(r)).not.toContain("conexao caiu");
    banco.reservaFalha = false;
    expect(recibo(await marcar())).toMatchObject({ outcome: "applied" });
    expect(efeito.vezes).toBe(1);
  });

  it("só com o cabeçalho também não marca sem reserva: a repetição marcaria de novo", async () => {
    banco.reservaFalha = true;
    expect((await marcar({ cabecalho: CHAVE })).isError).toBe(true);
    expect(efeito.vezes).toBe(0);
  });

  it("a ação que perdeu a chave numa corrida não tira a resposta de quem a ganhou", async () => {
    await marcar();
    banco.tabelas.idempotency_keys!.push(reserva({ endpoint: REMARCAR, expires_at: new Date(Date.now() - 1000).toISOString() }));
    expect(recibo(await marcar())).toMatchObject({ outcome: "applied", deduplicated: true, resource: { id: COMPROMISSO } });
    expect(efeito.vezes).toBe(1);
  });

  it("recusada com contexto, a chave continua encerrada para quem repete só com o cabeçalho", async () => {
    efeito.fazer = lanca(422, "agenda_horario_indisponivel");
    await marcar();
    efeito.fazer = () => ({ id: COMPROMISSO, status: "confirmed" });
    expect((await marcar({ cabecalho: CHAVE })).structuredContent).toMatchObject({ marcado: false, motivo: "agenda_horario_indisponivel" });
    expect(efeito.vezes).toBe(1);
  });

  it("papel insuficiente: rejected/forbidden, sem efeito", async () => {
    const r = await marcar({ contexto: contexto(), auth: { role: "agent" } });
    expect(r.isError).toBe(true);
    expect(erro(r)).toMatchObject({ code: "forbidden", outcome: "not_applied" });
    // Recusada antes da ferramenta: a chave não é gasta, e não há recibo dela.
    expect(r._meta).not.toHaveProperty([RECIBO]);
    expect(efeito.vezes).toBe(0);
  });
});

describe("o contexto é conferido antes do efeito, e a recusa é auditada", () => {
  it.each([
    ["não é objeto", "texto", "invalid_request"],
    ["sem correlação", contexto({ correlation_id: undefined }), "invalid_request"],
    ["chave que não é UUID", contexto({ idempotency_key: "abc" }), "invalid_request"],
    ["hop negativo", contexto({ hop: -1 }), "invalid_request"],
    ["ator sem produto", contexto({ actor: { installation_id: INSTALACAO } }), "invalid_request"],
    ["hop acima do teto", contexto({ hop: 9 }), "hop_limit_exceeded"],
    ["versão sem interseção", contexto({ protocol_version: "0.2.0" }), "unsupported_version"],
    ["versão nova de formato desconhecido", { protocol_version: "1.0.0" }, "unsupported_version"],
    ["prazo vencido", contexto({ expires_at: "2020-01-01T00:00:00Z" }), "expired"],
  ])("%s", async (_caso, ctx, code) => {
    const r = await marcar({ contexto: ctx });
    expect(r.isError).toBe(true);
    expect(erro(r)).toMatchObject({ code, outcome: "not_applied", type: `urn:desklabs:protocol:0.1:error:${code}` });
    expect(JSON.parse(r.content[0]!.text)).toEqual(erro(r));
    expect(efeito.vezes).toBe(0);
    expect(auditSpy).toHaveBeenCalledOnce();
    expect(metadata()).toMatchObject({ success: false, desfecho: "recusa", motivo: code });
  });

  it("vale em ferramenta que não honra a chave", async () => {
    const r = await chamar("crm_create_task", { titulo: "x" }, { contexto: contexto({ hop: 9 }) });
    expect(r.isError).toBe(true);
    expect(erro(r)).toMatchObject({ code: "hop_limit_exceeded", status: 409, retry: "never" });
    expect(r._meta).not.toHaveProperty([RECIBO]);
    expect(efeito.vezes).toBe(0);
  });

  it("recusa de papel em ferramenta que não honra a chave também leva o código do protocolo", async () => {
    const r = await chamar("crm_create_task", { titulo: "x" }, { contexto: contexto(), auth: { role: "viewer" } });
    expect(erro(r)).toMatchObject({ code: "forbidden", outcome: "not_applied" });
  });

  it("a linha da versão (0.1) vale como a versão, e UUID maiúsculo não: a chave é comparada byte a byte", async () => {
    expect(recibo(await marcar({ contexto: contexto({ protocol_version: "0.1" }) }))).toMatchObject({ outcome: "applied" });
    expect(erro(await marcar({ contexto: contexto({ idempotency_key: CHAVE.toUpperCase() }) }))).toMatchObject({ code: "invalid_request" });
  });

  it("hop 8, prazo no futuro, versão 0.1.x e campo desconhecido passam", async () => {
    const r = await marcar({
      contexto: contexto({ hop: 8, expires_at: "2999-01-01T00:00:00Z", protocol_version: "0.1.7", novidade: 1 }),
    });
    expect(recibo(r)).toMatchObject({ outcome: "applied" });
  });

  it.each([
    ["cabeçalho", { contexto: contexto(), cabecalho: OUTRA_CHAVE }, {}],
    ["argumento", { contexto: contexto() }, { idempotency_key: OUTRA_CHAVE }],
  ])("chave do contexto diferente da do %s: recusa", async (_caso, o, extra) => {
    const r = await chamar(
      "crm_reschedule_appointment",
      { appointment_id: COMPROMISSO, new_starts_at: PEDIDO.starts_at, ...extra },
      o,
    );
    expect(erro(r)).toMatchObject({ code: "invalid_request" });
    expect(efeito.vezes).toBe(0);
  });

  it("recusa de repetição, com tentativa anterior sem desfecho, não afirma not_applied", async () => {
    banco.tabelas.idempotency_keys = [reserva({ expires_at: new Date(Date.now() - 1000).toISOString() })];
    const r = await marcar({ contexto: contexto({ expires_at: "2020-01-01T00:00:00Z" }) });
    expect(erro(r)).toMatchObject({ code: "expired", outcome: "unknown" });
    expect(r._meta).not.toHaveProperty([RECIBO]);
  });

  it("vencida, a repetição do que já teve resposta recebe o recibo, e não expired", async () => {
    await marcar();
    const r = await marcar({ contexto: contexto({ expires_at: "2020-01-01T00:00:00Z" }) });
    expect(recibo(r)).toMatchObject({ outcome: "applied", deduplicated: true, resource: { id: COMPROMISSO } });
    expect(efeito.vezes).toBe(1);
  });

  it("vencida com a primeira tentativa em curso: idempotency_in_progress, e não expired", async () => {
    banco.tabelas.idempotency_keys = [reserva()];
    const r = await marcar({ contexto: contexto({ expires_at: "2020-01-01T00:00:00Z" }) });
    expect(erro(r)).toMatchObject({ code: "idempotency_in_progress", outcome: "unknown" });
    expect(efeito.vezes).toBe(0);
  });
});

describe("auditoria", () => {
  it.each([
    ["com contexto", { contexto: contexto() }],
    ["só com o cabeçalho", { cabecalho: CHAVE }],
  ])("leva a chave e o compromisso: a linha da chave some em 24 horas (%s)", async (_caso, o) => {
    await marcar(o);
    expect(metadata()).toMatchObject({ idempotency_key: CHAVE, resource: { type: "appointment", id: COMPROMISSO } });
  });

  it("leva correlação, causa, hop e ator, e nada além", async () => {
    await marcar({ contexto: contexto({ actor: { ...contexto().actor, telefone: "+5511999990000" } }) });
    expect(metadata()).toMatchObject({
      correlation_id: CORRELACAO,
      causation_id: CAUSA,
      hop: 1,
      actor: { product: "deskvoice", installation_id: INSTALACAO, agent: "recepcao", execution_id: OUTRA_CHAVE },
    });
    expect(JSON.stringify(metadata())).not.toContain("5511999990000");
  });

  it.each(["Maria da Silva", "maria@exemplo.com", "+5511999990000", "5511999990000"])(
    "agente com cara de dado pessoal (%s) não é gravado, e a chamada segue",
    async (agent) => {
      const r = await marcar({ contexto: contexto({ actor: { product: "deskvoice", installation_id: INSTALACAO, agent } }) });
      expect(recibo(r)).toMatchObject({ outcome: "applied" });
      expect(metadata().actor).toEqual({ product: "deskvoice", installation_id: INSTALACAO });
    },
  );
});

describe("desklabs_get_receipt", () => {
  const consultar = (o: Parameters<typeof chamar>[2] = {}) => chamar("desklabs_get_receipt", { idempotency_key: CHAVE }, o);

  it("devolve o recibo sem corpo nem dado pessoal, com o mesmo id da resposta original", async () => {
    const original = recibo(await marcar());
    banco.tabelas.idempotency_keys![0]!.response_body = gravado().response_body;
    const r = await consultar({ contexto: contexto({ idempotency_key: OUTRA_CHAVE }) });
    expect(r.structuredContent).toMatchObject({
      found: true,
      absence_is_proof: false,
      receipt: {
        receipt_id: original.receipt_id,
        idempotency_key: CHAVE,
        correlation_id: CORRELACAO,
        state: "completed",
        outcome: "applied",
        deduplicated: true,
        resource: { type: "appointment", id: COMPROMISSO },
      },
    });
    expect(r.content[0]!.text).not.toContain("nome do cliente");
    expect(r.content[0]!.text).not.toContain(CONTATO);
  });

  it("sem contexto, a correlação é a própria chave: o recibo nunca sai sem ela", async () => {
    banco.tabelas.idempotency_keys = [gravado()];
    expect((await consultar()).structuredContent).toMatchObject({ receipt: { correlation_id: CHAVE } });
  });

  it("em curso: working/unknown", async () => {
    banco.tabelas.idempotency_keys = [reserva()];
    expect((await consultar()).structuredContent).toMatchObject({ found: true, receipt: { state: "working", outcome: "unknown" } });
  });

  it.each([
    ["nunca vista", []],
    ["reserva liberada ou morta", [reserva({ expires_at: new Date(Date.now() - 1000).toISOString() })]],
    ["recibo vencido", [gravado({ expires_at: new Date(Date.now() - 1000).toISOString() })]],
    ["de outra organização", [gravado({ organization_id: OUTRA_ORG })]],
    ["de outra rota", [gravado({ endpoint: "/api/v1/messages" })]],
  ])("%s: found false, e a ausência não prova nada", async (_caso, linhas) => {
    banco.tabelas.idempotency_keys = linhas;
    expect((await consultar()).structuredContent).toEqual({ found: false, absence_is_proof: false });
  });

  const recusada = (over: Linha = {}) =>
    gravado({ status_code: 409, response_body: { codigo: "horario_indisponivel" }, expires_at: new Date().toISOString(), ...over });

  it("uma ação recusada e a outra feita com a mesma chave: o recibo é o da que foi feita", async () => {
    for (const linhas of [
      [recusada(), gravado({ endpoint: REMARCAR, status_code: 200 })],
      [gravado(), recusada({ endpoint: REMARCAR })],
    ]) {
      banco.tabelas.idempotency_keys = linhas;
      expect((await consultar()).structuredContent).toMatchObject({
        found: true,
        receipt: { state: "completed", outcome: "applied", resource: { id: COMPROMISSO } },
      });
    }
  });

  it.each([
    ["as duas feitas", () => [gravado(), gravado({ endpoint: REMARCAR })]],
    ["as duas recusadas", () => [recusada(), recusada({ endpoint: REMARCAR })]],
    ["uma recusada e a outra em curso", () => [recusada(), reserva({ endpoint: REMARCAR })]],
  ])("a mesma chave em duas operações, %s: conflito, sem afirmar que nada foi feito", async (_caso, linhas) => {
    banco.tabelas.idempotency_keys = linhas();
    const r = await consultar();
    expect(r.isError).toBe(true);
    expect(erro(r)).toMatchObject({ code: "idempotency_conflict", outcome: "unknown" });
  });

  it("falha de leitura é erro do protocolo, e não ausência, sem a mensagem do banco", async () => {
    banco.leituraFalha = true;
    const r = await consultar();
    expect(r.isError).toBe(true);
    expect(erro(r)).toMatchObject({ code: "internal", outcome: "unknown" });
    expect(r.content[0]!.text).toContain(REQUEST_ID);
    expect(JSON.stringify(r)).not.toContain("conexao caiu");
  });

  it.each([
    ["papel insuficiente", { auth: { role: "viewer" as const } }, CHAVE, "forbidden"],
    ["chave que não é UUID", {}, "abc", "invalid_request"],
  ])("%s, sem contexto: isError sempre com o erro do protocolo", async (_caso, o, chave, code) => {
    const r = await chamar("desklabs_get_receipt", { idempotency_key: chave }, o);
    expect(r.isError).toBe(true);
    expect(erro(r)).toMatchObject({ code });
  });
});

describe("desklabs_get_manifest", () => {
  type Capacidade = { name: string; tool: string; requires_approval: boolean; kind: string; effect: string; idempotency: { honored: boolean; ttl_seconds?: number } };
  const manifesto = async (auth: Partial<McpAuthResult> = {}, ligados: Ligados = {}) => {
    banco.tabelas.api_tokens = [
      { id: TOKEN, organization_id: OUTRA_ORG, expires_at: "2000-01-01T00:00:00Z" },
      { id: TOKEN, organization_id: ORG, expires_at: "2030-01-01T00:00:00+00:00" },
    ];
    const r = await chamar("desklabs_get_manifest", {}, { auth, ...ligados });
    return r.structuredContent as unknown as {
      protocol: { version: string; compatible: string[]; profiles: string[] };
      installation_id: string;
      link: { id: string; granted: string[]; expires_at?: string };
      capabilities: Capacidade[];
      limits: { max_hop: number };
    };
  };

  it("o operador vê as três que honram a chave; a que não honra diz que não honra", async () => {
    const m = await manifesto();
    expect(m.protocol).toMatchObject({ version: "0.1.0", compatible: ["0.1.0"] });
    expect(m.installation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(m.link).toMatchObject({ id: TOKEN, expires_at: "2030-01-01T00:00:00.000Z" });
    expect(m.limits.max_hop).toBe(8);
    expect(m.capabilities.filter((c) => c.idempotency.honored).map((c) => c.name).sort()).toEqual([
      "appointments.book",
      "appointments.check_and_book",
      "appointments.reschedule",
    ]);
    expect(Object.fromEntries(m.capabilities.filter((c) => c.idempotency.honored).map((c) => [c.name, c.tool]))).toEqual({
      "appointments.book": "crm_book_appointment",
      "appointments.check_and_book": "crm_find_and_book_appointment",
      "appointments.reschedule": "crm_reschedule_appointment",
    });
    expect(m.capabilities.find((c) => c.name === "crm_create_task")).toMatchObject({
      kind: "action",
      effect: "irreversible",
      idempotency: { honored: false },
    });
    expect(m.link.granted).toEqual(m.capabilities.map((c) => c.name));
  });

  it("cobrar o cliente só existe no turno do agente: o manifesto não a anuncia, com módulo e capacidade ligados", async () => {
    const m = await manifesto({}, { modulos: ["link_de_pagamento"], capacidades: ["recebimento_conectado"] });
    // Controle: o manifesto respondeu com as ações do token.
    expect(m.capabilities.map((c) => c.tool)).toContain("crm_create_task");
    expect(m.capabilities.map((c) => c.tool)).not.toContain("crm_solicitar_pagamento");
    expect(m.link.granted).not.toContain("crm_solicitar_pagamento");
  });

  it("não declara perfil enquanto o verificador não roda no CI", async () => {
    expect((await manifesto()).protocol.profiles).toEqual([]);
  });

  it.each([
    ["ativo", { is_active: true }, true],
    ["desativado", { is_active: false }, false],
    ["de outra organização", { organization_id: OUTRA_ORG }, false],
  ])("tipo que pede a confirmação da equipe, %s: só marcar pode voltar aguardando", async (_caso, over, esperado) => {
    banco.tabelas.calendar_event_types = [{ organization_id: ORG, is_active: true, requires_confirmation: true, ...over }];
    const m = await manifesto();
    expect(m.capabilities.filter((c) => c.requires_approval).map((c) => c.name)).toEqual(
      esperado ? ["appointments.book", "appointments.check_and_book"] : [],
    );
  });

  it("responde a qualquer versão e ignora argumento desconhecido", async () => {
    const r = await chamar("desklabs_get_manifest", { futuro: "x" }, { contexto: contexto({ protocol_version: "99.0.0" }) });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ protocol: { compatible: ["0.1.0"] } });
  });

  it.each([
    ["papel menor", { role: "agent" as const }, ["crm_create_task"]],
    ["só leitura", { scopes: ["mcp:read"] }, []],
  ])("%s: só o que o token alcança", async (_caso, auth, acoes) => {
    const m = await manifesto(auth);
    expect(m.capabilities.filter((c) => c.kind === "action").map((c) => c.name)).toEqual(acoes);
  });
});
