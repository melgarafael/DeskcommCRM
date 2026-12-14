/**
 * EQUIPE › ATENDIMENTO: A ESPERA ENTRE TENTATIVAS TEM NOME E SEGUE O IDIOMA (#5783).
 *
 * No cartão "Modo de roteamento", o campo da espera entre tentativas se chamava
 * «Backoff (s)»: jargão, fora de `t()`, igual em qualquer idioma. Em
 * Configurações › Distribuição de atendimento o mesmo ajuste já se chama
 * «Espera entre tentativas (segundos)», com entrada no dicionário.
 *
 * O caso acha o campo pelo rótulo, como o leitor de tela o anuncia, e confere
 * que é o campo da espera (o valor vem de `backoff_seconds`).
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
    data: { data: { mode: "round_robin", max_retries: 3, backoff_seconds: 45 } },
    isLoading: false,
    isError: false,
  }),
  useUpdateRouting: () => ({ mutate: vi.fn(), isPending: false }),
}));

function noIdioma(locale: "pt-BR" | "es") {
  return render(createElement(IdiomaProvider, { locale, children: <RoutingCard canManage /> }));
}

describe("Equipe › Atendimento: espera entre tentativas no idioma da tela", () => {
  it("em português, o campo se chama como na tela de Configurações", () => {
    noIdioma("pt-BR");

    expect(screen.getByLabelText("Espera entre tentativas (segundos)")).toHaveValue(45);
    expect(screen.queryByText("Backoff (s)")).toBeNull();
  });

  it("em espanhol, o campo aparece em espanhol", () => {
    noIdioma("es");

    expect(screen.getByLabelText("Espera entre intentos (segundos)")).toHaveValue(45);
    expect(screen.queryByText("Espera entre tentativas (segundos)")).toBeNull();
    expect(screen.queryByText("Backoff (s)")).toBeNull();
  });
});
