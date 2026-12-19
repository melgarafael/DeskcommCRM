/**
 * A24 — O DETALHE DA IMPORTAÇÃO TEM "DESFAZER IMPORTAÇÃO" SÓ PARA O ADMINISTRADOR.
 *
 * O botão abre a PRÉVIA (GET, que não apaga) e só o botão de confirmação dispara o POST.
 * Gerente e atendente não veem o botão; lote já desfeito mostra "Importação desfeita".
 */
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const auth = vi.hoisted(() => ({ role: "admin" }));
const lote = vi.hoisted(() => ({ undone_at: null as string | null }));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "u-1", is_platform_admin: false, support: false },
    activeOrg: { id: "o-1", role: auth.role },
  }),
}));

import { ImportDetailClient } from "@/app/app/imports/[id]/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const chamadas: Array<{ url: string; metodo: string }> = [];

function montar() {
  return render(
    createElement(IdiomaProvider, { locale: "pt-BR", children: <ImportDetailClient id="b-1" /> }),
  );
}

beforeEach(() => {
  auth.role = "admin";
  lote.undone_at = null;
  chamadas.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string }) => {
      chamadas.push({ url, metodo: init?.method ?? "GET" });
      if (url.includes("/undo")) {
        return {
          ok: true,
          json: async () => ({
            data: {
              apagaria: { contatos: 3, pessoas: 2, empresas: 1 },
              mantidos: [{ tipo: "empresa", id: "e1", motivo: "ja_existia" }],
              apagados: { contatos: 3, pessoas: 2, empresas: 1 },
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: {
            batch: {
              id: "b-1",
              filename: "planilha.csv",
              status: "completed",
              successful_rows: 6,
              conflict_rows: 0,
              failed_rows: 0,
              undone_at: lote.undone_at,
            },
            rows: [],
          },
          meta: { total: 0 },
        }),
      };
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Desfazer importação na tela", () => {
  it("o administrador vê a prévia antes de confirmar, e só a confirmação apaga", async () => {
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Desfazer importação" }));
    expect(await screen.findByText(/3 contatos/)).toBeInTheDocument();
    expect(screen.getByText(/já existia antes desta importação/)).toBeInTheDocument();
    expect(chamadas.filter((c) => c.url.includes("/undo")).map((c) => c.metodo)).toEqual(["GET"]);

    const botoes = screen.getAllByRole("button", { name: "Desfazer importação" });
    fireEvent.click(botoes[botoes.length - 1]!);
    await waitFor(() =>
      expect(chamadas.filter((c) => c.url.includes("/undo")).map((c) => c.metodo)).toEqual([
        "GET",
        "POST",
      ]),
    );
  });

  it.each(["manager", "agent", "viewer"])("%s não vê o botão", async (papel) => {
    auth.role = papel;
    montar();
    await screen.findByText("planilha.csv");
    expect(screen.queryByRole("button", { name: "Desfazer importação" })).toBeNull();
  });

  it("lote já desfeito mostra o aviso e não oferece o botão", async () => {
    lote.undone_at = "2026-12-19T12:00:00.000Z";
    montar();
    expect(await screen.findByText("Importação desfeita")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desfazer importação" })).toBeNull();
  });
});
