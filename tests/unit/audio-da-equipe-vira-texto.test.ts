/**
 * O áudio que a EQUIPE grava na Inbox também vira texto.
 *
 * Até 02/12/2026 só a mídia que a INGESTÃO recebia pedia derivação
 * (`media.derive_requested`): a do lead e a que a equipe manda pelo celular,
 * que volta como eco. O áudio gravado no CRM saía pelo `sendMessageHandler`
 * e nunca chegava ao worker de transcrição — numa instalação real, a conversa
 * ficava com o lado do lead em texto e o da equipe em player mudo.
 *
 * O teste olha o PEDIDO que o handler emite (o `rpc("emit_event")` capturado
 * pelo dublê compartilhado), não a função de decisão: uma regra certa que o
 * handler não chama continuaria verde se o teste olhasse só a regra.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { pedeTranscricaoDoAudioEnviado } from "@/lib/messaging/media/derivable";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler, ultimoDubleDoHandler } from "../helpers/duble-do-handler";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: {
      from: () => ({
        createSignedUrl: vi.fn(async () => ({ data: { signedUrl: "http://storage.local/a.ogg" }, error: null })),
      }),
    },
    from: (tabela: string) => ultimoDubleDoHandler().from(tabela),
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";

const PATH = `${ORG}/${CONV}/out-66666666-6666-4666-8666-666666666666.ogg`;

const audio = {
  conversation_id: CONV,
  type: "audio",
  media_storage_path: PATH,
  media_mime: "audio/ogg; codecs=opus",
  media_size_bytes: 12_345,
} as SendMessageInput;

function ctxComAtor(actor: HandlerCtx["actor"]): HandlerCtx {
  return { organization_id: ORG, actor, requestId: "req-audio-equipe" };
}

function wahaRespondendo() {
  vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
  vi.stubEnv("WAHA_API_KEY", "test-key");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ id: { id: "3EB0AUDIO" } }), { status: 200 })),
  );
}

function duble(emGrupo = false) {
  return criarDubleDoHandler({
    conversation: {
      id: CONV,
      organization_id: ORG,
      contact_id: CONTACT,
      channel_session_id: SESSION,
      is_group: emGrupo,
      group_chat_id: emGrupo ? "120363000000000000@g.us" : null,
      contacts: { phone_number: "+553****8888", wa_identity: null, wa_lid: null, is_blocked: false },
      channel_sessions: {
        provider: "waha",
        waha_session_name: "default",
        status: "WORKING",
        archived_at: null,
        metadata: {},
      },
    },
  });
}

function pedidosDeDerivacao(rpcs: { nome: string; args: Record<string, unknown> }[]) {
  return rpcs.filter((r) => r.nome === "emit_event" && r.args.p_event_type === "media.derive_requested");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("o áudio gravado pela equipe na Inbox", () => {
  it("⭐ pede a transcrição da mensagem que acabou de gravar", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble();

    await sendMessageHandler(supabase, ctxComAtor({ type: "user", id: USER }), audio).catch(() => {});

    const linha = capturas.inserts.messages?.at(-1);
    expect(linha?.sent_via).toBe("user");
    const pedidos = pedidosDeDerivacao(capturas.rpcs);
    expect(pedidos, "o áudio da equipe não foi mandado à transcrição").toHaveLength(1);
    expect(pedidos[0]!.args.p_organization_id).toBe(ORG);
    expect(pedidos[0]!.args.p_entity_kind).toBe("message");
  });

  it("em GRUPO não pede, e a linha nasce `skipped` (o balão não promete transcrição)", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble(true);

    await sendMessageHandler(supabase, ctxComAtor({ type: "user", id: USER }), audio).catch(() => {});

    expect(pedidosDeDerivacao(capturas.rpcs), "áudio da equipe em grupo foi à transcrição").toHaveLength(0);
    expect(capturas.inserts.messages?.at(-1)?.media_derived_status).toBe("skipped");
  });

  it("CONTROLE: fora de grupo a linha nasce sem status (a derivação decide)", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble();

    await sendMessageHandler(supabase, ctxComAtor({ type: "user", id: USER }), audio).catch(() => {});

    expect(capturas.inserts.messages?.at(-1)?.media_derived_status).toBeUndefined();
  });

  it("CONTROLE: texto da equipe não pede derivação nenhuma", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble();

    await sendMessageHandler(supabase, ctxComAtor({ type: "user", id: USER }), {
      conversation_id: CONV,
      type: "text",
      body: "Bom dia!",
    } as SendMessageInput);

    expect(pedidosDeDerivacao(capturas.rpcs)).toHaveLength(0);
  });

  it("CONTROLE: áudio de integração (token) não é fala da equipe e não vai à transcrição", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble();

    await sendMessageHandler(
      supabase,
      ctxComAtor({ type: "webhook_source", id: "regra-1" }),
      audio,
    ).catch(() => {});

    expect(pedidosDeDerivacao(capturas.rpcs)).toHaveLength(0);
  });
});

describe("pedeTranscricaoDoAudioEnviado", () => {
  const base = { type: "audio", mediaStoragePath: PATH, sentVia: "user", jaTemTexto: false };

  it("áudio de pessoa com arquivo no bucket: pede", () => {
    expect(pedeTranscricaoDoAudioEnviado(base)).toBe(true);
  });

  it("nota de voz da IA já nasce com o texto: não pede", () => {
    expect(pedeTranscricaoDoAudioEnviado({ ...base, sentVia: "ai", jaTemTexto: true })).toBe(false);
    expect(pedeTranscricaoDoAudioEnviado({ ...base, jaTemTexto: true })).toBe(false);
  });

  it("sem arquivo no bucket, ou outro tipo: não pede", () => {
    expect(pedeTranscricaoDoAudioEnviado({ ...base, mediaStoragePath: null })).toBe(false);
    expect(pedeTranscricaoDoAudioEnviado({ ...base, type: "image" })).toBe(false);
  });

  it("integração, automação e sistema: não pede", () => {
    for (const sentVia of ["system", "automation", "ai", "external_device", null]) {
      expect(pedeTranscricaoDoAudioEnviado({ ...base, sentVia })).toBe(false);
    }
  });
});
