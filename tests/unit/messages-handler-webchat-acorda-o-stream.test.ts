/**
 * A LIGAÇÃO do envio com o stream do chat no site, pelo `sendMessageHandler` (#5375).
 *
 * `fluxo-ao-vivo.test.ts` prova o canal e o stream chamando `publicarSaida` direto. Nenhum
 * caso ali passa pelo handler, então apagar a chamada no `_handler.ts` deixaria tudo verde e o
 * visitante esperando a varredura de 30 s. Aqui o envio entra pela porta de verdade:
 *  - conversa do chat no site que fica `sent` → o stream do visitante é acordado, com o tópico
 *    montado da organização do CONTEXTO, da conexão e do visitante da conversa, e nada mais;
 *  - conversa de outro canal → nada é publicado.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

const publicarSaida = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/lib/channels/webchat/saidas-ao-vivo", () => ({
  publicarSaida: (...args: unknown[]) => publicarSaida(...args),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) } }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";
const VISITANTE = "66666666-6666-4666-8666-666666666666";

function conversa(provider: "webchat" | "waha"): Record<string, unknown> {
  return {
    id: CONV,
    organization_id: ORG,
    contact_id: CONTACT,
    channel_session_id: SESSION,
    is_group: false,
    group_chat_id: null,
    provider_conversation_id: provider === "webchat" ? VISITANTE : null,
    contacts: { phone_number: "+5531999998888", wa_identity: null, is_blocked: false },
    channel_sessions: {
      provider,
      waha_session_name: provider === "waha" ? "default" : null,
      status: "WORKING",
      archived_at: null,
    },
  };
}

const ctx: HandlerCtx = { organization_id: ORG, actor: { type: "user", id: USER }, requestId: "req-1" };
const texto: SendMessageInput = { conversation_id: CONV, type: "text", body: "oi" } as SendMessageInput;

afterEach(() => {
  publicarSaida.mockClear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("envio pelo handler acorda o stream do chat no site", () => {
  it("conversa do chat no site que fica `sent` acorda o tópico do visitante, sem a mensagem", async () => {
    const { supabase } = criarDubleDoHandler({ conversation: conversa("webchat") });
    const msg = await sendMessageHandler(supabase, ctx, texto);

    expect(msg.status).toBe("sent");
    expect(publicarSaida).toHaveBeenCalledTimes(1);
    expect(publicarSaida.mock.calls[0]?.[1]).toEqual({
      organizationId: ORG,
      channelSessionId: SESSION,
      visitanteId: VISITANTE,
    });
  });

  it("conversa de outro canal não publica nada", async () => {
    vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
    vi.stubEnv("WAHA_API_KEY", "hash123");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: { _serialized: "true_x_3EB0" } }) })),
    );
    const { supabase } = criarDubleDoHandler({ conversation: conversa("waha") });
    const msg = await sendMessageHandler(supabase, ctx, texto);

    expect(msg.status).toBe("sent");
    expect(publicarSaida).not.toHaveBeenCalled();
  });
});
