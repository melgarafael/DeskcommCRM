import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/v1/ai/inbox/route";
import { PATCH } from "@/app/api/v1/ai/inbox/[id]/route";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { audit } from "@/lib/audit";
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
const org = "11111111-1111-4111-8111-111111111111", id = "22222222-2222-4222-8222-222222222222";
const item = { id, kind: "handoff", ref_kind: "conversation", ref_id: id, status: "open" };
const calls: string[][] = [];
function client(admin: boolean, readable = false) {
  return { from(table: string) {
    calls.push([admin ? "admin" : "authenticated", table]);
    const chain = {
      select: () => chain, order: () => chain, limit: () => chain, range: () => chain,
      eq: (key: string, value: string) => { calls.push([key, value]); return chain; },
      in: () => chain, update: () => chain, or: () => chain,
      maybeSingle: async () => ({ data: item, error: null }),
      then: (resolve: (data: unknown) => unknown) => Promise.resolve({ data: admin || table === "agent_inbox_items" ? [item] : readable ? [{ id }] : [], error: null, count: 1 }).then(resolve),
    }; return chain;
  } };
}
beforeEach(() => {
  vi.clearAllMocks(); calls.length = 0;
  vi.mocked(requireRole).mockResolvedValue({ ok: true, org: { orgId: org, role: "agent", name: "Org" }, user: { id: "actor" } } as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createAdminClient).mockReturnValue(client(true) as unknown as ReturnType<typeof createAdminClient>);
  vi.mocked(createClient).mockResolvedValue(client(false) as unknown as Awaited<ReturnType<typeof createClient>>);
});
/** A sessão lê os avisos de `avisos`; as demais tabelas, da sessão padrão. */
function sessaoComAvisos(avisos: { from: (tabela: string) => unknown }) {
  const resto = client(false);
  vi.mocked(createClient).mockResolvedValue({
    from: (tabela: string) => (tabela === "agent_inbox_items" ? avisos.from(tabela) : resto.from(tabela)),
  } as unknown as Awaited<ReturnType<typeof createClient>>);
}
describe("API Central projeta destinos com sessão", () => {
  it("a sessão lista os avisos e autentica o destino: zero linha RLS não herda existência do aviso", async () => {
    const response = await GET(new NextRequest("http://localhost/api/v1/ai/inbox"));
    expect(response.status).toBe(200);
    expect((await response.json()).data.items[0].destination.estado).toBe("indisponivel");
    // Fila aberta: por gravidade, o servidor marca a janela e a sessão a lê.
    for (const quem of ["admin", "authenticated"])
      expect(calls.filter(c => c[0] === quem && c[1] === "agent_inbox_items"), quem).toHaveLength(3);
    expect(calls).toContainEqual(["authenticated", "conversations"]);
    // #5351: 6 da fila + a conversa do destino + a conversa do negócio.
    expect(calls.filter(c => c[0] === "organization_id")).toEqual(Array(8).fill(["organization_id", org]));
    expect(requireRole).toHaveBeenCalledWith("agent", expect.any(Object));
    expect(audit).not.toHaveBeenCalled();
  });
  it("controle positivo recebe URL apenas pela leitura autenticada", async () => {
    vi.mocked(createClient).mockResolvedValue(client(false, true) as unknown as Awaited<ReturnType<typeof createClient>>);
    const response = await GET(new NextRequest("http://localhost/api/v1/ai/inbox"));
    expect((await response.json()).data.items[0].destination.href).toBe(`/app/inbox/${id}`);
  });
  it.each([401, 403])("nega %i antes de consultar: cookie requerido e viewer não elevado", async status => {
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: new Response(null, { status }) } as Awaited<ReturnType<typeof requireRole>>);
    expect((await GET(new NextRequest("http://localhost/api/v1/ai/inbox", { headers: { Authorization: "Bearer dsk_fake" } }))).status).toBe(status);
    expect(createAdminClient).not.toHaveBeenCalled(); expect(createClient).not.toHaveBeenCalled();
  });
  it.each(["resolved", "open"])("PATCH %s continua filtrado e auditado", async status => {
    const response = await PATCH(new NextRequest(`http://localhost/api/v1/ai/inbox/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }), { params: Promise.resolve({ id }) });
    expect(response.status).toBe(200);
    expect(calls).toContainEqual(["organization_id", org]);
    expect(audit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: "ai.inbox_item_status_changed", organizationId: org, actorUserId: "actor", resourceId: id, metadata: { status } }));
  });
});

describe("Central: fila aberta por gravidade", () => {
  // Cada consulta devolve só as linhas da gravidade filtrada, em ordem de data
  // desc — o que o Postgres faria. A pergunta é o que a ROTA monta com isso.
  const linhas = [
    { id: "info-nova", severity: "info", created_at: "2026-09-26T10:00:00Z" },
    { id: "warn-nova", severity: "warn", created_at: "2026-09-26T09:00:00Z" },
    { id: "warn-velha", severity: "warn", created_at: "2026-09-20T09:00:00Z" },
    { id: "critico-velho", severity: "critical", created_at: "2026-09-01T09:00:00Z" },
  ].map(l => ({ ...l, kind: "handoff", ref_kind: null, ref_id: null, status: "open" }));
  const consultas: Record<string, string>[] = [];
  function banco() {
    return { from() {
      const filtros: Record<string, string> = {};
      let teto = Infinity;
      const chain = {
        select: () => chain, order: () => chain,
        limit: (n: number) => { teto = n; return chain; },
        eq: (k: string, v: string) => { filtros[k] = v; return chain; },
        in: () => chain, or: () => chain,
        then: (resolve: (d: unknown) => unknown) => {
          consultas.push(filtros);
          const data = linhas.filter(l => !filtros.severity || l.severity === filtros.severity).slice(0, teto);
          return Promise.resolve({ data, error: null, count: linhas.length }).then(resolve);
        },
      }; return chain;
    } };
  }
  beforeEach(() => {
    consultas.length = 0;
    sessaoComAvisos(banco());
  });
  const ids = async (qs: string) =>
    ((await (await GET(new NextRequest(`http://localhost/api/v1/ai/inbox${qs}`))).json()).data.items as { id: string }[]).map(i => i.id);

  it("crítico antigo sai acima de aviso novo; entre iguais, o mais recente", async () => {
    expect(await ids("")).toEqual(["critico-velho", "warn-nova", "warn-velha", "info-nova"]);
  });
  it("o limite corta por baixo: o crítico mais antigo nunca fica de fora", async () => {
    expect(await ids("?limit=2")).toEqual(["critico-velho", "warn-nova"]);
  });
  it("resolvidos seguem histórico: uma consulta, mais recente primeiro, sem filtro de gravidade", async () => {
    await ids("?status=resolved");
    const daLista = consultas.filter(c => c.status === "resolved");
    expect(daLista).toHaveLength(1);
    expect(daLista[0]).not.toHaveProperty("severity");
  });
});

describe("Central: a rota devolve aviso por aviso (issue #5351)", () => {
  // O sino (useSonsDaCentral) e o cartão de proposta leem ESTA resposta. Com o
  // agrupamento por negócio dentro da rota, o aviso de etapa (`info`) sumia
  // atrás de um `warn` do mesmo negócio e o som de venda não tocava. Agrupar é
  // da tela (AgentInboxList); aqui a lista segue 1:1 com agent_inbox_items.
  const lead = "33333333-3333-4333-8333-333333333333";
  const linhas = [
    { id: "parada", severity: "warn", created_at: "2026-11-28T10:00:00Z" },
    { id: "etapa", severity: "info", created_at: "2026-11-28T11:00:00Z" },
  ].map(l => ({ ...l, kind: "other", ref_kind: "lead", ref_id: lead, status: "open" }));
  beforeEach(() => {
    sessaoComAvisos({ from() {
      const filtros: Record<string, string> = {};
      const chain = {
        select: () => chain, order: () => chain, limit: () => chain, or: () => chain, in: () => chain,
        eq: (k: string, v: string) => { filtros[k] = v; return chain; },
        then: (resolve: (d: unknown) => unknown) =>
          Promise.resolve({ data: linhas.filter(l => !filtros.severity || l.severity === filtros.severity), error: null, count: linhas.length }).then(resolve),
      }; return chain;
    } });
  });
  it("dois avisos do mesmo negócio chegam como dois itens, sem grupo", async () => {
    const items = (await (await GET(new NextRequest("http://localhost/api/v1/ai/inbox"))).json()).data.items as Record<string, unknown>[];
    expect(items.map(i => i.id)).toEqual(["parada", "etapa"]);
    expect(items.some(i => "grupo" in i)).toBe(false);
  });
});
