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

import { GET, POST } from "./route";

const HOTEL = "22222222-2222-4222-8222-222222222222";
const FUNIL = "88888888-8888-4888-8888-888888888888";
const FUNIL_DE_FORA = "99999999-9999-4999-8999-999999999999";
const etapa = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const TODAS = {
  pendente: etapa(1),
  confirmada: etapa(2),
  hospedada: etapa(3),
  finalizada: etapa(4),
  cancelada: etapa(5),
  nao_compareceu: etapa(5),
};

function ligar(corpo: unknown) {
  return POST(pedido(`/api/v1/hotelaria/propriedades/${HOTEL}/funil`, "POST", corpo) as never, params(HOTEL));
}

describe("/api/v1/hotelaria/propriedades/[id]/funil", () => {
  beforeEach(() => {
    porta.reiniciar();
    porta.banco.semear("hotelaria_propriedades", [hotelGravado(HOTEL, ORG_A)]);
    porta.banco.semear("automation_rules", [
      { id: "r1", organization_id: ORG_A, name: "Avisa o ERP", trigger_event: "lead.won", is_active: true, conditions: [] },
      { id: "r2", organization_id: ORG_B, name: "De outra empresa", trigger_event: "lead.won", is_active: true, conditions: [] },
    ]);
    porta.banco.semear("crm_pipelines", [
      { id: FUNIL, organization_id: ORG_A, name: "Reservas", is_archived: false },
      { id: FUNIL_DE_FORA, organization_id: ORG_B, name: "Alheio", is_archived: false },
    ]);
    porta.banco.semear(
      "crm_stages",
      [1, 2, 3, 4, 5].map((n) => ({ id: etapa(n), organization_id: ORG_A, pipeline_id: FUNIL })),
    );
  });

  it("GET lista as regras de ganho/perda sem funil ANTES de confirmar (só desta empresa)", async () => {
    const { data } = await corpoDe(await GET(pedido("/x", "GET") as never, params(HOTEL)));
    expect(data).toEqual({ funil_id: null, regras_sem_funil: [{ id: "r1", name: "Avisa o ERP", trigger_event: "lead.won" }] });
  });

  it("POST {} cria o Hospedagem e devolve { funil_id, regras_sem_funil }; audita", async () => {
    const res = await ligar({});
    expect(res.status).toBe(200);
    const { data } = await corpoDe(res);
    const hospedagem = porta.banco.linhas("crm_pipelines").find((f) => f.name === "Hospedagem")!;
    expect(data).toEqual({ funil_id: hospedagem.id, regras_sem_funil: [{ id: "r1", name: "Avisa o ERP", trigger_event: "lead.won" }] });
    expect(porta.banco.linhas("hotelaria_propriedades")[0]!.funil_id).toBe(hospedagem.id);
    expect(porta.acoesAuditadas()).toEqual(["hotelaria.funnel_created"]);
  });

  it("POST com funil existente e uma etapa por status grava o mapa", async () => {
    const res = await ligar({ funil_id: FUNIL, etapa_por_status: TODAS });
    expect(res.status).toBe(200);
    expect(porta.banco.linhas("hotelaria_propriedades")[0]).toMatchObject({ funil_id: FUNIL, etapa_por_status: TODAS });
  });

  it("etapa que não é deste funil (ou status faltando) → 422, nada muda", async () => {
    const torto = { ...TODAS, finalizada: "bbbbbbbb-0000-4000-8000-000000000009" };
    expect((await ligar({ funil_id: FUNIL, etapa_por_status: torto })).status).toBe(422);
    const { nao_compareceu: _n, ...faltando } = TODAS;
    expect((await ligar({ funil_id: FUNIL, etapa_por_status: faltando })).status).toBe(422);
    expect(porta.banco.linhas("hotelaria_propriedades")[0]!.funil_id).toBeNull();
  });

  it("funil de outra organização → 422", async () => {
    expect((await ligar({ funil_id: FUNIL_DE_FORA, etapa_por_status: TODAS })).status).toBe(422);
    expect(porta.banco.linhas("hotelaria_propriedades")[0]!.funil_id).toBeNull();
  });

  it("hotelaria desligada → 404", async () => {
    porta.ligada.set(ORG_A, false);
    expect((await ligar({})).status).toBe(404);
    expect((await GET(pedido("/x", "GET") as never, params(HOTEL))).status).toBe(404);
  });
});
