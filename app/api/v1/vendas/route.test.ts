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
 *  5. listar filtra pela organização e pelo negócio;
 *  6. `Idempotency-Key`: mesma chave + mesmo corpo grava UMA venda e devolve a
 *     MESMA venda; corpo diferente é 409 sem venda nova; sem chave, duas
 *     chamadas gravam duas vendas (o comportamento de antes); falha no INSERT
 *     solta a reserva e a retentativa com a mesma chave grava.
 *
 * O helper de idempotência roda DE VERDADE (não é mockado): o banco falso
 * implementa o contrato de `idempotency_keys` que ele usa — leitura com janela,
 * reserva com índice único, recibo terminal e tomada de posse.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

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
const CHAVE = "88888888-8888-4888-8888-888888888888";

type Linha = Record<string, unknown>;

type OpcoesDoBanco = {
  /** Quantos INSERTs de venda falham antes de voltar a funcionar (falha no meio). */
  vendasQueFalham?: number;
};

/** PostgREST em memória: aplica `eq`/`gt`, guarda inserts, devolve o que casa. */
function banco(tabelas: Record<string, Linha[]>, opcoes: OpcoesDoBanco = {}) {
  const inserts: Array<{ tabela: string; linha: Linha }> = [];
  const filtrosVistos: Array<{ tabela: string; filtros: Array<[string, unknown]> }> = [];
  /** O recibo de `idempotency_keys`, com o contrato que `comIdempotencia` usa. */
  const recibos: Linha[] = [];
  let falhasDeVenda = opcoes.vendasQueFalham ?? 0;
  let seq = 0;

  /**
   * A cadeia de `idempotency_keys`: leitura com `gt` (a janela), reserva pelo
   * `insert` (com o índice único por organização + chave + endpoint devolvendo
   * 23505), recibo terminal e tomada de posse pelo `update`.
   */
  function recibosDoBanco() {
    const filtros: Array<[string, unknown]> = [];
    let maiorQue: [string, unknown] | null = null;
    let patch: Linha | null = null;
    const casam = () =>
      recibos.filter(
        (r) =>
          filtros.every(([c, v]) => r[c] === v) &&
          (maiorQue ? String(r[maiorQue[0]]) > String(maiorQue[1]) : true),
      );
    const aplicarPatch = () => {
      const alvos = casam();
      for (const alvo of alvos) Object.assign(alvo, patch);
      return alvos;
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq(c: string, v: unknown) {
        filtros.push([c, v]);
        return q;
      },
      gt(c: string, v: unknown) {
        maiorQue = [c, v];
        return q;
      },
      insert: async (linha: Linha) => {
        const repetida = recibos.some(
          (r) =>
            r.organization_id === linha.organization_id &&
            r.key === linha.key &&
            r.endpoint === linha.endpoint,
        );
        if (repetida) return { error: { code: "23505" } };
        recibos.push({ id: `recibo-${++seq}`, ...linha });
        return { error: null };
      },
      update(valores: Linha) {
        patch = valores;
        return q;
      },
      maybeSingle: async () => {
        if (patch) {
          const alvos = aplicarPatch();
          return { data: alvos[0] ? { id: alvos[0].id } : null, error: null };
        }
        return { data: casam()[0] ?? null, error: null };
      },
      then(aoResolver?: ((v: unknown) => unknown) | null) {
        if (patch) aplicarPatch();
        const resultado = { data: null, error: null };
        return Promise.resolve(resultado).then(aoResolver ?? ((v: unknown) => v));
      },
    };
    return q;
  }

  function from(tabela: string) {
    if (tabela === "idempotency_keys") return recibosDoBanco();
    const filtros: Array<[string, unknown]> = [];
    filtrosVistos.push({ tabela, filtros });
    let inserida: Linha | null = null;
    let erroDestaInsercao: { message: string; code: string } | null = null;
    const casa = () => (tabelas[tabela] ?? []).filter((l) => filtros.every(([c, v]) => l[c] === v));
    const q: Record<string, unknown> = {
      select: () => q,
      eq(c: string, v: unknown) {
        filtros.push([c, v]);
        return q;
      },
      order: () => q,
      limit: () => q,
      insert(linha: Linha) {
        if (tabela === "vendas_registradas" && falhasDeVenda > 0) {
          falhasDeVenda -= 1;
          erroDestaInsercao = { message: "insert falhou", code: "XX000" };
          return q;
        }
        inserida = { id: `venda-${++seq}`, created_at: "2026-11-21T00:00:00Z", ...linha };
        inserts.push({ tabela, linha });
        return q;
      },
      maybeSingle: async () => ({ data: casa()[0] ?? null, error: null }),
      single: async () =>
        erroDestaInsercao
          ? { data: null, error: erroDestaInsercao }
          : { data: inserida, error: null },
      then(ok: (v: unknown) => unknown) {
        return Promise.resolve({ data: casa(), error: null }).then(ok);
      },
    };
    return q;
  }
  return { cliente: { from: vi.fn(from) }, inserts, filtrosVistos, recibos };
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

function montar(vendas: Linha[] = [], opcoes: OpcoesDoBanco = {}) {
  const sessao = banco({ crm_leads: LEADS, vendas_registradas: vendas });
  // A falha injetada é a do INSERT da venda, que é pelo admin client.
  const admin = banco({ contacts: CONTATOS, vendas_registradas: vendas }, opcoes);
  vi.mocked(createClient).mockResolvedValue(sessao.cliente as never);
  vi.mocked(createAdminClient).mockReturnValue(admin.cliente as never);
  return { sessao, admin };
}

function postar(corpo: unknown, chave?: string) {
  const headers: Record<string, string> = {};
  if (chave) headers["Idempotency-Key"] = chave;
  return POST(
    new NextRequest("http://localhost/api/v1/vendas", {
      method: "POST",
      headers,
      body: JSON.stringify(corpo),
    }),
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

  it("mesma chave e mesmo corpo: grava UMA venda e o segundo pedido devolve a MESMA venda", async () => {
    auth();
    const { admin, sessao } = montar();
    const corpo = { lead_id: LEAD, valor_cents: 18_000, data: "2026-11-20" };

    const primeira = await postar(corpo, CHAVE);
    const segunda = await postar(corpo, CHAVE);

    expect(primeira.status).toBe(201);
    expect(segunda.status).toBe(201);
    const vendaDaPrimeira = (await primeira.json()) as { data: { id: string } };
    const vendaDaSegunda = (await segunda.json()) as { data: { id: string } };
    expect(vendaDaSegunda).toEqual(vendaDaPrimeira);
    expect(admin.inserts.filter((i) => i.tabela === "vendas_registradas")).toHaveLength(1);
    expect(vi.mocked(audit)).toHaveBeenCalledTimes(1);
    // O recibo ficou na sessão (a policy de `idempotency_keys` é por org).
    expect(sessao.recibos).toHaveLength(1);
    expect(sessao.recibos[0]!.status_code).toBe(201);
  });

  it("mesma chave com corpo diferente: 409 idempotency_conflict e nenhuma venda nova", async () => {
    auth();
    const { admin } = montar();
    const corpo = { lead_id: LEAD, valor_cents: 18_000, data: "2026-11-20" };

    await postar(corpo, CHAVE);
    const res = await postar({ ...corpo, valor_cents: 19_000 }, CHAVE);

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("idempotency_conflict");
    expect(admin.inserts.filter((i) => i.tabela === "vendas_registradas")).toHaveLength(1);
  });

  it("sem a chave, duas chamadas gravam duas vendas — o comportamento de antes", async () => {
    auth();
    const { admin, sessao } = montar();
    const corpo = { lead_id: LEAD, valor_cents: 18_000, data: "2026-11-20" };

    const primeira = await postar(corpo);
    const segunda = await postar(corpo);

    expect(primeira.status).toBe(201);
    expect(segunda.status).toBe(201);
    const vendas = admin.inserts.filter((i) => i.tabela === "vendas_registradas");
    expect(vendas).toHaveLength(2);
    expect(sessao.recibos).toHaveLength(0);
  });

  it("falha no INSERT não prende a chave: a retentativa com a mesma chave grava", async () => {
    auth();
    const { admin, sessao } = montar([], { vendasQueFalham: 1 });
    const corpo = { lead_id: LEAD, valor_cents: 18_000, data: "2026-11-20" };

    const falha = await postar(corpo, CHAVE);
    expect(falha.status).toBe(500);
    expect(admin.inserts.filter((i) => i.tabela === "vendas_registradas")).toHaveLength(0);
    // A reserva foi SOLTA (vencida), não deixada "em curso" por 60s.
    expect(sessao.recibos).toHaveLength(1);
    expect(sessao.recibos[0]!.status_code).toBeNull();
    expect(new Date(String(sessao.recibos[0]!.expires_at)).getTime()).toBeLessThanOrEqual(Date.now());

    const retentativa = await postar(corpo, CHAVE);
    expect(retentativa.status).toBe(201);
    expect(admin.inserts.filter((i) => i.tabela === "vendas_registradas")).toHaveLength(1);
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

  it("sem negócio nem contato: 422", async () => {
    auth("viewer");
    montar();

    const res = await GET(new NextRequest("http://localhost/api/v1/vendas"));

    expect(res.status).toBe(422);
  });
});
