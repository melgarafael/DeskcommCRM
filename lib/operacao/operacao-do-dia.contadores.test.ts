// @vitest-environment node
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { montarOperacaoDoDia } from "./operacao-do-dia";
import { lerConfiguracao } from "./regras";

function operation(total: number, maxRows = 1000, failAt?: number) {
  const conversations = Array.from({ length: total }, (_, index) => ({
    conversation_id: `conversation-${String(index).padStart(5, "0")}`,
    channel: index < 1000 ? "whatsapp" : "instagram",
    primeira_entrada: "2026-12-19T10:00:00Z",
    ultima_entrada: "2026-12-19T10:00:00Z",
    entradas: 1,
    nova: index % 2 === 0,
  }));
  const offsets: number[] = [];
  const orders: Array<string | null> = [];
  const db = createClient("http://database.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const { pathname, searchParams } = new URL(String(input));
        if (!pathname.endsWith("/rpc/fn_operacao_conversas_com_entrada")) {
          return init?.method === "HEAD"
            ? new Response(null, { headers: { "Content-Range": "*/0" } })
            : Response.json([]);
        }

        // Emulate the per-response row cap, independently of the SQL function's limit.
        const sqlLimit = Number(JSON.parse(String(init?.body)).p_limite);
        const all = conversations.slice(0, sqlLimit);
        const offset = Number(searchParams.get("offset") ?? 0);
        const limit = Math.min(maxRows, Number(searchParams.get("limit") ?? maxRows));
        offsets.push(offset);
        orders.push(searchParams.get("order"));
        if (offset === failAt) {
          return Response.json({ message: "statement timeout", code: "57014" }, { status: 500 });
        }
        const rows = all.slice(offset, offset + limit);
        const count = new Headers(init?.headers).get("Prefer")?.includes("count=exact") ? all.length : "*";
        const range = rows.length ? `${offset}-${offset + rows.length - 1}/${count}` : `*/${count}`;
        return Response.json(rows, { headers: { "Content-Range": range } });
      },
    },
  });
  const result = montarOperacaoDoDia({
    db,
    admin: db,
    orgId: "organization-1",
    userId: null,
    dia: "2026-12-19",
    fuso: "UTC",
    agora: new Date("2026-12-20T12:00:00Z"),
    config: lerConfiguracao(null),
  });
  return { result, offsets, orders };
}

describe("daily operation conversation counts", () => {
  it("includes conversations beyond PostgREST's 1000-row response cap", async () => {
    const { result, offsets, orders } = operation(1201);
    const report = await result;

    expect(report.contadores.com_entrada).toMatchObject({ whatsapp: 1000, instagram: 201, total: 1201 });
    expect(report.contadores.novas).toMatchObject({ whatsapp: 500, instagram: 101, total: 601 });
    expect(report.truncado).not.toContain("contadores");
    expect(offsets).toEqual([0, 1000]);
    expect(orders).toEqual(Array(2).fill("primeira_entrada.asc,conversation_id.asc"));
  });

  it("continues after a short page when the gateway has a smaller row limit", async () => {
    const { result, offsets } = operation(601, 300);
    const report = await result;

    expect(report.contadores.com_entrada.total).toBe(601);
    expect(report.truncado).not.toContain("contadores");
    expect(offsets).toEqual([0, 300, 600]);
  });

  it("preserves the 5000-conversation reporting limit and signals truncation", async () => {
    const { result, offsets } = operation(5001);
    const report = await result;

    expect(report.contadores.com_entrada.total).toBe(5000);
    expect(report.truncado).toContain("contadores");
    expect(offsets).toEqual([0, 1000, 2000, 3000, 4000]);
  });

  it("signals an incomplete count if a smaller row cap exhausts the page budget", async () => {
    const { result, offsets } = operation(2000, 300);
    const report = await result;

    expect(report.contadores.com_entrada.total).toBe(1500);
    expect(report.truncado).toContain("contadores");
    expect(offsets).toEqual([0, 300, 600, 900, 1200]);
  });

  it("rejects the report if a later page fails", async () => {
    const { result } = operation(1201, 1000, 1000);
    await expect(result).rejects.toThrow("statement timeout");
  });

  it("reads a small day in a single request", async () => {
    const { result, offsets } = operation(10);
    expect((await result).contadores.com_entrada.total).toBe(10);
    expect(offsets).toEqual([0]);
  });
});
