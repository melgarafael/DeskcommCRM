import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

const estado = vi.hoisted(() => ({ ligadas: new Set<string>() }));
vi.mock("@/lib/hotelaria/modulo", () => ({
  hotelariaLigada: async (_db: unknown, orgId: string) => estado.ligadas.has(orgId),
}));

import { reservaDoContexto } from "@/lib/hotelaria/contexto-do-motor";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const HOTEL = "33333333-3333-4333-8333-333333333333";
const CONTATO = "44444444-4444-4444-8444-444444444444";
/** 19/12/2026 às 12h em São Paulo. */
const AGORA = new Date("2026-12-19T15:00:00Z");

function reserva(id: string, extra: Record<string, unknown>) {
  return {
    id,
    organization_id: ORG,
    propriedade_id: HOTEL,
    contact_id: CONTATO,
    status: "confirmada",
    chegada: "2026-12-20",
    saida: "2026-12-23",
    quarto: null,
    checkout_em: null,
    ...extra,
  };
}

let banco: ReturnType<typeof bancoFalsoDaHotelaria>;

beforeEach(() => {
  estado.ligadas = new Set([ORG]);
  banco = bancoFalsoDaHotelaria();
  banco.semear("hotelaria_propriedades", [
    { id: HOTEL, organization_id: ORG, nome: "Hotel Mar", fuso: "America/Sao_Paulo", link_de_avaliacao: "https://g.page/r/xyz" },
  ]);
});

describe("reservaDoContexto", () => {
  it("com reservaId devolve aquela reserva, com o hotel e o link de avaliação", async () => {
    banco.semear("hotelaria_reservas", [reserva("r1", { quarto: "214" })]);
    const r = await reservaDoContexto(banco.cliente as never, ORG, { reservaId: "r1" }, AGORA);
    expect(r).toEqual({
      id: "r1",
      propriedade_id: HOTEL,
      quarto: "214",
      chegada: "2026-12-20",
      saida: "2026-12-23",
      hotel: "Hotel Mar",
      link_de_avaliacao: "https://g.page/r/xyz",
      status: "confirmada",
    });
  });

  it("reservaId de outra organização não aparece", async () => {
    banco.semear("hotelaria_reservas", [reserva("r1", { organization_id: OUTRA, quarto: "214" })]);
    expect(await reservaDoContexto(banco.cliente as never, ORG, { reservaId: "r1" }, AGORA)).toBeNull();
  });

  it("só com contato, a hospedada vence a confirmada futura", async () => {
    banco.semear("hotelaria_reservas", [
      reserva("futura", { chegada: "2027-01-10", saida: "2027-01-12", quarto: "101" }),
      reserva("agora", { status: "hospedada", chegada: "2026-12-18", saida: "2026-12-21", quarto: "214" }),
    ]);
    const r = await reservaDoContexto(banco.cliente as never, ORG, { contactId: CONTATO }, AGORA);
    expect(r?.id).toBe("agora");
    expect(r?.quarto).toBe("214");
  });

  it("a finalizada dos últimos 7 dias vence a futura; a de 8 dias atrás não conta", async () => {
    banco.semear("hotelaria_reservas", [
      reserva("futura", { chegada: "2027-01-10", saida: "2027-01-12" }),
      reserva("ha-8-dias", { status: "finalizada", chegada: "2026-12-08", saida: "2026-12-11" }),
    ]);
    let r = await reservaDoContexto(banco.cliente as never, ORG, { contactId: CONTATO }, AGORA);
    expect(r?.id).toBe("futura");

    banco.semear("hotelaria_reservas", [
      reserva("ha-3-dias", {
        status: "finalizada",
        chegada: "2026-12-10",
        saida: "2026-12-17",
        // O check-out registrado vale sobre a saída prevista: saiu no dia 16 à noite em SP.
        checkout_em: "2026-12-17T01:00:00Z",
      }),
    ]);
    r = await reservaDoContexto(banco.cliente as never, ORG, { contactId: CONTATO }, AGORA);
    expect(r?.id).toBe("ha-3-dias");
  });

  it("entre as futuras, a mais próxima; chegada que já passou sem check-in não conta", async () => {
    banco.semear("hotelaria_reservas", [
      reserva("longe", { chegada: "2027-02-01", saida: "2027-02-03" }),
      reserva("perto", { status: "pendente", chegada: "2026-12-19", saida: "2026-12-20" }),
      reserva("passou", { chegada: "2026-12-10", saida: "2026-12-12" }),
    ]);
    const r = await reservaDoContexto(banco.cliente as never, ORG, { contactId: CONTATO }, AGORA);
    expect(r?.id).toBe("perto");
  });

  it("cancelada não é reserva de referência", async () => {
    banco.semear("hotelaria_reservas", [reserva("c", { status: "cancelada" })]);
    expect(await reservaDoContexto(banco.cliente as never, ORG, { contactId: CONTATO }, AGORA)).toBeNull();
  });

  it("hotelaria desligada → null sem consultar hotelaria_reservas", async () => {
    estado.ligadas.clear();
    banco.semear("hotelaria_reservas", [reserva("r1", { quarto: "214" })]);
    expect(await reservaDoContexto(banco.cliente as never, ORG, { reservaId: "r1", contactId: CONTATO }, AGORA)).toBeNull();
    expect(banco.chamadas.filter((c) => c.tabela.startsWith("hotelaria_"))).toEqual([]);
  });

  it("sem reserva nem contato, nem pergunta se a hotelaria está ligada", async () => {
    expect(await reservaDoContexto(banco.cliente as never, ORG, {}, AGORA)).toBeNull();
    expect(banco.chamadas).toEqual([]);
  });

  it("erro de banco sobe (o evento volta para a fila) em vez de virar texto vazio", async () => {
    const quebrado = {
      from: () => {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: null, error: { message: "conexão caiu" } }),
        };
        return q;
      },
    };
    await expect(reservaDoContexto(quebrado as never, ORG, { reservaId: "r1" }, AGORA)).rejects.toThrow("conexão caiu");
  });
});
