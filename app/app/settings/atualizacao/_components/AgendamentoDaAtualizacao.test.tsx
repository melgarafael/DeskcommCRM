// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";
import type { AgendamentoDaTela } from "@/lib/system/agendamento-contrato";

import { AgendamentoMarcado, FormularioDeAgendamento } from "./AgendamentoDaAtualizacao";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { put: vi.fn(), delete: vi.fn(), get: vi.fn(), post: vi.fn() },
}));
vi.mock("@/lib/auth/ir-ao-desafio-de-mfa", () => ({ irAoDesafioDeMfa: vi.fn() }));

const AGORA = new Date(2026, 11, 20, 12, 0, 0); // meio-dia LOCAL de 20/12/2026

// O QueryClient da última renderização: os testes espiam o `invalidateQueries` dele.
let client: QueryClient;

function renderComClient(ui: React.ReactElement) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function campo(): HTMLInputElement {
  return screen.getByLabelText("Data e hora do início") as HTMLInputElement;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  vi.mocked(apiClient.put).mockReset();
  vi.mocked(apiClient.delete).mockReset();
  vi.mocked(irAoDesafioDeMfa).mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("formulário de agendamento", () => {
  it("limita o campo a 30 minutos a 30 dias e diz o fuso", () => {
    renderComClient(<FormularioDeAgendamento />);
    expect(campo().type).toBe("datetime-local");
    // Agora = 20/12/2026 12:00 local. Mínimo: +30 min e mais 1 min de folga; máximo: +30 dias.
    expect(campo().min).toBe("2026-12-20T12:31");
    expect(campo().max).toBe("2027-01-19T12:00");
    expect(screen.getByTestId("fuso-do-agendamento")).toHaveTextContent(
      "Horário no fuso do seu navegador:",
    );
  });

  it("explica o prazo de até 5 minutos, o aviso a todos e a janela de manutenção", () => {
    renderComClient(<FormularioDeAgendamento />);
    expect(
      screen.getByText(
        /Todos os usuários são avisados assim que você agendar\..*começa em até 5 minutos depois do horário escolhido\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/janela de manutenção configurada/)).toBeInTheDocument();
  });

  it("o botão só habilita com um horário", () => {
    renderComClient(<FormularioDeAgendamento />);
    expect(screen.getByRole("button", { name: "Agendar" })).toBeDisabled();
    fireEvent.change(campo(), { target: { value: "2026-12-25T10:30" } });
    expect(screen.getByRole("button", { name: "Agendar" })).toBeEnabled();
  });

  it("envia o horário com offset e invalida as consultas ao concluir", async () => {
    vi.mocked(apiClient.put).mockResolvedValue({
      data: { id: "a", scheduled_at: "x", to_version: "1.2.0" },
    });
    const aoConcluir = vi.fn();
    renderComClient(<FormularioDeAgendamento aoConcluir={aoConcluir} />);
    const invalidar = vi.spyOn(client, "invalidateQueries");

    fireEvent.change(campo(), { target: { value: "2026-12-25T10:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    const [caminho, corpo] = vi.mocked(apiClient.put).mock.calls[0]!;
    expect(caminho).toBe("/api/v1/system/update/schedule");
    expect(corpo).toEqual({
      scheduled_at: expect.stringMatching(/^2026-12-25T10:30:00[+-]\d{2}:\d{2}$/),
    });
    await waitFor(() => expect(aoConcluir).toHaveBeenCalledTimes(1));
    // ⭐ invalida a versão do admin e o aviso de todos.
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["system-version"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["system-update-notice"] });
  });

  it("⭐ depois do sucesso o 'Agendar' fica desabilitado até outro horário ser escolhido", async () => {
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} });
    renderComClient(<FormularioDeAgendamento />);
    fireEvent.change(campo(), { target: { value: "2026-12-25T10:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Agendar" })).toBeDisabled());

    // Clique repetido (dois PUT por duplo clique) não sai.
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    expect(apiClient.put).toHaveBeenCalledTimes(1);

    fireEvent.change(campo(), { target: { value: "2026-12-26T10:30" } });
    expect(screen.getByRole("button", { name: "Agendar" })).toBeEnabled();
  });

  it("recusa antes de enviar um horário a menos de 30 minutos ou a mais de 30 dias", () => {
    renderComClient(<FormularioDeAgendamento />);
    const botao = () => screen.getByRole("button", { name: "Agendar" });

    fireEvent.change(campo(), {
      target: { value: "2026-12-20T12:10" },
    });
    fireEvent.click(botao());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Agende com pelo menos 30 minutos de antecedência.",
    );

    fireEvent.change(campo(), {
      target: { value: "2027-01-20T12:00" },
    });
    fireEvent.click(botao());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Agende com no máximo 30 dias de antecedência.",
    );
    expect(apiClient.put).not.toHaveBeenCalled();
  });

  it("mostra a frase do servidor num 409 e num 422", async () => {
    renderComClient(<FormularioDeAgendamento />);
    fireEvent.change(campo(), { target: { value: "2026-12-25T10:30" } });

    vi.mocked(apiClient.put).mockRejectedValueOnce(
      new ApiError(409, "state_conflict", undefined, "r1", "Você já está na versão mais recente."),
    );
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Você já está na versão mais recente.",
    );

    vi.mocked(apiClient.put).mockRejectedValueOnce(
      new ApiError(
        422,
        "validation_failed",
        undefined,
        "r2",
        "Agende com no máximo 30 dias de antecedência.",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Agende com no máximo 30 dias"),
    );
  });

  it("⭐ 403 (forbidden e forbidden_scope) diz que falta permissão para AGENDAR", async () => {
    renderComClient(<FormularioDeAgendamento />);
    fireEvent.change(campo(), { target: { value: "2026-12-25T10:30" } });

    for (const codigo of ["forbidden", "forbidden_scope"]) {
      vi.mocked(apiClient.put).mockRejectedValueOnce(
        new ApiError(403, codigo, undefined, "r6", "Só o dono do servidor pode agendar."),
      );
      fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent(
          "Você não tem permissão para agendar a atualização.",
        ),
      );
      expect(irAoDesafioDeMfa).not.toHaveBeenCalled();
    }
  });

  it("o campo aponta para os textos de ajuda e marca o erro com aria-invalid", async () => {
    renderComClient(<FormularioDeAgendamento />);
    const ajudaDoFuso = screen.getByTestId("fuso-do-agendamento");
    const ajudaDoInicio = screen.getByText(/começa em até 5 minutos/);
    expect(campo().getAttribute("aria-describedby")).toContain(ajudaDoFuso.id);
    expect(campo().getAttribute("aria-describedby")).toContain(ajudaDoInicio.id);
    expect(campo()).not.toHaveAttribute("aria-invalid");

    fireEvent.change(campo(), { target: { value: "2026-12-20T12:10" } });
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    expect(campo()).toHaveAttribute("aria-invalid", "true");
    expect(campo().getAttribute("aria-describedby")).toContain(screen.getByRole("alert").id);
  });

  it("erro técnico vira a frase genérica, e mfa_required leva ao desafio", async () => {
    renderComClient(<FormularioDeAgendamento />);
    fireEvent.change(campo(), { target: { value: "2026-12-25T10:30" } });

    vi.mocked(apiClient.put).mockRejectedValueOnce(
      new ApiError(500, "internal_error", undefined, "r3", "boom"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não consegui agendar a atualização. Tente de novo em instantes.",
    );

    vi.mocked(apiClient.put).mockRejectedValueOnce(
      new ApiError(403, "mfa_required", undefined, "r4", "Confirme o código."),
    );
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(irAoDesafioDeMfa).toHaveBeenCalledTimes(1));
  });
});

const AGENDADO: AgendamentoDaTela = {
  id: "s1",
  scheduled_at: new Date(2026, 11, 25, 10, 30).toISOString(),
  to_version: "v1.2.0",
  status: "scheduled",
  deferred_reason: null,
  overdue: false,
  newer_version_available: false,
};

describe("agendamento marcado", () => {
  it("mostra o horário e a versão travada, sem o 'v'", () => {
    renderComClient(<AgendamentoMarcado agendamento={AGENDADO} />);
    expect(screen.getByRole("heading")).toHaveTextContent(
      /^Versão 1\.2\.0 agendada para .*2026.*\.$/,
    );
    expect(screen.queryByTestId("agendamento-versao-mais-nova")).toBeNull();
    expect(screen.queryByTestId("agendamento-atrasado")).toBeNull();
  });

  it("avisa da versão mais nova, do adiamento e do atraso com o motivo", () => {
    renderComClient(
      <AgendamentoMarcado
        agendamento={{
          ...AGENDADO,
          newer_version_available: true,
          deferred_reason: "extension_preparing",
          overdue: true,
        }}
      />,
    );
    expect(screen.getByTestId("agendamento-versao-mais-nova")).toHaveTextContent(
      "cancele este agendamento e agende de novo",
    );
    expect(screen.getByTestId("agendamento-atrasado")).toHaveTextContent(
      "O horário agendado já passou e a atualização não começou. Ela não começa mais sozinha: escolha um novo horário ou cancele o agendamento.",
    );
    // Vencido, o adiamento deixa de valer: o teto já passou e o heartbeat não o toca.
    expect(screen.getByTestId("agendamento-atrasado")).not.toHaveTextContent("extensão");
  });

  it("atrasado sem motivo registrado diz o que fazer: novo horário ou cancelar", () => {
    renderComClient(<AgendamentoMarcado agendamento={{ ...AGENDADO, overdue: true }} />);
    expect(screen.getByTestId("agendamento-atrasado")).toHaveTextContent(
      "Ela não começa mais sozinha: escolha um novo horário ou cancele o agendamento.",
    );
    expect(screen.getByRole("button", { name: "Trocar horário" })).toBeEnabled();
  });

  it("o texto do horário e da versão entra literal ('$&' não vira substituição)", () => {
    renderComClient(<AgendamentoMarcado agendamento={{ ...AGENDADO, to_version: "1.2.0$&x" }} />);
    expect(screen.getByRole("heading")).toHaveTextContent("Versão 1.2.0$&x agendada para");
  });

  it("adiado dentro da tolerância mostra só o motivo", () => {
    renderComClient(
      <AgendamentoMarcado agendamento={{ ...AGENDADO, deferred_reason: "run_in_progress" }} />,
    );
    expect(screen.getByTestId("agendamento-adiado")).toHaveTextContent(
      "A atualização está esperando outra atualização em andamento terminar.",
    );
  });

  it("um motivo desconhecido não some", () => {
    renderComClient(
      <AgendamentoMarcado agendamento={{ ...AGENDADO, deferred_reason: "motivo_novo" }} />,
    );
    expect(screen.getByTestId("agendamento-adiado")).toHaveTextContent(
      "O início da atualização foi adiado",
    );
  });

  it("cancelar chama o DELETE", async () => {
    vi.mocked(apiClient.delete).mockResolvedValue({ data: { cancelled: true } });
    renderComClient(<AgendamentoMarcado agendamento={AGENDADO} />);
    const invalidar = vi.spyOn(client, "invalidateQueries");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar agendamento da atualização" }));
    await waitFor(() =>
      expect(apiClient.delete).toHaveBeenCalledWith("/api/v1/system/update/schedule"),
    );
    // ⭐ invalida a versão do admin e o aviso de todos.
    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ["system-version"] }));
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["system-update-notice"] });
  });

  it("⭐ cancelar com 403 diz que falta permissão para CANCELAR", async () => {
    vi.mocked(apiClient.delete).mockRejectedValue(
      new ApiError(403, "forbidden_scope", undefined, "r7", "Escopo insuficiente."),
    );
    renderComClient(<AgendamentoMarcado agendamento={AGENDADO} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar agendamento da atualização" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Você não tem permissão para cancelar o agendamento da atualização.",
    );
  });

  it("cancelar com 409 mostra a frase do servidor", async () => {
    vi.mocked(apiClient.delete).mockRejectedValue(
      new ApiError(
        409,
        "state_conflict",
        undefined,
        "r5",
        "A atualização agendada já começou e não pode mais ser cancelada.",
      ),
    );
    renderComClient(<AgendamentoMarcado agendamento={AGENDADO} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar agendamento da atualização" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "já começou e não pode mais ser cancelada",
    );
  });

  it("trocar o horário abre o formulário com o horário atual e envia o novo PUT", async () => {
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} });
    renderComClient(<AgendamentoMarcado agendamento={AGENDADO} />);
    fireEvent.click(screen.getByRole("button", { name: "Trocar horário" }));

    expect(campo().value).toBe("2026-12-25T10:30");
    fireEvent.change(campo(), { target: { value: "2026-12-26T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar novo horário" }));
    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.put).mock.calls[0]![1]).toEqual({
      scheduled_at: expect.stringMatching(/^2026-12-26T09:00:00[+-]\d{2}:\d{2}$/),
    });
    // Concluída a troca, volta aos botões.
    expect(await screen.findByRole("button", { name: "Trocar horário" })).toBeInTheDocument();
  });

  it("'Voltar' desiste da troca sem enviar nada", () => {
    renderComClient(<AgendamentoMarcado agendamento={AGENDADO} />);
    fireEvent.click(screen.getByRole("button", { name: "Trocar horário" }));
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(screen.getByRole("button", { name: "Trocar horário" })).toBeInTheDocument();
    expect(apiClient.put).not.toHaveBeenCalled();
  });
});
