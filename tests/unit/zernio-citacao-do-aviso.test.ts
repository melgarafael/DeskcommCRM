import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A resposta citando o aviso de caso (#5257) no canal intermediado: o id citado
 * tem de chegar a quem casa a citação com a entrega do aviso.
 */

const mocks = vi.hoisted(() => ({ consumir: vi.fn() }));

vi.mock("@/lib/escalacao/resposta-whatsapp-ao-caso", () => ({
  consumirRespostaDoSuporteNoWhatsApp: mocks.consumir,
}));

import { ingestZernioInbound } from "@/lib/channels/zernio/ingest";

const evento = (over: Record<string, unknown> = {}, msg: Record<string, unknown> = {}) => ({
  event: "message.received",
  account: { id: "conta-1" },
  message: {
    id: "m_1",
    conversationId: "thread-1",
    platform: "whatsapp",
    platformMessageId: "wamid.RESPOSTA",
    direction: "incoming",
    text: "Pode vir amanhã",
    attachments: [],
    sender: { phoneNumber: "+595991733685" },
    ...msg,
  },
  ...over,
});

const citacao = { metadata: { quotedMessageId: "wamid.AVISO" } };

// A função de resposta devolve `true` e a ingestão para ali: nada toca o banco.
async function entradaDoCaso(payload: unknown) {
  await ingestZernioInbound({} as never, {
    organizationId: "org-1",
    channelSessionId: "sessao-1",
    payload,
  });
  expect(mocks.consumir).toHaveBeenCalledTimes(1);
  return mocks.consumir.mock.calls[0]![1];
}

describe("ingestão Zernio repassa a citação do aviso", () => {
  beforeEach(() => {
    mocks.consumir.mockReset().mockResolvedValue(true);
  });

  it("entrada citando: passa o id citado", async () => {
    expect(await entradaDoCaso(evento(citacao))).toMatchObject({
      direction: "inbound",
      externalId: "wamid.RESPOSTA",
      citacao: { idsDoAviso: ["wamid.AVISO"] },
    });
  });

  it("entrada sem citação: passa null", async () => {
    expect(await entradaDoCaso(evento())).toMatchObject({ citacao: null });
  });

  it("saída citando não leva citação", async () => {
    const saida = evento(
      { event: "message.sent", conversation: { participantId: "595991733685" }, ...citacao },
      { direction: "outgoing" },
    );
    expect(await entradaDoCaso(saida)).toMatchObject({ direction: "outbound", citacao: null });
  });
});
