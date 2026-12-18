import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * GET /api/v1/admin/incidents — a ordem por severidade no modo página.
 *
 * `severity` é texto: se a rota delegasse a ordem ao PostgREST, o descendente
 * devolveria warning → info → critical, com o crítico por último. Estes casos
 * existem para a gravidade valer mais que o alfabeto.
 */

vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";

type Linha = Record<string, unknown>;

function incidente(id: string, severity: string): Linha {
  return {
    id,
    organization_id: "o1",
    type: "worker_failed",
    severity,
    payload: {},
    status: "open",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    organizations: { display_name: "Org", slug: "org" },
  };
}

function bancoFalso(linhas: Linha[]) {
  return {
    from() {
      const filtros: Array<(l: Linha) => boolean> = [];
      const ordens: Array<{ coluna: string; ascendente: boolean }> = [];
      let contar = false;
      let faixa: [number, number] | null = null;
      const b = {
        select(_cols: string, opts?: { count?: string; head?: boolean }) {
          contar = opts?.count === "exact";
          return b;
        },
        eq(col: string, v: unknown) {
          filtros.push((l) => l[col] === v);
          return b;
        },
        in(col: string, vs: unknown[]) {
          filtros.push((l) => vs.includes(l[col]));
          return b;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          ordens.push({ coluna: col, ascendente: opts?.ascending !== false });
          return b;
        },
        or() {
          return b;
        },
        limit() {
          return b;
        },
        range(de: number, ate: number) {
          faixa = [de, ate];
          return b;
        },
        then(res: (v: { data: Linha[]; error: null; count: number | null }) => unknown) {
          const todas = linhas.filter((l) => filtros.every((f) => f(l)));
          const ordenadas = [...todas].sort((x, y) => {
            for (const { coluna, ascendente } of ordens) {
              const r = String(x[coluna]).localeCompare(String(y[coluna]));
              if (r !== 0) return ascendente ? r : -r;
            }
            return 0;
          });
          const saida = faixa ? ordenadas.slice(faixa[0], faixa[1] + 1) : ordenadas;
          return Promise.resolve({
            data: saida,
            error: null,
            count: contar ? todas.length : null,
          }).then(res);
        },
      };
      return b;
    },
  };
}

function req(qs: string) {
  return new NextRequest(`http://localhost/api/v1/admin/incidents?${qs}`);
}

const LINHAS = [incidente("i", "info"), incidente("c", "critical"), incidente("w", "warning")];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requirePlatformAdmin).mockResolvedValue({
    user: { id: ADMIN_ID },
    platformAdmin: { user_id: ADMIN_ID, scope: "full", mfa_required: true },
  } as never);
  vi.mocked(createAdminClient).mockReturnValue(bancoFalso(LINHAS) as never);
});

describe("GET /api/v1/admin/incidents — ordem por severidade", () => {
  it("descendente: crítico primeiro, e a página seguinte continua a ordem", async () => {
    const { GET } = await import("./route");

    const p1 = await GET(req("page=1&limit=2&order_by=severity&order_dir=desc"));
    expect(p1.status).toBe(200);
    const corpo1 = (await p1.json()) as {
      data: Array<{ id: string }>;
      meta: { total: number; total_pages: number; has_more: boolean };
    };
    // Alfabético daria ["w", "i"] — é esse o defeito que este caso reprova.
    expect(corpo1.data.map((r) => r.id)).toEqual(["c", "w"]);
    expect(corpo1.meta).toMatchObject({ total: 3, total_pages: 2, has_more: true });

    const p2 = await GET(req("page=2&limit=2&order_by=severity&order_dir=desc"));
    const corpo2 = (await p2.json()) as { data: Array<{ id: string }> };
    expect(corpo2.data.map((r) => r.id)).toEqual(["i"]);
  });

  it("ascendente: info → warning → critical", async () => {
    const { GET } = await import("./route");
    const res = await GET(req("page=1&limit=3&order_by=severity&order_dir=asc"));
    const corpo = (await res.json()) as { data: Array<{ id: string }> };
    expect(corpo.data.map((r) => r.id)).toEqual(["i", "w", "c"]);
  });

  it("o filtro de severidade continua valendo junto com a ordem", async () => {
    const { GET } = await import("./route");
    const res = await GET(req("page=1&limit=10&order_by=severity&severity=critical"));
    const corpo = (await res.json()) as {
      data: Array<{ id: string }>;
      meta: { total: number };
    };
    expect(corpo.data.map((r) => r.id)).toEqual(["c"]);
    expect(corpo.meta.total).toBe(1);
  });

  it("sem order_by, a ordem da data continua a mesma de antes", async () => {
    const { GET } = await import("./route");
    const res = await GET(req("page=1&limit=3"));
    const corpo = (await res.json()) as { data: Array<{ id: string }> };
    // created_at igual nas três: desempata pelo id, como a rota já fazia.
    expect(corpo.data.map((r) => r.id)).toEqual(["c", "i", "w"]);
  });
});
