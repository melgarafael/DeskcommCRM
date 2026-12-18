// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AtualizacaoAgendadaModal } from "./AtualizacaoAgendadaModal";

const estado = vi.hoisted(() => ({
  data: null as { aviso: { inicio_previsto: string; fase: string } | null } | null,
  isError: false,
  isPaused: false,
}));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/system/useAtualizacaoAgendada", () => ({
  useAtualizacaoAgendada: () => ({
    data: estado.data,
    isError: estado.isError,
    isPaused: estado.isPaused,
  }),
}));

const INICIO = "2026-12-20T15:00:00.000Z";
const OUTRO_INICIO = "2026-12-21T15:00:00.000Z";

function avisar(inicio: string, fase = "agendada") {
  estado.data = { aviso: { inicio_previsto: inicio, fase } };
}

beforeEach(() => {
  window.sessionStorage.clear();
  estado.data = null;
  estado.isError = false;
  estado.isPaused = false;
});
afterEach(cleanup);

describe("modal da atualização agendada", () => {
  it("aparece com o título, o texto e o botão 'Entendi' focado", async () => {
    avisar(INICIO);
    render(<AtualizacaoAgendadaModal suporte={false} />);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Atualização do sistema agendada")).toBeInTheDocument();
    expect(
      screen.getByText(
        /^Atualização do sistema agendada para .*2026.*, com previsão de 15 a 30 minutos para retorno\.$/,
      ),
    ).toBeInTheDocument();
    const entendi = screen.getByRole("button", { name: "Entendi" });
    await waitFor(() => expect(document.activeElement).toBe(entendi));
  });

  it("aparece UMA vez por sessão para o mesmo horário", async () => {
    avisar(INICIO);
    const primeira = render(<AtualizacaoAgendadaModal suporte={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Entendi" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    primeira.unmount();

    // Navegar para outra tela remonta o modal: o mesmo horário não reabre.
    render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reabre quando o admin troca o horário", async () => {
    avisar(INICIO);
    const tela = render(<AtualizacaoAgendadaModal suporte={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Entendi" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    avisar(OUTRO_INICIO);
    tela.rerender(<AtualizacaoAgendadaModal suporte={false} />);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("fechar pelo 'X' também conta como visto", async () => {
    avisar(INICIO);
    const tela = render(<AtualizacaoAgendadaModal suporte={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    tela.unmount();
    render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("não aparece em sessão de suporte nem de impersonação", () => {
    avisar(INICIO);
    render(<AtualizacaoAgendadaModal suporte />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("não aparece sem aviso, na fase em andamento nem com a consulta falhando", () => {
    estado.data = { aviso: null };
    const tela = render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    avisar(INICIO, "em_andamento");
    tela.rerender(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    avisar(INICIO);
    estado.isError = true;
    tela.rerender(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
