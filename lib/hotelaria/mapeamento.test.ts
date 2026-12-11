import { describe, expect, it } from "vitest";

import {
  FORMATOS,
  MAXIMO_DE_RESERVAS_POR_ENTREGA,
  aplicarFormato,
  lerCaminho,
  mapeamentoSchema,
  traduzir,
  type Mapeamento,
} from "@/lib/hotelaria/mapeamento";

const CANONICA = {
  id_externo: "R-1",
  status: "confirmada",
  chegada: "2026-12-20",
  saida: "2026-12-23",
  hospede: { nome: "Pessoa Sintética" },
};

/** Um PMS de mentira, com nomes próprios e formatos brasileiros. */
const okItem = {
  codigo: "4471",
  situacao: " Checked_In ",
  chegada: "20/12/2026",
  saida: "23/12/2026",
  hospede: { nome_completo: "Pessoa Sintética", fones: ["(11) 98765-4321"], mail: "pessoa@sintetica.test" },
  total: "1.234,56",
};
const mapaComLista: Mapeamento = {
  lista: "itens",
  campos: {
    id_externo: { caminho: "codigo", formato: "texto" },
    status: { caminho: "situacao" },
    chegada: { caminho: "chegada", formato: "data_br" },
    saida: { caminho: "saida", formato: "data_br" },
    "hospede.nome": { caminho: "hospede.nome_completo" },
    "hospede.telefone": { caminho: "hospede.fones[0]", formato: "telefone_br" },
    "hospede.email": { caminho: "hospede.mail" },
    valor_total_cents: { caminho: "total", formato: "dinheiro_decimal" },
  },
  status: { checked_in: "hospedada" },
  fixos: { moeda: "BRL" },
};
const RESERVA_DO_OKITEM = {
  id_externo: "4471",
  status: "hospedada",
  chegada: "2026-12-20",
  saida: "2026-12-23",
  hospede: { nome: "Pessoa Sintética", telefone: "+5511987654321", email: "pessoa@sintetica.test" },
  valor_total_cents: 123456,
  moeda: "BRL",
};

describe("lerCaminho", () => {
  const raiz = { guest: { phones: ["+1", "+2"], "nome completo": "X" }, lista: [{ a: 1 }] };
  it("ponto e índice", () => {
    expect(lerCaminho(raiz, "guest.phones[0]")).toBe("+1");
    expect(lerCaminho(raiz, "guest.phones[1]")).toBe("+2");
    expect(lerCaminho(raiz, "lista[0].a")).toBe(1);
    expect(lerCaminho(raiz, "guest.nome completo")).toBe("X");
    expect(lerCaminho([{ a: 1 }], "[0].a")).toBe(1);
    expect(lerCaminho(raiz, "$")).toBe(raiz);
  });
  it("caminho inválido ou inexistente → undefined", () => {
    for (const c of ["", "guest..phones", "guest.phones[x]", "guest.phones[9]", "guest.phones.0", ".guest", "guest.", "nada.aqui"]) {
      expect(lerCaminho(raiz, c), c).toBeUndefined();
    }
  });
  it("não sobe pelo protótipo", () => {
    expect(lerCaminho({}, "__proto__")).toBeUndefined();
    expect(lerCaminho({}, "constructor.name")).toBeUndefined();
    expect(lerCaminho({ a: "x" }, "a.length")).toBeUndefined();
  });
});

describe("aplicarFormato", () => {
  it("os formatos são os do plano", () => {
    expect(FORMATOS).toEqual(["texto", "numero", "data_iso", "data_br", "dinheiro_decimal", "telefone_br"]);
  });
  it("data_br", () => {
    expect(aplicarFormato("20/12/2026", "data_br")).toEqual({ ok: true, valor: "2026-12-20" });
    expect(aplicarFormato("31/02/2026", "data_br")).toEqual({ ok: false, motivo: "data inexistente" });
    expect(aplicarFormato("1/2/2026", "data_br")).toEqual({ ok: true, valor: "2026-02-01" });
    expect(aplicarFormato("2026-12-20", "data_br").ok).toBe(false);
  });
  it("data_iso: só a data, no fuso do próprio texto", () => {
    expect(aplicarFormato("2026-12-20", "data_iso")).toEqual({ ok: true, valor: "2026-12-20" });
    expect(aplicarFormato("2026-12-20T14:00:00-03:00", "data_iso")).toEqual({ ok: true, valor: "2026-12-20" });
    expect(aplicarFormato("2026-12-20T23:30:00-03:00", "data_iso")).toEqual({ ok: true, valor: "2026-12-20" });
    expect(aplicarFormato("2026-02-30", "data_iso")).toEqual({ ok: false, motivo: "data inexistente" });
    expect(aplicarFormato("20/12/2026", "data_iso").ok).toBe(false);
  });
  it("dinheiro_decimal", () => {
    expect(aplicarFormato("1.234,56", "dinheiro_decimal")).toEqual({ ok: true, valor: 123456 });
    expect(aplicarFormato("1234.56", "dinheiro_decimal")).toEqual({ ok: true, valor: 123456 });
    expect(aplicarFormato(1234.5, "dinheiro_decimal")).toEqual({ ok: true, valor: 123450 });
    expect(aplicarFormato("R$ 99,90", "dinheiro_decimal")).toEqual({ ok: true, valor: 9990 });
    expect(aplicarFormato("abc", "dinheiro_decimal")).toEqual({ ok: false, motivo: "valor em dinheiro inválido" });
    expect(aplicarFormato("1,234.5", "dinheiro_decimal")).toEqual({ ok: true, valor: 123450 });
    expect(aplicarFormato("1.234", "dinheiro_decimal")).toEqual({ ok: true, valor: 123400 });
    expect(aplicarFormato("-R$ 50,00", "dinheiro_decimal")).toEqual({ ok: true, valor: -5000 });
    expect(aplicarFormato("12abc", "dinheiro_decimal").ok).toBe(false);
    expect(aplicarFormato("10,", "dinheiro_decimal").ok).toBe(false);
  });
  it("telefone_br", () => {
    expect(aplicarFormato("(11) 98765-4321", "telefone_br")).toEqual({ ok: true, valor: "+5511987654321" });
    expect(aplicarFormato("+351 912 345 678", "telefone_br")).toEqual({ ok: true, valor: "+351912345678" });
    expect(aplicarFormato("ramal 12", "telefone_br")).toEqual({ ok: false, motivo: "telefone não reconhecido, ignorado" });
  });
  it("numero e texto", () => {
    expect(aplicarFormato("2", "numero")).toEqual({ ok: true, valor: 2 });
    expect(aplicarFormato("2,5", "numero")).toEqual({ ok: true, valor: 2.5 });
    expect(aplicarFormato("dois", "numero")).toEqual({ ok: false, motivo: "não é um número" });
    expect(aplicarFormato(4471, "texto")).toEqual({ ok: true, valor: "4471" });
    expect(aplicarFormato({ a: 1 }, "texto")).toEqual({ ok: false, motivo: "não é texto" });
  });
});

describe("traduzir", () => {
  it("mapeamento vazio = payload já canônico", () => {
    expect(traduzir(CANONICA, {})).toEqual({ ok: true, reservas: [CANONICA], avisos: [] });
  });

  it("com lista, cada item vira uma reserva", () => {
    expect(traduzir({ itens: [okItem, { ...okItem, codigo: "4472" }] }, mapaComLista)).toEqual({
      ok: true,
      reservas: [RESERVA_DO_OKITEM, { ...RESERVA_DO_OKITEM, id_externo: "4472" }],
      avisos: [],
    });
  });

  it("erro por campo com índice", () =>
    expect(traduzir({ itens: [okItem, { ...okItem, chegada: "31/02/2026" }] }, mapaComLista))
      .toEqual({ ok: false, erros: [{ indice: 1, campo: "chegada", motivo: "data inexistente" }] }));

  it("lista $ é a raiz; lista que não é lista é erro", () => {
    expect(traduzir([okItem], { ...mapaComLista, lista: "$" })).toMatchObject({ ok: true, reservas: [RESERVA_DO_OKITEM] });
    expect(traduzir({ itens: {} }, mapaComLista)).toEqual({
      ok: false, erros: [{ indice: 0, campo: "lista", motivo: "o caminho da lista não aponta para uma lista" }],
    });
    expect(traduzir({ itens: [] }, mapaComLista)).toEqual({ ok: true, reservas: [], avisos: [] });
  });

  it(`mais de ${MAXIMO_DE_RESERVAS_POR_ENTREGA} reservas numa entrega é recusada inteira`, () => {
    const r = traduzir({ itens: Array.from({ length: MAXIMO_DE_RESERVAS_POR_ENTREGA + 1 }, () => okItem) }, mapaComLista);
    expect(r).toMatchObject({ ok: false, erros: [{ indice: 0, campo: "lista" }] });
  });

  it("status passa pelo mapa sem caixa e sem espaço nas pontas; canônico vale direto", () => {
    expect(traduzir({ ...CANONICA, status: "  CONFIRMADA " }, {})).toMatchObject({ ok: true, reservas: [{ status: "confirmada" }] });
    expect(traduzir({ ...CANONICA, status: "Booked" }, { status: { " booked ": "confirmada" } }))
      .toMatchObject({ ok: true, reservas: [{ status: "confirmada" }] });
  });

  it("status sem correspondência: erro que manda mapear, sem repetir o valor", () => {
    expect(traduzir({ ...CANONICA, status: "checked_in" }, {})).toEqual({
      ok: false, erros: [{ indice: 0, campo: "status", motivo: "valor sem correspondência — mapeie na aba Tradutor" }],
    });
  });

  it("fixos.moeda vale quando a moeda não veio, e não por cima da que veio", () => {
    expect(traduzir(CANONICA, { fixos: { moeda: "USD" } })).toMatchObject({ ok: true, reservas: [{ moeda: "USD" }] });
    expect(traduzir({ ...CANONICA, moeda: "eur" }, { fixos: { moeda: "USD" } })).toMatchObject({ ok: true, reservas: [{ moeda: "EUR" }] });
  });

  it("obrigatório ausente vira erro por campo, todos de uma vez", () => {
    expect(traduzir({ itens: [{ ...okItem, codigo: undefined, hospede: {} }] }, mapaComLista)).toEqual({
      ok: false,
      erros: [
        { indice: 0, campo: "id_externo", motivo: "obrigatório" },
        { indice: 0, campo: "hospede.nome", motivo: "obrigatório" },
      ],
    });
  });

  it("telefone irreconhecível é aviso e o campo sai vazio; a reserva passa", () => {
    const r = traduzir({ itens: [{ ...okItem, hospede: { ...okItem.hospede, fones: ["ramal 12"] } }] }, mapaComLista);
    expect(r).toEqual({
      ok: true,
      reservas: [{ ...RESERVA_DO_OKITEM, hospede: { nome: "Pessoa Sintética", email: "pessoa@sintetica.test" } }],
      avisos: [{ indice: 0, campo: "hospede.telefone", motivo: "telefone não reconhecido, ignorado" }],
    });
  });

  it("telefone sem formato precisa vir em E.164, senão é aviso", () => {
    expect(traduzir({ ...CANONICA, hospede: { nome: "P", telefone: "+5511987654321" } }, {}))
      .toMatchObject({ ok: true, reservas: [{ hospede: { telefone: "+5511987654321" } }], avisos: [] });
    expect(traduzir({ ...CANONICA, hospede: { nome: "P", telefone: "11 98765-4321" } }, {})).toEqual({
      ok: true,
      reservas: [{ ...CANONICA, hospede: { nome: "P" } }],
      avisos: [{ indice: 0, campo: "hospede.telefone", motivo: "telefone não reconhecido, ignorado" }],
    });
  });

  it("e-mail inválido é aviso e o campo sai vazio", () => {
    expect(traduzir({ ...CANONICA, hospede: { nome: "P", email: "nao-e-email" } }, {})).toEqual({
      ok: true,
      reservas: [{ ...CANONICA, hospede: { nome: "P" } }],
      avisos: [{ indice: 0, campo: "hospede.email", motivo: "e-mail inválido, ignorado" }],
    });
  });

  it("erro de formato não é repetido como 'obrigatório' pelo contrato", () => {
    expect(traduzir({ itens: [{ ...okItem, total: "abc" }] }, mapaComLista)).toEqual({
      ok: false, erros: [{ indice: 0, campo: "valor_total_cents", motivo: "valor em dinheiro inválido" }],
    });
  });

  it("nunca lança, nem com entrega absurda", () => {
    for (const payload of [null, undefined, 3, "x", [], { itens: null }, { itens: [null, 3, "x"] }]) {
      expect(() => traduzir(payload, mapaComLista)).not.toThrow();
      expect(() => traduzir(payload, {})).not.toThrow();
      expect(traduzir(payload, {}).ok).toBe(false);
    }
  });

  it("nenhum motivo de erro ou aviso repete valor da entrega", () => {
    const sujo = {
      codigo: "Maria Hospede Sintetica", situacao: "Maria Hospede Sintetica", chegada: "Maria Hospede Sintetica",
      saida: "31/02/2026", hospede: { nome_completo: "Maria", fones: ["Maria Hospede Sintetica"], mail: "Maria Hospede Sintetica" },
      total: "Maria Hospede Sintetica",
    };
    const r = traduzir({ itens: [sujo] }, mapaComLista);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/maria|sintetica/i);
  });
});

describe("mapeamentoSchema", () => {
  it("aceita o mapa do exemplo e o vazio", () => {
    expect(mapeamentoSchema.safeParse(mapaComLista).success).toBe(true);
    expect(mapeamentoSchema.safeParse({}).success).toBe(true);
  });
  it("recusa campo que não é do contrato, formato desconhecido, status fora do vocabulário e caminho inválido", () => {
    expect(mapeamentoSchema.safeParse({ campos: { cor: { caminho: "a" } } }).success).toBe(false);
    expect(mapeamentoSchema.safeParse({ campos: { quarto: { caminho: "a", formato: "hora" } } }).success).toBe(false);
    expect(mapeamentoSchema.safeParse({ status: { booked: "reservada" } }).success).toBe(false);
    expect(mapeamentoSchema.safeParse({ campos: { quarto: { caminho: "a..b" } } }).success).toBe(false);
    expect(mapeamentoSchema.safeParse({ fixos: { moeda: "real" } }).success).toBe(false);
  });
});
