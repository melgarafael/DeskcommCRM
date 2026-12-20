/**
 * A MENSAGEM APAGADA PELO ATENDENTE APARECE RECOLHIDA NA CONVERSA (#6413).
 *
 * ─── O defeito, medido antes do conserto ───────────────────────────────────
 *
 * O atendente apaga uma mensagem que enviou ("apagar para todos"): no WhatsApp
 * do cliente ela some, mas no Inbox continuava em destaque, com o corpo inteiro
 * e `revoked_at` preenchido. Quando ele apagava e reenviava corrigida, a equipe
 * ficava com duas bolhas cheias lado a lado, sem saber qual delas valia.
 *
 * A linha continua no histórico (decisão de produto #3277: histórico,
 * auditoria, RGPD), e a auditoria e a exportação seguem iguais. A mudança é só
 * na conversa do Inbox: a apagada pelo atendente entra recolhida em cinza, com
 * o convite "ver" — e o conteúdo só aparece depois do clique.
 *
 * ─── O que este arquivo mede ────────────────────────────────────────────────
 *
 * (a) por padrão a bolha mostra SÓ o convite "Mensagem apagada · ver", sem o
 *     corpo e sem o marcador de quem apagou;
 * (b) clicar no convite expande o conteúdo e o marcador, dentro da mesma bolha
 *     cinza — o texto continua alcançável, não foi removido;
 * (c) CONTROLE: a apagada pelo CONTATO continua com o marcador e sem o corpo,
 *     sem ganhar o convite (o #4500 não muda).
 *
 * O texto esperado é o português porque sem provider de idioma o `t()` degrada
 * para a chave — a cobertura do espanhol é do guarda de i18n.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { MessageBubble } from "./MessageBubble";
import type { Message } from "@/lib/types/messaging";

function msg(over: Partial<Message> = {}): Message {
  return {
    id: "m1",
    organization_id: "org1",
    conversation_id: "c1",
    channel_session_id: "s1",
    contact_id: "ct1",
    external_id: null,
    type: "text",
    direction: "outbound",
    status: "sent",
    ack: null,
    error_code: null,
    error_message: null,
    body: "corpo original apagado",
    media_url: null,
    media_mime: null,
    media_size_bytes: null,
    media_storage_path: null,
    sent_via: "user",
    sent_by_user_id: null,
    sent_at: "2026-09-08T12:00:00.000Z",
    delivered_at: null,
    read_at: null,
    metadata: {},
    edited_at: null,
    revoked_at: "2026-09-08T12:05:00.000Z",
    reply_to_message_id: null,
    created_at: "2026-09-08T12:00:00.000Z",
    ...over,
  };
}

describe("MessageBubble — apagada pelo atendente recolhida (#6413)", () => {
  it("[DISCRIMINA] renderiza recolhida e expande o conteúdo ao clicar em 'ver'", async () => {
    const user = userEvent.setup();
    render(<MessageBubble message={msg()} />);

    const convite = screen.getByRole("button", { name: "Mensagem apagada · ver" });
    expect(convite).toBeInTheDocument();
    // Recolhida: nem o corpo nem o marcador de exclusão em destaque.
    expect(screen.queryByText("corpo original apagado")).not.toBeInTheDocument();
    expect(screen.queryByText("Esta mensagem foi apagada pelo atendente")).not.toBeInTheDocument();
    expect(screen.queryByText("Visível só aqui no CRM")).not.toBeInTheDocument();
    // Cinza e discreta, como a bolha apagada.
    expect(screen.getByTestId("message-bubble").className).toContain("bg-muted/60");
    expect(convite.className).toContain("text-[11px]");

    await user.click(convite);

    expect(screen.getByText("Esta mensagem foi apagada pelo atendente")).toBeInTheDocument();
    expect(screen.getByText("Visível só aqui no CRM")).toBeInTheDocument();
    expect(screen.getByText("corpo original apagado")).toBeInTheDocument();
  });

  it("CONTROLE: apagada pelo CONTATO não ganha o convite e segue sem o corpo", () => {
    render(
      <MessageBubble
        message={msg({
          direction: "inbound",
          body: "texto do cliente",
          sent_via: "external_device",
        })}
      />,
    );
    expect(screen.getByText("Esta mensagem foi apagada pelo contato")).toBeInTheDocument();
    expect(screen.queryByText("texto do cliente")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mensagem apagada · ver" })).not.toBeInTheDocument();
  });
});
