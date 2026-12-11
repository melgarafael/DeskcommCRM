// @vitest-environment node
/**
 * A ROTA do watcher de SLA dispara no dia útil do limiar — o comportamento, não
 * o símbolo (#2346).
 *
 * `lgpd-limiar-do-watcher.test.ts` prova a função `limiarDeDiasUteisAtingido`
 * e confere o FONTE da rota por texto. Medido na triagem do #5986: neutralizar
 * a guarda do laço (`if (false && !limiarDeDiasUteisAtingido(...))`) ou trocar
 * o calendário da organização por um fixo (`feriadosDoPais("BR")`) deixava
 * aquele arquivo verde — o texto procurado continuava lá. Este arquivo chama o
 * `GET` com o banco em dublê e conta quantos alarmes saíram.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/cron/lgpd-sla-watcher/route";

const { triggerSlaAlarm, audit, banco } = vi.hoisted(() => ({
  triggerSlaAlarm: vi.fn(),
  audit: vi.fn(),
  banco: { linhas: [] as unknown[] },
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => audit(...a) }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({}) }));
vi.mock("@/lib/lgpd/sla-alarm", () => ({
  triggerSlaAlarm: (...a: unknown[]) => triggerSlaAlarm(...a),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const consulta = {
      select: () => consulta,
      not: () => consulta,
      or: () => consulta,
      limit: async () => ({ data: banco.linhas, error: null }),
    };
    return { from: () => consulta };
  },
}));

const pedido = (id: string, recebido: string, tipo: string, country: string) => ({
  id,
  organization_id: `org-${country}`,
  request_type: tipo,
  received_at: `${recebido}T15:00:00.000Z`,
  organizations: { dpo_email: "dpo@exemplo.test", display_name: "Org", country },
});

async function rodarEm(quando: string) {
  vi.setSystemTime(new Date(`${quando}T12:00:00.000Z`));
  const res = await GET(new NextRequest("http://localhost/api/v1/cron/lgpd-sla-watcher"));
  const corpo = (await res.json()) as { data: { below_threshold: number; alarmed: number } };
  return { corpo: corpo.data, disparados: triggerSlaAlarm.mock.calls.map((c) => c[0].request.id) };
}

describe("rota lgpd-sla-watcher: o alarme sai no dia útil do limiar (#2346)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    triggerSlaAlarm.mockReset().mockResolvedValue({ alarmed: true });
    audit.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("data_request de 10/11/2026 (BR): domingo 15/11 não dispara nem audita; 17/11 dispara", async () => {
    banco.linhas = [pedido("dr-br", "2026-11-10", "data_request", "BR")];

    const cedo = await rodarEm("2026-11-15");
    expect(cedo.disparados).toEqual([]);
    expect(cedo.corpo).toMatchObject({ below_threshold: 1, alarmed: 0 });
    expect(audit).not.toHaveBeenCalled();

    const noDia = await rodarEm("2026-11-17");
    expect(noDia.disparados).toEqual(["dr-br"]);
    expect(noDia.corpo).toMatchObject({ below_threshold: 0, alarmed: 1 });
  });

  it("redact de 14/09/2026 (BR): 24/09 não dispara; 28/09 dispara", async () => {
    banco.linhas = [pedido("rd-br", "2026-09-14", "redact", "BR")];
    expect((await rodarEm("2026-09-24")).disparados).toEqual([]);
    expect((await rodarEm("2026-09-28")).disparados).toEqual(["rd-br"]);
  });

  it("o calendário é o do país de CADA organização: 03/12/2031 dispara o pedido BR e segura o PT", async () => {
    // 01/12 é feriado em Portugal e não no Brasil: D+5 útil de 26/11/2031 é
    // 03/12 no Brasil e 04/12 em Portugal.
    banco.linhas = [
      pedido("dr-br", "2031-11-26", "data_request", "BR"),
      pedido("dr-pt", "2031-11-26", "data_request", "PT"),
    ];
    const r = await rodarEm("2031-12-03");
    expect(r.disparados).toEqual(["dr-br"]);
    expect(r.corpo).toMatchObject({ below_threshold: 1, alarmed: 1 });
  });
});
