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
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<object>()),
  moduloLigado: async () => (await import("@/tests/helpers/porta-da-hotelaria")).porta.instalado,
}));

import { ORG_A, pedido, porta } from "@/tests/helpers/porta-da-hotelaria";

import { PATCH } from "./route";

function patch(corpo: unknown) {
  return PATCH(pedido("/api/v1/hotelaria/configuracao", "PATCH", corpo) as never);
}

function semearOrganizacao(settings: Record<string, unknown>) {
  porta.banco.semear("organizations", [{ id: ORG_A, status: "ativa", settings }]);
}

describe("PATCH /api/v1/hotelaria/configuracao", () => {
  beforeEach(() => {
    porta.reiniciar();
    porta.ligada.clear(); // ligar é justamente o que esta rota faz
    porta.papel = "admin";
  });

  it.each(["viewer", "agent", "manager"] as const)("%s → 403, sem gravar", async (papel) => {
    porta.papel = papel;
    semearOrganizacao({});
    const res = await patch({ ativa: true });
    expect(res.status).toBe(403);
    expect(porta.banco.escritas()).toHaveLength(0);
  });

  it("admin liga: settings.hotelaria.ativa === true SEM apagar as outras chaves; audita", async () => {
    semearOrganizacao({ branding: { cor: "azul" }, crm: { x: 1 }, hotelaria: { outra: "fica" } });
    const res = await patch({ ativa: true });
    expect(res.status).toBe(200);
    const settings = porta.banco.linhas("organizations")[0]!.settings as Record<string, unknown>;
    expect(settings).toEqual({ branding: { cor: "azul" }, crm: { x: 1 }, hotelaria: { outra: "fica", ativa: true } });
    expect(porta.acoesAuditadas()).toEqual(["hotelaria.settings_updated"]);
  });

  it("ligar sem o módulo instalado → 404, sem gravar", async () => {
    porta.instalado = false;
    semearOrganizacao({});
    const res = await patch({ ativa: true });
    expect(res.status).toBe(404);
    expect(porta.banco.escritas()).toHaveLength(0);
  });

  it("desligar segue livre mesmo sem o módulo instalado (ninguém fica preso)", async () => {
    porta.instalado = false;
    semearOrganizacao({ hotelaria: { ativa: true } });
    const res = await patch({ ativa: false });
    expect(res.status).toBe(200);
    expect((porta.banco.linhas("organizations")[0]!.settings as { hotelaria: { ativa: boolean } }).hotelaria.ativa).toBe(false);
  });

  it("corpo fora do formato (ou com organization_id) → 422", async () => {
    semearOrganizacao({});
    expect((await patch({ ativa: "sim" })).status).toBe(422);
    expect((await patch({ ativa: true, organization_id: "33333333-3333-4333-8333-333333333333" })).status).toBe(422);
    expect(porta.banco.escritas()).toHaveLength(0);
  });

  it("modo suporte (só leitura) é barrado antes de tudo", async () => {
    porta.suporte = new Response(null, { status: 403 });
    const res = await patch({ ativa: true });
    expect(res.status).toBe(403);
  });
});
