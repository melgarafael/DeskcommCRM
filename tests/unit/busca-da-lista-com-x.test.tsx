import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { InboxFiltersValue } from "@/components/inbox/InboxFilters";

/**
 * A BUSCA DA LISTA TINHA UM SÓ CAMINHO DE VOLTA: APAGAR À MÃO.
 *
 * Quem filtrava por um nome e queria reabrir a lista inteira precisava
 * selecionar o termo e apagar — gesto que ninguém adivinha e que no celular
 * custa três toques. A busca DENTRO da conversa já tinha X e Esc; a da lista
 * não tinha nenhum dos dois.
 *
 * ─── O que estes casos provam, e o que não provam ───────────────────────────
 * Provam o que a pessoa vê e o que chega ao dono do estado (`search`), que é
 * quem manda a requisição: o X só existe com texto, e tanto o X quanto o Esc
 * zeram o campo E o termo aplicado. Provam também o par de controle do Esc com
 * o campo vazio: ali a tecla não pode ser consumida nem chamar `onChange` —
 * nada de "limpar" o que já está limpo.
 *
 * NÃO provam o desenho: que o X fica dentro do campo, à direita, e que o texto
 * não passa por baixo dele. Isso é CSS, e teste de unidade não vê layout.
 */
vi.mock("@/hooks/inbox/useMinhasNaoLidas", () => ({
  useMinhasNaoLidas: () => ({ data: 0 }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
  channelLabel: () => "",
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { orgId: "org-1", role: "admin", visibility_mode: "all" } }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: () => ({ data: undefined }),
}));

const { InboxFilters } = await import("@/components/inbox/InboxFilters");

/**
 * O arnês é o `InboxLayout` em miniatura: o dono do estado é ele, e
 * `search-aplicado` é a janela para o termo que já venceu o debounce.
 */
function Arnes() {
  const [value, setValue] = useState<InboxFiltersValue>({
    tab: "all",
    search: "",
    onlyUnread: false,
  });
  return (
    <>
      <InboxFilters value={value} onChange={setValue} />
      <span data-testid="search-aplicado">{value.search}</span>
    </>
  );
}

const aplicado = () => screen.getByTestId("search-aplicado");

afterEach(cleanup);

describe("busca da lista: X e Esc para limpar", () => {
  it("o X só aparece com texto escrito", async () => {
    const user = userEvent.setup();
    render(<Arnes />);
    const campo = screen.getByLabelText("Buscar conversas");

    expect(
      screen.queryByRole("button", { name: "Limpar busca" }),
      "campo vazio já vinha com um botão de limpar",
    ).toBeNull();

    await user.type(campo, "ana");
    expect(screen.getByRole("button", { name: "Limpar busca" })).toBeTruthy();
  });

  it("o X zera o campo E a busca aplicada, na hora", async () => {
    const user = userEvent.setup();
    render(<Arnes />);
    const campo = screen.getByLabelText("Buscar conversas");

    await user.type(campo, "ana");
    await waitFor(() => expect(aplicado()).toHaveTextContent("ana"));

    await user.click(screen.getByRole("button", { name: "Limpar busca" }));

    expect(campo, "o termo continuou escrito numa busca que não vale mais").toHaveValue("");
    // Sem espera: limpar é gesto único, não digitação — não passa pelo debounce.
    expect(aplicado(), "a lista continuou filtrada depois do X").toHaveTextContent("");
    expect(
      screen.queryByRole("button", { name: "Limpar busca" }),
      "o X ficou na tela sem termo para limpar",
    ).toBeNull();
    expect(campo, "o X sumiu e levou o foco para o <body>").toHaveFocus();
  });

  it("Esc zera o campo E a busca aplicada", async () => {
    const user = userEvent.setup();
    render(<Arnes />);
    const campo = screen.getByLabelText("Buscar conversas");

    await user.type(campo, "ana");
    await waitFor(() => expect(aplicado()).toHaveTextContent("ana"));

    await user.keyboard("{Escape}");

    expect(campo).toHaveValue("");
    expect(aplicado()).toHaveTextContent("");
  });

  it("⛔ CONTROLE: Esc no campo vazio não é engolido pelo campo", async () => {
    const user = userEvent.setup();
    render(<Arnes />);
    const campo = screen.getByLabelText("Buscar conversas");

    await user.type(campo, "ana");
    await waitFor(() => expect(aplicado()).toHaveTextContent("ana"));

    await user.keyboard("{Escape}");
    await waitFor(() => expect(aplicado()).toHaveTextContent(""));

    // Campo já vazio: nada a limpar, e o campo não pode consumir a tecla —
    // quem escuta Esc acima dele (fechar a gaveta, sair do atalho) continua
    // recebendo. Só com texto escrito o gesto é nosso.
    const vistos: string[] = [];
    const escuta = (e: KeyboardEvent) => vistos.push(e.key);
    window.addEventListener("keydown", escuta);
    await user.keyboard("{Escape}");
    window.removeEventListener("keydown", escuta);

    expect(vistos, "Esc em campo vazio morreu no campo de busca").toContain("Escape");
  });
});
