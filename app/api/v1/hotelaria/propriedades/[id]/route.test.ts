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

import { GET, PATCH } from "./route";

const HOTEL = "22222222-2222-4222-8222-222222222222";
const DE_OUTRA = "55555555-5555-4555-8555-555555555555";

function editar(id: string, corpo: unknown) {
  return PATCH(pedido(`/api/v1/hotelaria/propriedades/${id}`, "PATCH", corpo) as never, params(id));
}

describe("/api/v1/hotelaria/propriedades/[id]", () => {
  beforeEach(() => {
    porta.reiniciar();
    porta.banco.semear("hotelaria_propriedades", [
      hotelGravado(HOTEL, ORG_A, { capturando_amostra: true, amostra: { reserva: { id: "R1" } }, amostra_em: "2026-12-10T10:00:00Z" }),
      hotelGravado(DE_OUTRA, ORG_B),
    ]);
  });

  it("PATCH salvando o mapeamento zera a amostra, desliga a captura e audita mapping_saved", async () => {
    const res = await editar(HOTEL, { mapeamento: { campos: { id_externo: { caminho: "reserva.id" } } } });
    expect(res.status).toBe(200);
    const h = porta.banco.linhas("hotelaria_propriedades").find((l) => l.id === HOTEL)!;
    expect(h).toMatchObject({ amostra: null, amostra_em: null, capturando_amostra: false });
    expect(h.mapeamento).toEqual({ campos: { id_externo: { caminho: "reserva.id" } } });
    expect(porta.acoesAuditadas()).toEqual(["hotelaria.mapping_saved"]);
  });

  it("PATCH dos dados não toca a amostra e audita property_updated só com os nomes dos campos", async () => {
    const res = await editar(HOTEL, { nome: "Novo nome", horario_checkin: "14:00", link_de_avaliacao: "https://av.exemplo/x" });
    expect(res.status).toBe(200);
    const h = porta.banco.linhas("hotelaria_propriedades").find((l) => l.id === HOTEL)!;
    expect(h).toMatchObject({ nome: "Novo nome", capturando_amostra: true });
    expect(h.amostra).not.toBeNull();
    const chamada = porta.auditou.mock.calls[0]![0] as { action: string; metadata: unknown };
    expect(chamada.action).toBe("hotelaria.property_updated");
    expect(JSON.stringify(chamada.metadata)).not.toContain("Novo nome");
  });

  it("mapeamento fora do formato → 422 com o caminho do problema, nada gravado", async () => {
    const res = await editar(HOTEL, { mapeamento: { campos: { inventado: { caminho: "x" } } } });
    expect(res.status).toBe(422);
    expect(porta.banco.escritas()).toHaveLength(0);
  });

  it("hotel de outra organização → 404 no GET e no PATCH (e nada muda lá)", async () => {
    expect((await GET(pedido("/x", "GET") as never, params(DE_OUTRA))).status).toBe(404);
    expect((await editar(DE_OUTRA, { nome: "Invadido" })).status).toBe(404);
    expect(porta.banco.linhas("hotelaria_propriedades").find((l) => l.id === DE_OUTRA)!.nome).not.toBe("Invadido");
  });

  it("GET traz URL, amostra e os 20 últimos recebimentos da propriedade, sem segredo", async () => {
    porta.banco.semear(
      "hotelaria_recebimentos",
      Array.from({ length: 25 }, (_, i) => ({
        id: `r${i}`,
        organization_id: ORG_A,
        propriedade_id: HOTEL,
        recebido_em: `2026-12-10T10:${String(i).padStart(2, "0")}:00Z`,
        origem: "webhook",
        estado: "processado",
      })),
    );
    const { data } = await corpoDe(await GET(pedido("/x", "GET") as never, params(HOTEL)));
    expect(data!.caminho_da_entrada).toBe(`/api/v1/hotelaria/entrada/token-${HOTEL}`);
    expect(data!.amostra).toEqual({ reserva: { id: "R1" } });
    const recebimentos = data!.recebimentos as Array<{ id: string }>;
    expect(recebimentos).toHaveLength(20);
    expect(recebimentos[0]!.id).toBe("r24");
    expect(JSON.stringify(data)).not.toMatch(/segredo/);
  });

  it("hotelaria desligada → 404", async () => {
    porta.ligada.set(ORG_A, false);
    expect((await GET(pedido("/x", "GET") as never, params(HOTEL))).status).toBe(404);
    expect((await editar(HOTEL, { nome: "x" })).status).toBe(404);
  });
});
