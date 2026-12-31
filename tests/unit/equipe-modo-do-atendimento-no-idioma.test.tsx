/**
 * EQUIPE › ATENDIMENTO: AS OPÇÕES DO MODO DE ROTEAMENTO SEGUEM O IDIOMA (#5625).
 *
 * O cartão "Modo de roteamento" da aba Atendimento monta as opções a partir da
 * constante MODE_LABELS, em português, e as renderizava cruas. Na tela em
 * espanhol o seletor continuava dizendo "Manual (atendente puxa da fila)",
 * enquanto o resto do cartão já vinha do dicionário.
 *
 * As três frases já têm entrada em espanhol no dicionário; o que faltava era
 * passar a opção por `t()`. O caso abre o seletor e lê o nome ACESSÍVEL de cada
 * opção — é o mesmo texto que o leitor de tela anuncia. O controle em português
 * fica junto: as frases de antes não podem mudar.
 */
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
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

// O jsdom não implementa as capturas de ponteiro que o Radix Select usa para
// abrir; sem elas o clique no gatilho não abre a lista (o teste falharia por
// "não achou a opção", não por estar em português).
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

function noIdioma(locale: "pt-BR" | "es", children: React.ReactElement) {
  return render(createElement(IdiomaProvider, { locale, children }));
}

async function abrirSeletor(locale: "pt-BR" | "es") {
  noIdioma(locale, <RoutingCard canManage />);
  await userEvent.click(
    screen.getByRole("combobox", {
      name: locale === "es" ? "Modo de enrutamiento" : "Modo de roteamento",
    }),
  );
}

describe("Equipe › Atendimento: modos de roteamento no idioma da tela", () => {
  it("em espanhol, as três opções do seletor de modo aparecem em espanhol", async () => {
    await abrirSeletor("es");

    expect(
      await screen.findByRole("option", { name: "Manual (el asesor toma de la cola)" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Manual (atendente puxa da fila)" }),
    ).toBeNull();
    expect(
      screen.getByRole("option", { name: "Rotación (distribución automática)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Menor carga (quien tiene menos conversaciones)" }),
    ).toBeInTheDocument();
  });

  it("em português, as três opções seguem as frases de antes", async () => {
    await abrirSeletor("pt-BR");

    expect(
      await screen.findByRole("option", { name: "Manual (atendente puxa da fila)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Rodízio (distribui automático)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Menor carga (quem tem menos conversas na mão)" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Manual (el asesor toma de la cola)" }),
    ).toBeNull();
  });
});