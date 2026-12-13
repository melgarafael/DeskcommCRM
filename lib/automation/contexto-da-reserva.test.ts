/**
 * `{{reserva.*}}` no motor (Hotelaria, T5): o `buildContext` põe a reserva do
 * evento em `context.reserva`, e o texto da automação a lê.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

const estado = vi.hoisted(() => ({ ligadas: new Set<string>() }));
vi.mock("@/lib/hotelaria/modulo", () => ({
  hotelariaLigada: async (_db: unknown, orgId: string) => estado.ligadas.has(orgId),
}));

import { buildContext } from "@/lib/automation/engine";
import { renderTemplate } from "@/lib/automation/template";
import type { EventRow } from "@/lib/event-log/dispatcher";

const ORG = "11111111-1111-4111-8111-111111111111";
const HOTEL = "33333333-3333-4333-8333-333333333333";
const CONTATO = "44444444-4444-4444-8444-444444444444";
const RESERVA = "55555555-5555-4555-8555-555555555555";

let banco: ReturnType<typeof bancoFalsoDaHotelaria>;

function evento(tipo: string, payload: Record<string, unknown>): EventRow {
  return {
    id: "e1",
    organization_id: ORG,
    event_type: tipo,
    entity_kind: "contact",
    entity_id: CONTATO,
    payload,
    created_at: "2026-12-19T15:00:00Z",
  } as unknown as EventRow;
}

beforeEach(() => {
  estado.ligadas = new Set([ORG]);
  banco = bancoFalsoDaHotelaria();
  banco.semear("organizations", [{ id: ORG, locale: "pt-BR", timezone: "America/Sao_Paulo" }]);
  banco.semear("contacts", [{ id: CONTATO, organization_id: ORG, name: "Ana Souza" }]);
  banco.semear("hotelaria_propriedades", [
    { id: HOTEL, organization_id: ORG, nome: "Hotel Mar", fuso: "America/Sao_Paulo", link_de_avaliacao: "https://g.page/r/xyz" },
  ]);
  banco.semear("hotelaria_reservas", [
    {
      id: RESERVA,
      organization_id: ORG,
      propriedade_id: HOTEL,
      contact_id: CONTATO,
      status: "hospedada",
      chegada: "2026-12-18",
      saida: "2026-12-21",
      quarto: "214",
      checkout_em: null,
    },
  ]);
});

describe("buildContext com a reserva", () => {
  it("hotelaria.checkin com entidade contato traz a reserva e o texto a lê", async () => {
    const context = await buildContext(
      banco.cliente as never,
      evento("hotelaria.checkin", { reserva_id: RESERVA, propriedade_id: HOTEL }),
    );
    expect((context.reserva as { quarto: string }).quarto).toBe("214");
    expect(renderTemplate("Quarto {{reserva.quarto}}", context)).toBe("Quarto 214");
    expect(renderTemplate("{{primeiro_nome}}, bem-vinda ao {{reserva.hotel}}", context)).toBe(
      "Ana, bem-vinda ao Hotel Mar",
    );
  });

  it("satisfaction.rated usa a reserva de referência do contato (sem reserva_id)", async () => {
    const context = await buildContext(banco.cliente as never, evento("satisfaction.rated", { nota: 5 }));
    expect(renderTemplate("{{reserva.link_de_avaliacao}}", context)).toBe("https://g.page/r/xyz");
  });

  it("hotelaria desligada: sem reserva no contexto e sem ler as tabelas do módulo", async () => {
    estado.ligadas.clear();
    const context = await buildContext(
      banco.cliente as never,
      evento("hotelaria.checkin", { reserva_id: RESERVA, propriedade_id: HOTEL }),
    );
    expect(context.reserva).toBeUndefined();
    expect(banco.chamadas.filter((c) => c.tabela.startsWith("hotelaria_"))).toEqual([]);
  });

  it("evento de outro gatilho nem pergunta pela reserva", async () => {
    const context = await buildContext(banco.cliente as never, evento("contact.tag_added", { reserva_id: RESERVA }));
    expect(context.reserva).toBeUndefined();
    expect(banco.chamadas.filter((c) => c.tabela.startsWith("hotelaria_"))).toEqual([]);
  });
});
