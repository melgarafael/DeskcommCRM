import { beforeEach, describe, expect, it, vi } from "vitest";
import { ingestZernioInbound } from "./ingest";
import { balaoVazio } from "@/lib/inbox/baloes-vazios";
import { estadoDaMidiaAusente } from "@/lib/inbox/midia-ausente";
import type { Message } from "@/lib/types/messaging";
import type * as Transmissao from "@/lib/campanhas/transmissao";

// #7381: payloads sintéticos, passando pelo mesmo ingest usado pelo webhook.
let gravadas: Record<string, unknown>[] = [];
let eventos: string[] = [];
let previas: string[] = [];

function chain(tabela: string, op: string): Record<string, unknown> {
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "maybeSingle" || prop === "single") {
          return async () => ({
            data:
              tabela === "conversations" && op === "select"
                ? { id: "conv-1", contact_id: "contact-1" }
                : op === "select"
                  ? null
                  : { id: "msg-1" },
            error: null,
          });
        }
        if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
        return () => proxy;
      },
    },
  );
  return proxy;
}

const admin = {
  rpc: async (nome: string, args: Record<string, unknown>) => {
    if (nome === "emit_event") eventos.push(String(args.p_event_type));
    return { data: null, error: null };
  },
  from: (tabela: string) => ({
    select: () => chain(tabela, "select"),
    insert: (linha: Record<string, unknown>) => {
      if (tabela === "messages") gravadas.push(linha);
      return chain(tabela, "insert");
    },
    update: () => chain(tabela, "update"),
  }),
} as never;

vi.mock("@/lib/channels/pos-entrada", () => ({ aplicarEfeitosPosEntrada: vi.fn(async () => {}) }));
vi.mock("@/lib/channels/marcar-conversa", () => ({
  marcarConversaComMensagem: vi.fn(async (_admin: unknown, args: { preview: string }) => {
    previas.push(args.preview);
  }),
}));
vi.mock("@/lib/channels/pausa-antes-da-primeira-resposta", () => ({
  pularPausaDaConexaoAntesDaPrimeiraResposta: vi.fn(async () => null),
}));
vi.mock("@/lib/escalacao/atendimento-manual", () => ({
  pausarIaPorAtendimentoManual: vi.fn(async () => true),
}));
vi.mock("@/lib/campanhas/transmissao", async (orig) => ({
  ...(await orig<typeof Transmissao>()),
  ecoDaTransmissao: vi.fn(async () => null),
  ligarEcoAoDestinatario: vi.fn(async () => undefined),
}));

function ingerir(saida: boolean, message: Record<string, unknown>) {
  return ingestZernioInbound(admin, {
    organizationId: "org-1",
    channelSessionId: "sess-1",
    payload: {
      event: saida ? "message.sent" : "message.received",
      account: { id: "acc-1" },
      conversation: { participantId: "5511912345678" },
      message: {
        id: "m1",
        conversationId: "thread-1",
        platform: "whatsapp",
        direction: saida ? "outgoing" : "incoming",
        sender: { phoneNumber: "+5511912345678" },
        text: null,
        sentAt: "2026-12-31T12:00:00.000Z",
        ...message,
      },
    },
  });
}

const naTela = () => ({ media_url: null, media_storage_path: null, ...gravadas[0] }) as unknown as Message;
const BOA = { type: "image", url: "https://cdn.example/foto.jpg" };

beforeEach(() => {
  gravadas = [];
  eventos = [];
  previas = [];
});

describe.each([false, true])("anexos WhatsApp sem link (saída = %s)", (saida) => {
  it.each([
    [{ type: "image" }, "image"],
    [{ type: "audio", url: null }, "audio"],
    [{ url: "" }, "document"],
  ])("mostra o aviso de mídia indisponível (%j)", async (anexo, tipo) => {
    const r = await ingerir(saida, { attachments: [anexo] });
    expect(r.status).toBe("ingested");
    expect(gravadas).toHaveLength(1);
    expect(gravadas[0]).toMatchObject({ type: tipo, body: null, metadata: { media_status: "sem_link" } });
    expect(gravadas[0]).not.toHaveProperty("media_url");
    expect(balaoVazio(naTela())).toBe(false);
    expect(estadoDaMidiaAusente(naTela())).toBe("sem_link");
    expect(eventos).not.toContain("media.persist_requested");
  });

  it("preserva texto quando descarta um anexo sem link", async () => {
    const r = await ingerir(saida, { text: "olha", attachments: [{ type: "image" }] });
    expect(r.status).toBe("ingested");
    expect(gravadas[0]).toMatchObject({ body: "olha", type: "text" });
    expect(gravadas[0]?.metadata).not.toHaveProperty("media_status");
    expect(eventos).not.toContain("media.persist_requested");
  });

  it("preserva anexo válido mesmo depois de um sem link", async () => {
    const r = await ingerir(saida, { attachments: [{ type: "audio" }, BOA] });
    expect(r.status).toBe("ingested");
    expect(gravadas[0]).toMatchObject({
      type: "image",
      media_url: BOA.url,
      metadata: { provider_attachments: [BOA] },
    });
    expect(gravadas[0]?.metadata).not.toHaveProperty("media_status");
    expect(eventos).toContain("media.persist_requested");
  });

  it("não inventa anexo para uma lista vazia ou sem objetos", async () => {
    await ingerir(saida, { attachments: [null, false] });
    expect(gravadas[0]).toMatchObject({ type: "text", body: null });
    expect(gravadas[0]?.metadata).not.toHaveProperty("media_status");
  });
});

// #7573: a lista mostrava "Sem mensagens" para a conversa que só recebeu mídia.
describe.each([false, true])("prévia da conversa na lista (saída = %s)", (saida) => {
  it.each([
    ["image", "Imagem"],
    ["audio", "Áudio"],
    ["video", "Vídeo"],
    ["sticker", "Figurinha"],
    ["file", "Documento"],
  ])("mídia com link e sem texto mostra o tipo (%s)", async (type, rotulo) => {
    await ingerir(saida, { attachments: [{ type, url: "https://cdn.example/arquivo" }] });
    expect(previas).toEqual([rotulo]);
  });

  it("mídia sem link também mostra o tipo", async () => {
    await ingerir(saida, { attachments: [{ type: "audio" }] });
    expect(previas).toEqual(["Áudio"]);
  });

  it("legenda e texto continuam sendo a prévia", async () => {
    await ingerir(saida, { text: "olha", attachments: [BOA] });
    expect(previas).toEqual(["olha"]);
  });

  it("mensagem sem texto nem mídia não ganha rótulo inventado", async () => {
    await ingerir(saida, { attachments: [] });
    expect(previas).toEqual([""]);
  });
});
