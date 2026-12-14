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
const SEM_NUMERO = "33333333-aaaa-4aaa-8aaa-333333333333";
const DE_OUTRA = "55555555-5555-4555-8555-555555555555";
const NUMERO = "66666666-6666-4666-8666-666666666666";

function criar(id: string) {
  return POST(pedido(`/api/v1/hotelaria/propriedades/${id}/jornada`, "POST") as never, params(id));
}

describe("POST /api/v1/hotelaria/propriedades/[id]/jornada", () => {
  beforeEach(() => {
    porta.reiniciar();
    porta.banco.semear("channel_sessions", [{ id: NUMERO, organization_id: ORG_A }]);
    porta.banco.semear("hotelaria_propriedades", [
      hotelGravado(HOTEL, ORG_A, { nome: "Farol", channel_session_id: NUMERO, link_de_avaliacao: "https://av.exemplo/f" }),
      hotelGravado(SEM_NUMERO, ORG_A),
      hotelGravado(DE_OUTRA, ORG_B, { channel_session_id: NUMERO }),
    ]);
  });

  it("cria as 6 automações desligadas e audita", async () => {
    const res = await criar(HOTEL);
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).data).toEqual({ criadas: 6, ja_existiam: 0 });
    expect(porta.banco.linhas("automation_rules").every((r) => r.is_active === false)).toBe(true);
    expect(porta.acoesAuditadas()).toEqual(["hotelaria.journey_created"]);
  });

  it("segundo clique não duplica nem audita", async () => {
    await criar(HOTEL);
    porta.auditou.mockClear();
    expect((await corpoDe(await criar(HOTEL))).data).toEqual({ criadas: 0, ja_existiam: 6 });
    expect(porta.acoesAuditadas()).toEqual([]);
  });

  it("sem número de WhatsApp → 422 hotelaria_property_needs_channel", async () => {
    const res = await criar(SEM_NUMERO);
    expect(res.status).toBe(422);
    expect((await corpoDe(res)).error!.code).toBe("hotelaria_property_needs_channel");
    expect(porta.banco.linhas("automation_rules")).toHaveLength(0);
  });

  it("sem link de avaliação → cria as outras e devolve o aviso", async () => {
    porta.banco.semear("hotelaria_propriedades", [
      hotelGravado("44444444-aaaa-4aaa-8aaa-444444444444", ORG_A, { channel_session_id: NUMERO }),
    ]);
    const { data } = await corpoDe(await criar("44444444-aaaa-4aaa-8aaa-444444444444"));
    expect(data).toEqual({
      criadas: 5,
      ja_existiam: 0,
      aviso: "Cadastre o link de avaliação em Dados para criar o pedido de avaliação.",
    });
  });

  it("hotel de outra organização → 404; agent → 403; desligada → 404", async () => {
    expect((await criar(DE_OUTRA)).status).toBe(404);
    porta.papel = "agent";
    expect((await criar(HOTEL)).status).toBe(403);
    porta.papel = "manager";
    porta.ligada.set(ORG_A, false);
    expect((await criar(HOTEL)).status).toBe(404);
    expect(porta.banco.linhas("automation_rules")).toHaveLength(0);
  });
});
