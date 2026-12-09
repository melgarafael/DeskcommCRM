/**
 * Botão direito na linha do Inbox: marcar como não lida (ou como lida).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ConversationListItem } from "./ConversationListItem";
import { conversaDeExemplo } from "./__fixtures__/conversa";

function abrirMenu(unread: number, onMarcarLeitura?: (id: string, naoLida: boolean) => void) {
  const conversation = { ...conversaDeExemplo.conversation, unread_count_for_assignee: unread };
  const { container } = render(
    <ConversationListItem
      conversation={conversation}
      {...conversaDeExemplo.props}
      onMarcarLeitura={onMarcarLeitura}
    />,
  );
  const linha = container.querySelector("[data-conversation-id]") as HTMLElement;
  // `false` quando alguém chamou preventDefault: o menu do navegador não abre.
  const deixouOMenuDoNavegador = fireEvent.contextMenu(linha);
  return { id: conversation.id, deixouOMenuDoNavegador };
}

describe("ConversationListItem — botão direito", () => {
  it("conversa lida oferece marcar como não lida", async () => {
    const marcar = vi.fn();
    const { id } = abrirMenu(0, marcar);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Marcar como não lida" }));
    expect(marcar).toHaveBeenCalledWith(id, true);
  });

  it("conversa não lida oferece marcar como lida", async () => {
    const marcar = vi.fn();
    const { id } = abrirMenu(3, marcar);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Marcar como lida" }));
    expect(marcar).toHaveBeenCalledWith(id, false);
  });

  it("no dedo, segurar a linha continua sendo a seleção e não abre o menu", () => {
    const { container } = render(
      <ConversationListItem
        conversation={conversaDeExemplo.conversation}
        {...conversaDeExemplo.props}
        onMarcarLeitura={vi.fn()}
        onToqueLongo={vi.fn()}
      />,
    );
    const linha = container.querySelector("[data-conversation-id]") as HTMLElement;
    fireEvent.pointerDown(linha, { pointerType: "touch" });
    fireEvent.contextMenu(linha);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("sem permissão de agir, o menu do navegador segue como era", () => {
    const { deixouOMenuDoNavegador } = abrirMenu(0);
    expect(deixouOMenuDoNavegador).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
