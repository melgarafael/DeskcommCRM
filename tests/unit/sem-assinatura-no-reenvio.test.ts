/**
 * A MENSAGEM ENVIADA SEM ASSINATURA SAI DE NOVO SEM ELA (#6541).
 *
 * O atendente pode mandar uma mensagem sem o `*Nome*` da assinatura (chave Pix,
 * cupom, código de rastreio). A escolha fica gravada na linha
 * (`metadata.sem_assinatura`), e os dois caminhos que mandam DE NOVO a mesma
 * linha precisam respeitá-la: o botão de reenviar (`POST /messages/{id}/retry`)
 * e a nova tentativa automática depois que o canal pediu para desacelerar
 * (`tratarReenvioDesacelerado`). Os dois remontam o envio a partir da linha e
 * chamam o handler com ator humano — sem repassar a escolha, o handler assinava
 * pela configuração da organização.
 *
 * O handler de envio aqui é o REAL, com o dublê de banco compartilhado e a
 * assinatura dos atendentes LIGADA; o que se mede é o texto no corpo do
 * `sendText` do WAHA — o que o cliente vê.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { limparMemoCheckExists } from "@/lib/waha/resolve-contact-whatsapp-id";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

const ORG = "11111111-1111-4111-8111-111111111111";
const MENSAGEM = "22222222-2222-4222-8222-222222222222";
const CONV = "33333333-3333-4333-8333-333333333333";
const SESSAO = "55555555-5555-4555-8555-555555555555";
const CONTATO = "66666666-6666-4666-8666-666666666666";
const USUARIO = "77777777-7777-4777-8777-777777777777";
const WAHA_BASE = "http://localhost:3030";
const CUPOM = "CUPOM-ABC-123";
const ASSINA_HUMANOS = { assinatura_mensagens: { humanos: true, ia: false, nome_ia: "Assistente" } };

const estado = vi.hoisted(() => ({ banco: null as unknown }));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "77777777-7777-4777-8777-777777777777", idioma: "pt-BR" },
    org: { orgId: "11111111-1111-4111-8111-111111111111", role: "agent" },
  }),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, limit: 20, count: 1, window_sec: 60 }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => estado.banco }));
vi.mock("@/lib/users/nome-do-atendente", () => ({
  nomesDosAtendentes: async () => new Map([["77777777-7777-4777-8777-777777777777", "nadine souza"]]),
}));

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { POST } from "@/app/api/v1/messages/[id]/retry/route";
import { ESPERA_PADRAO_MS, tratarReenvioDesacelerado } from "@/lib/messaging/reenvio-desacelerado.handler";
import { EVENTO_REENVIO_DESACELERADO } from "@/lib/messaging/reenvio-desacelerado";

function conversaRow() {
  return {
    id: CONV,
    organization_id: ORG,
    contact_id: CONTATO,
    channel_session_id: SESSAO,
    is_group: false,
    group_chat_id: null,
    contacts: { phone_number: "+5531999998888", wa_identity: null, wa_lid: null, is_blocked: false },
    channel_sessions: {
      provider: "waha",
      waha_session_name: "default",
      status: "WORKING",
      archived_at: null,
    },
  };
}

/** O texto que o atendente mandou pelo Inbox. */
function textoEnviado(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: MENSAGEM,
    organization_id: ORG,
    conversation_id: CONV,
    contact_id: CONTATO,
    external_id: null,
    direction: "outbound",
    type: "text",
    body: CUPOM,
    media_url: null,
    media_storage_path: null,
    media_mime: null,
    media_size_bytes: null,
    reply_to_message_id: null,
    sent_via: "user",
    sent_by_user_id: USUARIO,
    sent_at: "2026-12-19T10:00:00.000Z",
    created_at: "2026-12-19T10:00:00.000Z",
    updated_at: "2026-12-19T10:00:00.123456+00:00",
    ...over,
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv("WAHA_API_BASE_URL", WAHA_BASE);
  vi.stubEnv("WAHA_API_KEY", "hash123");
  fetchMock = vi.fn(async (url: string | URL, _init?: RequestInit) =>
    Response.json(
      String(url).includes("/api/contacts/check-exists")
        ? { numberExists: true, chatId: "5531999998888@c.us" }
        : { id: "true_5531999998888@c.us_3EB0AAAA" },
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  limparMemoCheckExists();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** O texto no corpo do `sendText` do WAHA: o que o cliente lê no WhatsApp. */
function textoNoWhatsApp(): string | undefined {
  const envio = fetchMock.mock.calls.find(([url]) => String(url) === `${WAHA_BASE}/api/sendText`);
  if (!envio) return undefined;
  return (JSON.parse(String((envio[1] as RequestInit).body)) as { text?: string }).text;
}

// ─── botão de reenviar ──────────────────────────────────────────────────────

async function reenviar(metadata: Record<string, unknown>) {
  const { supabase } = criarDubleDoHandler({
    conversation: conversaRow(),
    organizacao: { settings: ASSINA_HUMANOS, status: "active" },
    mensagensIniciais: [
      textoEnviado({ status: "failed", error_code: "channel_disabled", error_message: "Canal desativado", metadata }),
    ],
  });
  estado.banco = supabase;
  const res = await POST(
    new NextRequest(`http://localhost/api/v1/messages/${MENSAGEM}/retry`, { method: "POST", body: "{}" }),
    { params: Promise.resolve({ id: MENSAGEM }) },
  );
  return { status: res.status, texto: textoNoWhatsApp() };
}

describe("botão de reenviar: a mensagem sem assinatura sai de novo sem ela (#6541)", () => {
  it("linha marcada: o cliente recebe o cupom puro", async () => {
    const { status, texto } = await reenviar({ sem_assinatura: true });

    expect(status).toBe(200);
    expect(texto).toBe(CUPOM);
    // Sabotagem: tirar o `sem_assinatura` do input do retry devolve
    // `*Nadine Souza*\nCUPOM-ABC-123`, e este caso fica vermelho.
  });

  it("linha sem a marca: o reenvio continua assinado, como antes", async () => {
    const { status, texto } = await reenviar({});

    expect(status).toBe(200);
    expect(texto).toBe(`*Nadine Souza*\n${CUPOM}`);
  });
});

// ─── reenvio desacelerado ───────────────────────────────────────────────────

const CRIADO = Date.parse("2026-12-19T10:00:00Z");

function evento(): EventRow {
  return {
    id: "ev-1",
    organization_id: ORG,
    event_type: EVENTO_REENVIO_DESACELERADO,
    entity_kind: "message",
    entity_id: MENSAGEM,
    payload: { message_id: MENSAGEM, queued_reason: "zernio_throttled", espera_ms: null },
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: new Date(CRIADO).toISOString(),
  } as unknown as EventRow;
}

/** O banco do CONSUMIDOR — o mesmo desenho de `reenvio-leva-nome-do-arquivo.test.ts`. */
function bancoDoConsumidor(linha: Record<string, unknown>): SupabaseClient {
  const from = () => {
    let patch: Record<string, unknown> | null = null;
    let daFila = false;
    const exec = () => {
      if (patch) {
        Object.assign(linha, patch, { updated_at: "v2" });
        return { data: { id: linha.id, updated_at: linha.updated_at }, error: null };
      }
      return { data: daFila ? [] : structuredClone(linha), error: null };
    };
    const cadeia: Record<string, unknown> = {
      select: () => cadeia,
      update: (p: Record<string, unknown>) => ((patch = p), cadeia),
      eq: (coluna: string) => ((daFila ||= coluna === "conversation_id"), cadeia),
      neq: () => cadeia,
      lt: () => cadeia,
      gt: () => cadeia,
      limit: () => cadeia,
      maybeSingle: async () => exec(),
      then: (ok: (v: unknown) => unknown) => Promise.resolve(ok(exec())),
    };
    return cadeia;
  };
  return { from } as unknown as SupabaseClient;
}

async function reenvioDesacelerado(metadata: Record<string, unknown>) {
  const { supabase } = criarDubleDoHandler({
    conversation: conversaRow(),
    organizacao: { settings: ASSINA_HUMANOS, status: "active" },
  });
  const linha = textoEnviado({
    status: "queued",
    metadata: { queued_reason: "zernio_throttled", ...metadata },
  });
  const r = await tratarReenvioDesacelerado(evento(), {
    admin: bancoDoConsumidor(linha),
    agora: () => CRIADO + ESPERA_PADRAO_MS,
    enviar: (_admin: SupabaseClient, ctx: HandlerCtx, corpo) => sendMessageHandler(supabase, ctx, corpo),
  });
  return { resultado: r, texto: textoNoWhatsApp() };
}

describe("reenvio desacelerado: a mensagem sem assinatura sai de novo sem ela (#6541)", () => {
  it("linha marcada: o cliente recebe o cupom puro", async () => {
    const { resultado, texto } = await reenvioDesacelerado({ sem_assinatura: true });

    expect(resultado).toMatchObject({ status: "ok", detail: "reenvio_sent" });
    expect(texto).toBe(CUPOM);
    // Sabotagem: tirar `...semAssinatura` de `corpoDoReenvio` devolve
    // `*Nadine Souza*\nCUPOM-ABC-123`, e este caso fica vermelho.
  });

  it("linha sem a marca: a nova tentativa continua assinada, como antes", async () => {
    const { resultado, texto } = await reenvioDesacelerado({});

    expect(resultado).toMatchObject({ status: "ok", detail: "reenvio_sent" });
    expect(texto).toBe(`*Nadine Souza*\n${CUPOM}`);
  });
});
