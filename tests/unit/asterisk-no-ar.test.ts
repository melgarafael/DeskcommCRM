/**
 * "TELEFONIA POR SIP" SÓ DIZ CONFIGURADO QUANDO O ASTERISK RESPONDE.
 *
 * A linha dizia "Não dá para ver daqui". O app já fala com a ARI para ligar, então
 * pergunta com a mesma credencial. O "não" nunca fica guardado: um soluço da rede
 * não pode manter a telefonia como fora do ar.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const buscar = vi.fn();
let asteriskNoAr: (agora?: number) => Promise<boolean>;

beforeEach(async () => {
  vi.resetModules();
  buscar.mockReset();
  vi.stubGlobal("fetch", buscar);
  vi.stubEnv("ARI_URL", "http://asterisk:8088");
  vi.stubEnv("ARI_USERNAME", "app");
  vi.stubEnv("ARI_PASSWORD", "segredo");
  ({ asteriskNoAr } = await import("@/lib/voip/asterisk-no-ar"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("asteriskNoAr", () => {
  it("sem variável não pergunta a ninguém", async () => {
    vi.stubEnv("ARI_PASSWORD", "");
    expect(await asteriskNoAr()).toBe(false);
    expect(buscar).not.toHaveBeenCalled();
  });

  it("senha recusada e rede fora são não, sem lançar", async () => {
    buscar.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await asteriskNoAr(0)).toBe(false);
    buscar.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    expect(await asteriskNoAr(1)).toBe(false);
  });

  it("o sim vale 30 segundos; o não é perguntado de novo", async () => {
    buscar.mockRejectedValueOnce(new Error("timeout"));
    expect(await asteriskNoAr(0)).toBe(false);
    buscar.mockImplementation(async () => new Response("{}"));
    expect(await asteriskNoAr(1)).toBe(true);
    expect(await asteriskNoAr(29_000)).toBe(true);
    expect(buscar).toHaveBeenCalledTimes(2);
    await asteriskNoAr(31_000);
    expect(buscar).toHaveBeenCalledTimes(3);
  });
});
