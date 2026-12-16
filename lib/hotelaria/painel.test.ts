/**
 * O PAINEL DO DIA (T7 de docs/superpowers/plans/2026-12-03-hotelaria.md).
 *
 * "Hoje" é o dia no fuso de CADA hotel, não o do servidor: às 03h30 UTC de 21/12
 * ainda é 20/12 em Manaus (UTC−4) e já é 21/12 em São Paulo (UTC−3).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { painelDoDia } from "@/lib/hotelaria/painel";
import { bancoFalsoDaHotelaria, type Linha } from "@/tests/helpers/banco-falso-da-hotelaria";

const ORG = "00000000-0000-4000-8000-000000000001";
const OUTRA = "00000000-0000-4000-8000-000000000002";
const MANAUS = "10000000-0000-4000-8000-000000000001";
const SAO_PAULO = "10000000-0000-4000-8000-000000000002";
const ALHEIO = "10000000-0000-4000-8000-000000000009";

/** 03h30 UTC de 21/12 = 23h30 de 20/12 em Manaus = 00h30 de 21/12 em São Paulo. */
const AGORA = new Date("2026-12-21T03:30:00Z");

let seq = 0;
function reserva(campos: Partial<Linha>): Linha {
  seq += 1;
  return {
    id: `r-${seq}`,
    organization_id: ORG,
    propriedade_id: MANAUS,
    external_id: `EXT-${seq}`,
    contact_id: null,
    status: "confirmada",
    chegada: "2026-12-25",
    saida: "2026-12-27",
    quarto: null,
    checkout_em: null,
    ...campos,
  };
}

function montar(
  reservas: Linha[],
  extras: { notas?: Linha[]; propriedades?: Linha[] } = {},
  banco = bancoFalsoDaHotelaria(),
) {
  banco.semear(
    "hotelaria_propriedades",
    extras.propriedades ?? [
      {
        id: MANAUS,
        organization_id: ORG,
        nome: "Hotel Rio Negro",
        fuso: "America/Manaus",
        falhas_seguidas: 3,
        ultimo_recebimento_em: "2026-12-20T10:00:00Z",
      },
      {
        id: SAO_PAULO,
        organization_id: ORG,
        nome: "Pousada Paulista",
        fuso: "America/Sao_Paulo",
        falhas_seguidas: 0,
        ultimo_recebimento_em: "2026-12-20T11:00:00Z",
      },
      {
        id: ALHEIO,
        organization_id: OUTRA,
        nome: "Hotel de Outra Empresa",
        fuso: "America/Sao_Paulo",
        falhas_seguidas: 0,
        ultimo_recebimento_em: null,
      },
    ],
  );
  banco.semear("hotelaria_reservas", reservas);
  banco.semear("contacts", [
    { id: "c-1", organization_id: ORG, name: "Ana Souza" },
    { id: "c-2", organization_id: ORG, name: "Bruno Lima" },
  ]);
  banco.semear("conversations", [
    {
      id: "cv-velha",
      organization_id: ORG,
      contact_id: "c-1",
      last_message_at: "2026-11-01T10:00:00Z",
    },
    {
      id: "cv-nova",
      organization_id: ORG,
      contact_id: "c-1",
      last_message_at: "2026-12-20T10:00:00Z",
    },
  ]);
  banco.semear("satisfacao_do_atendimento", extras.notas ?? []);
  return { banco, db: banco.cliente as unknown as SupabaseClient };
}

const ids = (linhas: Array<{ reserva_id: string }>) => linhas.map((l) => l.reserva_id);

describe("painelDoDia — o dia de cada hotel", () => {
  it("chegada em 20/12 conta como hoje para Manaus (23h30) e não para São Paulo (já é 21/12)", async () => {
    const emManaus = reserva({
      propriedade_id: MANAUS,
      chegada: "2026-12-20",
      saida: "2026-12-22",
    });
    const emSaoPaulo = reserva({
      propriedade_id: SAO_PAULO,
      chegada: "2026-12-20",
      saida: "2026-12-22",
    });
    const hojeEmSaoPaulo = reserva({
      propriedade_id: SAO_PAULO,
      chegada: "2026-12-21",
      saida: "2026-12-23",
    });
    const { db } = montar([emManaus, emSaoPaulo, hojeEmSaoPaulo]);

    const painel = await painelDoDia(db, ORG, AGORA);

    expect(ids(painel.chegadasHoje).sort()).toEqual([emManaus.id, hojeEmSaoPaulo.id].sort());
    expect(ids(painel.chegadasHoje)).not.toContain(emSaoPaulo.id);
  });

  it("hospedada entra em `hospedados`, mesmo com a saída prevista já vencida", async () => {
    const hospedada = reserva({
      status: "hospedada",
      chegada: "2026-12-18",
      saida: "2026-12-22",
      contact_id: "c-1",
      quarto: "214",
    });
    const atrasada = reserva({ status: "hospedada", chegada: "2026-12-01", saida: "2026-12-05" });
    const confirmada = reserva({ status: "confirmada", chegada: "2026-12-23" });
    const { db } = montar([hospedada, atrasada, confirmada]);

    const painel = await painelDoDia(db, ORG, AGORA);

    expect(ids(painel.hospedados).sort()).toEqual([hospedada.id, atrasada.id].sort());
    const linha = painel.hospedados.find((l) => l.reserva_id === hospedada.id)!;
    expect(linha).toMatchObject({
      propriedade: "Hotel Rio Negro",
      hospede: "Ana Souza",
      contact_id: "c-1",
      conversa_id: "cv-nova",
      quarto: "214",
      status: "hospedada",
    });
  });

  it("saídas de hoje, próximos 7 dias e cancelada fora de tudo", async () => {
    const saiHoje = reserva({ status: "hospedada", chegada: "2026-12-17", saida: "2026-12-20" });
    const daquiA3 = reserva({ status: "confirmada", chegada: "2026-12-23", saida: "2026-12-25" });
    const daquiA8 = reserva({ status: "confirmada", chegada: "2026-12-28", saida: "2026-12-30" });
    const cancelada = reserva({ status: "cancelada", chegada: "2026-12-20", saida: "2026-12-22" });
    const { db } = montar([saiHoje, daquiA3, daquiA8, cancelada]);

    const painel = await painelDoDia(db, ORG, AGORA);

    expect(ids(painel.saidasHoje)).toEqual([saiHoje.id]);
    expect(ids(painel.proximos7Dias)).toEqual([daquiA3.id]);
    const todas = [
      ...painel.chegadasHoje,
      ...painel.hospedados,
      ...painel.saidasHoje,
      ...painel.proximos7Dias,
      ...painel.semContatoAlcancavel,
    ];
    expect(ids(todas)).not.toContain(cancelada.id);
  });

  it("`confirmada` sem contato entra em `semContatoAlcancavel`, com o código da reserva no lugar do nome", async () => {
    const semContato = reserva({
      status: "confirmada",
      contact_id: null,
      external_id: "PMS-77",
      chegada: "2026-12-23",
    });
    const comContato = reserva({ status: "confirmada", contact_id: "c-2", chegada: "2026-12-23" });
    const { db } = montar([semContato, comContato]);

    const painel = await painelDoDia(db, ORG, AGORA);

    expect(ids(painel.semContatoAlcancavel)).toEqual([semContato.id]);
    expect(painel.semContatoAlcancavel[0]).toMatchObject({
      hospede: "",
      external_id: "PMS-77",
      contact_id: null,
      conversa_id: null,
    });
  });

  it("nota pedida 3 dias depois do check-out entra na média; a pedida 8 dias depois, não", async () => {
    const finalizada = reserva({
      status: "finalizada",
      contact_id: "c-1",
      chegada: "2026-12-07",
      saida: "2026-12-10",
      checkout_em: "2026-12-10T14:00:00Z",
    });
    const notas: Linha[] = [
      {
        id: "n-3",
        organization_id: ORG,
        contact_id: "c-1",
        status: "respondida",
        nota: 5,
        perguntado_em: "2026-12-13T14:00:00Z",
      },
      {
        id: "n-8",
        organization_id: ORG,
        contact_id: "c-1",
        status: "respondida",
        nota: 1,
        perguntado_em: "2026-12-18T14:00:00Z",
      },
      {
        id: "n-sem",
        organization_id: ORG,
        contact_id: "c-1",
        status: "sem_nota",
        nota: null,
        perguntado_em: "2026-12-11T14:00:00Z",
      },
      // A mesma pessoa, a mesma janela, OUTRA empresa: nunca entra.
      {
        id: "n-alheia",
        organization_id: OUTRA,
        contact_id: "c-1",
        status: "respondida",
        nota: 1,
        perguntado_em: "2026-12-12T14:00:00Z",
      },
    ];
    const { db } = montar([finalizada], { notas });

    const painel = await painelDoDia(db, ORG, AGORA);

    const manaus = painel.satisfacaoPorHotel.find((s) => s.propriedade_id === MANAUS)!;
    expect(manaus).toEqual({
      propriedade_id: MANAUS,
      nome: "Hotel Rio Negro",
      media: 5,
      respostas: 1,
    });
    const saoPaulo = painel.satisfacaoPorHotel.find((s) => s.propriedade_id === SAO_PAULO)!;
    expect(saoPaulo).toMatchObject({ media: null, respostas: 0 });
  });

  it.each([
    { stays: 1001, cap: 1000, score: 3, answers: 2 },
    { stays: 2000, cap: 350, score: 3, answers: 2 },
    { stays: 2001, cap: 350, score: 5, answers: 1 },
  ])("counts satisfaction across $stays stays with a $cap-row server limit", async ({ stays, cap, score, answers }) => {
    const banco = bancoFalsoDaHotelaria({
      selectPage: (_, rows) => ({ data: rows.slice(0, cap), error: null }),
    });
    // At the dashboard cap all stays share a departure date. The lowest ID
    // has the low score, so dropping it early or reading row 2,001 changes the mean.
    const reservas = Array.from({ length: stays }, (_, i) =>
      reserva({
        id: String(i).padStart(4, "0"),
        status: "finalizada",
        contact_id: `guest-${i}`,
        chegada: "2026-12-08",
        saida: stays === 1001 && i === 0 ? "2026-12-10" : "2026-12-11",
      }),
    );
    const notas = [1, 5].map((nota, i) => ({
      id: `rating-${i}`,
      contact_id: `guest-${i === 0 ? 0 : stays - 1}`,
      organization_id: ORG,
      status: "respondida",
      nota,
      perguntado_em: "2026-12-12T14:00:00Z",
    }));
    const { db } = montar(reservas, { notas }, banco);
    const painel = await painelDoDia(db, ORG, AGORA);
    expect(painel.satisfacaoPorHotel.find((s) => s.propriedade_id === MANAUS))
      .toMatchObject({ media: score, respostas: answers });
  });

  it("reports a later page failure instead of showing a partial satisfaction score", async () => {
    let pages = 0;
    const banco = bancoFalsoDaHotelaria({
      selectPage: (table, rows) => {
        if (table === "hotelaria_reservas" && rows[0]?.status === "finalizada" && ++pages === 2) {
          return { data: null, error: { message: "page unavailable" } };
        }
        return { data: table === "hotelaria_reservas" ? rows.slice(0, 1) : rows, error: null };
      },
    });
    const reservas = ["a", "b"].map((id) =>
      reserva({ id, status: "finalizada", chegada: "2026-12-08", saida: "2026-12-10" }),
    );
    const { db } = montar(reservas, {}, banco);
    await expect(painelDoDia(db, ORG, AGORA)).rejects.toThrow("page unavailable");
  });

  it("sem check-out registrado, a janela conta da saída prevista", async () => {
    const finalizada = reserva({
      status: "finalizada",
      contact_id: "c-2",
      chegada: "2026-12-12",
      saida: "2026-12-15",
    });
    const notas: Linha[] = [
      {
        id: "n-a",
        organization_id: ORG,
        contact_id: "c-2",
        status: "respondida",
        nota: 4,
        perguntado_em: "2026-12-16T12:00:00Z",
      },
      {
        id: "n-b",
        organization_id: ORG,
        contact_id: "c-2",
        status: "respondida",
        nota: 2,
        perguntado_em: "2026-12-14T12:00:00Z",
      },
    ];
    const { db } = montar([finalizada], { notas });

    const painel = await painelDoDia(db, ORG, AGORA);

    // A de 14/12 é de ANTES da saída: não é a nota desta estadia.
    expect(painel.satisfacaoPorHotel.find((s) => s.propriedade_id === MANAUS)).toMatchObject({
      media: 4,
      respostas: 1,
    });
  });

  it("conexões: falhas seguidas → com_falha; recebeu → recebendo; nunca → nunca_recebeu", async () => {
    const { db } = montar([], {
      propriedades: [
        {
          id: MANAUS,
          organization_id: ORG,
          nome: "Hotel Rio Negro",
          fuso: "America/Manaus",
          falhas_seguidas: 3,
          ultimo_recebimento_em: "2026-12-20T10:00:00Z",
        },
        {
          id: SAO_PAULO,
          organization_id: ORG,
          nome: "Pousada Paulista",
          fuso: "America/Sao_Paulo",
          falhas_seguidas: 0,
          ultimo_recebimento_em: "2026-12-20T11:00:00Z",
        },
        {
          id: "10000000-0000-4000-8000-000000000003",
          organization_id: ORG,
          nome: "Pousada Nova",
          fuso: "America/Sao_Paulo",
          falhas_seguidas: 0,
          ultimo_recebimento_em: null,
        },
      ],
    });

    const painel = await painelDoDia(db, ORG, AGORA);

    expect(painel.conexoes.map((c) => [c.nome, c.estado, c.falhas_seguidas])).toEqual([
      ["Hotel Rio Negro", "com_falha", 3],
      ["Pousada Nova", "nunca_recebeu", 0],
      ["Pousada Paulista", "recebendo", 0],
    ]);
  });

  it("só a organização pedida: hotel e reserva de outra empresa não aparecem", async () => {
    const alheia = reserva({
      organization_id: OUTRA,
      propriedade_id: ALHEIO,
      status: "hospedada",
      chegada: "2026-12-20",
    });
    const { db } = montar([alheia]);

    const painel = await painelDoDia(db, ORG, AGORA);

    expect(painel.hospedados).toEqual([]);
    expect(painel.chegadasHoje).toEqual([]);
    expect(painel.conexoes.map((c) => c.propriedade_id)).not.toContain(ALHEIO);
  });

  it("sem hotel cadastrado, o painel vem vazio sem ler reserva nenhuma", async () => {
    const { banco, db } = montar([], { propriedades: [] });

    const painel = await painelDoDia(db, ORG, AGORA);

    expect(painel.conexoes).toEqual([]);
    expect(painel.chegadasHoje).toEqual([]);
    expect(banco.chamadas.filter((c) => c.tabela === "hotelaria_reservas")).toEqual([]);
  });
});
