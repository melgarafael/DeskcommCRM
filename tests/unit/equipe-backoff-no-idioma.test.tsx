/**
 * EQUIPE › ATENDIMENTO: O CAMPO DA ESPERA ENTRE TENTATIVAS FALA O IDIOMA DA TELA (#5783).
 *
 * O cartão "Modo de roteamento" mostrava o rótulo CRU "Backoff (s)" no campo
 * `backoff_seconds`, em qualquer idioma — enquanto a tela irmã (Configurações ›
 * Distribuição de atendimento) já usava a frase do dicionário. A frase
 * "Espera entre tentativas (segundos)" já existia em pt-BR e em espanhol; o que
 * faltava era passar o rótulo por `t()`.
 *
 * O caso lê o rótulo ACESSÍVEL do campo (o mesmo texto que o leitor de tela
 * anuncia) e confere que o nome antigo não aparece mais em nenhum dos dois
 * idiomas. O campo continua sendo o `backoff_seconds` do formulário.
 */
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { RoutingCard } from "@/app/app/team/_components/AttendantsClient";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("@/hooks/team/useAttendants", async (original) => ({
  ...(await original<typeof import("@/hooks/team/useAttendants")>()),
  useRoutingConfig: () => ({
    data: { data: { mode: "round_robin", max_retries: 3, backoff_seconds: 30 } },
    isLoading: false,
    isError: false,
  }),
  useUpdateRouting: () => ({ mutate: vi.fn(), isPending: false }),
}));

function noIdioma(locale: "pt-BR" | "es", children: React.ReactElement) {
  return render(createElement(IdiomaProvider, { locale, children }));
}

describe("Equipe › Atendimento: a espera entre tentativas no idioma da tela", () => {
  it("em português, o campo mostra o rótulo traduzido e não o nome antigo", () => {
    noIdioma("pt-BR", <RoutingCard canManage />);

    const campo = screen.getByLabelText("Espera entre tentativas (segundos)");
    expect(campo).toBeInTheDocument();
    expect(campo).toHaveAttribute("id", "backoff");
    expect(screen.getByRole("spinbutton", { name: "Espera entre tentativas (segundos)" }))
      .toBe(campo);
    expect(screen.queryByText("Backoff (s)")).toBeNull();
    expect(screen.queryByLabelText("Backoff (s)")).toBeNull();
  });

  it("em espanhol, o campo mostra o rótulo em espanhol e não o nome antigo", () => {
    noIdioma("es", <RoutingCard canManage />);

    const campo = screen.getByLabelText("Espera entre intentos (segundos)");
    expect(campo).toBeInTheDocument();
    expect(campo).toHaveAttribute("id", "backoff");
    expect(screen.getByRole("spinbutton", { name: "Espera entre intentos (segundos)" }))
      .toBe(campo);
    expect(screen.queryByText("Backoff (s)")).toBeNull();
    expect(screen.queryByLabelText("Backoff (s)")).toBeNull();
  });
});
