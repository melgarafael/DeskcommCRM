import { describe, expect, it } from "vitest";

import { CAMPOS_CANONICOS, STATUS_CANONICOS, reservaCanonicaSchema, validarReserva } from "@/lib/hotelaria/contrato";

const BASE = {
  id_externo: "R-1",
  status: "confirmada",
  chegada: "2026-12-20",
  saida: "2026-12-23",
  hospede: { nome: "Pessoa Sintética", telefone: "+5531998966398", email: "pessoa@sintetica.test" },
};

describe("contrato da reserva", () => {
  it("os vocabulários são os do plano, nesta ordem", () => {
    expect(STATUS_CANONICOS).toEqual(["pendente", "confirmada", "hospedada", "finalizada", "cancelada", "nao_compareceu"]);
    expect(CAMPOS_CANONICOS).toEqual([
      "id_externo", "status", "chegada", "saida", "hospede.nome", "hospede.telefone", "hospede.email", "quarto",
      "tipo_de_quarto", "adultos", "criancas", "valor_total_cents", "valor_em_aberto_cents", "moeda", "canal",
      "observacoes", "atualizado_em",
    ]);
  });

  it("a reserva mínima passa: id, status, datas e nome do hóspede", () => {
    expect(validarReserva({ ...BASE, hospede: { nome: "Pessoa" } })).toEqual({
      ok: true,
      reserva: { ...BASE, hospede: { nome: "Pessoa" } },
    });
  });

  it("todos os campos opcionais válidos passam, e o valor em aberto pode ser negativo (crédito, L9)", () => {
    const completa = {
      ...BASE, quarto: "214", tipo_de_quarto: "Duplo", adultos: 2, criancas: 0, valor_total_cents: 120000,
      valor_em_aberto_cents: -5000, moeda: "BRL", canal: "Booking", observacoes: "berço",
      atualizado_em: "2026-12-01T10:00:00.123456-03:00",
    };
    expect(validarReserva(completa)).toEqual({ ok: true, reserva: completa });
  });

  it("obrigatório ausente vira erro por campo; hóspede ausente aponta o nome", () => {
    expect(validarReserva({ status: "confirmada", chegada: "2026-12-20", saida: "2026-12-23" })).toEqual({
      ok: false,
      erros: [
        { indice: 0, campo: "id_externo", motivo: "obrigatório" },
        { indice: 0, campo: "hospede.nome", motivo: "obrigatório" },
      ],
    });
  });

  it("null, vazio e espaços contam como ausentes", () => {
    const r = validarReserva({ ...BASE, id_externo: "  ", quarto: null, canal: "", hospede: { nome: "P", email: null } });
    expect(r).toEqual({ ok: false, erros: [{ indice: 0, campo: "id_externo", motivo: "obrigatório" }] });
  });

  it("data inexistente, formato errado e saída antes da chegada", () => {
    expect(validarReserva({ ...BASE, chegada: "2026-02-31" })).toEqual({
      ok: false, erros: [{ indice: 0, campo: "chegada", motivo: "data inexistente" }],
    });
    expect(validarReserva({ ...BASE, saida: "23/12/2026" })).toEqual({
      ok: false, erros: [{ indice: 0, campo: "saida", motivo: "data em formato inválido (esperado AAAA-MM-DD)" }],
    });
    expect(validarReserva({ ...BASE, saida: "2026-12-19" })).toEqual({
      ok: false, erros: [{ indice: 0, campo: "saida", motivo: "a saída é antes da chegada" }],
    });
    expect(validarReserva({ ...BASE, saida: "2026-12-20" }).ok).toBe(true);
  });

  it("telefone fora do E.164, moeda minúscula, inteiro negativo e data sem fuso são recusados", () => {
    expect(reservaCanonicaSchema.safeParse({ ...BASE, hospede: { nome: "P", telefone: "31998966398" } }).success).toBe(false);
    expect(reservaCanonicaSchema.safeParse({ ...BASE, moeda: "brl" }).success).toBe(false);
    expect(reservaCanonicaSchema.safeParse({ ...BASE, adultos: -1 }).success).toBe(false);
    expect(reservaCanonicaSchema.safeParse({ ...BASE, criancas: 1.5 }).success).toBe(false);
    expect(reservaCanonicaSchema.safeParse({ ...BASE, valor_total_cents: -1 }).success).toBe(false);
    expect(reservaCanonicaSchema.safeParse({ ...BASE, atualizado_em: "2026-12-01T10:00:00" }).success).toBe(false);
    expect(reservaCanonicaSchema.safeParse({ ...BASE, atualizado_em: "2026-12-01T10:00:00Z" }).success).toBe(true);
  });

  it("o motivo do erro nunca repete o valor recebido (vai para o recibo, que a LGPD não alcança)", () => {
    const sujo = {
      ...BASE, status: "Maria Hospede Sintetica", adultos: "Maria Hospede Sintetica",
      hospede: { nome: "Maria Hospede Sintetica", email: "maria.hospede@sintetica" }, moeda: "Maria Hospede Sintetica",
    };
    const r = validarReserva(sujo);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.erros.map((e) => e.campo).sort()).toEqual(["adultos", "hospede.email", "moeda", "status"]);
    for (const e of r.erros) {
      expect(e.motivo).not.toMatch(/maria/i);
      expect(e.motivo).not.toMatch(/sintetica/i);
    }
    expect(r.erros.find((e) => e.campo === "status")?.motivo).toBe("valor sem correspondência — mapeie na aba Tradutor");
  });

  it("o que não é objeto é recusado sem lançar", () => {
    for (const bruta of [null, "x", 3, [BASE]]) {
      expect(validarReserva(bruta, 2)).toEqual({ ok: false, erros: [{ indice: 2, campo: "reserva", motivo: "a reserva deve ser um objeto" }] });
    }
  });

  it("campo que não é do contrato é descartado, não recusa", () => {
    expect(validarReserva({ ...BASE, cor_favorita: "azul" })).toEqual({ ok: true, reserva: BASE });
  });
});
