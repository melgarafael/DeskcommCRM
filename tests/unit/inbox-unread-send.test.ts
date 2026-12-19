/**
 * Envio pelo CRM zera unread_count_for_assignee na conversa — mas só a resposta
 * HUMANA (tela ou "em nome de"), desde 18/12. IA e automação não marcam lida.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) } }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ctx: HandlerCtx = { organization_id: ORG, actor: { type: "user", id: USER }, requestId: "req-1" };

describe("sendMessageHandler — unread zera ao responder", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("atualiza unread_count_for_assignee = 0 junto com last_outbound_at", async () => {
    vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
    vi.stubEnv("WAHA_API_KEY", "hash123");

    const { supabase, capturas } = criarDubleDoHandler({
      conversation: {
        id: CONV,
        organization_id: ORG,
        contact_id: CONTACT,
        channel_session_id: SESSION,
        is_group: false,
        group_chat_id: null,
        contacts: { phone_number: "+5531999998888", wa_identity: null, is_blocked: false },
        channel_sessions: { provider: "waha", waha_session_name: "default", status: "WORKING", archived_at: null },
      },
    });

    await sendMessageHandler(
      supabase,
      ctx,
      { conversation_id: CONV, type: "text", body: "oi" } as SendMessageInput,
    );

    expect(capturas.patches.conversations?.at(-1)).toMatchObject({
      unread_count_for_assignee: 0,
      last_outbound_at: expect.any(String),
    });
    expect(capturas.patches.contacts?.at(-1)).toMatchObject({
      last_activity_at: expect.any(String),
    });
    // Anti-pattern nº 10 do CLAUDE.md: este handler também é chamado com o
    // client de SERVICE ROLE (agent-engine), que bypassa RLS — a escrita no
    // contato precisa filtrar a organização de fonte confiável, não só o id.
    expect(Object.fromEntries((capturas.filtros.contacts ?? []).map((f) => [f.coluna, f.valor]))).toMatchObject({
      id: expect.any(String),
      organization_id: expect.any(String),
    });
  });

  it("⭐ a resposta zera a ESPERA da Fila: `awaiting_since` = último inbound (issue #990)", async () => {
    vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
    vi.stubEnv("WAHA_API_KEY", "hash123");
    const ULTIMO_INBOUND = "2026-09-18T10:05:00.000Z";

    const { supabase, capturas } = criarDubleDoHandler({
      conversation: {
        id: CONV,
        organization_id: ORG,
        contact_id: CONTACT,
        channel_session_id: SESSION,
        is_group: false,
        group_chat_id: null,
        last_inbound_at: ULTIMO_INBOUND,
        contacts: { phone_number: "+553****8888", wa_identity: null, is_blocked: false },
        channel_sessions: { provider: "waha", waha_session_name: "default", status: "WORKING", archived_at: null },
      },
    });

    await sendMessageHandler(
      supabase,
      ctx,
      { conversation_id: CONV, type: "text", body: "oi" } as SendMessageInput,
    );

    // A régua da espera da Fila é `awaiting_since`, e a resposta humana produz o
    // MESMO valor que `fn_reply_record_receipt` grava no caminho do banco. Sem
    // estas duas linhas — a coluna no `select` e o campo no update — a conversa já
    // respondida continua contando a espera que a própria resposta encerrou: ela
    // passa na frente de quem espera de verdade na Fila e infla a média que os
    // outros clientes ouvem. Este caso vermelhece se qualquer uma das duas sair.
    expect(capturas.selects.conversations?.at(-1)).toContain("last_inbound_at");
    expect(capturas.patches.conversations?.at(-1)).toMatchObject({
      awaiting_since: ULTIMO_INBOUND,
    });
  });

  // ── 18/12: LIDA SÓ COM RESPOSTA HUMANA ──────────────────────────────────────
  // Abrir não marca mais como lida, e a resposta da IA/automação também não: a
  // conversa só perde o negrito quando GENTE responde (ou clica no botão).
  function conversaComNaoLidas() {
    return criarDubleDoHandler({
      conversation: {
        id: CONV,
        organization_id: ORG,
        contact_id: CONTACT,
        channel_session_id: SESSION,
        is_group: false,
        group_chat_id: null,
        unread_count_for_assignee: 3,
        contacts: { phone_number: "+5531999998888", wa_identity: null, is_blocked: false },
        channel_sessions: { provider: "waha", waha_session_name: "default", status: "WORKING", archived_at: null },
      },
    });
  }

  it("⭐ resposta HUMANA marca como lida (unread = 0)", async () => {
    vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
    vi.stubEnv("WAHA_API_KEY", "hash123");
    const { supabase, capturas } = conversaComNaoLidas();

    await sendMessageHandler(supabase, ctx, { conversation_id: CONV, type: "text", body: "oi" } as SendMessageInput);

    expect(capturas.patches.conversations?.at(-1)).toMatchObject({ unread_count_for_assignee: 0 });
  });

  it("⭐ envio EM NOME DE uma pessoa também é resposta humana", async () => {
    vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
    vi.stubEnv("WAHA_API_KEY", "hash123");
    const { supabase, capturas } = conversaComNaoLidas();

    await sendMessageHandler(
      supabase,
      { organization_id: ORG, actor: { type: "api_token", id: "tok-1" }, onBehalfOf: { userId: USER }, requestId: "req-3" },
      { conversation_id: CONV, type: "text", body: "oi" } as SendMessageInput,
    );

    expect(capturas.patches.conversations?.at(-1)).toMatchObject({ unread_count_for_assignee: 0 });
  });

  it("⭐ resposta da IA NÃO marca como lida", async () => {
    vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
    vi.stubEnv("WAHA_API_KEY", "hash123");
    const { supabase, capturas } = conversaComNaoLidas();

    await sendMessageHandler(
      supabase,
      { organization_id: ORG, actor: { type: "ai_agent", id: "run-1", role: "agent" }, requestId: "req-2" },
      { conversation_id: CONV, type: "text", body: "oi" } as SendMessageInput,
    );

    const patch = capturas.patches.conversations?.at(-1);
    // A saída é carimbada (a conversa sobe na lista e a espera da Fila zera)…
    expect(patch).toMatchObject({ last_outbound_at: expect.any(String) });
    // …mas o contador de não lidas fica como estava.
    expect(patch).not.toHaveProperty("unread_count_for_assignee");
  });

  it("⭐ envio de integração/automação (token sem 'em nome de') NÃO marca como lida", async () => {
    vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
    vi.stubEnv("WAHA_API_KEY", "hash123");
    const { supabase, capturas } = conversaComNaoLidas();

    await sendMessageHandler(
      supabase,
      { organization_id: ORG, actor: { type: "api_token", id: "tok-1" }, requestId: "req-4" },
      { conversation_id: CONV, type: "text", body: "oi" } as SendMessageInput,
    );

    const patch = capturas.patches.conversations?.at(-1);
    expect(patch).toMatchObject({ last_outbound_at: expect.any(String) });
    expect(patch).not.toHaveProperty("unread_count_for_assignee");
  });
});
