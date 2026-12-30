/** O modelo é ponto de partida: entra no texto que a pessoa edita, sem apagar o que já havia. */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SystemPromptEditor } from "@/components/ai/SystemPromptEditor";
import { MODELOS_DE_INSTRUCAO_DE_VOZ } from "@/lib/ai/modelos-de-instrucao-de-voz";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import en from "@/lib/i18n/traducoes/en.json";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

describe("modelos de instrução do agente de voz", () => {
  it("insere no fim do texto e mantém o que já estava escrito", () => {
    const onChange = vi.fn();
    render(<SystemPromptEditor value="Você é a Ana." onChange={onChange} modelos={MODELOS_DE_INSTRUCAO_DE_VOZ} />);
    const modelo = MODELOS_DE_INSTRUCAO_DE_VOZ[0]!;
    fireEvent.change(screen.getByLabelText("Começar de um modelo"), { target: { value: modelo.nome } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Inserir modelo" }));
    expect(onChange).toHaveBeenCalledWith(`Você é a Ana.\n\n${modelo.texto}`);
  });

  it("sem modelos, o seletor não aparece", () => {
    render(<SystemPromptEditor value="" onChange={() => {}} />);
    expect(screen.queryByLabelText("Começar de um modelo")).toBeNull();
  });

  it("todo modelo tem tradução", () => {
    for (const { nome, texto } of MODELOS_DE_INSTRUCAO_DE_VOZ)
      for (const chave of [nome, texto]) {
        expect((DICIONARIO as Record<string, { es?: string }>)[chave]?.es).toBeTruthy();
        expect((en as Record<string, string>)[chave]).toBeTruthy();
      }
  });
});
