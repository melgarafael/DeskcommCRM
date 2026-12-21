/**
 * GET /api/v1/lgpd/requests — pedido encerrado não tem prazo correndo (#6753).
 *
 * Prova que:
 * 1. Pedido com `status` em `STATUS_ENCERRADOS` (completed, failed, refused)
 *    recebe `sla_bucket: "ok"` na lista sem filtro de SLA, nunca `overdue`,
 *    `critical` ou `warning`.
 * 2. Pedido aberto vencido continua `overdue` (controle), e aberto no prazo
 *    continua `ok`.
 * 3. Com `sla_bucket` em qualquer balde (`overdue`, `critical`, `warning`, `ok`),
 *    pedido encerrado não entra na página, no `total` nem no `has_more`; o
 *    controle aberto aparece no balde dele. Isso vale também para o pedido
 *    concluído ANTES do prazo, o único que o recorte de `due_at` não tira do
 *    balde `ok` sozinho: é ele que vigia o `.not` da varredura da rota.
 * 4. A coluna "Vence" (`distanciaDoPrazo`) diz "—" e não pinta de vermelho
 *    pedido encerrado, com prazo vencido ou não; aberto vencido continua urgente.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { computeSlaBucket } from "@/lib/lgpd/balde-de-sla";
import { distanciaDoPrazo } from "@/lib/lgpd/contagem-do-prazo";
import { STATUS_ENCERRADOS } from "@/lib/lgpd/types";

interface LgpdRow {
  id: string;
  organization_id: string;
  request_type: "redact" | "data_request" | "store_redact";
  source: string;
  contact_id: string | null;
  external_customer_id: string | null;
  status: "received" | "processing" | "completed" | "failed" | "pending_review" | "refused";
  attempts: number;
  received_at: string;
  due_at: string | null;
  completed_at: string | null;
  emergency: boolean;
  scope: string;
  error_message: string | null;
}

const ORG_ID = "11111111-1111-4111-8111-111111111111";

const dbState = vi.hoisted(() => ({
  rows: [] as LgpdRow[],
  errorMessage: null as string | null,
}));

function parseListaDoIn(valor: string): string[] {
  return valor
    .replace(/^\(/, "")
    .replace(/\)$/, "")
    .split(",")
    .map((item) => item.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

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
          const valores = parseListaDoIn(value);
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
                const limiteMs = Date.parse(clause.slice("due_at.gte.".length));
                return row.due_at !== null && Date.parse(row.due_at) >= limiteMs;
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
    received_at: "2026-09-01T12:00:00.000Z",
    due_at: "2026-10-08T00:00:00.000Z",
    completed_at: null,
    emergency: false,
    scope: "contact",
    error_message: null,
    ...overrides,
  };
}

describe("computeSlaBucket com status encerrado (#6753)", () => {
  const recebido = "2026-09-01T12:00:00.000Z";
  const prazoVencido = "2026-10-08T00:00:00.000Z";
  const agora = new Date("2026-10-10T12:00:00.000Z");

  it.each(STATUS_ENCERRADOS)("status %s com prazo vencido devolve ok", (status) => {
    expect(computeSlaBucket(prazoVencido, recebido, agora, status)).toBe("ok");
  });

  it("status aberto com prazo vencido continua overdue", () => {
    expect(computeSlaBucket(prazoVencido, recebido, agora, "received")).toBe("overdue");
  });

  it("a assinatura de três argumentos segue compatível", () => {
    expect(computeSlaBucket(prazoVencido, recebido, agora)).toBe("overdue");
  });
});

describe("distanciaDoPrazo (coluna Vence) com status encerrado (#6753)", () => {
  const prazoVencido = "2026-10-08T00:00:00.000Z";
  const prazoFuturo = "2026-10-25T00:00:00.000Z";
  const agora = new Date("2026-10-10T12:00:00.000Z");
  const t = (texto: string) => texto;

  it.each(STATUS_ENCERRADOS)("status %s: \"—\" sem vermelho, vencido ou não", (status) => {
    expect(distanciaDoPrazo(prazoVencido, t, agora, status)).toEqual({ label: "—", urgent: false });
    expect(distanciaDoPrazo(prazoFuturo, t, agora, status)).toEqual({ label: "—", urgent: false });
  });

  it("status aberto com prazo vencido continua atrasado e urgente", () => {
    expect(distanciaDoPrazo(prazoVencido, t, agora, "received")).toEqual({
      label: "1d atrasado",
      urgent: true,
    });
  });

  it("a assinatura de três argumentos segue compatível", () => {
    expect(distanciaDoPrazo(prazoVencido, t, agora)).toEqual({ label: "1d atrasado", urgent: true });
  });
});

describe("GET /api/v1/lgpd/requests — SLA de pedido encerrado (#6753)", () => {
  const AGORA = new Date("2026-10-10T12:00:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(AGORA);
    dbState.errorMessage = null;
    dbState.rows = [
      // Controle: aberto vencido → overdue.
      makeRow(1, {
        external_customer_id: "aberto-vencido",
        status: "received",
        received_at: "2026-09-01T12:00:00.000Z",
        due_at: "2026-10-08T00:00:00.000Z",
      }),
      // Controle: aberto no prazo → ok.
      makeRow(2, {
        external_customer_id: "aberto-ok",
        status: "processing",
        received_at: "2026-10-09T12:00:00.000Z",
        due_at: "2026-10-25T00:00:00.000Z",
      }),
      // Encerrados com prazo no passado: não corre prazo, nunca vencem.
      makeRow(3, {
        external_customer_id: "encerrado-completed",
        status: "completed",
        received_at: "2026-09-01T12:00:00.000Z",
        due_at: "2026-10-08T00:00:00.000Z",
        completed_at: "2026-10-02T12:00:00.000Z",
      }),
      makeRow(4, {
        external_customer_id: "encerrado-failed",
        status: "failed",
        received_at: "2026-09-01T12:00:00.000Z",
        due_at: "2026-10-01T00:00:00.000Z",
        completed_at: "2026-10-02T12:00:00.000Z",
      }),
      makeRow(5, {
        external_customer_id: "encerrado-refused",
        status: "refused",
        received_at: "2026-09-01T12:00:00.000Z",
        due_at: "2026-10-05T00:00:00.000Z",
        completed_at: "2026-10-02T12:00:00.000Z",
      }),
      // Encerrado ANTES do prazo: o recorte de `due_at` não o tira do balde `ok`;
      // só o `.not` da varredura da rota tira.
      makeRow(6, {
        external_customer_id: "encerrado-antes-do-prazo",
        status: "completed",
        received_at: "2026-10-09T12:00:00.000Z",
        due_at: "2026-10-25T00:00:00.000Z",
        completed_at: "2026-10-10T08:00:00.000Z",
      }),
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sem filtro de sla_bucket: encerrado sai ok; aberto vencido continua overdue", async () => {
    const res = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?page=1&limit=20"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.data).toHaveLength(6);
    expect(body.meta).toEqual({ total: 6, page: 1, limit: 20, has_more: false });

    const porCliente = new Map<string, { status: string; sla_bucket: string }>(
      body.data.map((r: { external_customer_id: string; status: string; sla_bucket: string }) => [
        r.external_customer_id,
        { status: r.status, sla_bucket: r.sla_bucket },
      ]),
    );

    expect(porCliente.get("aberto-vencido")).toEqual({ status: "received", sla_bucket: "overdue" });
    expect(porCliente.get("aberto-ok")).toEqual({ status: "processing", sla_bucket: "ok" });
    for (const status of STATUS_ENCERRADOS) {
      expect(porCliente.get(`encerrado-${status}`)).toEqual({ status, sla_bucket: "ok" });
    }
    expect(porCliente.get("encerrado-antes-do-prazo")).toEqual({
      status: "completed",
      sla_bucket: "ok",
    });
  });

  it.each(["overdue", "critical", "warning", "ok"] as const)(
    "com sla_bucket=%s: encerrado não entra na página, no total nem no has_more",
    async (balde) => {
      const res = await GET(
        new NextRequest(
          `http://localhost/api/v1/lgpd/requests?sla_bucket=${balde}&page=1&limit=20`,
        ),
      );
      expect(res.status).toBe(200);
      const body = await res.json();

      const clientes = body.data.map((r: { external_customer_id: string }) => r.external_customer_id);
      for (const status of STATUS_ENCERRADOS) {
        expect(clientes).not.toContain(`encerrado-${status}`);
      }
      expect(clientes).not.toContain("encerrado-antes-do-prazo");

      if (balde === "overdue") {
        expect(clientes).toEqual(["aberto-vencido"]);
        expect(body.meta).toEqual({ total: 1, page: 1, limit: 20, has_more: false });
      } else if (balde === "ok") {
        expect(clientes).toEqual(["aberto-ok"]);
        expect(body.meta).toEqual({ total: 1, page: 1, limit: 20, has_more: false });
      } else {
        expect(clientes).toEqual([]);
        expect(body.meta).toEqual({ total: 0, page: 1, limit: 20, has_more: false });
      }
    },
  );

  it("com sla_bucket=ok e limit=1 o has_more considera o total já sem encerrados", async () => {
    const res = await GET(
      new NextRequest("http://localhost/api/v1/lgpd/requests?sla_bucket=ok&page=1&limit=1"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.map((r: { external_customer_id: string }) => r.external_customer_id)).toEqual([
      "aberto-ok",
    ]);
    expect(body.meta).toEqual({ total: 1, page: 1, limit: 1, has_more: false });
  });
});
