import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Tipos só: o módulo é dublado no `vi.mock` abaixo (que é hoisted). */
import type * as ModuloDeTranscodificacao from "@/lib/messaging/media/voice-transcode";

/**
 * O ENVIO POR URL CONVERTE O ÁUDIO NO CANAL `opus-only` (#3266).
 *
 * Este arquivo mede o HANDLER, não a função pura: o defeito da issue não estava
 * na conversão (ela já existia no upload do Inbox), estava em NINGUÉM chamá-la
 * no caminho de `media_url`. Uma suíte só do módulo ficaria verde com o handler
 * de volta ao defeito.
 *
 * O que se lê aqui é o CORPO que sai para o canal:
 *
 *   - `zernio` + `.mp3` por URL → `attachmentUrl` é a URL ASSINADA do objeto
 *     convertido no Storage, e o `upload` recebeu `audio/ogg;codecs=opus`;
 *   - `zernio` + `.ogg` → a URL original segue, sem download nem upload (o
 *     caminho curto não reescreve bytes);
 *   - `waha` (que converte no transporte) → nada de conversão nossa;
 *   - imagem/vídeo/documento continuam levando a LEGENDA — a régua do adapter
 *     não mudou junto (a legenda só sai do áudio);
 *   - URL que responde 404 → envio `failed` com `audio_url_indisponivel` e
 *     NENHUM POST para o canal.
 *
 * `transcodificarNotaDeVoz` entra dublado (o job de unidade não tem ffmpeg,
 * como em `tests/unit/voice-transcode.test.ts`); o resto do caminho é o real.
 */

const uploads = vi.hoisted(() => [] as { path: string; bytes: Buffer; contentType: string }[]);

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: {
      from: () => ({
        createSignedUrl: async (path: string) => ({
          data: { signedUrl: `https://storage.local/object/sign/whatsapp-media/${path}?token=t` },
          error: null,
        }),
        upload: async (path: string, bytes: Buffer, opcoes: { contentType: string }) => {
          uploads.push({ path, bytes, contentType: opcoes.contentType });
          return { data: { path }, error: null };
        },
      }),
    },
    from: (tabela: string) => {
      if (tabela === "messages") return ultimoDubleDoHandler().from(tabela);
      const alvo: Record<string, unknown> = {
        maybeSingle: async () => ({ data: null, error: null }),
      };
      alvo.select = () => alvo;
      alvo.eq = () => alvo;
      alvo.is = () => alvo;
      return alvo;
    },
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

/** O conversor real exige ffmpeg; devolve ogg/opus como o de produção. */
vi.mock("@/lib/messaging/media/voice-transcode", async (importarOriginal) => {
  const real = await importarOriginal<typeof ModuloDeTranscodificacao>();
  return {
    ...real,
    transcodificarNotaDeVoz: vi.fn(async (entrada: { buffer: Buffer; mime: string; notaDeVoz?: boolean }) =>
      entrada.notaDeVoz
        ? { buffer: Buffer.from("ogg-opus-convertido"), mime: "audio/ogg;codecs=opus", convertido: true }
        : { buffer: entrada.buffer, mime: entrada.mime, convertido: false },
    ),
  };
});

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { VOICE_MIME } from "@/lib/messaging/media/voice-constants";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler, ultimoDubleDoHandler } from "@/tests/helpers/duble-do-handler";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";
const THREAD = "6a3580f68fcd5b3a5b946bf8";

/**
 * URL ASSINADA do próprio Storage: é a única que passa pela guarda anti-SSRF
 * sem tocar DNS (`url-de-midia-externa.ts`). É também o formato que o
 * `media_url` da proposta comercial usa — e o último segmento dá a extensão
 * que a régua lê quando o chamador não manda `media_mime`.
 */
function urlAssinada(nome: string): string {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://test-placeholder.invalid";
  return `${base}/storage/v1/object/sign/whatsapp-media/${nome}`;
}

const MP3_POR_URL = urlAssinada("nota-da-url.mp3");
const OGG_POR_URL = urlAssinada("nota-da-url.ogg");

function plano(provider: "zernio" | "waha", extra: Record<string, unknown> = {}) {
  return {
    id: CONV,
    organization_id: ORG,
    contact_id: CONTACT,
    channel_session_id: SESSION,
    is_group: false,
    group_chat_id: null,
    provider_conversation_id: THREAD,
    contacts: {
      phone_number: "+595****3685",
      wa_identity: null,
      wa_lid: "999888",
      is_blocked: false,
    },
    channel_sessions: {
      provider,
      waha_session_name: "default",
      meta_phone_number_id: null,
      zernio_account_id: "acc-1",
      status: "WORKING",
      archived_at: null,
    },
    ...extra,
  };
}

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: USER },
  requestId: "req-3266",
};

function envio(over: Partial<SendMessageInput> = {}): SendMessageInput {
  return {
    conversation_id: CONV,
    type: "audio",
    media_url: MP3_POR_URL,
    media_mime: "audio/mpeg",
    body: "olha o áudio",
    ...over,
  } as SendMessageInput;
}

/**
 * Dublê de `fetch` que serve DOIS papéis no mesmo caso: o download da mídia
 * externa (antes do envelope) e o POST para o canal. O download só aceita a URL
 * de mídia; o envio só aceita a URL do provider — trocar um pelo outro faria o
 * caso passar por engano.
 */
function fetchDoEnvio(opcoes: { download?: () => Response | Promise<Response> } = {}) {
  return vi.fn(async (url: string) => {
    if (url === MP3_POR_URL || url === OGG_POR_URL) {
      if (opcoes.download) return opcoes.download();
      return new Response(Buffer.from("bytes-do-mp3"), { status: 200 });
    }
    // O envio do provedor intermediado vai pela API v2 (`POST /v2/messages`,
    // a thread no corpo e o `messageId` na raiz da resposta).
    if (url.includes("/v2/messages")) {
      return Response.json({ messageId: "wamid.TESTE", conversationId: THREAD });
    }
    if (url.includes("/api/sendVoice")) {
      return Response.json({ id: "VOZ1" });
    }
    if (url.includes("/api/sendFile")) {
      return Response.json({ id: "ARQ1" });
    }
    throw new Error(`fetch inesperado: ${url}`);
  });
}

function corpoPara(fetchMock: { mock: { calls: unknown[][] } }, trecho: string): Record<string, unknown> {
  const chamada = fetchMock.mock.calls.find((c) => String(c[0] ?? "").includes(trecho));
  expect(chamada, `chamada para ${trecho}`).toBeTruthy();
  return JSON.parse(String((chamada?.[1] as RequestInit | undefined)?.body ?? "{}")) as Record<string, unknown>;
}

beforeEach(() => {
  uploads.length = 0;
  vi.stubEnv("ZERNIO_ACCOUNT_ID", "acc-1");
  vi.stubEnv("ZERNIO_API_KEY", "sk_test");
  vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
  vi.stubEnv("WAHA_API_KEY", "hash123");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("áudio por URL num canal opus-only (#3266)", () => {
  it("mp3 vira ogg/opus no Storage e o canal recebe a URL ASSINADA, sem legenda", async () => {
    const fetchMock = fetchDoEnvio();
    vi.stubGlobal("fetch", fetchMock);

    const { supabase } = criarDubleDoHandler({ conversation: plano("zernio") });
    const msg = await sendMessageHandler(supabase, ctx, envio());

    expect(msg.status).toBe("sent");
    // Gravou o CONVERTIDO, pelo caminho do upload do Inbox.
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.contentType).toBe(VOICE_MIME);
    expect(uploads[0]?.path.startsWith(`${ORG}/${CONV}/out-`)).toBe(true);
    // O corpo que o Zernio recebeu: bolha de voz, URL do objeto convertido,
    // NENHUM `message` — a legenda não acompanha áudio (os outros adapters já
    // provavam isso).
    const corpo = corpoPara(fetchMock, "/v2/messages");
    expect(corpo.attachmentType).toBe("audio");
    expect(corpo.voiceNote).toBe(true);
    expect(corpo.attachmentUrl).toBe(
      `https://storage.local/object/sign/whatsapp-media/${uploads[0]?.path}?token=t`,
    );
    expect(corpo.attachmentUrl).not.toBe(MP3_POR_URL);
    expect(corpo).not.toHaveProperty("message");
  });

  it("áudio já em ogg/opus NÃO é baixado nem regravado — URL original segue", async () => {
    const fetchMock = fetchDoEnvio();
    vi.stubGlobal("fetch", fetchMock);

    const { supabase } = criarDubleDoHandler({ conversation: plano("zernio") });
    const msg = await sendMessageHandler(
      supabase,
      ctx,
      envio({ media_url: OGG_POR_URL, media_mime: VOICE_MIME }),
    );

    expect(msg.status).toBe("sent");
    expect(uploads).toHaveLength(0);
    // O único fetch foi o POST do envio: o download nem foi tentado.
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === OGG_POR_URL)).toBe(false);
    expect(corpoPara(fetchMock, "/v2/messages").attachmentUrl).toBe(OGG_POR_URL);
  });

  it("canal que converte no transporte (QR) não passa pela preparação", async () => {
    const fetchMock = fetchDoEnvio();
    vi.stubGlobal("fetch", fetchMock);

    const { supabase } = criarDubleDoHandler({ conversation: plano("waha") });
    const msg = await sendMessageHandler(supabase, ctx, envio());

    expect(msg.status).toBe("sent");
    expect(uploads).toHaveLength(0);
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === MP3_POR_URL)).toBe(false);
    const corpo = corpoPara(fetchMock, "/api/sendVoice") as { url?: string; file?: { url?: string } };
    expect(corpo.file?.url ?? corpo.url).toBe(MP3_POR_URL);
  });

  it("áudio SEM legenda não quebra e continua sem `message`", async () => {
    const fetchMock = fetchDoEnvio();
    vi.stubGlobal("fetch", fetchMock);

    const { supabase } = criarDubleDoHandler({ conversation: plano("zernio") });
    const msg = await sendMessageHandler(supabase, ctx, envio({ body: undefined }));

    expect(msg.status).toBe("sent");
    const corpo = corpoPara(fetchMock, "/v2/messages");
    expect(corpo.attachmentType).toBe("audio");
    expect(corpo).not.toHaveProperty("message");
  });

  it("imagem e documento CONTINUAM com a legenda — a régua só mudou para o áudio", async () => {
    for (const [tipo, mime, nome] of [
      ["image", "image/png", "foto.png"],
      ["video", "video/mp4", "clipe.mp4"],
      ["document", "application/pdf", "contrato.pdf"],
    ] as const) {
      uploads.length = 0;
      const fetchMock = fetchDoEnvio();
      vi.stubGlobal("fetch", fetchMock);

      const { supabase } = criarDubleDoHandler({ conversation: plano("zernio") });
      const msg = await sendMessageHandler(
        supabase,
        ctx,
        envio({ type: tipo, media_url: urlAssinada(nome), media_mime: mime, body: "legenda da mídia" }),
      );

      expect(msg.status, tipo).toBe("sent");
      expect(uploads, tipo).toHaveLength(0);
      const corpo = corpoPara(fetchMock, "/v2/messages");
      expect(corpo.message, tipo).toBe("legenda da mídia");
    }
  });

  it("URL que falha: envio `failed` com motivo, e NADA é postado no canal", async () => {
    const fetchMock = fetchDoEnvio({ download: () => new Response("", { status: 404 }) });
    vi.stubGlobal("fetch", fetchMock);

    const { supabase } = criarDubleDoHandler({ conversation: plano("zernio") });
    const msg = await sendMessageHandler(supabase, ctx, envio());

    expect(msg.status).toBe("failed");
    expect(msg.error_code).toContain("audio_url_indisponivel");
    expect(msg.error_message).toContain("404");
    expect(uploads).toHaveLength(0);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/v2/messages"))).toBe(false);
  });
});
