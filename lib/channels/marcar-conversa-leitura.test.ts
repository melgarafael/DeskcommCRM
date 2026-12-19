/**
 * 18/12 — LIDA SÓ COM RESPOSTA HUMANA, nos carimbos de canal.
 *
 * `marcarConversaComMensagem` com `contaComoLeitura: false` (saída que não foi
 * de gente: transmissão, eco do envio pela API no Zernio, eco da IA num grupo)
 * carimba a saída como sempre, mas devolve o contador de não lidas que o
 * `fn_mark_conversation_message` zerou.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { marcarConversaComMensagem } from "./marcar-conversa";
import { gravarMensagemDeGrupo, type EntradaDeGrupo, type IngestDeGrupoDb } from "@/lib/grupos/ingest";

function adminFalso(naoLidas: number) {
  const conversa = { unread_count_for_assignee: naoLidas };
  const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => {
    if (args.p_direction === "outbound") conversa.unread_count_for_assignee = 0;
    if (args.p_direction === "inbound") conversa.unread_count_for_assignee += 1;
    return { error: null };
  });
  const from = vi.fn(() => {
    const filtros: Record<string, unknown> = {};
    let patch: Record<string, unknown> | null = null;
    const q = {
      select: () => q,
      update: (p: Record<string, unknown>) => {
        patch = p;
        return q;
      },
      eq: (c: string, v: unknown) => {
        filtros[c] = v;
        return q;
      },
      maybeSingle: async () => ({ data: { ...conversa }, error: null }),
      then: (ok: (v: unknown) => unknown) => {
        if (patch && filtros.unread_count_for_assignee === conversa.unread_count_for_assignee) Object.assign(conversa, patch);
        return Promise.resolve(ok({ error: null }));
      },
    };
    return q;
  });
  return { admin: { rpc, from } as never, conversa, rpc };
}

const base = { organizationId: "org-1", conversationId: "conv-1", preview: "oi", at: "2026-12-18T12:00:00Z", canal: "zernio" };

describe("carimbo de saída e a leitura (18/12)", () => {
  it("⭐ saída que NÃO conta como leitura carimba e devolve as não lidas", async () => {
    const f = adminFalso(3);
    await marcarConversaComMensagem(f.admin, { ...base, direction: "outbound", contaComoLeitura: false });
    expect(f.rpc).toHaveBeenCalledTimes(1);
    expect(f.conversa.unread_count_for_assignee).toBe(3);
  });

  it("CONTROLE: saída humana (padrão) zera, como sempre", async () => {
    const f = adminFalso(3);
    await marcarConversaComMensagem(f.admin, { ...base, direction: "outbound" });
    expect(f.conversa.unread_count_for_assignee).toBe(0);
  });

  it("CONTROLE: entrada soma, e a flag não muda nada nela", async () => {
    const f = adminFalso(1);
    await marcarConversaComMensagem(f.admin, { ...base, direction: "inbound", contaComoLeitura: false });
    expect(f.conversa.unread_count_for_assignee).toBe(2);
  });
});

describe("grupo: eco de fala não humana não marca como lida (18/12)", () => {
  const entrada = (o: Partial<EntradaDeGrupo>): EntradaDeGrupo => ({
    organizationId: "org-1", channelSessionId: "s", groupChatId: "1@g.us", direction: "outbound",
    externalId: "ext-1", type: "text", body: "oi", mediaUrl: null, mediaMime: null,
    sentAt: "2026-12-18T12:00:00.000Z", remetente: null, rawType: "chat", ...o,
  });
  function db() {
    return {
      grupoLigado: vi.fn<IngestDeGrupoDb["grupoLigado"]>(async () => ({
        id: "g1", subject: "A", contactId: "c", conversationId: "v", iaResponde: false,
      })),
      criarContatoDoGrupo: vi.fn<IngestDeGrupoDb["criarContatoDoGrupo"]>(async () => "c"),
      criarConversaDoGrupo: vi.fn<IngestDeGrupoDb["criarConversaDoGrupo"]>(async () => "v"),
      vincular: vi.fn<IngestDeGrupoDb["vincular"]>(async () => {}),
      inserirMensagem: vi.fn<IngestDeGrupoDb["inserirMensagem"]>(async () => ({ status: "ok", messageId: "m1" })),
      marcarConversa: vi.fn<IngestDeGrupoDb["marcarConversa"]>(async () => {}),
      reabrirSeFechada: vi.fn<IngestDeGrupoDb["reabrirSeFechada"]>(async () => {}),
      pedirDespachoDeIa: vi.fn<IngestDeGrupoDb["pedirDespachoDeIa"]>(async () => {}),
      rotulosDasMencoes: vi.fn<IngestDeGrupoDb["rotulosDasMencoes"]>(async (_o, m) => m),
    } satisfies IngestDeGrupoDb;
  }

  it("⭐ eco de fala da IA: carimba SEM contar como leitura", async () => {
    const d = db();
    const eco = vi.fn(async () => true);
    await gravarMensagemDeGrupo(d, entrada({ ecoDeFalaNaoHumana: eco }));
    expect(eco).toHaveBeenCalledWith("v", "m1");
    expect(d.marcarConversa.mock.calls[0]?.[5]).toBe(false);
  });

  it("CONTROLE: digitação no celular conta como leitura", async () => {
    const d = db();
    await gravarMensagemDeGrupo(d, entrada({ ecoDeFalaNaoHumana: async () => false }));
    expect(d.marcarConversa.mock.calls[0]?.[5]).toBeUndefined();
  });
});
