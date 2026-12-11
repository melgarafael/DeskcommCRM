import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/require-role", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.requireRole);
vi.mock("@/lib/hotelaria/modulo", async (original) => ({
  ...(await original<object>()),
  ...(await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.modulo,
}));
vi.mock("@/lib/audit", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.audit);
vi.mock("@/lib/impersonate/support", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.suporte);
vi.mock("@/lib/supabase/admin", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.admin);
vi.mock("@/lib/webhooks/secrets", async (original) => {
  const { dublesDaPorta } = await import("@/tests/helpers/porta-da-hotelaria");
  return { ...(await original<object>()), encryptWebhookSecret: dublesDaPorta.cifrar, decryptWebhookSecret: dublesDaPorta.decifrar };
});

import { hotelGravado, ORG_A, ORG_B, params, pedido, porta } from "@/tests/helpers/porta-da-hotelaria";

import { POST } from "./route";

const HOTEL = "22222222-2222-4222-8222-222222222222";
const DE_OUTRA = "55555555-5555-4555-8555-555555555555";

function capturar(id: string, corpo: unknown) {
  return POST(pedido(`/api/v1/hotelaria/propriedades/${id}/amostra`, "POST", corpo) as never, params(id));
}

const linha = (id: string) => porta.banco.linhas("hotelaria_propriedades").find((l) => l.id === id)!;

describe("POST /api/v1/hotelaria/propriedades/[id]/amostra", () => {
  beforeEach(() => {
    porta.reiniciar();
    porta.banco.semear("hotelaria_propriedades", [
      hotelGravado(HOTEL, ORG_A, { capturando_amostra: true, amostra: { hospede: "Maria" }, amostra_em: "2026-12-10T10:00:00Z" }),
      hotelGravado(DE_OUTRA, ORG_B, { capturando_amostra: true, amostra: { x: 1 } }),
    ]);
  });

  it("{ capturando: false } → amostra = null e captura desligada; audita", async () => {
    const res = await capturar(HOTEL, { capturando: false });
    expect(res.status).toBe(200);
    expect(linha(HOTEL)).toMatchObject({ capturando_amostra: false, amostra: null, amostra_em: null });
    expect(porta.acoesAuditadas()).toEqual(["hotelaria.sample_capture_changed"]);
  });

  it("{ capturando: true } recomeça do zero (a amostra velha sai)", async () => {
    await capturar(HOTEL, { capturando: true });
    expect(linha(HOTEL)).toMatchObject({ capturando_amostra: true, amostra: null });
  });

  it("hotel de outra organização → 404, a amostra de lá fica", async () => {
    expect((await capturar(DE_OUTRA, { capturando: false })).status).toBe(404);
    expect(linha(DE_OUTRA).amostra).toEqual({ x: 1 });
  });

  it("corpo fora do formato → 422; hotelaria desligada → 404", async () => {
    expect((await capturar(HOTEL, { capturando: "sim" })).status).toBe(422);
    porta.ligada.set(ORG_A, false);
    expect((await capturar(HOTEL, { capturando: false })).status).toBe(404);
    expect(porta.banco.escritas()).toHaveLength(0);
  });
});
