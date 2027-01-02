import { describe, expect, it } from "vitest";

import { serveComoConversaDoCliente } from "@/lib/channels/conversa-do-cliente";

/**
 * #7066: a conversa de rede social sem mensagem não é "a conversa do cliente".
 * Ela nasce quando alguém abre a conversa numa conta de rede social em vez de
 * num número (#7064), e sem o endereço de quem escreveu o canal recusa o envio.
 */

const vazia = { provider_conversation_id: null, last_inbound_at: null };

describe("serveComoConversaDoCliente", () => {
  it("rede social sem mensagem não serve", () => {
    expect(serveComoConversaDoCliente({ ...vazia, channel_sessions: { provider: "zernio_social" } })).toBe(false);
  });

  it("rede social sem mensagem, com last_message_at de um envio que falhou, também não serve", () => {
    // A linha real traz last_message_at; o ajudante não olha para ele de propósito.
    const tentativa = { ...vazia, last_message_at: "2026-12-30T12:00:00.000Z", channel_sessions: { provider: "zernio_social" } };
    expect(serveComoConversaDoCliente(tentativa)).toBe(false);
  });

  it("Telegram e chat do site sem mensagem não servem", () => {
    expect(serveComoConversaDoCliente({ ...vazia, channel_sessions: { provider: "telegram" } })).toBe(false);
    expect(serveComoConversaDoCliente({ ...vazia, channel_sessions: { provider: "webchat" } })).toBe(false);
  });

  it("rede social com o endereço de quem escreveu serve, mesmo que só a empresa tenha falado pelo aplicativo", () => {
    expect(
      serveComoConversaDoCliente({ ...vazia, provider_conversation_id: "thread-1", channel_sessions: { provider: "zernio_social" } }),
    ).toBe(true);
  });

  it("conversa transferida para outra conta (endereço zerado) com mensagem recebida serve", () => {
    expect(
      serveComoConversaDoCliente({ ...vazia, last_inbound_at: "2026-12-01T10:00:00.000Z", channel_sessions: { provider: "zernio_social" } }),
    ).toBe(true);
  });

  it("WhatsApp vazio serve: por telefone dá para escrever primeiro", () => {
    for (const provider of ["waha", "meta_cloud", "zernio", "datafy", "twilio"]) {
      expect(serveComoConversaDoCliente({ ...vazia, channel_sessions: { provider } })).toBe(true);
    }
  });

  it("sem sessão lida, fica como hoje: serve", () => {
    expect(serveComoConversaDoCliente({ ...vazia, channel_sessions: null })).toBe(true);
    expect(serveComoConversaDoCliente({ ...vazia, channel_sessions: [] })).toBe(true);
  });

  it("aceita a sessão embutida como lista, como o PostgREST às vezes entrega", () => {
    expect(serveComoConversaDoCliente({ ...vazia, channel_sessions: [{ provider: "zernio_social" }] })).toBe(false);
  });
});
