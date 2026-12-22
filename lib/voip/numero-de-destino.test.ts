import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCallSchema } from "@/lib/schemas/calls";

import { originateCall } from "./ariClient";

const COMUNS = ["5511999998888", "+5511999998888", "+15550009999", "33334444"];
const FORMATADOS: Array<[string, string]> = [
  ["+55 11 99999-8888", "+5511999998888"],
  ["+55 (11) 99999-8888", "+5511999998888"],
  ["(11) 3333-4444", "1133334444"],
];
const FORA_DO_CONJUNTO = [
  "5511999998888/x",
  "5511999998888@x",
  "5511999998888;x",
  "5511999998888.",
  "55+11999998888",
  "++5511999998888",
  "abc5511999998888",
  "5511999998888١",
  "1234567",
  "1234567890123456",
];

describe("número de destino aceita só dígitos — schema do POST", () => {
  const parse = (toNumber: string) => createCallSchema.safeParse({ toNumber });

  it.each(COMUNS)("aceita %s", (n) => {
    expect(parse(n)).toMatchObject({ success: true, data: { toNumber: n } });
  });

  it.each(FORMATADOS)("aceita %s normalizado para %s", (bruto, normalizado) => {
    expect(parse(bruto)).toMatchObject({ success: true, data: { toNumber: normalizado } });
  });

  it.each(FORA_DO_CONJUNTO)("recusa %s", (n) => {
    expect(parse(n).success).toBe(false);
  });
});

describe("número de destino aceita só dígitos — originateCall", () => {
  const fetchDublê = vi.fn();
  const chamar = (toNumber: string) =>
    originateCall({ toNumber, trunkEndpoint: "PJSIP/tronco", channelId: "canal-1" });
  const destinoEnviado = () => JSON.parse(fetchDublê.mock.lastCall?.[1].body).endpoint;

  beforeEach(() => {
    fetchDublê.mockReset();
    fetchDublê.mockResolvedValue(
      new Response(JSON.stringify({ id: "canal-1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchDublê);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(COMUNS)("disca %s só com os dígitos", async (n) => {
    await chamar(n);
    expect(fetchDublê).toHaveBeenCalledTimes(1);
    expect(destinoEnviado()).toBe(`PJSIP/${n.replace(/^\+/, "")}@tronco`);
  });

  it.each(FORMATADOS)("disca %s normalizado", async (bruto, normalizado) => {
    await chamar(bruto);
    expect(destinoEnviado()).toBe(`PJSIP/${normalizado.replace(/^\+/, "")}@tronco`);
  });

  it.each(FORA_DO_CONJUNTO)("recusa %s sem chamar o ARI", async (n) => {
    await expect(chamar(n)).rejects.toThrow("Número de destino inválido");
    expect(fetchDublê).toHaveBeenCalledTimes(0);
  });
});
