/**
 * A REGRA «TAREFA CRIADA POR ESTE FLUXO» NO PAINEL DA CONDIÇÃO (#5345/#5401).
 *
 * Antes do seletor, quem escolhia o campo ficava preso: o painel apagava a
 * `key` e oferecia só um texto livre, e o publish recusava com «escolha qual
 * tarefa do fluxo» sem controle nenhum para escolher. Aqui a tela escolhe o nó
 * «Lembrete interno» e o sim/não, e o que vai ao `onChange` é o que o motor lê.
 *
 * ⚠️ NÃO é a prova do DoD 12: jsdom não tem layout.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { ConditionForm, type TarefaDoFluxo } from "./ConditionForm";

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

type Check = { field: string; op: string; value: string | number; key?: string };

const LIGAR: TarefaDoFluxo = { id: "task-1", nome: "Ligar para o cliente" };

function montar(checks: Check[], tarefasDoFluxo: TarefaDoFluxo[] = [LIGAR]) {
  const onChange = vi.fn();
  render(
    <ConditionForm config={{ combinator: "and", checks } as never} onChange={onChange} tarefasDoFluxo={tarefasDoFluxo} />,
  );
  return { onChange };
}

function ultimaRegra(onChange: ReturnType<typeof vi.fn>): Check {
  expect(onChange).toHaveBeenCalled();
  return (onChange.mock.calls.at(-1)![0] as { checks: Check[] }).checks[0]!;
}

describe("a regra «tarefa criada por este fluxo» se escolhe, não se digita", () => {
  it("trocar o campo para a tarefa e escolher o nó e o «não» grava key e valor", async () => {
    const user = userEvent.setup();
    const { onChange } = montar([{ field: "lead_date", op: "passou_ha", value: 0, key: "fim_teste" }]);

    await user.click(screen.getByLabelText("Campo"));
    await user.click(await screen.findByRole("option", { name: "Tarefa criada por este fluxo (foi concluída?)" }));
    // A chave da regra de data não sobrevive: `fim_teste` não é nó do grafo.
    expect(ultimaRegra(onChange).key).toBeUndefined();

    await user.click(screen.getByLabelText("Tarefa do fluxo"));
    await user.click(await screen.findByRole("option", { name: "Ligar para o cliente" }));
    await user.click(screen.getByLabelText("Foi concluída?"));
    await user.click(await screen.findByRole("option", { name: "Não, ainda não foi concluída" }));

    expect(ultimaRegra(onChange)).toMatchObject({ field: "task_status", op: "eq", key: "task-1", value: "nao" });
  });

  it("reaberta, a regra mostra o nó e a resposta que estavam gravados", () => {
    montar([{ field: "task_status", op: "eq", value: "sim", key: "task-1" }]);

    expect(screen.getByLabelText("Tarefa do fluxo")).toHaveTextContent("Ligar para o cliente");
    expect(screen.getByLabelText("Foi concluída?")).toHaveTextContent("Sim, foi concluída");
  });

  it("sem nó «Lembrete interno» no grafo, a tela diz o que fazer", () => {
    montar([{ field: "task_status", op: "eq", value: "", key: "" }], []);

    expect(screen.getByTestId("regra-sem-tarefa-no-fluxo")).toBeInTheDocument();
  });

  it("o nó gravado que foi apagado do grafo vira aviso", () => {
    montar([{ field: "task_status", op: "eq", value: "sim", key: "apagado" }]);

    expect(screen.getByTestId("regra-tarefa-solta")).toBeInTheDocument();
  });
});
