/**
 * PAINEL DA PLATAFORMA › AUDITORIA: OS FILTROS "AÇÕES" E "ATOR (ID DO USUÁRIO)"
 * SEGUEM O IDIOMA (#5640).
 *
 * O rótulo do multi-select de ações e o placeholder do campo de ator estavam
 * escritos direto no JSX, em inglês ("Actions" e "Actor (user ID)"), enquanto os
 * campos vizinhos já passavam por `t()`. Um filtro que fala inglês no meio de
 * uma tela em português ou espanhol lê-se como peça de outro produto.
 *
 * O caso monta o componente com filtros e empresas vazios dentro do
 * `IdiomaProvider` nos três idiomas e confere o rótulo do botão e o placeholder
 * do campo. O último caso prova que só o TEXTO mudou: abrir o popover, escolher
 * uma ação e digitar um ator continua chamando `onChange` com `actions` e
 * `actor_user_id` — a forma do filtro não foi tocada.
 */
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { AuditFiltersAdmin } from "@/components/admin/audit/AuditFiltersAdmin";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

function montar(locale: "pt-BR" | "en" | "es") {
  const onChange = vi.fn();
  render(
    createElement(IdiomaProvider, {
      locale,
      children: createElement(AuditFiltersAdmin, { filters: {}, onChange, tenants: [] }),
    }),
  );
  return onChange;
}

afterEach(cleanup);

describe("Auditoria da plataforma › filtros Ações e Ator", () => {
  it("em português, o filtro e o campo de ator aparecem em português", () => {
    montar("pt-BR");
    expect(screen.getByRole("button", { name: "Ações" })).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Ator (ID do usuário)")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
    expect(screen.queryByPlaceholderText("Actor (user ID)")).toBeNull();
  });

  it("em inglês, o filtro e o campo de ator aparecem em inglês", () => {
    montar("en");
    expect(screen.getByRole("button", { name: "Actions" })).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Actor (user ID)")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ações" })).toBeNull();
    expect(screen.queryByPlaceholderText("Ator (ID do usuário)")).toBeNull();
  });

  it("em espanhol, o filtro e o campo de ator aparecem em espanhol", () => {
    montar("es");
    expect(screen.getByRole("button", { name: "Acciones" })).toBeInTheDocument();
    // "Ator" é a palavra PORTUGUESA: o dicionário já traduz "Ator" como "Actor",
    // e o campo não pode aparecer meio em espanhol e meio em português.
    expect(screen.getByPlaceholderText("Actor (ID de usuario)")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
    expect(screen.queryByPlaceholderText("Actor (user ID)")).toBeNull();
    expect(screen.queryByPlaceholderText("Ator (ID de usuario)")).toBeNull();
  });

  it("o texto mudou, mas o filtro continua disparando actions e actor_user_id", async () => {
    const onChange = montar("pt-BR");

    fireEvent.click(screen.getByRole("button", { name: "Ações" }));
    fireEvent.click(await screen.findByRole("button", { name: "amigo.configured" }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ actions: ["amigo.configured"] }),
    );

    fireEvent.change(screen.getByPlaceholderText("Ator (ID do usuário)"), {
      target: { value: "user-123" },
    });
    await waitFor(
      () =>
        expect(onChange).toHaveBeenLastCalledWith(
          expect.objectContaining({ actor_user_id: "user-123" }),
        ),
      { timeout: 2_000 },
    );
  });
});
