/**
 * A FALA DO HUMANO PAUSA A CADÊNCIA DAQUELE CONTATO (#6430, decisão A).
 *
 * Decisão do mantenedor no CR do #6545: em vez de TRAVAR o Atendente enquanto
 * a IA conduz a retomada, quem escreve ao contato pelo CRM pausa a cadência
 * viva dele — a MESMA regra da passagem formal da IA (`ai.handoff_triggered`
 * → `paused_handoff` em `lib/followup/reactivity.ts`), inclusive a
 * `handoff_policy` do fluxo.
 *
 * A porta é o `sendMessageHandler` (a saída de TODO envio: tela, MCP, rotas de
 * reenvio/encaminhamento): a resposta pela tela (`actor.type === "user"`) e o
 * envio em nome de uma pessoa (`onBehalfOf`) pausam; a IA, a automação e o
 * sistema não pausam a própria cadência.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler, type LinhaDoDuble } from "@/tests/helpers/duble-do-handler";

let adminAtual: unknown = null;

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () =>
    adminAtual ?? { storage: { from: () => ({ createSignedUrl: vi.fn() }) } },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";
const BARE = "3EB0ABCDEF0123456789";

const input = {
  conversation_id: CONV,
  type: "text",
  body: "Oi! Vou te ajudar com o seu caso.",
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
    provider_conversation_id: null,
    last_inbound_at: "2026-11-20T09:00:00.000Z",
    contacts: {
      phone_number: null,
      wa_identity: null,
      wa_lid: null,
      is_blocked: false,
      is_personal: false,
      personal_owner_user_id: null,
    },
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

function ctxDaEquipe(role = "agent"): HandlerCtx {
  return {
    organization_id: ORG,
    actor: { type: "user", id: USER, role },
    requestId: `req-6430-${role}`,
  };
}

function cadencia(extra: LinhaDoDuble = {}): LinhaDoDuble {
  return {
    id: "enr-1",
    organization_id: ORG,
    contact_id: CONTACT,
    status: "active",
    current_node_id: "w1",
    steps_taken: 1,
    pointer_id: "ptr-1",
    next_eval_at: "2026-11-21T12:00:00.000Z",
    claimed_until: null,
    ...extra,
  };
}

beforeEach(() => {
  wahaRespondendo();
  adminAtual = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a fala do humano pausa a cadência do contato (#6430, decisão A)", () => {
  it("atendente responde a contato com cadência ativa: envia (sem trava) e a cadência vira paused_handoff", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa(),
      enrollments: [cadencia()],
      ponteiros: [{ id: "ptr-1", organization_id: ORG, handoff_policy: "pause" }],
    });
    adminAtual = duble.supabase;

    const mensagem = await sendMessageHandler(duble.supabase, ctxDaEquipe("agent"), input);

    expect(mensagem.conversation_id).toBe(CONV);
    expect(duble.capturas.inserts.messages?.length).toBeGreaterThan(0);

    // A cadência foi PAUSADA — a mesma pausa da passagem formal da IA.
    const patch = duble.capturas.patches.followup_enrollments ?? [];
    expect(patch).toHaveLength(1);
    expect(patch[0]).toMatchObject({
      status: "paused_handoff",
      next_eval_at: null,
      claimed_until: null,
    });
    expect(typeof patch[0]!.updated_at).toBe("string");

    // E a trilha idempotente da inscrição registra o motivo, com o id da fala.
    const evento = duble.capturas.inserts.followup_enrollment_events ?? [];
    expect(evento).toHaveLength(1);
    expect(evento[0]).toMatchObject({
      organization_id: ORG,
      enrollment_id: "enr-1",
      node_id: "w1",
      event_type: "handoff_paused",
    });
    expect(String(evento[0]!.idempotency_key)).toContain(`fala-humana:${mensagem.id}`);
  });

  it("a fala da IA não pausa a própria cadência (só gente da equipe pausa)", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa({ assigned_to_user_id: USER, assignee_kind: "user" }),
      enrollments: [cadencia()],
      ponteiros: [{ id: "ptr-1", organization_id: ORG, handoff_policy: "pause" }],
    });
    adminAtual = duble.supabase;

    const mensagem = await sendMessageHandler(
      duble.supabase,
      {
        organization_id: ORG,
        actor: { type: "ai_agent", id: "run-1", role: "agent" },
        requestId: "req-6430-ia",
      },
      input,
    );

    expect(mensagem.conversation_id).toBe(CONV);
    expect(duble.capturas.patches.followup_enrollments ?? []).toHaveLength(0);
    expect(duble.capturas.inserts.followup_enrollment_events ?? []).toHaveLength(0);
  });

  it("fluxo com handoff_policy 'cancel': a fala humana cancela com outcome handoff, como na passagem formal", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa(),
      enrollments: [cadencia()],
      ponteiros: [{ id: "ptr-1", organization_id: ORG, handoff_policy: "cancel" }],
    });
    adminAtual = duble.supabase;

    await sendMessageHandler(duble.supabase, ctxDaEquipe("agent"), input);

    const patch = duble.capturas.patches.followup_enrollments ?? [];
    expect(patch).toHaveLength(1);
    expect(patch[0]).toMatchObject({
      status: "cancelled",
      outcome: "handoff",
      cancel_reason: "handoff_triggered",
      next_eval_at: null,
    });
    const evento = duble.capturas.inserts.followup_enrollment_events ?? [];
    expect(evento[0]?.event_type).toBe("reactivity_handoff_cancel");
  });

  it("fluxo com handoff_policy 'allow': a cadência segue intocada, como na passagem formal", async () => {
    const duble = criarDubleDoHandler({
      conversation: conversa(),
      enrollments: [cadencia()],
      ponteiros: [{ id: "ptr-1", organization_id: ORG, handoff_policy: "allow" }],
    });
    adminAtual = duble.supabase;

    await sendMessageHandler(duble.supabase, ctxDaEquipe("agent"), input);

    expect(duble.capturas.patches.followup_enrollments ?? []).toHaveLength(0);
    expect(duble.capturas.inserts.followup_enrollment_events ?? []).toHaveLength(0);
  });
});
