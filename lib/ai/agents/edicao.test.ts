/**
 * A PUBLICAÇÃO QUE NÃO CONCLUIU POR MOTIVO INTERNO REGISTRA A CAUSA.
 *
 * `publicarVersao` e `reverterParaVersao` devolvem `internal_error` sem
 * mensagem quando a publicação falha fora das recusas de regra. Quem recebe
 * esse código procura a causa no log, pelo `request_id` do pedido: ela tem de
 * estar lá.
 *
 *     pnpm vitest run lib/ai/agents/edicao.test.ts
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const logSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({ logger: { error: logSpy, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const { publicarVersao } = await import("./edicao");

const ORG = "11111111-1111-4111-8111-111111111111";
const AGENTE = "a1a1a1a1-0000-4000-8000-000000000001";
const VERSAO = "b2b2b2b2-0000-4000-8000-000000000002";
const DETALHE = "detalhe-sentinela do teste 6d0c, linha 12";

/** Banco em que a versão existe e a função de publicar responde o que o teste mandar. */
function banco(respostaDaPublicacao: { data: unknown; error: unknown }) {
  const linha = { id: VERSAO, agent_id: AGENTE, tool_ids: [], provider: "anthropic", credential_id: "cred-1", handoff_legal_enabled: false };
  const c: Record<string, unknown> = {};
  c.select = () => c;
  c.eq = () => c;
  c.maybeSingle = async () => ({ data: linha, error: null });
  return { from: () => c, rpc: async () => respostaDaPublicacao };
}

const pedido = { orgId: ORG, agentId: AGENTE, versionId: VERSAO, ator: { userId: null, apiTokenId: "tok-1", requestId: "req-publicar" } };

beforeEach(() => logSpy.mockClear());

describe("publicarVersao — a publicação não concluiu", () => {
  it("motivo interno: sai `internal_error` sem a causa, e a causa fica no log com o request_id", async () => {
    const r = await publicarVersao(banco({ data: null, error: { message: DETALHE } }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    expect(logSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ organization_id: ORG, agent_id: AGENTE, request_id: "req-publicar", error: DETALHE }),
    );
  });

  it("CONTROLE: recusa de regra segue com o código dela, sem linha de falha", async () => {
    const r = await publicarVersao(banco({ data: null, error: { message: "credential_not_validated" } }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "credential_not_validated" });
    expect(logSpy).not.toHaveBeenCalled();
  });
});
