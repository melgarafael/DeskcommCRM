import { afterEach, expect, it, vi } from "vitest";
import { reciboDaOperacao } from "./recibo-do-operador";
import type { ContextoPlano } from "./preparar-plano";
const leitura = vi.hoisted(() => vi.fn());
const filtro = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const q = {
        select: () => q,
        eq: (k: string, v: string) => {
          filtro(k, v);
          return q;
        },
        maybeSingle: () => q,
        throwOnError: leitura,
      };
      return q;
    },
  }),
}));
const c = { org: "empresa", usuario: "operador" } as ContextoPlano;
const conferir = () =>
  reciboDaOperacao(
    c,
    "revisao",
    "calendar_appointment",
    "agenda.appointment_outcome_recorded",
    "consulta",
  );
afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});
it("aguarda somente a auditoria da própria operação quando o registro demora", async () => {
  vi.useFakeTimers();
  leitura
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: { resource_id: "consulta", created_at: "instante" } });
  const p = conferir();
  await vi.runAllTimersAsync();
  await expect(p).resolves.toEqual({ id: "consulta", versao: "instante" });
  expect(leitura).toHaveBeenCalledTimes(2);
  const chaves = [
    ["organization_id", "empresa"],
    ["actor_user_id", "operador"],
    ["resource_type", "calendar_appointment"],
    ["request_id", "revisao"],
    ["action", "agenda.appointment_outcome_recorded"],
    ["resource_id", "consulta"],
  ];
  expect(filtro.mock.calls).toEqual([...chaves, ...chaves]);
});
it("sem comprovante recusa após espera limitada", async () => {
  vi.useFakeTimers();
  leitura.mockResolvedValue({ data: null });
  const p = expect(conferir()).rejects.toThrow("comprovante");
  await vi.runAllTimersAsync();
  await p;
  expect(leitura).toHaveBeenCalledTimes(4);
});
it("propaga erro de leitura sem confundir com atraso", async () => {
  leitura.mockRejectedValue(new Error("erro do banco"));
  await expect(conferir()).rejects.toThrow("erro do banco");
  expect(leitura).toHaveBeenCalledOnce();
});
