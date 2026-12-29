/**
 * crm_get_channel_status — leitura do estado da conexão de cada número, para um vigia de fora avisar quando cai.
 * Prova: só as colunas combinadas (sem telefone, nome de sessão, QR ou conversa), filtro da org, arquivadas fora,
 * fallback sem a coluna archived_at, registro no catálogo como leitura segura e escopo mcp:read.
 */
import { describe, expect, it, vi } from "vitest";

import { allTools } from "@/lib/mcp/tools";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { logger } from "@/lib/logger";
import { CHANNEL_STATUS_COLUMNS, crmGetChannelStatus } from "@/lib/mcp/tools/operacao";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import type { McpContext } from "@/lib/mcp/types";

const ORG = "22222222-2222-4222-8222-222222222222";

interface Chamada {
  table: string;
  select: string | null;
  eqs: Array<[string, unknown]>;
  is: Array<[string, unknown]>;
  ins: Array<[string, unknown[]]>;
}

function ctxCom(respostas: Array<{ data: unknown; error: unknown }>, chamadas: Chamada[]): McpContext {
  const from = (table: string) => {
    const q: Chamada = { table, select: null, eqs: [], is: [], ins: [] };
    chamadas.push(q);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: (cols: string) => ((q.select = cols), chain),
      eq: (col: string, v: unknown) => (q.eqs.push([col, v]), chain),
      is: (col: string, v: unknown) => (q.is.push([col, v]), chain),
      in: (col: string, v: unknown[]) => (q.ins.push([col, v]), chain),
      order: () => chain,
      then: (res: (v: unknown) => unknown) => Promise.resolve(respostas.shift()).then(res),
    };
    return chain;
  };
  return {
    organizationId: ORG,
    role: "agent",
    actor: { type: "ai_agent", id: "run_1", role: "agent", api_token_id: "tok" },
    apiTokenId: "tok",
    requestId: "req",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase: { from } as any,
  } as McpContext;
}

const CANAL = {
  id: "c1",
  display_name: "Atendimento",
  status: "FAILED",
  status_reason: "logout",
  last_status_change_at: "2026-11-29T13:00:00Z",
  last_health_check_at: "2026-11-29T13:05:00Z",
  phone_number: "+5511999990000",
  waha_session_name: "sessao-secreta",
};

describe("crm_get_channel_status", () => {
  it("devolve status, motivo e datas de cada número da org, sem telefone nem nome da sessão", async () => {
    const chamadas: Chamada[] = [];
    const out = await crmGetChannelStatus.handler({}, ctxCom([{ data: [CANAL], error: null }], chamadas));

    expect(out).toEqual({
      canais: [
        {
          id: "c1",
          display_name: "Atendimento",
          status: "FAILED",
          status_reason: "logout",
          last_status_change_at: "2026-11-29T13:00:00Z",
          last_health_check_at: "2026-11-29T13:05:00Z",
        },
      ],
    });
    expect(JSON.stringify(out)).not.toMatch(/5511|sessao-secreta/);
    expect(chamadas[0]).toMatchObject({ table: "channel_sessions", eqs: [["organization_id", ORG]], is: [["archived_at", null]] });
    expect(CHANNEL_STATUS_COLUMNS).not.toMatch(/phone|waha|qr|token|secret/i);
  });

  it("sem a coluna archived_at (migration atrasada), repete sem o filtro e avisa", async () => {
    const chamadas: Chamada[] = [];
    const out = await crmGetChannelStatus.handler(
      {},
      ctxCom([{ data: null, error: { code: "42703", message: "column archived_at does not exist" } }, { data: [CANAL], error: null }], chamadas),
    );

    expect(out).toMatchObject({ canais: [{ id: "c1", status: "FAILED" }], schema_outdated: true });
    expect(chamadas[1]?.is).toEqual([]);
  });

  it("erro do banco vira erro da ferramenta, sem detalhe do banco — o detalhe fica no log com o request_id", async () => {
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    await expect(
      crmGetChannelStatus.handler({}, ctxCom([{ data: null, error: { code: "XX000", message: "detalhe-sentinela do teste" } }], [])),
    ).rejects.toThrow(/Tente de novo em instantes; se repetir, informe o request_id req /);
    expect(noLog).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ onde: "crm_get_channel_status", request_id: "req", error: "detalhe-sentinela do teste", code: "XX000" }),
    );
    noLog.mockRestore();
  });

  it("é leitura, pede mcp:read e papel agent, e está no catálogo como segura", () => {
    expect(crmGetChannelStatus).toMatchObject({ category: "read", requiresScope: "mcp:read", requiresRole: "agent" });
    expect(allTools.map((t) => t.name)).toContain("crm_get_channel_status");
    expect(TOOL_CATALOG.find((t) => t.name === "crm_get_channel_status")).toMatchObject({ category: "read", risco: "seguro" });
  });

  it("lê só os canais de mensagem: a linha de chamada de voz (wacalls) não entra", async () => {
    const chamadas: Chamada[] = [];
    await crmGetChannelStatus.handler({}, ctxCom([{ data: [CANAL], error: null }], chamadas));
    const recorte = chamadas[0]?.ins.find(([col]) => col === "provider");
    expect(recorte, "sem o recorte de provider, a linha de voz entra com status parado").toBeDefined();
    expect(recorte?.[1]).toEqual([...PROVIDERS_DE_MENSAGEM]);
    expect(recorte?.[1]).not.toContain("wacalls");
  });
});
