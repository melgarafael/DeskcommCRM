/**
 * O contrato da rota de funil por origem (gap G7).
 *
 *   1. o portão é `agent` no recurso `metrics`, token exigindo `manager`
 *      (a régua da rota irmã `/metrics/funil`);
 *   2. a base do relatório é "criados OU encerrados na janela" — os dois
 *      filtros de `crm_leads` se separam pela coluna que a leitura filtra;
 *   3. a família de cada negócio sai do `source` e da etapa atual (slug), e
 *      o mesmo lead nas duas leituras é contado UMA vez;
 *   4. leitura cortada em página avisa em `truncado`, e vazio devolve as
 *      famílias zeradas com taxa nula — nunca "conversão zero".
 *
 * A conta em si (`montarFunilPorOrigem`) tem prova própria em
 * `lib/metrics/funil-por-origem.test.ts`; aqui se mede o que a ROTA decide
 * fazer com cada leitura.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { bancoFalso } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  authDual: vi.fn(),
  teto: vi.fn(),
  pagina: vi.fn(),
}));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: h.authDual,
  tetoDeEscritaDoToken: h.teto,
}));
vi.mock("@/lib/supabase/pagina", () => ({
  lerPaginado: h.pagina,
}));

const bancoState = { cliente: undefined as unknown };

import { GET } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const URL_BASE = "http://localhost/api/v1/metrics/funil-por-origem";

function req(path = "?from=2026-09-01T00:00:00.000Z&to=2026-10-01T00:00:00.000Z"): NextRequest {
  return new NextRequest(`${URL_BASE}${path}`, { method: "GET" });
}

function paginaUma(): void {
  h.pagina.mockImplementation(
    async (pagina: (a: number, b: number, c: boolean) => Promise<unknown>) => {
      const r = (await pagina(0, 999, true)) as { data?: unknown[] };
      return { linhas: (r.data ?? []) as never, truncado: false, erro: null };
    },
  );
}

const ETAPAS = [
  { id: "S-NOVO", slug: "novo" },
  { id: "S-AGENDADO", slug: "agendado" },
  { id: "S-GANHO", slug: "ganho" },
];

/** O `crm_leads` se separa pela coluna que a leitura filtra: `created_at` ou `closed_at`. */
function bancoDoFunil(criados: Array<Record<string, unknown>>, encerrados: Array<Record<string, unknown>>): void {
  bancoState.cliente = bancoFalso((cadeia) => {
    if (cadeia.tabela === "crm_stages") return { data: ETAPAS };
    if (cadeia.tabela === "crm_leads") {
      const colunaGte = cadeia.passos.find((p) => p.metodo === "gte")?.args[0];
      return { data: colunaGte === "closed_at" ? encerrados : criados };
    }
    return {};
  }).cliente;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.authDual.mockImplementation(
    async () =>
      ({
        ok: true,
        organizationId: ORG,
        supabase: bancoState.cliente,
        idioma: "pt-BR",
      }) as never,
  );
  h.teto.mockResolvedValue(null);
  paginaUma();
});

describe("o portão", () => {
  it("exige `agent` no recurso `metrics` e `manager` para o token, como a rota irmã", async () => {
    bancoDoFunil([], []);
    await GET(req());
    expect(h.authDual).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        resource: "metrics",
        role: "agent",
        scope: "mcp:read",
        tokenRole: "manager",
      }),
    );
    expect(h.teto).toHaveBeenCalledWith(expect.anything(), "metrics", expect.any(String));
  });

  it("janela inválida (from ≥ to) é 422, sem tocar no banco", async () => {
    bancoDoFunil([], []);
    const res = await GET(req("?from=2026-10-01T00:00:00.000Z&to=2026-09-01T00:00:00.000Z"));
    const corpo = await res.json();
    expect(res.status).toBe(422);
    expect(corpo.error.code).toBe("validation_failed");
    expect(h.pagina).not.toHaveBeenCalled();
  });
});

describe("a leitura da base", () => {
  it("separa as famílias, une o lead das duas leituras e lê a etapa pelo slug", async () => {
    const l1 = {
      id: "L1",
      source: "meta_ads",
      status: "open",
      custom_fields: { classificacao_inicial_status: "A" },
      stage_id: "S-NOVO",
      created_at: "2026-09-05T00:00:00.000Z",
      closed_at: null,
    };
    const l2 = {
      id: "L2",
      source: "whatsapp",
      status: "open",
      custom_fields: {},
      stage_id: "S-AGENDADO",
      created_at: "2026-09-06T00:00:00.000Z",
      closed_at: null,
    };
    // Nasceu E fechou na janela: aparece nas DUAS leituras, conta UMA vez.
    const l3 = {
      id: "L3",
      source: "site",
      status: "won",
      custom_fields: {},
      stage_id: "S-GANHO",
      created_at: "2026-09-07T00:00:00.000Z",
      closed_at: "2026-09-20T00:00:00.000Z",
    };
    const l4 = {
      id: "L4",
      source: "meta_ads",
      status: "lost",
      custom_fields: { classificacao_inicial_status: "desqualificado" },
      stage_id: "S-GANHO",
      created_at: "2026-08-01T00:00:00.000Z", // criado FORA da janela
      closed_at: "2026-09-15T00:00:00.000Z", // mas encerrado DENTRO
    };
    bancoDoFunil([l1, l2, l3], [l3, l4]);

    const res = await GET(req());
    const corpo = await res.json();
    expect(res.status).toBe(200);
    const data = corpo.data as {
      familias: Array<{ origem: string; total: number; agendados: number; taxa_qualificada: number | null }>;
      total: { total: number; ganhos: number; perdidos: number };
    };
    const porNome = Object.fromEntries(data.familias.map((f) => [f.origem, f])) as Record<
      string,
      (typeof data.familias)[number]
    >;
    // meta_ads: L1 (qualificado) + L4 (desqualificado) → taxa 1/2.
    expect(porNome.formulario).toMatchObject({ total: 2, taxa_qualificada: 0.5 });
    // whatsapp: só L2 — agendado, sem scoring → taxa nula, nunca zero.
    expect(porNome.whatsapp).toMatchObject({ total: 1, agendados: 1, taxa_qualificada: null });
    // site: L3, nascido e encerrado na janela, contado UMA vez.
    expect(porNome.outro).toMatchObject({ total: 1 });
    expect(data.total).toMatchObject({ total: 4, ganhos: 1, perdidos: 1 });
    expect(corpo.data.truncado).toBeNull();
  });

  it("o mesmo lead nas duas leituras não duplica o total", async () => {
    const l3 = {
      id: "L3",
      source: "whatsapp",
      status: "won",
      custom_fields: {},
      stage_id: "S-GANHO",
      created_at: "2026-09-07T00:00:00.000Z",
      closed_at: "2026-09-20T00:00:00.000Z",
    };
    bancoDoFunil([l3], [l3]);

    const res = await GET(req());
    const corpo = await res.json();
    expect(corpo.data.total.total).toBe(1);
  });

  it("a leitura cortada em página avisa, não finge o número", async () => {
    h.pagina.mockResolvedValue({ linhas: [], truncado: true, erro: null });
    bancoDoFunil([], []);
    const res = await GET(req());
    const corpo = await res.json();
    expect(res.status).toBe(200);
    expect(corpo.data.truncado).toBe(true);
  });

  it("vazio: famílias zeradas, taxa nula, sem amostra nenhuma", async () => {
    bancoDoFunil([], []);
    const res = await GET(req());
    const corpo = await res.json();
    const data = corpo.data as {
      familias: Array<{ total: number; taxa_qualificada: number | null }>;
      total: { total: number; taxa_qualificada: number | null };
    };
    expect(data.total.total).toBe(0);
    expect(data.total.taxa_qualificada).toBeNull();
    for (const f of data.familias) {
      expect(f.total).toBe(0);
      expect(f.taxa_qualificada).toBeNull();
    }
  });
});
