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
    expect(screen.getByText("Aviso de manutenção")).toBeInTheDocument();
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

  it("⭐ horário trocado no MEIO do uso não reabre o modal: fica a faixa; a próxima carga abre", async () => {
    avisar(INICIO);
    const tela = render(<AtualizacaoAgendadaModal suporte={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Entendi" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    avisar(OUTRO_INICIO);
    tela.rerender(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Recarregar a página (o componente monta de novo): o novo horário é "da entrada".
    tela.unmount();
    render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("⭐ aviso que só aparece depois da primeira resposta (agendado no meio do uso): nada de modal", () => {
    estado.data = { aviso: null };
    const tela = render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    avisar(INICIO);
    tela.rerender(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sem nenhuma resposta ainda: nada de modal", () => {
    estado.data = null;
    render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("⭐ erro de refetch ou rede pausada NÃO fecham o modal aberto", async () => {
    avisar(INICIO);
    const tela = render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    estado.isError = true;
    tela.rerender(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    estado.isError = false;
    estado.isPaused = true;
    tela.rerender(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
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

  it("não aparece sem aviso nem na fase em andamento", () => {
    estado.data = { aviso: null };
    const tela = render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    tela.unmount();

    avisar(INICIO, "em_andamento");
    render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("⭐ MFA pendente na primeira renderização: o modal não abre nem depois que `mfaPendente` vira falso", async () => {
    avisar(INICIO);
    const tela = render(<AtualizacaoAgendadaModal suporte={false} mfaPendente />);
    expect(screen.queryByRole("dialog")).toBeNull();

    // O cadastro do MFA termina e a Server Action revalida o layout: a prop cai
    // para `false`, mas o modal não pode abrir por cima dos códigos de recuperação.
    tela.rerender(<AtualizacaoAgendadaModal suporte={false} mfaPendente={false} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("MFA não pendente na primeira renderização: abre normalmente", async () => {
    avisar(INICIO);
    render(<AtualizacaoAgendadaModal suporte={false} mfaPendente={false} />);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});
