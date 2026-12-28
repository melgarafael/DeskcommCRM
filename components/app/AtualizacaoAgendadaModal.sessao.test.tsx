// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AtualizacaoAgendadaModal, CHAVE_DO_MODAL_VISTO } from "./AtualizacaoAgendadaModal";

/**
 * A memória do "já vi" é do NAVEGADOR (sessionStorage), por horário.
 * Complementa `AtualizacaoAgendadaModal.test.tsx` nas bordas do armazenamento.
 */

const estado = vi.hoisted(() => ({
  data: null as { aviso: { inicio_previsto: string; fase: string } | null } | null,
}));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/system/useAtualizacaoAgendada", () => ({
  useAtualizacaoAgendada: () => ({ data: estado.data, isError: false, isPaused: false }),
}));

const INICIO = "2026-12-20T15:00:00.000Z";
const OUTRO_INICIO = "2026-12-21T15:00:00.000Z";

beforeEach(() => {
  window.sessionStorage.clear();
  estado.data = { aviso: { inicio_previsto: INICIO, fase: "agendada" } };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("modal da atualização agendada — memória da sessão", () => {
  it("grava o horário visto na chave combinada, não um 'sim' genérico", async () => {
    render(<AtualizacaoAgendadaModal suporte={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Entendi" }));
    expect(window.sessionStorage.getItem(CHAVE_DO_MODAL_VISTO)).toBe(INICIO);
  });

  it("uma sessão nova (armazenamento vazio) volta a mostrar o mesmo horário", async () => {
    const primeira = render(<AtualizacaoAgendadaModal suporte={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Entendi" }));
    primeira.unmount();
    window.sessionStorage.clear(); // aba nova = sessão nova
    render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("um 'visto' de OUTRO horário não cala o aviso deste", async () => {
    window.sessionStorage.setItem(CHAVE_DO_MODAL_VISTO, OUTRO_INICIO);
    render(<AtualizacaoAgendadaModal suporte={false} />);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("armazenamento que lança (modo privado, cookies bloqueados): abre, e fechar funciona na memória", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    render(<AtualizacaoAgendadaModal suporte={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Entendi" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
