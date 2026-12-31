import { describe, expect, it } from "vitest";

import type { ReservaCanonica } from "@/lib/hotelaria/contrato";
import { chaveDaEntrega, decidirTransicao, instanteEmMicrossegundos, type EstadoGravado } from "@/lib/hotelaria/transicao";

function reserva(extra: Partial<ReservaCanonica> = {}): ReservaCanonica {
  return { id_externo: "R-1", status: "confirmada", chegada: "2026-12-20", saida: "2026-12-23", hospede: { nome: "P" }, ...extra };
}
function gravado(extra: Partial<EstadoGravado> = {}): EstadoGravado {
  return { status: "confirmada", chegada: "2026-12-20", saida: "2026-12-23", versao_externa: null, ...extra };
}

describe("decidirTransicao — reserva nova", () => {
  it.each([
    ["pendente", []],
    ["confirmada", ["hotelaria.reserva_confirmada"]],
    ["hospedada", ["hotelaria.checkin"]],
    ["finalizada", ["hotelaria.checkout"]],
    ["cancelada", ["hotelaria.reserva_cancelada"]],
    ["nao_compareceu", ["hotelaria.nao_compareceu"]],
  ] as const)("chega %s → só o evento do status atual", (status, eventos) => {
    expect(decidirTransicao(null, reserva({ status }))).toEqual({ aplicar: true, eventos, statusMudou: true, datasMudaram: false });
  });
});

describe("decidirTransicao — com atualizado_em dos dois lados, vale o mais novo", () => {
  it("com atualizado_em mais antigo, desatualizado", () => {
    expect(
      decidirTransicao(gravado({ status: "cancelada", versao_externa: "2026-12-01T10:00:00+00:00" }),
        reserva({ status: "confirmada", atualizado_em: "2026-12-01T09:59:00Z" })),
    ).toEqual({ aplicar: false, motivo: "versao_antiga" });
  });

  it("com atualizado_em mais novo, cancelada pode ser reativada", () => {
    expect(
      decidirTransicao(gravado({ status: "cancelada", versao_externa: "2026-12-01T10:00:00+00:00" }),
        reserva({ status: "confirmada", atualizado_em: "2026-12-01T10:01:00Z" })),
    ).toEqual({ aplicar: true, eventos: ["hotelaria.reserva_confirmada"], statusMudou: true, datasMudaram: false });
  });

  it("o mesmo instante aplica (reenvio igual), sem evento de status", () => {
    expect(
      decidirTransicao(gravado({ versao_externa: "2026-12-01T10:00:00+00:00" }), reserva({ atualizado_em: "2026-12-01T07:00:00-03:00" })),
    ).toEqual({ aplicar: true, eventos: [], statusMudou: false, datasMudaram: false });
  });

  it("compara em microssegundos e entende o formato que o banco devolve", () => {
    // Mesmo milissegundo, 1 µs antes: `new Date()` diria "igual" e aplicaria.
    expect(
      decidirTransicao(gravado({ versao_externa: "2026-12-01 10:00:00.123457+00" }),
        reserva({ status: "pendente", atualizado_em: "2026-12-01T10:00:00.123456Z" })),
    ).toEqual({ aplicar: false, motivo: "versao_antiga" });
    expect(instanteEmMicrossegundos("2026-12-01 10:00:00.123457+00")).toBe(Date.parse("2026-12-01T10:00:00.123Z") * 1000 + 457);
    expect(instanteEmMicrossegundos("2026-12-01T07:00:00-0300")).toBe(instanteEmMicrossegundos("2026-12-01T10:00:00Z"));
    expect(instanteEmMicrossegundos("ontem")).toBeNull();
  });

  it("com o mais novo, o status pode recuar (o PMS manda)", () => {
    expect(
      decidirTransicao(gravado({ status: "hospedada", versao_externa: "2026-12-01T10:00:00Z" }),
        reserva({ status: "confirmada", atualizado_em: "2026-12-02T10:00:00Z" })),
    ).toEqual({ aplicar: true, eventos: ["hotelaria.reserva_confirmada"], statusMudou: true, datasMudaram: false });
  });
});

describe("decidirTransicao — sem atualizado_em, o status só anda para frente", () => {
  it("sem atualizado_em, cancelada não volta para confirmada", () =>
    expect(decidirTransicao({ status: "cancelada", chegada: "2026-12-20", saida: "2026-12-23", versao_externa: null },
      reserva({ status: "confirmada" }))).toEqual({ aplicar: false, motivo: "status_retrocede" }));

  it("a versão só de um lado não basta: cai na regra de ordem", () => {
    expect(decidirTransicao(gravado({ status: "cancelada", versao_externa: "2026-12-01T10:00:00Z" }), reserva({ status: "confirmada" })))
      .toEqual({ aplicar: false, motivo: "status_retrocede" });
    expect(decidirTransicao(gravado({ status: "cancelada" }), reserva({ status: "confirmada", atualizado_em: "2026-12-09T10:00:00Z" })))
      .toEqual({ aplicar: false, motivo: "status_retrocede" });
  });

  it.each([
    ["finalizada", "hospedada"],
    ["nao_compareceu", "confirmada"],
    ["finalizada", "cancelada"],
    ["cancelada", "nao_compareceu"],
    ["hospedada", "confirmada"],
    ["confirmada", "pendente"],
  ] as const)("de %s para %s é retrocesso", (de, para) => {
    expect(decidirTransicao(gravado({ status: de }), reserva({ status: para }))).toEqual({ aplicar: false, motivo: "status_retrocede" });
  });

  it.each([
    ["pendente", "confirmada", ["hotelaria.reserva_confirmada"]],
    ["confirmada", "hospedada", ["hotelaria.checkin"]],
    ["hospedada", "finalizada", ["hotelaria.checkout"]],
    ["pendente", "hospedada", ["hotelaria.checkin"]],
    ["confirmada", "cancelada", ["hotelaria.reserva_cancelada"]],
    ["hospedada", "cancelada", ["hotelaria.reserva_cancelada"]],
    ["confirmada", "nao_compareceu", ["hotelaria.nao_compareceu"]],
    ["pendente", "cancelada", ["hotelaria.reserva_cancelada"]],
  ] as const)("de %s para %s anda", (de, para, eventos) => {
    expect(decidirTransicao(gravado({ status: de }), reserva({ status: para }))).toEqual({ aplicar: true, eventos, statusMudou: true, datasMudaram: false });
  });

  it("status igual aplica sem evento de status — inclusive num terminal", () => {
    expect(decidirTransicao(gravado({ status: "cancelada" }), reserva({ status: "cancelada" })))
      .toEqual({ aplicar: true, eventos: [], statusMudou: false, datasMudaram: false });
  });
});

describe("decidirTransicao — datas", () => {
  it("datas mudaram acrescenta datas_alteradas, junto com o evento de status", () => {
    expect(decidirTransicao(gravado(), reserva({ saida: "2026-12-24" })))
      .toEqual({ aplicar: true, eventos: ["hotelaria.datas_alteradas"], statusMudou: false, datasMudaram: true });
    expect(decidirTransicao(gravado({ status: "pendente" }), reserva({ chegada: "2026-12-21" })))
      .toEqual({ aplicar: true, eventos: ["hotelaria.reserva_confirmada", "hotelaria.datas_alteradas"], statusMudou: true, datasMudaram: true });
  });

  it("evento desatualizado não fala de datas", () => {
    expect(decidirTransicao(gravado({ status: "finalizada" }), reserva({ status: "hospedada", saida: "2026-12-30" })))
      .toEqual({ aplicar: false, motivo: "status_retrocede" });
  });
});

describe("chaveDaEntrega", () => {
  it("chaveDaEntrega ignora a ordem das chaves e muda com qualquer valor", () => {
    const a = reserva({ quarto: "214", hospede: { nome: "P", email: "p@x.test" } });
    const b = { hospede: { email: "p@x.test", nome: "P" }, quarto: "214", saida: "2026-12-23", chegada: "2026-12-20", status: "confirmada", id_externo: "R-1" } as ReservaCanonica;
    expect(chaveDaEntrega(a)).toBe(chaveDaEntrega(b));
    expect(chaveDaEntrega(a)).toMatch(/^[0-9a-f]{64}$/);
    for (const mudada of [
      { ...a, quarto: "215" },
      { ...a, status: "hospedada" as const },
      { ...a, hospede: { ...a.hospede, nome: "Q" } },
      { ...a, adultos: 0 },
      { ...a, valor_em_aberto_cents: -1 },
    ]) {
      expect(chaveDaEntrega(mudada)).not.toBe(chaveDaEntrega(a));
    }
  });

  it("campo indefinido é o mesmo que campo ausente", () => {
    expect(chaveDaEntrega({ ...reserva(), quarto: undefined })).toBe(chaveDaEntrega(reserva()));
  });
});
