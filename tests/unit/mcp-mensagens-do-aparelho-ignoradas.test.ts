/**
 * crm_get_ignored_device_messages / crm_set_ignored_device_messages — a lista de textos do aparelho que a IA
 * ignora, por canal, configurável pelo MCP (o mesmo schema e a mesma gravação da rota REST).
 *
 * Prova: leitura e gravação filtram pela organização do CONTEXTO (nunca do input), a regex que travaria a
 * ingestão é recusada, lista vazia desliga, a auditoria leva contagens e não o texto, e as duas capacidades são
 * de administrador, `apenasHumano` — um agente de IA não decide quando a própria automação se cala.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { audit } from "@/lib/audit";
import { allTools } from "@/lib/mcp/tools";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import { crmGetIgnoredDeviceMessages, crmSetIgnoredDeviceMessages } from "@/lib/mcp/tools/operacao";
import type { McpContext } from "@/lib/mcp/types";

const ORG = "22222222-2222-4222-8222-222222222222";
const CANAL = "33333333-3333-4333-8333-333333333333";
const AVISO = "Acabamos de receber seu contato";

function ctxCom(opcoes: { metadata?: unknown; leitura?: { data: unknown; error: unknown }; rpc?: { data: unknown; error: unknown } }) {
  const eqs: Array<[string, unknown]> = [];
  const rpc = vi.fn(async () => opcoes.rpc ?? { data: 1, error: null });
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = (c: string, v: unknown) => (eqs.push([c, v]), chain);
  chain.is = () => chain;
  chain.maybeSingle = async () => opcoes.leitura ?? { data: { metadata: opcoes.metadata ?? {} }, error: null };
  const ctx = {
    organizationId: ORG,
    role: "admin",
    actor: { type: "user", id: "user-1", role: "admin" },
    apiTokenId: "tok-1",
    requestId: "req-1",
    supabase: { from: () => chain, rpc },
  } as unknown as McpContext;
  return { ctx, eqs, rpc };
}

describe("crm_get_ignored_device_messages", () => {
  it("lê a lista do canal da ORGANIZAÇÃO DO CONTEXTO, sem o resto do metadata", async () => {
    const { ctx, eqs } = ctxCom({
      metadata: { mensagens_do_aparelho_ignoradas: [{ texto: AVISO, modo: "contem" }], segredo: "nao-expor" },
    });
    const out = await crmGetIgnoredDeviceMessages.handler({ channel_session_id: CANAL }, ctx);
    expect(out).toEqual({ channel_session_id: CANAL, ignorar: [{ texto: AVISO, modo: "contem" }] });
    expect(JSON.stringify(out)).not.toContain("nao-expor");
    expect(eqs).toContainEqual(["organization_id", ORG]);
  });

  it("canal que não é da organização (ou arquivado) é 404; falha de leitura é 500 sem detalhe do banco", async () => {
    await expect(
      crmGetIgnoredDeviceMessages.handler({ channel_session_id: CANAL }, ctxCom({ leitura: { data: null, error: null } }).ctx),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      crmGetIgnoredDeviceMessages.handler({ channel_session_id: CANAL }, ctxCom({ leitura: { data: null, error: { message: "senha do banco" } } }).ctx),
    ).rejects.toThrow("Não foi possível ler a lista do canal.");
  });
});

describe("crm_set_ignored_device_messages", () => {
  it("grava pela RPC atômica com a organização do CONTEXTO e audita só contagens", async () => {
    const { ctx, rpc } = ctxCom({});
    const out = await crmSetIgnoredDeviceMessages.handler(
      { channel_session_id: CANAL, ignorar: [{ texto: ` ${AVISO} `, modo: "contem" }, { texto: "^olá.*obrigado$", modo: "regex" }] },
      ctx,
    );
    expect(rpc).toHaveBeenCalledWith("fn_configurar_mensagens_do_aparelho_ignoradas", {
      p_org: ORG,
      p_canal: CANAL,
      p_lista: [
        { texto: AVISO, modo: "contem" },
        { texto: "^olá.*obrigado$", modo: "regex" },
      ],
    });
    expect(out).toMatchObject({ channel_session_id: CANAL });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.device_messages_ignored_updated",
        organizationId: ORG,
        resourceId: CANAL,
        actorApiTokenId: "tok-1",
        metadata: { entries_count: 2, regex_count: 1, via: "mcp" },
      }),
    );
    expect(JSON.stringify(vi.mocked(audit).mock.calls)).not.toContain(AVISO);
  });

  it("recusa a regex que travaria a ingestão, sem gravar", async () => {
    const { ctx, rpc } = ctxCom({});
    await expect(
      crmSetIgnoredDeviceMessages.handler({ channel_session_id: CANAL, ignorar: [{ texto: "(a+)+$", modo: "regex" }] }, ctx),
    ).rejects.toThrow(/pode travar/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("lista vazia desliga; canal inexistente é 404; banco desatualizado é 500", async () => {
    const vazia = ctxCom({});
    await crmSetIgnoredDeviceMessages.handler({ channel_session_id: CANAL, ignorar: [] }, vazia.ctx);
    expect(vazia.rpc).toHaveBeenCalledWith("fn_configurar_mensagens_do_aparelho_ignoradas", { p_org: ORG, p_canal: CANAL, p_lista: [] });

    await expect(
      crmSetIgnoredDeviceMessages.handler({ channel_session_id: CANAL, ignorar: [] }, ctxCom({ rpc: { data: 0, error: null } }).ctx),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      crmSetIgnoredDeviceMessages.handler({ channel_session_id: CANAL, ignorar: [] }, ctxCom({ rpc: { data: null, error: { message: "x" } } }).ctx),
    ).rejects.toMatchObject({ status: 500 });
  });
});

describe("registro das duas capacidades", () => {
  it("são de administrador, com o escopo certo, e `apenasHumano` no catálogo", () => {
    expect(crmGetIgnoredDeviceMessages).toMatchObject({ category: "read", requiresRole: "admin", requiresScope: "mcp:read" });
    expect(crmSetIgnoredDeviceMessages).toMatchObject({ category: "write", requiresRole: "admin", requiresScope: "mcp:write" });
    expect(allTools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["crm_get_ignored_device_messages", "crm_set_ignored_device_messages"]),
    );
    for (const nome of ["crm_get_ignored_device_messages", "crm_set_ignored_device_messages"]) {
      expect(TOOL_CATALOG.find((t) => t.name === nome), nome).toMatchObject({ apenasHumano: true });
    }
    expect(TOOL_CATALOG.find((t) => t.name === "crm_set_ignored_device_messages")).toMatchObject({ category: "write", risco: "atencao" });
  });
});
