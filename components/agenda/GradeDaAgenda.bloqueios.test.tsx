/**
 * A GRADE MOSTRA O QUE JÁ TRAVA O SERVIÇO (#5852).
 *
 * Clínica que loca aparelhos: no dia da locação a profissional atende todo o
 * resto, mas o serviço do aparelho não existe. O motor já recusava — IA e painel
 * de marcação — e a grade mostrava o dia livre, do mesmo jeito que qualquer
 * outro. A equipe só descobria ao tentar marcar.
 *
 * O que estes casos fixam:
 *   1. o dia com aparelho locado MOSTRA o bloqueio, na hora certa e só na coluna
 *      daquele dia; o dia livre não mostra nada;
 *   2. os três tipos aparecem, e a agenda externa diz QUAL agenda fechou (nunca
 *      o título do evento, que é de terceiro);
 *   3. «profissional fechado» e «este serviço/aparelho está fora» são
 *      DISTINTOS — palavra, cor e hachura;
 *   4. a faixa não intercepta o ponteiro: marcar os outros serviços continua
 *      possível;
 *   5. dois bloqueios no mesmo horário dividem a largura em vez de um esconder
 *      o outro;
 *   6. a visão de mês também marca o dia.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { BloqueioDaGrade } from "@/lib/agenda/bloqueios-na-grade";
import type { FechamentoDaGrade } from "@/lib/agenda/fechamentos-na-grade";

import { GradeDaAgenda } from "./GradeDaAgenda";
import type { Pessoa } from "./tipos";

const SP = "America/Sao_Paulo";
const QUARTA = new Date("2026-11-04T12:00:00-03:00");
const ANA: Pessoa = { id: "ana", nome: "Ana", trilha: 1 };

/** O laser saiu para outro consultório na quinta, 05/11, das 10h às 12h. */
const APARELHO_LOCADO: BloqueioDaGrade = {
  id: "bloqueio-aparelho",
  tipo: "recurso",
  nome: "Laser CO2 portátil",
  fonte: null,
  motivo: "Locado para outro consultório",
  comeca: "2026-11-05T13:00:00.000Z",
  termina: "2026-11-05T15:00:00.000Z",
};

/** O serviço inteiro em manutenção na terça, 03/11, o dia todo. */
const SERVICO_FORA: BloqueioDaGrade = {
  id: "bloqueio-servico",
  tipo: "servico",
  nome: "Laser CO2",
  fonte: null,
  motivo: "Manutenção",
  comeca: "2026-11-03T03:00:00.000Z",
  termina: "2026-11-04T03:00:00.000Z",
};

/** A agenda "Aparelhos locados" ocupada na sexta, 06/11, das 14h às 16h. */
const AGENDA_EXTERNA: BloqueioDaGrade = {
  id: "tipo:agenda:1:2",
  tipo: "agenda",
  nome: "Laser CO2",
  fonte: "Aparelhos locados",
  motivo: null,
  comeca: "2026-11-06T17:00:00.000Z",
  termina: "2026-11-06T19:00:00.000Z",
};

const FECHAMENTO: FechamentoDaGrade = {
  id: "fechamento-ana",
  responsavelId: "ana",
  comeca: "2026-11-05T13:00:00.000Z",
  termina: "2026-11-05T15:00:00.000Z",
  motivo: "Banco",
};

function grade(
  bloqueios: BloqueioDaGrade[],
  opcoes: {
    fechamentos?: FechamentoDaGrade[];
    visao?: "semana" | "mes";
  } = {},
) {
  return render(
    <GradeDaAgenda
      visao={opcoes.visao ?? "semana"}
      ancora={QUARTA}
      agora={new Date("2026-11-01T12:00:00-03:00")}
      fuso={SP}
      agendamentos={[]}
      fechamentos={opcoes.fechamentos ?? []}
      bloqueios={bloqueios}
      pessoas={[ANA]}
    />,
  );
}

const coluna = (dia: string) => within(screen.getByTestId(`coluna-dia-${dia}`));

describe("#5852 — o dia com aparelho locado NÃO aparece livre", () => {
  it("mostra a faixa na hora certa, com o nome do aparelho e o motivo", () => {
    grade([APARELHO_LOCADO]);
    const faixa = coluna("2026-11-05").getByTestId("bloqueio-bloqueio-aparelho");
    // 48px por hora, janela começando às 07h: 10:00 → 3h × 48 = 144px; 2h = 96px.
    expect(faixa.style.top).toBe("144px");
    expect(faixa.style.height).toBe("96px");
    expect(faixa).toHaveTextContent(
      "Indisponível · Laser CO2 portátil · Locado para outro consultório",
    );
    expect(faixa).toHaveTextContent("10:00–12:00");
    expect(faixa.dataset.tipo).toBe("recurso");
  });

  it("o dia LIVRE não mostra bloqueio nenhum", () => {
    grade([APARELHO_LOCADO]);
    expect(coluna("2026-11-04").queryByTestId(/^bloqueio-/)).toBeNull();
    // E o bloqueio da quinta não vaza para a coluna vizinha.
    expect(screen.getAllByTestId("bloqueio-bloqueio-aparelho")).toHaveLength(1);
  });

  it("bloqueio de SERVIÇO do dia inteiro cobre a janela desenhada", () => {
    grade([SERVICO_FORA]);
    const faixa = coluna("2026-11-03").getByTestId("bloqueio-bloqueio-servico");
    expect(faixa.style.top).toBe("0px");
    // 07h às 22h = 15 horas × 48px.
    expect(faixa.style.height).toBe("720px");
    expect(faixa).toHaveTextContent("Indisponível · Laser CO2 · Manutenção");
    expect(faixa.dataset.tipo).toBe("servico");
  });
});

describe("#5852 — a agenda externa diz QUAL agenda fechou", () => {
  it("mostra o nome da agenda, e não um título de evento de terceiro", () => {
    grade([AGENDA_EXTERNA]);
    const faixa = coluna("2026-11-06").getByTestId("bloqueio-tipo:agenda:1:2");
    expect(faixa.dataset.tipo).toBe("agenda");
    expect(faixa).toHaveTextContent("Indisponível · Laser CO2 · Aparelhos locados");
  });
});

describe("#5852 — «profissional fechado» e «serviço fora» se distinguem", () => {
  it("palavra, cor e hachura diferentes no mesmo horário", () => {
    grade([APARELHO_LOCADO], { fechamentos: [FECHAMENTO] });
    const fora = coluna("2026-11-05").getByTestId("bloqueio-bloqueio-aparelho");
    const fechado = coluna("2026-11-05").getByTestId("fechamento-fechamento-ana");

    // 1. A PALAVRA: quem lê de relance sabe se a pessoa saiu ou se o aparelho saiu.
    expect(fechado).toHaveTextContent("Fechado");
    expect(fora).toHaveTextContent("Indisponível");
    expect(fora).not.toHaveTextContent("Fechado");

    // 2. A HACHURA: a do fechamento é neutra (135°), a do bloqueio é de aviso (45°).
    expect(fechado.style.background).toContain("135deg");
    expect(fora.style.background).toContain("45deg");
    expect(fora.style.background).not.toBe(fechado.style.background);

    // 3. A BORDA: o bloqueio marca o serviço com a cor de aviso; o fechamento
    //    usa o filete da pessoa (que só aparece com duas pessoas na grade).
    expect(fora.className).toContain("border-warning");
    expect(fechado.className).not.toContain("border-warning");
  });

  it("a faixa NÃO intercepta o ponteiro — marcar os outros serviços segue possível", () => {
    grade([APARELHO_LOCADO]);
    expect(coluna("2026-11-05").getByTestId("bloqueio-bloqueio-aparelho").className).toContain(
      "pointer-events-none",
    );
  });
});

describe("#5852 — dois bloqueios no mesmo horário", () => {
  it("dividem a largura em vez de um esconder o outro", () => {
    const outro: BloqueioDaGrade = {
      ...APARELHO_LOCADO,
      id: "bloqueio-sala",
      nome: "Sala 2",
      tipo: "recurso",
      motivo: "Reservada",
    };
    grade([APARELHO_LOCADO, outro]);

    const primeiro = coluna("2026-11-05").getByTestId("bloqueio-bloqueio-aparelho");
    const segundo = coluna("2026-11-05").getByTestId("bloqueio-bloqueio-sala");
    expect(primeiro.style.width).toBe("50%");
    expect(segundo.style.width).toBe("50%");
    expect([primeiro.style.left, segundo.style.left].sort()).toEqual(["0%", "50%"]);
  });
});

describe("#5852 — a visão de mês também marca o dia", () => {
  it("a célula do dia bloqueado diz o que está fora; a do dia livre não", () => {
    grade([SERVICO_FORA, AGENDA_EXTERNA], { visao: "mes" });

    expect(
      within(screen.getByTestId("celula-mes-2026-11-03")).getByTestId(
        "bloqueio-mes-bloqueio-servico",
      ),
    ).toHaveTextContent("Indisponível · Laser CO2 · Manutenção");
    expect(
      within(screen.getByTestId("celula-mes-2026-11-06")).getByTestId(
        "bloqueio-mes-tipo:agenda:1:2",
      ),
    ).toHaveTextContent("Aparelhos locados");
    expect(
      within(screen.getByTestId("celula-mes-2026-11-04")).queryByTestId(/^bloqueio-mes-/),
    ).toBeNull();
  });
});
