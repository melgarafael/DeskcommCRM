import { describe, expect, it } from "vitest";

import { parseMetaWebhook, type MetaWebhookEnvelope } from "@/lib/channels/meta/webhook";

const COMPROMISSO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function envelopeComMensagem(mensagem: Record<string, unknown>): MetaWebhookEnvelope {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba-1",
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: "numero-1" },
              contacts: [{ wa_id: "5531999999999", profile: { name: "Cliente" } }],
              messages: [
                {
                  id: "wamid-1",
                  from: "5531999999999",
                  timestamp: "1766000000",
                  ...mensagem,
                },
              ],
            },
          },
        ],
      },
    ],
  } as MetaWebhookEnvelope;
}

describe("webhook da Meta · payload do botão de presença (#5147)", () => {
  it("lê o payload de botão de modelo no formato do lembrete, sem perder o rótulo", () => {
    const eventos = parseMetaWebhook(
      envelopeComMensagem({
        type: "button",
        button: {
          text: "Confirmo",
          payload: `agenda:presenca:${COMPROMISSO}:sim`,
        },
      }),
    );

    expect(eventos).toHaveLength(1);
    const evento = eventos[0];
    expect(evento?.kind).toBe("inbound_message");
    if (evento?.kind !== "inbound_message") return;
    expect(evento.text).toBe("Confirmo");
    expect(evento.buttonPayload).toBe(`agenda:presenca:${COMPROMISSO}:sim`);
  });

  it("lê o payload de resposta interativa (button_reply.id)", () => {
    const eventos = parseMetaWebhook(
      envelopeComMensagem({
        type: "interactive",
        interactive: {
          type: "button_reply",
          button_reply: {
            id: `agenda:presenca:${COMPROMISSO}:nao`,
            title: "Não vou poder ir",
          },
        },
      }),
    );

    const evento = eventos[0];
    expect(evento?.kind).toBe("inbound_message");
    if (evento?.kind !== "inbound_message") return;
    expect(evento.text).toBe("Não vou poder ir");
    expect(evento.buttonPayload).toBe(`agenda:presenca:${COMPROMISSO}:nao`);
  });

  it("não marca buttonPayload para payload de outro fluxo", () => {
    const eventos = parseMetaWebhook(
      envelopeComMensagem({
        type: "button",
        button: { text: "Ver pedido", payload: "pedido_123" },
      }),
    );

    const evento = eventos[0];
    expect(evento?.kind).toBe("inbound_message");
    if (evento?.kind !== "inbound_message") return;
    expect(evento.text).toBe("Ver pedido");
    expect(evento.buttonPayload).toBeUndefined();
  });
});
