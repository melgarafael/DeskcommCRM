import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ListaDeRespostas } from "@/app/app/templates/_components/ListaDeRespostas";
import type { MessageTemplate } from "@/hooks/inbox/useMessageTemplates";

const TEMPLATES = [
  { id: "1", title: "Boas-vindas", body: "Oi {{primeiro_nome}}", shortcut: "oi", owner_user_id: null },
] as unknown as MessageTemplate[];

describe("Respostas rápidas — dica nos botões de ação (#7030)", () => {
  it("Editar e Excluir exibem `title` igual ao `aria-label`", () => {
    render(
      <ListaDeRespostas
        templates={TEMPLATES}
        grupos={[]}
        podeMover={() => true}
        onEditar={() => {}}
        onExcluir={() => {}}
        aoSoltar={() => {}}
      />,
    );

    for (const nome of ["Editar resposta rápida", "Excluir resposta rápida"]) {
      const botao = screen.getByRole("button", { name: nome });
      expect(botao.getAttribute("title")).toBe(nome);
    }
  });
});
