import { describe, expect, it, vi } from "vitest";
import { CHAVE_ARQUIVO_WAHA, retomarPosEntradaWaha, type MensagemGravadaWaha } from "./retomar-pos-entrada";
import { FalhaTransitoriaDeIngestao } from "./falha-transitoria";

const original = "10000000-0000-4000-8000-000000000001";
const atual = "10000000-0000-4000-8000-000000000002";
const ctx = { organizationId: "org-1", channelSessionId: "sess-1", arquivoAtual: atual, externalId: "wamid-1" };
const mensagem: MensagemGravadaWaha = {
  id: "msg-1", contact_id: "contato-1", conversation_id: "conv-1", channel_session_id: "sess-1",
  sent_at: "2026-11-29T02:00:00Z", body: "ola", metadata: { [CHAVE_ARQUIVO_WAHA]: original },
};
type Linha = Record<string, unknown> | null;
type Op = { tabela: string; filtros: Record<string, unknown>; update?: Record<string, unknown> };
function banco(opts: { arquivo?: Linha; despacho?: Linha; ultima?: Linha; erroTabela?: string; erroUpdate?: boolean } = {}) {
  const ops: Op[] = [];
  const respostas: Record<string, Linha> = {
    webhook_events_log: opts.arquivo === undefined ? { id: original, status: "error", error_message: "transitoria: timeout" } : opts.arquivo,
    event_log: opts.despacho ?? null,
    messages: opts.ultima === undefined ? { id: mensagem.id } : opts.ultima,
  };
  const erro = { code: "57014", message: "timeout" };
  const admin = { from(tabela: string) {
    function consulta(update?: Record<string, unknown>) {
      const op: Op = { tabela, filtros: {}, ...(update ? { update } : {}) };
      ops.push(op);
      const q = {
        eq(col: string, val: unknown) { op.filtros[col] = val; return q; },
        neq(col: string, val: unknown) { op.filtros["neq:"+col] = val; return q; },
        order() { return q; },
        limit() { return q; },
        async maybeSingle() { return { data: respostas[tabela], error: opts.erroTabela === tabela ? erro : null }; },
        then(resolve: (v: unknown) => void) {
          return Promise.resolve({ error: opts.erroUpdate ? erro : null }).then(resolve);
        },
      };
      return q;
    }
    return { select: () => consulta(), update: (v: Record<string, unknown>) => consulta(v) };
  } };
  return { admin: admin as never, ops };
}
describe("retomada pos-entrada WAHA", () => {
  it("retoma somente o arquivo interrompido, encerra o original e preserva o escopo", async () => {
    const { admin, ops } = banco();
    const aplicar = vi.fn(async () => {});
    expect(await retomarPosEntradaWaha(admin, ctx, mensagem, aplicar)).toBe(true);
    expect(aplicar).toHaveBeenCalledOnce();
    expect(ops[0]?.filtros).toEqual({ organization_id: "org-1", channel_session_id: "sess-1", provider: "waha", external_id: "wamid-1", id: original });
    expect(ops[1]?.filtros).toEqual({ organization_id: "org-1", entity_kind: "message", entity_id: "msg-1", event_type: "ai_agent.dispatch_requested" });
    expect(ops[2]?.filtros).toEqual({ organization_id: "org-1", conversation_id: "conv-1", "neq:type": "reaction" });
    expect(ops[3]).toMatchObject({ tabela: "webhook_events_log", filtros: { organization_id: "org-1", channel_session_id: "sess-1", id: original, status: "error" }, update: { status: "processed", error_message: null } });
  });
  it("nao refaz o pedido ja gravado, mesmo se a resposta do RPC anterior se perdeu", async () => {
    const { admin, ops } = banco({ despacho: { id: "evento-1" } });
    const aplicar = vi.fn(async () => {});
    expect(await retomarPosEntradaWaha(admin, ctx, mensagem, aplicar)).toBe(false);
    expect(aplicar).not.toHaveBeenCalled();
    expect(ops).toHaveLength(2);
  });
  it.each([{}, { [CHAVE_ARQUIVO_WAHA]: "nao-uuid" }, null])("nao retoma mensagens legadas ou marcador invalido", async (metadata) => {
    const { admin, ops } = banco();
    const aplicar = vi.fn(async () => {});
    expect(await retomarPosEntradaWaha(admin, ctx, { ...mensagem, metadata }, aplicar)).toBe(false);
    expect(aplicar).not.toHaveBeenCalled();
    expect(ops).toHaveLength(0);
  });
  it("nao atravessa canais", async () => {
    const { admin, ops } = banco();
    expect(await retomarPosEntradaWaha(admin, { ...ctx, channelSessionId: "outro" }, mensagem, vi.fn())).toBe(false);
    expect(ops).toHaveLength(0);
  });
  it.each([null, { status: "processed" }, { status: "dead" }, { status: "error", error_message: "handler: invalido" }])("nao refaz arquivo sem falha recuperavel", async (arquivo) => {
    const { admin } = banco({ arquivo });
    const aplicar = vi.fn(async () => {});
    expect(await retomarPosEntradaWaha(admin, ctx, mensagem, aplicar)).toBe(false);
    expect(aplicar).not.toHaveBeenCalled();
  });
  it("nao acorda a IA se uma mensagem mais nova, inclusive uma resposta humana, ja existe", async () => {
    const { admin } = banco({ ultima: { id: "mais-nova" } });
    const aplicar = vi.fn(async () => {});
    expect(await retomarPosEntradaWaha(admin, ctx, mensagem, aplicar)).toBe(false);
    expect(aplicar).not.toHaveBeenCalled();
  });
  it.each(["webhook_events_log", "event_log", "messages"])("falha de leitura em %s continua recuperavel e nao dispara as cegas", async (erroTabela) => {
    const { admin } = banco({ erroTabela });
    const aplicar = vi.fn(async () => {});
    await expect(retomarPosEntradaWaha(admin, ctx, mensagem, aplicar)).rejects.toBeInstanceOf(FalhaTransitoriaDeIngestao);
    expect(aplicar).not.toHaveBeenCalled();
  });
  it("falha nos efeitos nao marca o arquivo concluido", async () => {
    const { admin, ops } = banco();
    const aplicar = vi.fn(async () => { throw new FalhaTransitoriaDeIngestao("dispatch", { code: "57014" }); });
    await expect(retomarPosEntradaWaha(admin, ctx, mensagem, aplicar)).rejects.toBeInstanceOf(FalhaTransitoriaDeIngestao);
    expect(ops.some(op => op.update)).toBe(false);
  });
  it("replay do proprio arquivo deixa o desfecho para o processador original", async () => {
    const { admin, ops } = banco();
    expect(await retomarPosEntradaWaha(admin, { ...ctx, arquivoAtual: original }, mensagem, vi.fn(async () => {}))).toBe(true);
    expect(ops.some(op => op.update)).toBe(false);
  });
  it("falha ao concluir o arquivo original continua recuperavel", async () => {
    const { admin } = banco({ erroUpdate: true });
    await expect(retomarPosEntradaWaha(admin, ctx, mensagem, vi.fn(async () => {}))).rejects.toBeInstanceOf(FalhaTransitoriaDeIngestao);
  });
});
