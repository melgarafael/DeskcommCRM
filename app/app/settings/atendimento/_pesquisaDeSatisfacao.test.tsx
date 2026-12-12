import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lerOpcaoDaSatisfacao, perguntaDaPesquisa } from "@/lib/atendimento/satisfacao";
import { PesquisaDeSatisfacao } from "./_pesquisaDeSatisfacao";

const { patch, refresh, error } = vi.hoisted(() => ({
  patch: vi.fn(),
  refresh: vi.fn(),
  error: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error } }));

const path = "/api/v1/settings/atendimento";
const props = {
  ligada: false,
  pergunta: "De 1 a 5, como foi sua experiência?",
  janelaHoras: 48,
  resumo: null,
  idioma: "pt-BR" as const,
  podeMudar: true,
};

function fields() {
  return {
    question: screen.getByRole("textbox", { name: "Pergunta" }),
    hours: screen.getByRole("spinbutton", { name: "Prazo para responder (horas)" }),
    save: screen.getByRole("button", { name: "Salvar pesquisa" }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  patch.mockResolvedValue({});
});
afterEach(cleanup);

describe("Survey settings (#5945)", () => {
  it("loads the saved configuration even without metrics and saves edits without enabling the survey", async () => {
    render(<PesquisaDeSatisfacao {...props} />);
    const { question, hours, save } = fields();
    expect(question).toHaveValue(props.pergunta);
    expect(question).toHaveAccessibleDescription(/1 a 5/);
    expect(hours).toHaveValue(48);
    expect(save).toBeDisabled();

    fireEvent.change(question, { target: { value: "  Como fomos? Responda de 1 a 5.  " } });
    fireEvent.change(hours, { target: { value: "168" } });
    fireEvent.click(save);
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(patch).toHaveBeenCalledWith(path, {
      ligado: false,
      pergunta: "Como fomos? Responda de 1 a 5.",
      janela_horas: 168,
    });
    expect(question).toHaveValue("Como fomos? Responda de 1 a 5.");
    expect(save).toBeDisabled();
  });

  it("keeps drafts separate from the switch and leaves the default question untouched", async () => {
    const defaultQuestion = perguntaDaPesquisa(lerOpcaoDaSatisfacao({}).pergunta, "es");
    expect(defaultQuestion).toMatch(/Del 1 al 5/);
    expect(perguntaDaPesquisa(props.pergunta, "es")).toBe(props.pergunta);
    render(<PesquisaDeSatisfacao {...props} pergunta={defaultQuestion} />);
    const { question, hours, save } = fields();
    expect(question).toHaveValue(defaultQuestion);
    fireEvent.change(hours, { target: { value: "1" } });
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(save).toBeEnabled());
    expect(patch).toHaveBeenCalledWith(path, { ligado: true });
    fireEvent.click(save);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(patch).toHaveBeenLastCalledWith(path, { ligado: true, janela_horas: 1 });
  });

  it("restores the switch without losing unsaved edits on failure", async () => {
    patch.mockRejectedValueOnce(new Error("Falha ao salvar."));
    render(<PesquisaDeSatisfacao {...props} />);
    const { hours, save } = fields();
    fireEvent.change(hours, { target: { value: "12" } });
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(error).toHaveBeenCalledOnce());
    expect(screen.getByRole("switch")).not.toBeChecked();
    expect(hours).toHaveValue(12);
    expect(save).toBeEnabled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("rejects out-of-range hours and checks the trimmed question length", () => {
    render(<PesquisaDeSatisfacao {...props} />);
    const { question, hours, save } = fields();
    for (const value of ["", "0", "1.5", "169"]) {
      fireEvent.change(hours, { target: { value } });
      expect(save).toBeDisabled();
    }
    fireEvent.change(hours, { target: { value: "2" } });
    for (const value of [" 123456789 ", "a".repeat(301)]) {
      fireEvent.change(question, { target: { value } });
      expect(save).toBeDisabled();
    }
    fireEvent.change(question, { target: { value: "Nota 1 a 5" } });
    expect(save).toBeEnabled();
    expect(patch).not.toHaveBeenCalled();
  });

  it("keeps the question available for retry when saving fails", async () => {
    patch.mockRejectedValueOnce(new Error("Falha ao salvar."));
    render(<PesquisaDeSatisfacao {...props} ligada />);
    const { question, save } = fields();
    const draft = "Que nota você dá de 1 a 5?";
    fireEvent.change(question, { target: { value: draft } });
    fireEvent.click(save);
    await waitFor(() => expect(error).toHaveBeenCalledWith("Falha ao salvar."));
    expect(refresh).not.toHaveBeenCalled();
    expect(question).toHaveValue(draft);
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(patch).toHaveBeenLastCalledWith(path, { ligado: true, pergunta: draft });
  });

  it("shows the configuration to managers without allowing changes", () => {
    render(<PesquisaDeSatisfacao {...props} podeMudar={false} />);
    const { question, hours, save } = fields();
    expect(question).toBeDisabled();
    expect(hours).toBeDisabled();
    expect(save).toBeDisabled();
    expect(screen.getByRole("switch")).toBeDisabled();
  });
});
