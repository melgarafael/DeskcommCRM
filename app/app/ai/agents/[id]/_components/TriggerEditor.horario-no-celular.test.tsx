/**
 * OS TRÊS CAMPOS DO TOPO DO HORÁRIO DE ATENDIMENTO NÃO CORTAM A HORA NO CELULAR (#6526).
 *
 * ─── O que a issue mediu ────────────────────────────────────────────────────
 *
 * No editor do gatilho do agente, o topo de "Horário de atendimento" —
 * "Fuso horário", "Início" e "Fim" — ficava sempre em `grid grid-cols-3`, sem
 * ponto de quebra. Em 375 px e 390 px, com a hora desenhada em 12 h, os campos
 * apareciam como "08:00 A" / "08:00 P" e o fuso como "Americ".
 *
 * ─── Por que um teste de CLASSE, e o que ele NÃO prova ──────────────────────
 *
 * A largura real depende do CSS compilado; medir aquilo aqui exigiria browser.
 * O que este arquivo prende é a REGRA que o #6496 adotou na grade por dia: a
 * caixa é `@container` e a grade decide pela largura DESTA caixa, não da
 * janela. Abaixo de 24rem os três campos empilham (`grid-cols-1`); a partir
 * dela voltam às três colunas de hoje (`@min-[24rem]:grid-cols-3`). Voltar ao
 * `grid-cols-3` sem quebra reprova aqui.
 */
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { FUSOS_OFERECIDOS } from "@/lib/tempo/fusos";

import { TriggerEditor, type TriggerValue } from "./TriggerEditor";

const COM_HORARIO: TriggerValue = {
  events: ["message"],
  filters: {
    ignore_groups: true,
    ignore_self: true,
    keyword_regex: null,
    business_hours: {
      timezone: "America/Sao_Paulo",
      start: "08:00",
      end: "18:00",
      weekdays: [1, 2, 3, 4, 5],
    },
  },
  concurrency: "one_per_conversation",
};

describe("tela do agente: topo do horário de atendimento no celular", () => {
  it("empilha fuso, início e fim abaixo de 24rem e volta a três colunas na caixa larga", () => {
    const { container } = render(<TriggerEditor value={COM_HORARIO} onChange={vi.fn()} />);

    // Os ids são os mesmos de antes; a grade por dia também tem campos "Início"
    // (aria-label), por isso o topo é lido pelo id.
    const fuso = container.querySelector<HTMLInputElement>("#bh_tz")!;
    const inicio = container.querySelector<HTMLInputElement>("#bh_start")!;
    const fim = container.querySelector<HTMLInputElement>("#bh_end")!;

    // Os três campos continuam com o mesmo rótulo, id e tipo — só a grade muda.
    expect(container.querySelector('label[for="bh_tz"]')).toHaveTextContent("Fuso horário");
    expect(container.querySelector('label[for="bh_start"]')).toHaveTextContent("Início");
    expect(container.querySelector('label[for="bh_end"]')).toHaveTextContent("Fim");
    expect(fuso).toHaveValue("America/Sao_Paulo");
    expect(inicio).toHaveAttribute("type", "time");
    expect(inicio).toHaveValue("08:00");
    expect(fim).toHaveAttribute("type", "time");
    expect(fim).toHaveValue("18:00");

    // O wrapper dos três campos: input -> div.space-y-1 -> grade.
    const grade = fuso.parentElement!.parentElement!;
    expect(grade).toBe(inicio.parentElement!.parentElement);
    expect(grade).toBe(fim.parentElement!.parentElement);

    // A grade responde à largura do CARTÃO, não da janela (molde do #6496):
    // abaixo de 24rem vira uma coluna; a partir dela, as três de hoje.
    expect(grade.closest(".\\@container")).not.toBeNull();
    expect(grade.className).toContain("grid");
    expect(grade.className).toContain("grid-cols-1");
    expect(grade.className).toContain("@min-[24rem]:grid-cols-3");
    // Sem três colunas fixas: é exatamente a classe que cortava "08:00" e "Americ".
    expect(grade.className).not.toMatch(/(^|\s)grid-cols-3(\s|$)/);
    expect(grade.className).not.toMatch(/(^|\s)(md|lg):grid-cols-/);
  });

  // Empilhado em 390 px o fuso tem 216 px úteis, e o maior nome oferecido
  // (233 px em 16 px) ainda corta por ~2 letras; em 375, por ~4. Fazer caber
  // pediria fonte < 16 px (zoom de foco do iPhone) ou tirar padding do sistema.
  // O nome inteiro fica no `title` — que não muda o desenho em largura nenhuma.
  it("o campo do fuso leva o nome inteiro no title, inclusive o maior oferecido", () => {
    const maior = FUSOS_OFERECIDOS.map((f) => f.codigo).reduce((a, b) => (b.length > a.length ? b : a));
    expect(maior).toBe("America/Argentina/Buenos_Aires");

    const comFuso = (timezone: string): TriggerValue => ({
      ...COM_HORARIO,
      filters: {
        ...COM_HORARIO.filters,
        business_hours: { ...COM_HORARIO.filters.business_hours!, timezone },
      },
    });
    const { container, rerender } = render(<TriggerEditor value={comFuso(maior)} onChange={vi.fn()} />);
    const fuso = container.querySelector<HTMLInputElement>("#bh_tz")!;
    expect(fuso).toHaveValue(maior);
    expect(fuso).toHaveAttribute("title", maior);

    // Acompanha o valor, não congela o primeiro.
    rerender(<TriggerEditor value={comFuso("America/Sao_Paulo")} onChange={vi.fn()} />);
    expect(fuso).toHaveAttribute("title", "America/Sao_Paulo");
  });
});
