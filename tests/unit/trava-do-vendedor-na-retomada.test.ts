/**
 * A TRAVA DO VENDEDOR NA RETOMADA — PORTA DO ENVIO (#6430, fatia 1).
 *
 * Enquanto a IA conduz a conversa (inscrição de follow-up em `active`/
 * `waiting_reply` ou conversa devolvida ao automático), o vendedor responsável
 * — papel `agent` — só lê: o envio é recusado com 403 nomeado e NADA é
 * gravado. Gerente e administrador continuam podendo assumir e enviar. Quando
 * o cliente responde e a IA faz a passagem (`last_handoff_at` gravado e a
 * inscrição em `paused_handoff`), o vendedor volta a operar.
 *
 * A porta do CARD é provada em `app/api/v1/leads/[id]/move/route.test.ts`
 * com os mesmos dois gatilhos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import {
  CODIGO_TRAVA_DO_VENDEDOR,
  devolvidaAoAutomatico,
  MENSAGEM_TRAVA_DO_ENVIO,
} from "@/lib/atendimento/trava-do-vendedor-na-retomada";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: vi.fn() }) } }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";
const BARE = "3EB0ABCDEF0123456789";
const RETOMADA = { em: "2026-11-20T12:00:00.000Z", por: "automatica" as const };

const input = {
  conversation_id: CONV,
  type: "text",
  body: "Boa tarde! Retorno do seu caso conforme combinado.",
} as SendMessageInput;

function conversa(extra: Record<string, unknown> = {}) {
  return {
    id: CONV,
    organization_id: ORG,
    contact_id: CONTACT,
    channel_session_id: SESSION,
    is_group: false,
    group_chat_id: null,
    bot_silenced_until: null,
    assigned_to_user_id: null,
    assignee_kind: "ai",
    metadata: {},
    last_handoff_at: null,
    provider_conversation_id: null,
    last_inbound_at: "2026-11-20T09:00:00.000Z",
    contacts: { phone_number: "+553****8888", wa_identity: null, wa_lid: null, is_blocked: false },
    channel_sessions: {
      provider: "waha",
      waha_session_name: "default",
      status: "WORKING",
      archived_at: null,
      metadata: {},
    },
    ...extra,
  };
}

function wahaRespondendo() {
  vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
  vi.stubEnv("WAHA_API_KEY", "test-key");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ id: { id: BARE } }), { status: 200 })),
  );
}

function ctxComPapel(role: string): HandlerCtx {
  return {
    organization_id: ORG,
    actor: { type: "user", id: USER, role },
    requestId: `req-6430-${role}`,
  };
}

beforeEach(() => {
  wahaRespondendo();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("trava do vendedor na retomada — envio (#6430)", () => {
  it("predicado: devolvida ao automático só vale com marca viva, sem handoff e sem humano no comando", () => {
    expect(devolvidaAoAutomatico({ metadata: { ia_retomada: RETOMADA }, last_handoff_at: null })).toBe(true);
    expect(devolvidaAoAutomatico({ metadata: { ia_retomada: RETOMADA }, last_handoff_at: "2026-11-20T12:05:00.000Z" })).toBe(false);
    expect(devolvidaAoAutomatico({ metadata: {}, last_handoff_at: null })).toBe(false);
    expect(devolvidaAoAutomatico({ metadata: { ia_retomada: RETOMADA }, status: "closed", last_handoff_at: null })).toBe(false);
    expect(devolvidaAoAutomatico({ metadata: { ia_retomada: RETOMADA }, last_handoff_at: null, assignee_kind: "user", assigned_to_user_id: USER })).toBe(false);
  });

  it("vendedor (agent) com conversa devolvida ao automático: 403 nomeado e NADA gravado", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa({ metadata: { ia_retomada: RETOMADA } }),
    });

    await expect(sendMessageHandler(duble.supabase, ctxComPapel("agent"), input)).rejects.toMatchObject({
      status: 403,
      code: CODIGO_TRAVA_DO_VENDEDOR,
      message: MENSAGEM_TRAVA_DO_ENVIO,
    });
    expect(duble.capturas.inserts.messages, "nenhuma mensagem pode ter sido inserida").toHaveLength(0);
    expect(duble.mensagens).toHaveLength(0);
  });

  it("vendedor (agent) com inscrição de follow-up ativa: 403 nomeado e NADA gravado", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa(),
      enrollments: [{ id: "enr-1", organization_id: ORG, contact_id: CONTACT, status: "active" }],
    });

    await expect(sendMessageHandler(duble.supabase, ctxComPapel("agent"), input)).rejects.toMatchObject({
      status: 403,
      code: CODIGO_TRAVA_DO_VENDEDOR,
    });
    expect(duble.capturas.inserts.messages).toHaveLength(0);
  });

  it("gerente continua podendo assumir e enviar na conversa devolvida ao automático", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa({ metadata: { ia_retomada: RETOMADA } }),
    });

    const mensagem = await sendMessageHandler(duble.supabase, ctxComPapel("manager"), input);
    expect(mensagem.conversation_id).toBe(CONV);
    expect(duble.capturas.inserts.messages?.length, "o gerente enviou de verdade").toBeGreaterThan(0);
  });

  it("administrador continua podendo operar na conversa devolvida ao automático", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa({ metadata: { ia_retomada: RETOMADA } }),
    });

    const mensagem = await sendMessageHandler(duble.supabase, ctxComPapel("admin"), input);
    expect(mensagem.conversation_id).toBe(CONV);
    expect(duble.capturas.inserts.messages?.length).toBeGreaterThan(0);
  });

  it("depois da passagem (cliente respondeu, IA devolveu): o vendedor volta a enviar", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa({
        metadata: { ia_retomada: RETOMADA },
        last_handoff_at: "2026-11-20T12:05:00.000Z",
      }),
      enrollments: [{ id: "enr-1", organization_id: ORG, contact_id: CONTACT, status: "paused_handoff" }],
    });

    const mensagem = await sendMessageHandler(duble.supabase, ctxComPapel("agent"), input);
    expect(mensagem.conversation_id).toBe(CONV);
    expect(duble.capturas.inserts.messages?.length).toBeGreaterThan(0);
  });

  it("mensagem de sistema/automação não é bloqueada pela trava do vendedor", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa({ metadata: { ia_retomada: RETOMADA } }),
    });
    const ctxSistema: HandlerCtx = {
      organization_id: ORG,
      actor: { type: "webhook_source", id: "regra-1" } as HandlerCtx["actor"],
      requestId: "req-6430-sistema",
    };

    const mensagem = await sendMessageHandler(duble.supabase, ctxSistema, input);
    expect(mensagem.conversation_id).toBe(CONV);
  });
});
