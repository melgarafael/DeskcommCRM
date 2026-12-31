/**
 * GET /api/v1/lgpd/requests — filtro de `sla_bucket` antes da paginação (#6581).
 *
 * Prova que:
 * 1. `faixaDeDueAtDoBalde` coincide com `computeSlaBucket` em `overdue` e
 *    `critical` e nunca descarta uma linha elegível de `warning` ou `ok`.
 * 2. Com 30 solicitações vencidas e 5 OK (`limit=20`), `sla_bucket=ok&page=1`
 *    devolve as 5 linhas OK já na página 1, com `total: 5` e `has_more: false`.
 * 3. Todos os baldes (`overdue`, `critical`, `warning`, `ok`, incluindo
 *    `due_at = null`) paginam e contam corretamente, inclusive quando há mais
 *    de 1.000 candidatos em `warning`/`ok`.
 * 4. Linhas de outra organização não entram na página nem no `total`, em
 *    nenhuma das três consultas (varredura, contagem e página).
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { computeSlaBucket, faixaDeDueAtDoBalde, type SlaBucket } from "@/lib/lgpd/balde-de-sla";

interface LgpdRow {
  id: string;
  organization_id: string;
  request_type: "redact" | "data_request" | "store_redact";
  source: string;
  contact_id: string | null;
  external_customer_id: string | null;
  status: "received" | "processing" | "completed" | "failed" | "pending_review";
  attempts: number;
  received_at: string;
  due_at: string | null;
  completed_at: string | null;
  emergency: boolean;
  scope: string;
  error_message: string | null;
}

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG_ID = "22222222-2222-4222-8222-222222222222";

const dbState = vi.hoisted(() => ({
  rows: [] as LgpdRow[],
  errorMessage: null as string | null,
  queryCount: 0,
}));

function buildFakeSupabase() {
  return {
    from(table: string) {
      if (table !== "lgpd_requests") {
        throw new Error(`Tabela inesperada no teste: ${table}`);
      }

      let headOnly = false;
      const filters: Array<(row: LgpdRow) => boolean> = [];
      const orders: Array<{ column: keyof LgpdRow; ascending: boolean; nullsFirst: boolean }> = [];
      let sliceRange: [number, number] | null = null;

      const execute = () => {
        dbState.queryCount += 1;
        if (dbState.errorMessage) {
          return { data: null, count: null, error: { message: dbState.errorMessage } };
        }

        let matched = dbState.rows.filter((row) => filters.every((fn) => fn(row)));

        if (orders.length > 0) {
          matched = [...matched].sort((a, b) => {
            for (const o of orders) {
              const av = a[o.column];
              const bv = b[o.column];
              if (av === bv) continue;
              if (av === null) return o.nullsFirst ? -1 : 1;
              if (bv === null) return o.nullsFirst ? 1 : -1;
              const cmp = String(av).localeCompare(String(bv));
              if (cmp !== 0) return o.ascending ? cmp : -cmp;
            }
            return 0;
          });
        }

        if (headOnly) {
          return { data: null, count: matched.length, error: null };
        }

        const paged = sliceRange ? matched.slice(sliceRange[0], sliceRange[1] + 1) : matched;
        return { data: paged, count: matched.length, error: null };
      };

      const builder = {
        select(_columns: string, opts?: { count?: string; head?: boolean }) {
          headOnly = Boolean(opts?.head);
          return builder;
        },
        eq(column: keyof LgpdRow, value: unknown) {
          filters.push((row) => row[column] === value);
          return builder;
        },
        not(column: keyof LgpdRow, operator: string, value: string) {
          if (operator !== "in") {
            throw new Error(`Operador .not() não suportado no dublê: ${operator}`);
          }
          const valores = value
            .replace(/^\(/, "")
            .replace(/\)$/, "")
            .split(",")
            .map((item) => item.trim().replace(/^"|"$/g, ""))
            .filter(Boolean);
          filters.push((row) => !valores.includes(String(row[column])));
          return builder;
        },
        lt(column: keyof LgpdRow, value: string) {
          const target = Date.parse(value);
          filters.push((row) => {
            const raw = row[column];
            return typeof raw === "string" && Date.parse(raw) < target;
          });
          return builder;
        },
        gte(column: keyof LgpdRow, value: string) {
          const target = Date.parse(value);
          filters.push((row) => {
            const raw = row[column];
            return typeof raw === "string" && Date.parse(raw) >= target;
          });
          return builder;
        },
        or(expr: string) {
          const clauses = expr.split(",").map((part) => part.trim());
          filters.push((row) =>
            clauses.some((clause) => {
              if (clause === "due_at.is.null") return row.due_at === null;
              if (clause.startsWith("due_at.gte.")) {
                const limitMs = Date.parse(clause.slice("due_at.gte.".length));
                return row.due_at !== null && Date.parse(row.due_at) >= limitMs;
              }
              throw new Error(`Cláusula .or() não suportada no dublê: ${clause}`);
            }),
          );
          return builder;
        },
        order(
          column: keyof LgpdRow,
          opts?: { ascending?: boolean; nullsFirst?: boolean },
        ) {
          const ascending = opts?.ascending ?? true;
          orders.push({
            column,
            ascending,
            nullsFirst: opts?.nullsFirst ?? !ascending,
          });
          return builder;
        },
        range(from: number, to: number) {
          sliceRange = [from, to];
          return builder;
        },
        then<TResult1 = ReturnType<typeof execute>, TResult2 = never>(
          onfulfilled?: ((value: ReturnType<typeof execute>) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return Promise.resolve(execute()).then(onfulfilled, onrejected);
        },
      };

      return builder;
    },
  };
}

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: "user-1", idioma: "pt-BR" },
    org: { orgId: ORG_ID },
  })),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => buildFakeSupabase()),
}));

import { GET } from "@/app/api/v1/lgpd/requests/route";

function makeRow(index: number, overrides: Partial<LgpdRow> = {}): LgpdRow {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    organization_id: ORG_ID,
    request_type: "data_request",
    source: "manual",
    contact_id: null,
    external_customer_id: `cust-${index}`,
    status: "received",
    attempts: 0,
    received_at: "2026-10-01T12:00:00.000Z",
    due_at: "2026-10-20T00:00:00.000Z",
    completed_at: null,
    emergency: false,
    scope: "contact",
    error_message: null,
    ...overrides,
  };
}

function faixaAceitaDueAt(dueAt: string | null, balde: SlaBucket, agora: Date): boolean {
  const faixa = faixaDeDueAtDoBalde(balde, agora);
  if (faixa.modo === "exato") {
    if (dueAt === null) return false;
    const ms = Date.parse(dueAt);
    if (faixa.aPartirDe && ms < Date.parse(faixa.aPartirDe)) return false;
    return ms < Date.parse(faixa.antesDe);
  }
  if (dueAt === null) return faixa.incluiSemPrazo;
  return Date.parse(dueAt) >= Date.parse(faixa.aPartirDe);
}

describe("faixaDeDueAtDoBalde", () => {
  it("coincide exatamente com computeSlaBucket em overdue e critical ao longo de 97 horas", () => {
    const receivedAt = "2026-09-14T12:00:00.000Z";
    const dueAt = "2026-10-05T00:00:00.000Z";

    for (let h = -48; h <= 48; h += 1) {
      const agora = new Date(Date.parse(dueAt) + h * 3_600_000);
      const bucket = computeSlaBucket(dueAt, receivedAt, agora);

      expect(faixaAceitaDueAt(dueAt, "overdue", agora)).toBe(bucket === "overdue");
      expect(faixaAceitaDueAt(dueAt, "critical", agora)).toBe(bucket === "critical");

      if (bucket === "warning") {
        expect(faixaAceitaDueAt(dueAt, "warning", agora)).toBe(true);
      }
      if (bucket === "ok") {
        expect(faixaAceitaDueAt(dueAt, "ok", agora)).toBe(true);
      }
    }
  });

  it("inclui due_at nulo apenas na faixa de ok", () => {
    const agora = new Date("2026-10-05T12:00:00.000Z");
    expect(faixaAceitaDueAt(null, "overdue", agora)).toBe(false);
    expect(faixaAceitaDueAt(null, "critical", agora)).toBe(false);
    expect(faixaAceitaDueAt(null, "warning", agora)).toBe(false);
    expect(faixaAceitaDueAt(null, "ok", agora)).toBe(true);
  });
});

describe("GET /api/v1/lgpd/requests — paginação com filtro de SLA (#6581)", () => {
  const AGORA = new Date("2026-10-10T12:00:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(AGORA);
    dbState.rows = [];
    dbState.errorMessage = null;
    dbState.queryCount = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reprodução #6581: com 30 vencidas e 5 OK, sla_bucket=ok na página 1 devolve as 5 OK com total=5 e has_more=false", async () => {
    dbState.rows = [
      ...Array.from({ length: 30 }, (_, i) =>
        makeRow(i + 1, {
          received_at: "2026-09-01T12:00:00.000Z",
          due_at: `2026-10-0${(i % 9) + 1}T00:00:00.000Z`,
        }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        makeRow(100 + i, {
          received_at: "2026-10-09T12:00:00.000Z",
          due_at: "2026-10-25T00:00:00.000Z",
        }),
      ),
    ];

    const resOk = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=ok&page=1&limit=20"),
    );
    expect(resOk.status).toBe(200);
    const bodyOk = await resOk.json();
    expect(bodyOk.data).toHaveLength(5);
    expect(bodyOk.data.every((r: { sla_bucket: string }) => r.sla_bucket === "ok")).toBe(true);
    expect(bodyOk.meta).toEqual({ total: 5, page: 1, limit: 20, has_more: false });

    const resOverdue1 = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=overdue&page=1&limit=20"),
    );
    const bodyOverdue1 = await resOverdue1.json();
    expect(bodyOverdue1.data).toHaveLength(20);
    expect(bodyOverdue1.meta).toEqual({ total: 30, page: 1, limit: 20, has_more: true });

    const resOverdue2 = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=overdue&page=2&limit=20"),
    );
    const bodyOverdue2 = await resOverdue2.json();
    expect(bodyOverdue2.data).toHaveLength(10);
    expect(bodyOverdue2.meta).toEqual({ total: 30, page: 2, limit: 20, has_more: false });
  });

  it("filtra e pagina corretamente cada balde (overdue, critical, warning, ok e due_at nulo)", async () => {
    dbState.rows = [
      // overdue: 2026-10-08
      makeRow(1, { received_at: "2026-09-20T12:00:00.000Z", due_at: "2026-10-08T00:00:00.000Z" }),
      // critical: hoje (2026-10-10) e amanhã (2026-10-11)
      makeRow(2, { received_at: "2026-09-25T12:00:00.000Z", due_at: "2026-10-10T00:00:00.000Z" }),
      makeRow(3, { received_at: "2026-09-26T12:00:00.000Z", due_at: "2026-10-11T00:00:00.000Z" }),
      // warning: >= 2 dias (2026-10-13), mas >50% da janela já consumida (recebido 2026-10-01)
      makeRow(4, { received_at: "2026-10-01T00:00:00.000Z", due_at: "2026-10-13T00:00:00.000Z" }),
      makeRow(5, { received_at: "2026-10-01T00:00:00.000Z", due_at: "2026-10-14T00:00:00.000Z" }),
      makeRow(6, { received_at: "2026-10-01T00:00:00.000Z", due_at: "2026-10-15T00:00:00.000Z" }),
      // ok: prazo folgado e due_at nulo
      makeRow(7, { received_at: "2026-10-09T00:00:00.000Z", due_at: "2026-10-25T00:00:00.000Z" }),
      makeRow(8, { received_at: "2026-10-09T00:00:00.000Z", due_at: null }),
    ];

    const resCritical = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=critical&page=1&limit=10"),
    );
    const bodyCritical = await resCritical.json();
    expect(bodyCritical.data.map((r: LgpdRow) => r.external_customer_id)).toEqual(["cust-2", "cust-3"]);
    expect(bodyCritical.meta).toEqual({ total: 2, page: 1, limit: 10, has_more: false });

    const resWarningP1 = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=warning&page=1&limit=2"),
    );
    const bodyWarningP1 = await resWarningP1.json();
    expect(bodyWarningP1.data.map((r: LgpdRow) => r.external_customer_id)).toEqual(["cust-4", "cust-5"]);
    expect(bodyWarningP1.meta).toEqual({ total: 3, page: 1, limit: 2, has_more: true });

    const resWarningP2 = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=warning&page=2&limit=2"),
    );
    const bodyWarningP2 = await resWarningP2.json();
    expect(bodyWarningP2.data.map((r: LgpdRow) => r.external_customer_id)).toEqual(["cust-6"]);
    expect(bodyWarningP2.meta).toEqual({ total: 3, page: 2, limit: 2, has_more: false });

    const resOk = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=ok&page=1&limit=10"),
    );
    const bodyOk = await resOk.json();
    expect(bodyOk.data.map((r: LgpdRow) => r.external_customer_id)).toEqual(["cust-7", "cust-8"]);
    expect(bodyOk.meta).toEqual({ total: 2, page: 1, limit: 10, has_more: false });
  });

  it("varre em lotes acima de 1.000 candidatos em ok/warning sem truncar a contagem", async () => {
    dbState.rows = [
      ...Array.from({ length: 1005 }, (_, i) =>
        makeRow(i + 1, {
          received_at: "2026-10-01T00:00:00.000Z",
          due_at: "2026-10-13T00:00:00.000Z", // warning
        }),
      ),
      ...Array.from({ length: 3 }, (_, i) =>
        makeRow(2000 + i, {
          received_at: "2026-10-09T12:00:00.000Z",
          due_at: "2026-10-28T00:00:00.000Z", // ok
        }),
      ),
    ];

    const resOk = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=ok&page=1&limit=20"),
    );
    expect(resOk.status).toBe(200);
    const bodyOk = await resOk.json();
    expect(bodyOk.data).toHaveLength(3);
    expect(bodyOk.meta).toEqual({ total: 3, page: 1, limit: 20, has_more: false });
    expect(dbState.queryCount).toBe(2);
  });

  it("linhas de outra organização não entram na página nem no total, em nenhum balde", async () => {
    dbState.rows = [
      ...Array.from({ length: 30 }, (_, i) =>
        makeRow(i + 1, {
          received_at: "2026-09-01T12:00:00.000Z",
          due_at: `2026-10-0${(i % 9) + 1}T00:00:00.000Z`,
        }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        makeRow(100 + i, {
          received_at: "2026-10-09T12:00:00.000Z",
          due_at: "2026-10-25T00:00:00.000Z",
        }),
      ),
      // Outra organização: vencidas com prazo ANTERIOR às nossas (ordenam primeiro
      // na página), OK, e candidatos de warning acima de um lote de varredura.
      ...Array.from({ length: 4 }, (_, i) =>
        makeRow(5000 + i, {
          organization_id: OUTRA_ORG_ID,
          received_at: "2026-09-01T12:00:00.000Z",
          due_at: "2026-09-20T00:00:00.000Z",
        }),
      ),
      ...Array.from({ length: 3 }, (_, i) =>
        makeRow(6000 + i, {
          organization_id: OUTRA_ORG_ID,
          received_at: "2026-10-09T12:00:00.000Z",
          due_at: "2026-10-25T00:00:00.000Z",
        }),
      ),
      ...Array.from({ length: 1005 }, (_, i) =>
        makeRow(7000 + i, {
          organization_id: OUTRA_ORG_ID,
          received_at: "2026-10-01T00:00:00.000Z",
          due_at: "2026-10-13T00:00:00.000Z",
        }),
      ),
    ];

    const casos: Array<[string, number, number]> = [
      ["sla_bucket=ok", 5, 5],
      ["sla_bucket=overdue", 20, 30],
      ["", 20, 35],
    ];
    for (const [filtro, linhas, total] of casos) {
      const res = await GET(
        new NextRequest(`http://localhost/api/v1/lgpd/requests?${filtro}&page=1&limit=20`),
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toHaveLength(linhas);
      expect(body.data.every((r: LgpdRow) => r.organization_id === ORG_ID)).toBe(true);
      expect(body.meta.total).toBe(total);
    }
  });

  it("propaga erro do banco como 500 internal_error", async () => {
    dbState.errorMessage = "connection reset";

    const resCandidate = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=ok&page=1&limit=20"),
    );
    expect(resCandidate.status).toBe(500);

    const resExact = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=overdue&page=1&limit=20"),
    );
    expect(resExact.status).toBe(500);
  });
});
