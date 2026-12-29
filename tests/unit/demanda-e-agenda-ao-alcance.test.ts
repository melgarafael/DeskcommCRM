// @vitest-environment node
/**
 * Editar uma demanda e ligar um horário a uma conversa pedem que a linha esteja ao
 * alcance de quem pede. Quem responde é o cliente da requisição (RLS); a escrita vem depois.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-000000000001";
const ANA = "00000000-0000-4000-8000-000000000002";
const DEMANDA = "00000000-0000-4000-8000-000000000011";
const CONVERSA = "00000000-0000-4000-8000-000000000021";
const TIPO = "00000000-0000-4000-8000-000000000031";

type Resposta = { data: unknown; error: { code?: string; message: string } | null };
const h = vi.hoisted(() => ({
  sessao: {} as unknown,
  servidor: {} as unknown,
  marcar: vi.fn(async () => ({ id: "agendamento" })),
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.servidor }));
vi.mock("@/lib/api/auth-dual", () => ({
  tetoDeEscritaDoToken: vi.fn(async () => null),
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    via: "session",
    organizationId: ORG,
    actor: { type: "user", id: ANA, role: "agent" },
    idioma: "pt-BR",
    supabase: h.sessao,
  })),
}));
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", async (original) => ({
  ...(await original<object>()),
  marcarAgendamentoHandler: h.marcar,
}));

import { POST as marcar } from "@/app/api/v1/agenda/agendamentos/route";
import { PATCH as editarDemanda } from "@/app/api/v1/demandas/[id]/route";

/** Um cliente que responde sempre a mesma coisa e anota tabela, filtros e escritas. */
function cliente(resposta: Resposta) {
  const visto = { tabelas: [] as string[], filtros: [] as unknown[][], escritas: 0 };
  const q: Record<string, unknown> = {};
  for (const m of ["select", "is"]) q[m] = () => q;
  q.eq = (...f: unknown[]) => (visto.filtros.push(f), q);
  q.update = () => ((visto.escritas += 1), q);
  q.maybeSingle = async () => resposta;
  const from = (tabela: string) => (visto.tabelas.push(tabela), q);
  const rpc = async () => ((visto.escritas += 1), resposta);
  return { db: { from, rpc }, visto };
}

const NADA: Resposta = { data: null, error: null };
const pedido = (caminho: string, method: string, corpo: unknown) =>
  new NextRequest(`http://localhost${caminho}`, { method, body: JSON.stringify(corpo) });
const editar = (corpo: unknown) =>
  editarDemanda(pedido(`/api/v1/demandas/${DEMANDA}`, "PATCH", corpo), { params: Promise.resolve({ id: DEMANDA }) });

let servidor: ReturnType<typeof cliente>;
beforeEach(() => {
  h.marcar.mockClear();
  servidor = cliente({ data: { id: DEMANDA }, error: null });
  h.servidor = servidor.db;
});

describe.each([
  ["marcar o próximo passo", { proximo_passo: "Ligar amanhã" }],
  ["encerrar", { action: "encerrar", desfecho: "resolvida", expected_revision: 1 }],
])("demanda: %s", (_nome, corpo) => {
  it("fora do alcance: 404 e nada é gravado", async () => {
    const sessao = cliente(NADA);
    h.sessao = sessao.db;
    expect((await editar(corpo)).status).toBe(404);
    expect(sessao.visto.tabelas).toEqual(["demandas"]);
    expect(sessao.visto.filtros).toEqual([["id", DEMANDA], ["organization_id", ORG]]);
    expect(servidor.visto.escritas).toBe(0);
  });

  it("a leitura que falha não vira permissão: 500 e nada é gravado", async () => {
    h.sessao = cliente({ data: null, error: { code: "57014", message: "tempo esgotado" } }).db;
    expect((await editar(corpo)).status).toBe(500);
    expect(servidor.visto.escritas).toBe(0);
  });

  it("ao alcance: grava", async () => {
    h.sessao = cliente({ data: { id: DEMANDA }, error: null }).db;
    expect((await editar(corpo)).status).toBe(200);
    expect(servidor.visto.escritas).toBe(1);
  });
});

describe("agenda: a conversa do horário", () => {
  const horario = { event_type_id: TIPO, starts_at: "2027-01-10T12:00:00Z" };
  const pedir = (corpo: unknown) => marcar(pedido("/api/v1/agenda/agendamentos", "POST", corpo));

  it("fora do alcance: 404 e o horário não é marcado", async () => {
    h.sessao = cliente(NADA).db;
    expect((await pedir({ ...horario, conversation_id: CONVERSA })).status).toBe(404);
    expect(h.marcar).not.toHaveBeenCalled();
  });

  it("ao alcance: marca", async () => {
    h.sessao = cliente({ data: { id: CONVERSA }, error: null }).db;
    expect((await pedir({ ...horario, conversation_id: CONVERSA })).status).toBe(201);
    expect(h.marcar).toHaveBeenCalledTimes(1);
  });

  it("sem conversa: marca sem perguntar", async () => {
    const sessao = cliente(NADA);
    h.sessao = sessao.db;
    expect((await pedir(horario)).status).toBe(201);
    expect(sessao.visto.tabelas).toEqual([]);
  });
});
