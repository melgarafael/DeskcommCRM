/**
 * A janela de 24 h vista de QUEM ENVIA SOZINHO (#7583).
 *
 * A Meta responde 200 ao texto livre fora da janela e recusa a entrega depois
 * (131047). Automação, mensagem agendada e convite de encaixe chegam ao handler
 * como `webhook_source`, que ficava fora da conferência: a linha nascia `sent` e
 * cada um deles contava o envio como feito. Aqui fica o piso do handler e a
 * mensagem agendada, que só tem esse piso. Os outros três conferem antes, nos
 * testes de cada um (`send-whatsapp`, `send-ai-message` e `encaixe-supabase`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { encaminharAgendamento, type AgendamentoParaEnvio } from "@/lib/agendamento-mensagem/envio";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";

const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "webhook_source", id: "regra-1" },
  requestId: "rule:regra-1",
};
const texto = { conversation_id: CONV, type: "text", body: "oi" } as SendMessageInput;

function conversa(provider: string, lastInboundAt: string | null) {
  return {
    id: CONV,
    organization_id: ORG,
    contact_id: CONTACT,
    channel_session_id: SESSION,
    is_group: false,
    group_chat_id: null,
    bot_silenced_until: null,
    provider_conversation_id: null,
    last_inbound_at: lastInboundAt,
    contacts: { phone_number: "+5531999998888", wa_identity: null, wa_lid: null, is_blocked: false },
    channel_sessions: {
      id: SESSION,
      organization_id: ORG,
      provider,
      waha_session_name: provider === "waha" ? "default" : null,
      status: "WORKING",
      archived_at: null,
    },
  };
}

/** A plataforma ACEITA sempre: é o 200 que fazia a linha nascer `sent`. */
function metaAceita() {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ messages: [{ id: "wamid.OK" }] }),
  });
  vi.stubEnv("META_PHONE_NUMBER_ID", "1103328999528818");
  vi.stubEnv("META_SYSTEM_USER_TOKEN", "tok");
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("handler: o piso da janela vale para envio automático", () => {
  it.each([
    ["última mensagem há 30 h", horasAtras(30)],
    ["cliente que nunca escreveu", null],
  ])("%s: recusa com janela_fechada, sem linha e sem chamar a plataforma", async (_caso, ultima) => {
    const fetch = metaAceita();
    const { supabase, capturas } = criarDubleDoHandler({ conversation: conversa("meta_cloud", ultima) });

    await expect(sendMessageHandler(supabase, ctx, texto)).rejects.toMatchObject({
      status: 422,
      code: "janela_fechada",
    });
    expect(capturas.inserts.messages).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("janela aberta: continua saindo", async () => {
    metaAceita();
    const { supabase } = criarDubleDoHandler({ conversation: conversa("meta_cloud", horasAtras(1)) });
    await expect(sendMessageHandler(supabase, ctx, texto)).resolves.toMatchObject({ status: "sent" });
  });

  it("canal por QR: a janela não existe, e o envio segue", async () => {
    const { supabase, capturas } = criarDubleDoHandler({ conversation: conversa("waha", null) });
    await sendMessageHandler(supabase, ctx, texto);
    expect(capturas.inserts.messages).toHaveLength(1);
  });

  it("EXCEÇÃO: modelo aprovado sai com a janela fechada", async () => {
    metaAceita();
    const { supabase, capturas } = criarDubleDoHandler({
      conversation: conversa("meta_cloud", null),
      templateRow: {
        name: "lembrete",
        language: "pt_BR",
        status: "APPROVED",
        contract_hash: "h",
        components: [{ type: "BODY", text: "Ola {{1}}" }],
      },
    });

    await expect(
      sendMessageHandler(supabase, ctx, {
        conversation_id: CONV,
        type: "template",
        template_name: "lembrete",
        template_language: "pt_BR",
        template_values: { "1": "Ana" },
      } as SendMessageInput),
    ).resolves.toMatchObject({ status: "sent" });
    expect(capturas.inserts.messages).toHaveLength(1);
  });
});

describe("mensagem agendada", () => {
  const agendamento: AgendamentoParaEnvio = {
    id: "55555555-5555-4555-8555-555555555555",
    organization_id: ORG,
    contact_id: CONTACT,
    channel_session_id: SESSION,
    created_by_user_id: "66666666-6666-4666-8666-666666666666",
    body: "Lembrete da sua consulta",
    // O envio real, sem abrir atendimento: o que se mede é a janela.
    conversa_do_grupo: CONV,
  };

  it("fora da janela: falha com o motivo, em vez de 'encaminhada'", async () => {
    const fetch = metaAceita();
    const { supabase, capturas } = criarDubleDoHandler({ conversation: conversa("meta_cloud", horasAtras(30)) });

    await expect(encaminharAgendamento(supabase, agendamento)).resolves.toEqual({
      desfecho: "falhou",
      motivo: "janela_fechada",
    });
    expect(capturas.inserts.messages).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("dentro da janela: encaminhada, como antes", async () => {
    metaAceita();
    const { supabase } = criarDubleDoHandler({ conversation: conversa("meta_cloud", horasAtras(1)) });
    await expect(encaminharAgendamento(supabase, agendamento)).resolves.toMatchObject({ desfecho: "encaminhada" });
  });
});
