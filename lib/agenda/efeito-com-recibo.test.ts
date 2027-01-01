import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import { efeitoComRecibo } from "@/lib/agenda/efeito-com-recibo";

const pedirRecibo = async (recusaEncerraAChave?: boolean) => {
  const rpc = vi.fn(async (_nome: string, _args: { p_recibo: Record<string, unknown> }) => ({ data: null, error: null }));
  const reserva = { endpoint: "/e", chave: "k", expiraEm: "2026-01-01T00:00:00.000Z", concluida: false };
  await efeitoComRecibo({ rpc } as unknown as SupabaseClient, { organization_id: "org", requestId: "r", reserva, recusaEncerraAChave }, "fn", {}, 201);
  return rpc.mock.calls[0]![1].p_recibo;
};

it("a chave só é exclusiva entre marcar e remarcar quando a recusa a encerra; sem isso, o pedido é o de antes", async () => {
  expect(await pedirRecibo(true)).toMatchObject({ exclusive: true });
  expect(await pedirRecibo()).not.toHaveProperty("exclusive");
});
