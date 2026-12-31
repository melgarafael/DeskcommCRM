/**
 * /api/v1/vendas — registrar e listar vendas.
 *
 *  1. registrar: grava com a organização do COOKIE, a moeda do NEGÓCIO (a da
 *     organização quando o negócio não tem), a
 *     tag normalizada, o contato herdado do negócio, e audita;
 *  2. negócio de outra organização (ou invisível pela RLS) → 404, nada gravado;
 *  3. contato que não é o do negócio → 422; contato de outra organização → 404;
 *  4. corpo inválido (valor zero, data no futuro, sem negócio nem contato) →
 *     422, sem tocar no banco;
 *  5. listar filtra pela organização e pelo negócio.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/api/idempotency", async (original) => ({
  ...(await original<typeof import("@/lib/api/idempotency")>()),
  comIdempotencia: vi.fn(),
}));

import { comIdempotencia } from "@/lib/api/idempotency";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { GET, POST } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const LEAD = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const OUTRO_CONTATO = "44444444-4444-4444-8444-444444444444";
const USUARIO = "55555555-5555-4555-8555-555555555555";
const LEAD_DE_FORA = "66666666-6666-4666-8666-666666666666";
const LEAD_EM_DOLAR = "77777777-7777-4777-8777-777777777777";

type Linha = Record<string, unknown>;

/** In-memory PostgREST: applies filters, ordering, page limits, and the response cap. */
function banco(tabelas: Record<string, Linha[]>, maxRows = 1000) {
  const inserts: Array<{ tabela: string; linha: Linha }> = [];
  const filtrosVistos: Array<{ tabela: string; filtros: Array<[string, unknown]> }> = [];
  function from(tabela: string) {
    const filtros: Array<[string, unknown]> = [];
    filtrosVistos.push({ tabela, filtros });
    let inserida: Linha | null = null;
    let limite = maxRows;
    let inicio = 0;
    let contar = false;
    const ordens: Array<[string, boolean]> = [];
    const casa = () => (tabelas[tabela] ?? []).filter((l) => filtros.every(([c, v]) => l[c] === v));
    const q: Record<string, unknown> = {
      select(_colunas: string, opcoes?: { count?: string }) {
        contar = opcoes?.count === "exact";
        return q;
      },
      eq(c: string, v: unknown) {
        filtros.push([c, v]);
        return q;
      },
      order(coluna: string, opcoes?: { ascending?: boolean }) {
        ordens.push([coluna, opcoes?.ascending !== false]);
        return q;
      },
      limit(n: number) { limite = Math.min(maxRows, n); return q; },
      range(de: number, ate: number) {
        inicio = de;
        limite = Math.min(maxRows, ate - de + 1);
        return q;
      },
      insert(linha: Linha) {
        inserida = { id: "venda-nova", created_at: "2026-11-21T00:00:00Z", ...linha };
        inserts.push({ tabela, linha });
        return q;
      },
      maybeSingle: async () => ({ data: casa()[0] ?? null, error: null }),
      single: async () => ({ data: inserida, error: null }),
      then(ok: (v: unknown) => unknown) {
        const linhas = casa().sort((a, b) => {
          for (const [coluna, asc] of ordens) {
            const comparacao = String(a[coluna]).localeCompare(String(b[coluna]));
            if (comparacao) return asc ? comparacao : -comparacao;
          }
          return 0;
        });
        return Promise.resolve({
          data: linhas.slice(inicio, inicio + limite),
          count: contar ? linhas.length : null,
          error: null,
        }).then(ok);
      },
    };
    return q;
  }
  return { cliente: { from: vi.fn(from) }, inserts, filtrosVistos };
}

function auth(role = "agent") {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USUARIO, idioma: "pt-BR" },
    org: { orgId: ORG, role, currency: "brl", timezone: "America/Sao_Paulo" },
  } as never);
}

const LEADS = [
  { id: LEAD, organization_id: ORG, contact_id: CONTATO },
  { id: LEAD_DE_FORA, organization_id: OUTRA_ORG, contact_id: CONTATO },
  { id: LEAD_EM_DOLAR, organization_id: ORG, contact_id: CONTATO, currency: "usd" },
];
const CONTATOS = [
  { id: CONTATO, organization_id: ORG },
  { id: OUTRO_CONTATO, organization_id: OUTRA_ORG },
];

function montar(vendas: Linha[] = [], maxRows = 1000) {
  const sessao = banco({ crm_leads: LEADS, vendas_registradas: vendas }, maxRows);
  const admin = banco({ contacts: CONTATOS, vendas_registradas: vendas });
  vi.mocked(createClient).mockResolvedValue(sessao.cliente as never);
  vi.mocked(createAdminClient).mockReturnValue(admin.cliente as never);
  return { sessao, admin };
}

function postar(corpo: unknown, headers: Record<string, string> = {}) {
  return POST(
    new NextRequest("http://localhost/api/v1/vendas", { method: "POST", body: JSON.stringify(corpo), headers }),
  );
}

beforeEach(() => vi.clearAllMocks());

describe("POST /api/v1/vendas", () => {
  it("registra com a organização do cookie, moeda da org, tag normalizada e o contato do negócio", async () => {
    auth();
    const { admin } = montar();

    const res = await postar({ lead_id: LEAD, valor_cents: 18_000, data: "2026-11-20", tags: [" Atacado ", "ATACADO"] });

    expect(res.status).toBe(201);
    expect(admin.inserts).toHaveLength(1);
    expect(admin.inserts[0]!.linha).toMatchObject({
      organization_id: ORG,
      lead_id: LEAD,
      contact_id: CONTATO,
      valor_cents: 18_000,
      currency: "BRL",
      data: "2026-11-20",
      tags: ["atacado"],
      created_by: USUARIO,
    });
    expect(vi.mocked(audit)).toHaveBeenCalledWith(expect.objectContaining({ action: "venda.registrada", organizationId: ORG }));
  });

  it("negócio em outra moeda: a venda é gravada na moeda do NEGÓCIO, a que a soma do Valor conta", async () => {
    auth();
    const { admin } = montar();

    const res = await postar({ lead_id: LEAD_EM_DOLAR, valor_cents: 5_000, data: "2026-11-20" });

    expect(res.status).toBe(201);
    expect(admin.inserts[0]!.linha.currency).toBe("USD");
  });

  it("ignora organization_id do corpo: a org é sempre a do cookie", async () => {
    auth();
    const { admin } = montar();

    await postar({ lead_id: LEAD, valor_cents: 100, data: "2026-11-20", organization_id: OUTRA_ORG });

    expect(admin.inserts[0]!.linha.organization_id).toBe(ORG);
  });

  it("negócio de outra organização: 404 e nada gravado", async () => {
    auth();
    const { admin } = montar();

    const res = await postar({ lead_id: LEAD_DE_FORA, valor_cents: 100, data: "2026-11-20" });

    expect(res.status).toBe(404);
    expect(admin.inserts).toHaveLength(0);
  });

  it("contato que não é o do negócio: 422", async () => {
    auth();
    const { admin } = montar();

    const res = await postar({ lead_id: LEAD, contact_id: OUTRO_CONTATO, valor_cents: 100, data: "2026-11-20" });

    expect(res.status).toBe(422);
    expect(admin.inserts).toHaveLength(0);
  });

  it("só contato, mas de outra organização: 404", async () => {
    auth();
    const { admin } = montar();

    const res = await postar({ contact_id: OUTRO_CONTATO, valor_cents: 100, data: "2026-11-20" });

    expect(res.status).toBe(404);
    expect(admin.inserts).toHaveLength(0);
  });

  it.each([
    ["valor zero", { lead_id: LEAD, valor_cents: 0, data: "2026-11-20" }],
    ["data no futuro", { lead_id: LEAD, valor_cents: 100, data: "2099-01-01" }],
    ["sem negócio nem contato", { valor_cents: 100, data: "2026-11-20" }],
    ["data inválida", { lead_id: LEAD, valor_cents: 100, data: "20/11/2026" }],
  ])("%s: 422 sem tocar no banco", async (_caso, corpo) => {
    auth();
    const { admin } = montar();

    const res = await postar(corpo);

    expect(res.status).toBe(422);
    expect(admin.inserts).toHaveLength(0);
  });

  it("sem papel, devolve a resposta do portão", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden_role" } }), { status: 403 }),
    } as never);
    const { admin } = montar();

    const res = await postar({ lead_id: LEAD, valor_cents: 100, data: "2026-11-20" });

    expect(res.status).toBe(403);
    expect(admin.inserts).toHaveLength(0);
  });
});

describe("GET /api/v1/vendas", () => {
  it("lista pela organização do cookie e pelo negócio", async () => {
    auth("viewer");
    const { sessao } = montar([
      { id: "v1", organization_id: ORG, lead_id: LEAD, valor_cents: 100 },
      { id: "v2", organization_id: OUTRA_ORG, lead_id: LEAD, valor_cents: 999 },
    ]);

    const res = await GET(new NextRequest(`http://localhost/api/v1/vendas?lead_id=${LEAD}`));
    const corpo = (await res.json()) as { data: Array<{ id: string }> };

    expect(res.status).toBe(200);
    expect(corpo.data.map((v) => v.id)).toEqual(["v1"]);
    const filtros = sessao.filtrosVistos.find((f) => f.tabela === "vendas_registradas")!.filtros;
    expect(filtros).toContainEqual(["organization_id", ORG]);
    expect(filtros).toContainEqual(["lead_id", LEAD]);
  });

  it.each(["lead_id", "contact_id"] as const)("returns every registered sale for %s even with a smaller server page cap", async (campo) => {
    auth("viewer");
    const vendas = Array.from({ length: 1001 }, (_, i) => ({
      id: String(i + 1).padStart(4, "0"),
      organization_id: ORG,
      lead_id: LEAD,
      contact_id: CONTATO,
      currency: "BRL",
      valor_cents: 100,
      data: "2026-11-20",
      created_at: "2026-11-20T12:00:00Z",
    }));
    montar(vendas, 300);

    const chave = campo === "lead_id" ? LEAD : CONTATO;
    const res = await GET(new NextRequest(`http://localhost/api/v1/vendas?${campo}=${chave}`));
    const corpo = (await res.json()) as { data: Array<{ id: string; valor_cents: number }> };

    expect(res.status).toBe(200);
    expect(corpo.data).toHaveLength(1001);
    expect(new Set(corpo.data.map((venda) => venda.id)).size).toBe(1001);
    expect(corpo.data.reduce((total, venda) => total + venda.valor_cents, 0)).toBe(100_100);
    expect(corpo.data.map((venda) => venda.id)).toEqual(vendas.map((venda) => venda.id).reverse());
  });

  it("returns an error instead of a partial sales total when the bounded reader cannot finish", async () => {
    auth("viewer");
    const vendas = Array.from({ length: 1501 }, (_, i) => ({
      id: String(i + 1).padStart(4, "0"), organization_id: ORG, lead_id: LEAD, valor_cents: 100,
      data: "2026-11-20", created_at: "2026-11-20T12:00:00Z",
    }));
    montar(vendas, 300);

    const res = await GET(new NextRequest(`http://localhost/api/v1/vendas?lead_id=${LEAD}`));
    const corpo = await res.json();
    expect(res.status).toBe(500);
    expect(corpo.error.code).toBe("internal_error");
    expect(corpo.data).toBeUndefined();
  });

  it("sem negócio nem contato: 422", async () => {
    auth("viewer");
    montar();

    const res = await GET(new NextRequest("http://localhost/api/v1/vendas"));

    expect(res.status).toBe(422);
  });
});

describe("POST /api/v1/vendas — a mesma tentativa não grava duas vezes", () => {
  const CHAVE = "88888888-8888-4888-8888-888888888888";
  const corpo = { lead_id: LEAD, valor_cents: 18_000, data: "2026-11-20" };

  it("com Idempotency-Key, grava POR DENTRO do recibo, preso à organização", async () => {
    auth();
    const { admin } = montar();
    vi.mocked(comIdempotencia).mockImplementation(async (entrada) => {
      const { resposta, status } = await entrada.executar(undefined as never);
      return { tipo: "executou", resposta, status } as never;
    });

    const res = await postar(corpo, { "Idempotency-Key": CHAVE });

    expect(res.status).toBe(201);
    expect(admin.inserts).toHaveLength(1);
    expect(vi.mocked(comIdempotencia)).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG, chave: CHAVE, endpoint: "POST /api/v1/vendas" }),
    );
  });

  it("reenvio da mesma chave devolve a venda já gravada, sem novo INSERT nem nova auditoria", async () => {
    auth();
    const { admin } = montar();
    vi.mocked(comIdempotencia).mockResolvedValue({
      tipo: "replay",
      resposta: { id: "venda-ja-gravada" },
      status: 201,
    } as never);

    const res = await postar(corpo, { "Idempotency-Key": CHAVE });

    expect(res.status).toBe(201);
    expect((await res.json()).data.id).toBe("venda-ja-gravada");
    expect(admin.inserts).toHaveLength(0);
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it("primeira tentativa ainda em curso: 409, sem gravar", async () => {
    auth();
    const { admin } = montar();
    vi.mocked(comIdempotencia).mockResolvedValue({ tipo: "em_curso" } as never);

    const res = await postar(corpo, { "Idempotency-Key": CHAVE });

    expect(res.status).toBe(409);
    expect(admin.inserts).toHaveLength(0);
  });

  it("chave que não é UUID: 422, sem gravar", async () => {
    auth();
    const { admin } = montar();

    const res = await postar(corpo, { "Idempotency-Key": "abc" });

    expect(res.status).toBe(422);
    expect(admin.inserts).toHaveLength(0);
  });
});
