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

import { corpoDe, hotelGravado, ORG_A, ORG_B, params, pedido, porta } from "@/tests/helpers/porta-da-hotelaria";

import { POST } from "./route";

const HOTEL = "22222222-2222-4222-8222-222222222222";
const SEM_AMOSTRA = "33333333-aaaa-4aaa-8aaa-333333333333";
const DE_OUTRA = "55555555-5555-4555-8555-555555555555";

const AMOSTRA = {
  booking: { code: "R-77", state: "confirmed", arrival: "2026-12-20", departure: "2026-12-23", guest: { name: "Maria Souza", phone: "+5511999990000" } },
};

const MAPEAMENTO = {
  campos: {
    id_externo: { caminho: "booking.code" },
    status: { caminho: "booking.state" },
    chegada: { caminho: "booking.arrival", formato: "data_iso" },
    saida: { caminho: "booking.departure", formato: "data_iso" },
    "hospede.nome": { caminho: "booking.guest.name" },
    "hospede.telefone": { caminho: "booking.guest.phone" },
  },
  status: { confirmed: "confirmada" },
};

function previa(id: string, corpo: unknown) {
  return POST(pedido(`/api/v1/hotelaria/propriedades/${id}/previa`, "POST", corpo) as never, params(id));
}

describe("POST /api/v1/hotelaria/propriedades/[id]/previa", () => {
  beforeEach(() => {
    porta.reiniciar();
    porta.banco.semear("hotelaria_propriedades", [
      hotelGravado(HOTEL, ORG_A, { capturando_amostra: true, amostra: AMOSTRA }),
      hotelGravado(SEM_AMOSTRA, ORG_A),
      hotelGravado(DE_OUTRA, ORG_B, { capturando_amostra: true, amostra: AMOSTRA }),
    ]);
  });

  it("com amostra e mapeamento → { ok: true, reservas } e não grava nada", async () => {
    const res = await previa(HOTEL, { mapeamento: MAPEAMENTO });
    expect(res.status).toBe(200);
    const { data } = await corpoDe(res);
    expect(data!.ok).toBe(true);
    expect((data!.reservas as Array<Record<string, unknown>>)[0]).toMatchObject({
      id_externo: "R-77",
      status: "confirmada",
      chegada: "2026-12-20",
    });
    expect(porta.banco.escritas()).toHaveLength(0);
  });

  it("mapeamento incompleto → { ok: false, erros } por campo, sem gravar", async () => {
    const res = await previa(HOTEL, { mapeamento: { campos: { id_externo: { caminho: "booking.code" } } } });
    const { data } = await corpoDe(res);
    expect(data!.ok).toBe(false);
    const campos = (data!.erros as Array<{ campo: string }>).map((e) => e.campo);
    expect(campos).toEqual(expect.arrayContaining(["chegada", "saida"]));
    expect(porta.banco.escritas()).toHaveLength(0);
  });

  it("sem amostra capturada → 409 com a frase do que fazer", async () => {
    const res = await previa(SEM_AMOSTRA, { mapeamento: MAPEAMENTO });
    expect(res.status).toBe(409);
    expect((await corpoDe(res)).error!.message).toBe("Capture uma reserva de exemplo antes de pré-visualizar.");
  });

  it("a amostra de OUTRA organização nunca é lida", async () => {
    expect((await previa(DE_OUTRA, { mapeamento: MAPEAMENTO })).status).toBe(404);
  });

  it("hotelaria desligada → 404", async () => {
    porta.ligada.set(ORG_A, false);
    expect((await previa(HOTEL, { mapeamento: MAPEAMENTO })).status).toBe(404);
  });
});
