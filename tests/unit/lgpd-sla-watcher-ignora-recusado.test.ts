// @vitest-environment node
/**
 * O aviso de prazo não cobra o pedido RECUSADO (#6680).
 *
 * O dublê do banco aplica o `.not("status", "in", …)` que a rota manda, na
 * forma em que o PostgREST o recebe: se a rota deixar `refused` de fora da
 * lista, o pedido recusado volta a alarmar e este arquivo reprova.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/cron/lgpd-sla-watcher/route";

const { triggerSlaAlarm, banco } = vi.hoisted(() => ({
  triggerSlaAlarm: vi.fn(),
  banco: { linhas: [] as Array<{ id: string; status: string }> },
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({}) }));
vi.mock("@/lib/lgpd/sla-alarm", () => ({
  triggerSlaAlarm: (...a: unknown[]) => triggerSlaAlarm(...a),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    let fora: string[] = [];
    const consulta = {
      select: () => consulta,
      not: (coluna: string, operador: string, lista: string) => {
        expect([coluna, operador]).toEqual(["status", "in"]);
        fora = lista.replace(/^\(|\)$/g, "").split(",").map((s) => s.replace(/"/g, "").trim());
        return consulta;
      },
      or: () => consulta,
      limit: async () => ({ data: banco.linhas.filter((l) => !fora.includes(l.status)), error: null }),
    };
    return { from: () => consulta };
  },
}));

const pedido = (id: string, status: string) => ({
  id,
  status,
  organization_id: "org-br",
  request_type: "data_request",
  received_at: "2026-11-10T15:00:00.000Z",
  organizations: { dpo_email: "dpo@exemplo.test", display_name: "Org", country: "BR" },
});

describe("lgpd-sla-watcher: pedido recusado não alarma (#6680)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-17T12:00:00.000Z"));
    triggerSlaAlarm.mockReset().mockResolvedValue({ alarmed: true });
  });
  afterEach(() => vi.useRealTimers());

  it("do mesmo dia e tipo, só o recebido dispara; o recusado não", async () => {
    banco.linhas = [pedido("recebido", "received"), pedido("recusado", "refused")];
    const res = await GET(new NextRequest("http://localhost/api/v1/cron/lgpd-sla-watcher"));
    expect(res.status).toBe(200);
    expect(triggerSlaAlarm.mock.calls.map((c) => c[0].request.id)).toEqual(["recebido"]);
  });
});
