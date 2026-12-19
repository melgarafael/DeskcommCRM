// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AtualizacaoAgendadaBanner } from "./AtualizacaoAgendadaBanner";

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

const AGORA = new Date("2026-12-20T12:00:00.000Z");
const EM_2H = "2026-12-20T14:00:00.000Z";
const EM_5MIN = "2026-12-20T12:05:00.000Z";
const COM_HORARIO =
  /^Atualização do sistema agendada para .*2026.*, com previsão de 15 a 30 minutos para retorno\.$/;
const EM_ANDAMENTO =
  "A atualização do sistema está em andamento, com previsão de 15 a 30 minutos para retorno.";
const EM_INSTANTES =
  "A atualização do sistema vai começar em instantes, com previsão de 15 a 30 minutos para retorno.";

function avisar(inicio: string, fase: string) {
  estado.data = { aviso: { inicio_previsto: inicio, fase } };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(AGORA);
  window.sessionStorage.clear();
  estado.data = null;
  estado.isError = false;
  estado.isPaused = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("faixa da atualização agendada", () => {
  it("fase agendada: o mesmo texto do modal, como status", () => {
    avisar(EM_2H, "agendada");
    render(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(COM_HORARIO);
  });

  it("fase agendada fala o horário mesmo faltando poucos minutos", () => {
    avisar(EM_5MIN, "agendada");
    render(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(COM_HORARIO);
  });

  it("em andamento com início a mais de 10 minutos: diz o horário", () => {
    avisar(EM_2H, "em_andamento");
    render(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(COM_HORARIO);
  });

  it("em andamento com início em menos de 10 minutos: 'vai começar em instantes'", () => {
    avisar(EM_5MIN, "em_andamento");
    render(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(EM_INSTANTES);
  });

  it("o relógio muda a frase sem esperar o próximo poll", () => {
    avisar("2026-12-20T12:20:00.000Z", "em_andamento");
    render(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(COM_HORARIO);

    act(() => {
      vi.setSystemTime(new Date("2026-12-20T12:15:00.000Z"));
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByRole("status")).toHaveTextContent(EM_INSTANTES);
  });

  it("⭐ em andamento com o início já passado: 'está em andamento', sem prometer horário", () => {
    avisar("2026-12-20T11:50:00.000Z", "em_andamento");
    render(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(EM_ANDAMENTO);
    expect(screen.getByRole("status")).not.toHaveTextContent(/vai começar/);
  });

  it("o relógio leva a faixa de 'em instantes' a 'em andamento' sem novo poll", () => {
    avisar(EM_5MIN, "em_andamento");
    render(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(EM_INSTANTES);

    act(() => {
      vi.setSystemTime(new Date("2026-12-20T12:05:01.000Z"));
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByRole("status")).toHaveTextContent(EM_ANDAMENTO);
  });

  it("sem aviso nada aparece, e não há relógio correndo à toa", () => {
    const intervalo = vi.spyOn(globalThis, "setInterval");
    estado.data = { aviso: null };
    render(<AtualizacaoAgendadaBanner />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(intervalo).not.toHaveBeenCalled();
    intervalo.mockRestore();
  });

  it("⭐ erro de refetch ou rede pausada MANTÊM o último aviso conhecido", () => {
    avisar(EM_2H, "agendada");
    const tela = render(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(COM_HORARIO);

    estado.isError = true;
    tela.rerender(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(COM_HORARIO);

    estado.isError = false;
    estado.isPaused = true;
    tela.rerender(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(COM_HORARIO);
  });

  it("dispensa por sessão e volta quando o horário ou a fase mudam", () => {
    avisar(EM_2H, "agendada");
    const tela = render(<AtualizacaoAgendadaBanner />);
    fireEvent.click(screen.getByRole("button", { name: "Fechar aviso" }));
    expect(screen.queryByRole("status")).toBeNull();

    // O mesmo aviso continua fechado.
    tela.rerender(<AtualizacaoAgendadaBanner />);
    expect(screen.queryByRole("status")).toBeNull();

    // Horário trocado: outro aviso.
    avisar("2026-12-21T14:00:00.000Z", "agendada");
    tela.rerender(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toBeInTheDocument();

    // Mudou de fase: outro aviso.
    fireEvent.click(screen.getByRole("button", { name: "Fechar aviso" }));
    avisar("2026-12-21T14:00:00.000Z", "em_andamento");
    tela.rerender(<AtualizacaoAgendadaBanner />);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });
});
