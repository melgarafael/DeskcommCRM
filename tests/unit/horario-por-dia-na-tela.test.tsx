/**
 * "HORÁRIO POR DIA DA SEMANA" NA TELA DO AGENTE (#6313).
 *
 * A grade de 7 dias substitui os botões de dias: cada linha tem liga/desliga,
 * início e fim, e avisa "termina no dia seguinte" quando o fim não é depois do
 * início (janela que cruza a meia-noite ou dia inteiro 00:00–00:00). O atalho
 * "Mesmo horário em todos os dias" liga os sete no par padrão e limpa as
 * exceções.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { lerJanelaDeAtendimento } from "@/lib/agent-engine/agent/janela-de-atendimento";
import {
  TriggerEditor,
  type TriggerValue,
} from "@/app/app/ai/agents/[id]/_components/TriggerEditor";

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

describe("tela do agente: horário por dia da semana", () => {
  it("mostra a grade de 7 dias com liga/desliga, início e fim", () => {
    const { container } = render(<TriggerEditor value={COM_HORARIO} onChange={vi.fn()} />);

    for (const dia of [0, 1, 2, 3, 4, 5, 6]) {
      expect(screen.getByTestId(`bh_dia_${dia}`)).toBeInTheDocument();
    }
    expect(screen.getByLabelText("Dom")).not.toBeChecked();
    expect(screen.getByLabelText("Seg")).toBeChecked();
    expect(screen.getByLabelText("Sáb")).not.toBeChecked();
    expect(container.querySelector("#bh_inicio_1")).toHaveValue("08:00");
    expect(container.querySelector("#bh_fim_1")).toHaveValue("18:00");
  });

  it("ligar um dia desligado o inclui no par de sempre", () => {
    const onChange = vi.fn();
    render(<TriggerEditor value={COM_HORARIO} onChange={onChange} />);

    fireEvent.click(screen.getByLabelText("Sáb"));

    expect(onChange).toHaveBeenCalledTimes(1);
    const emitido = onChange.mock.calls[0]![0] as TriggerValue;
    expect(emitido.filters.business_hours?.weekdays).toEqual([1, 2, 3, 4, 5, 6]);
    expect(emitido.filters.business_hours?.horario_por_dia).toBeUndefined();
  });

  it("desligar um dia o tira da grade e do horário", () => {
    const onChange = vi.fn();
    render(<TriggerEditor value={COM_HORARIO} onChange={onChange} />);

    fireEvent.click(screen.getByLabelText("Seg"));

    const emitido = onChange.mock.calls[0]![0] as TriggerValue;
    expect(emitido.filters.business_hours?.weekdays).toEqual([2, 3, 4, 5]);
    expect(emitido.filters.business_hours?.horario_por_dia).toBeUndefined();
  });

  it("mudar o fim de um dia cria horario_por_dia e mostra 'termina no dia seguinte'", () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <TriggerEditor value={COM_HORARIO} onChange={onChange} />,
    );

    fireEvent.change(container.querySelector("#bh_fim_1")!, { target: { value: "06:00" } });

    expect(onChange).toHaveBeenCalledTimes(1);
    const emitido = onChange.mock.calls[0]![0] as TriggerValue;
    expect(emitido.filters.business_hours?.horario_por_dia).toEqual({
      "1": { start: "08:00", end: "06:00" },
    });

    rerender(<TriggerEditor value={emitido} onChange={onChange} />);
    expect(screen.getByTestId("bh_termina_no_dia_seguinte_1")).toHaveTextContent(
      "termina no dia seguinte",
    );
    // O outro dia que usa o par padrão não ganha o aviso.
    expect(screen.queryByTestId("bh_termina_no_dia_seguinte_2")).toBeNull();
  });

  it("dia inteiro 00:00–00:00 aparece ligado e com o aviso de virada", () => {
    const comSabadoInteiro: TriggerValue = {
      ...COM_HORARIO,
      filters: {
        ...COM_HORARIO.filters,
        business_hours: {
          ...COM_HORARIO.filters.business_hours!,
          horario_por_dia: { "6": { start: "00:00", end: "00:00" } },
        },
      },
    };
    render(<TriggerEditor value={comSabadoInteiro} onChange={vi.fn()} />);

    expect(screen.getByLabelText("Sáb")).toBeChecked();
    expect(screen.getByTestId("bh_termina_no_dia_seguinte_6")).toHaveTextContent(
      "termina no dia seguinte",
    );
    expect(screen.queryByTestId("bh_termina_no_dia_seguinte_1")).toBeNull();
  });

  // A tela não pode afirmar o que o motor não faz: o Início/Fim do topo
  // invertido é DESCARTADO pelo motor (#6313, ponto 2), então nenhuma linha que
  // herda esse par pode dizer "termina no dia seguinte".
  it("par do topo 18:00–08:00: nenhuma linha promete a virada, e o par avisa o que acontece", () => {
    const topoInvertido: TriggerValue = {
      ...COM_HORARIO,
      filters: {
        ...COM_HORARIO.filters,
        business_hours: { ...COM_HORARIO.filters.business_hours!, start: "18:00", end: "08:00" },
      },
    };
    render(<TriggerEditor value={topoInvertido} onChange={vi.fn()} />);

    expect(screen.getByLabelText("Seg")).toBeChecked();
    for (const dia of [0, 1, 2, 3, 4, 5, 6]) {
      expect(screen.queryByTestId(`bh_termina_no_dia_seguinte_${dia}`)).toBeNull();
    }
    expect(screen.getByTestId("bh_aviso_par_invertido")).toHaveTextContent(
      "sem restrição de horário",
    );
    // Tela e motor dizem a mesma coisa sobre o mesmo valor.
    expect(lerJanelaDeAtendimento(topoInvertido)).toBeNull();
  });

  it("par do topo invertido + dia com horário próprio: só o dia próprio mostra a virada", () => {
    const misto: TriggerValue = {
      ...COM_HORARIO,
      filters: {
        ...COM_HORARIO.filters,
        business_hours: {
          ...COM_HORARIO.filters.business_hours!,
          start: "22:00",
          end: "02:00",
          horario_por_dia: { "1": { start: "18:00", end: "08:00" } },
        },
      },
    };
    render(<TriggerEditor value={misto} onChange={vi.fn()} />);

    expect(screen.getByTestId("bh_termina_no_dia_seguinte_1")).toBeInTheDocument();
    expect(screen.queryByTestId("bh_termina_no_dia_seguinte_2")).toBeNull();
    expect(screen.getByTestId("bh_aviso_par_invertido")).toBeInTheDocument();
    expect(lerJanelaDeAtendimento(misto)).toBeNull();
  });

  it("par do topo normal não mostra o aviso do par", () => {
    render(<TriggerEditor value={COM_HORARIO} onChange={vi.fn()} />);

    expect(screen.queryByTestId("bh_aviso_par_invertido")).toBeNull();
  });

  it("atalho 'Mesmo horário em todos os dias' liga os sete e limpa as exceções", () => {
    const comExcecao: TriggerValue = {
      ...COM_HORARIO,
      filters: {
        ...COM_HORARIO.filters,
        business_hours: {
          ...COM_HORARIO.filters.business_hours!,
          weekdays: [1, 2],
          horario_por_dia: { "1": { start: "18:00", end: "08:00" } },
        },
      },
    };
    const onChange = vi.fn();
    render(<TriggerEditor value={comExcecao} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Mesmo horário em todos os dias" }));

    const emitido = onChange.mock.calls[0]![0] as TriggerValue;
    const bh = emitido.filters.business_hours!;
    expect(bh.weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(bh.start).toBe("08:00");
    expect(bh.end).toBe("18:00");
    expect(bh.horario_por_dia).toBeUndefined();
  });

  it("mostra o aviso da janela de resposta do canal com o caminho e a dica 0 e 24", () => {
    render(<TriggerEditor value={COM_HORARIO} onChange={vi.fn()} />);

    const aviso = screen.getByTestId("bh_aviso_janela_de_resposta");
    expect(aviso).toHaveTextContent("Janela de resposta (horário local)");
    expect(aviso).toHaveTextContent("0 e 24");
  });

  it("sem horário de funcionamento, a grade não aparece", () => {
    render(
      <TriggerEditor
        value={{ ...COM_HORARIO, filters: { ...COM_HORARIO.filters, business_hours: null } }}
        onChange={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("bh_dia_1")).toBeNull();
  });

  // #7315 — o nome do seletor de concorrência precisa apontar para o gatilho
  // (`Select` renderiza um <button role="combobox">). Sem `htmlFor`/`id`,
  // `getByLabelText` não acha e o leitor de tela não anuncia qual campo é.
  it("'Quantos atendimentos ao mesmo tempo' liga o nome ao seletor (#7315)", () => {
    render(<TriggerEditor value={COM_HORARIO} onChange={vi.fn()} />);

    const seletor = screen.getByLabelText("Quantos atendimentos ao mesmo tempo");
    expect(seletor).toHaveAttribute("role", "combobox");
    expect(screen.getByText("Quantos atendimentos ao mesmo tempo")).toHaveAttribute(
      "for",
      seletor.id,
    );
    // O rótulo aponta para o gatilho, não para outro campo do cartão.
    expect(seletor).not.toHaveAttribute("id", "bh_enabled");
  });
});
