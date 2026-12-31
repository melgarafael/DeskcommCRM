import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #7364: um anexo sem `url` reprovava o payload inteiro da rede social, e a
 * mensagem sumia junto com o texto. O webhook respondia 200, então o provedor
 * não reenviava.
 *
 * O teste entra por `ingestSocialInbound`, a porta que o webhook usa, e olha a
 * linha que vai para `messages`: provar só o leitor deixaria passar a mensagem
 * que é gravada como texto vazio e que a tela esconde (`balaoVazio`).
 *
 * Os payloads são montados à mão, pela documentação do provedor.
 */

let conversaExistente: { id: string; contact_id: string } | null = null;
let gravadas: Record<string, unknown>[] = [];
let eventos: string[] = [];

function chain(tabela: string, op: string): Record<string, unknown> {
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "maybeSingle" || prop === "single") {
          if (tabela === "channel_sessions") {
            return async () => ({
              data: { zernio_account_id: "conta-1", metadata: { social_platform: "instagram" } },
              error: null,
            });
          }
          if (tabela === "conversations") return async () => ({ data: conversaExistente, error: null });
          if (op === "select") return async () => ({ data: null, error: null });
          return async () => ({ data: { id: tabela === "messages" ? "msg-1" : "ficha-1" }, error: null });
        }
        if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
        return () => proxy;
      },
    },
  ) as Record<string, unknown>;
  return proxy;
}

const admin = {
  rpc: async (nome: string, args: Record<string, unknown>) => {
    if (nome === "emit_event") eventos.push(String(args.p_event_type));
    return { data: nome === "fn_upsert_wa_conversation" ? "conv-nova" : null, error: null };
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
vi.mock("@/lib/channels/marcar-conversa", () => ({ marcarConversaComMensagem: vi.fn(async () => {}) }));
vi.mock("@/lib/channels/pausa-antes-da-primeira-resposta", () => ({
  pularPausaDaConexaoAntesDaPrimeiraResposta: vi.fn(async () => null),
}));
vi.mock("@/lib/escalacao/atendimento-manual", () => ({
  pausarIaPorAtendimentoManual: vi.fn(async () => true),
}));

import { aplicarEfeitosPosEntrada } from "@/lib/channels/pos-entrada";
import { pausarIaPorAtendimentoManual } from "@/lib/escalacao/atendimento-manual";
import { balaoVazio } from "@/lib/inbox/baloes-vazios";
import { estadoDaMidiaAusente } from "@/lib/inbox/midia-ausente";
import type { Message } from "@/lib/types/messaging";

import { ingestSocialInbound } from "./ingest";

type Sentido = "entrada" | "saida";

function evento(sentido: Sentido, message: Record<string, unknown>) {
  const saida = sentido === "saida";
  return {
    event: saida ? "message.sent" : "message.received",
    account: { id: "conta-1", platform: "instagram" },
    conversation: { participantId: "17841400000000301", participantName: "Cliente" },
    message: {
      id: "m1",
      conversationId: "thread-1",
      platform: "instagram",
      direction: saida ? "outgoing" : "incoming",
      sender: { id: saida ? "conta-1" : "17841400000000301", name: "Cliente" },
      text: null,
      sentAt: "2026-12-29T12:00:00.000Z",
      ...message,
    },
  };
}

const ingerir = (sentido: Sentido, message: Record<string, unknown>) =>
  ingestSocialInbound(admin, "org-1", "sess-1", evento(sentido, message));

/** A linha gravada, na forma que a tela lê. */
const naTela = () =>
  ({ media_url: null, media_storage_path: null, ...gravadas[0] }) as unknown as Message;

const BOA = { type: "image", url: "https://cdn.exemplo/foto.jpg" };

beforeEach(() => {
  conversaExistente = { id: "conv-1", contact_id: "ficha-1" };
  gravadas = [];
  eventos = [];
  vi.mocked(pausarIaPorAtendimentoManual).mockClear();
  vi.mocked(aplicarEfeitosPosEntrada).mockClear();
});

describe.each<Sentido>(["entrada", "saida"])("anexo sem link na %s", (sentido) => {
  it.each([
    ["sem `url`", { type: "template", payload: {} }],
    ["`url: null`", { type: "template", url: null }],
  ])("texto com anexo %s: o texto entra na conversa", async (_nome, anexo) => {
    const r = await ingerir(sentido, { text: "Veja nosso cardápio", attachments: [anexo] });
    expect(r.status).toBe("ingested");
    expect(gravadas).toHaveLength(1);
    expect(gravadas[0]).toMatchObject({ type: "text", body: "Veja nosso cardápio" });
    expect(gravadas[0]).not.toHaveProperty("media_url");
    expect(eventos).not.toContain("media.persist_requested");
  });

  it.each([
    ["template", "document"],
    ["image", "image"],
  ])("só o anexo %s sem link: aparece como mídia indisponível, sem texto inventado", async (type, gravado) => {
    const r = await ingerir(sentido, { attachments: [{ type, url: null }] });
    expect(r.status).toBe("ingested");
    expect(gravadas[0]).toMatchObject({ type: gravado, body: null });
    expect(gravadas[0]).not.toHaveProperty("media_url");
    expect(balaoVazio(naTela())).toBe(false);
    expect(estadoDaMidiaAusente(naTela())).toBe("sem_link");
    expect(eventos).not.toContain("media.persist_requested");
  });

  it("um anexo bom e um ruim: fica o bom, mesmo vindo depois", async () => {
    await ingerir(sentido, { attachments: [{ type: "template" }, BOA] });
    expect(gravadas[0]).toMatchObject({
      type: "image",
      media_url: BOA.url,
      metadata: { provider_attachments: [BOA] },
    });
    expect(gravadas[0]?.metadata).not.toHaveProperty("media_status");
    expect(eventos).toContain("media.persist_requested");
  });

  it("CONTROLE: o anexo normal continua igual", async () => {
    await ingerir(sentido, { text: "olha", attachments: [BOA] });
    expect(gravadas[0]).toMatchObject({
      type: "image",
      body: "olha",
      media_url: BOA.url,
      media_mime: "image/jpeg",
      metadata: { provider_attachments: [BOA] },
    });
    expect(eventos).toContain("media.persist_requested");
  });
});

describe("os efeitos de quem falou", () => {
  it.each([
    ["na conversa que já existe", { id: "conv-1", contact_id: "ficha-1" }, "conv-1"],
    ["na conversa nova", null, "conv-nova"],
  ])("a saída feita por fora do CRM pausa a IA %s", async (_nome, existente, conversationId) => {
    conversaExistente = existente;
    await ingerir("saida", { attachments: [{ type: "template", payload: {} }] });
    expect(pausarIaPorAtendimentoManual).toHaveBeenCalledTimes(1);
    expect(pausarIaPorAtendimentoManual).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ organizationId: "org-1", conversationId }),
    );
    expect(aplicarEfeitosPosEntrada).not.toHaveBeenCalled();
  });

  it("CONTROLE: o eco do envio do próprio CRM (`sentVia = api`) não pausa", async () => {
    await ingerir("saida", { sentVia: "api", attachments: [{ type: "template" }] });
    expect(gravadas).toHaveLength(1);
    expect(pausarIaPorAtendimentoManual).not.toHaveBeenCalled();
  });

  it("a entrada do cliente segue para o atendimento e não pausa a IA", async () => {
    await ingerir("entrada", { text: "Oi", attachments: [{ type: "template" }] });
    expect(aplicarEfeitosPosEntrada).toHaveBeenCalledTimes(1);
    expect(aplicarEfeitosPosEntrada).toHaveBeenCalledWith(admin, expect.objectContaining({ texto: "Oi" }));
    expect(pausarIaPorAtendimentoManual).not.toHaveBeenCalled();
  });
});
