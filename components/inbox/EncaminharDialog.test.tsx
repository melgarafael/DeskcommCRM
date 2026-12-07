import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { EncaminharDialog } from "./EncaminharDialog";
import { conversaDeExemplo } from "./__fixtures__/conversa";

it("selects a named forwarding destination by phone even when another contact has the same name", () => {
  const { conversation } = conversaDeExemplo;
  const other = {
    ...conversation,
    id: "other-conversation",
    contact_id: "other-contact",
    contacts: { ...conversation.contacts!, id: "other-contact", phone_number: "+5511987654321" },
  };
  const choose = vi.fn();
  render(
    <EncaminharDialog
      open
      onOpenChange={vi.fn()}
      conversas={[conversation, other]}
      conversationIdAtual="source-conversation"
      enviando={false}
      onEscolher={choose}
    />,
  );

  expect(screen.getAllByRole("button", { name: "Maria" })).toHaveLength(2);
  fireEvent.change(screen.getByRole("textbox", { name: "Buscar conversa" }), {
    target: { value: "(11) 98765-4321" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Maria" }));
  expect(choose).toHaveBeenCalledWith("other-conversation");
});
