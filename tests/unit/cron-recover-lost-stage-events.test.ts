import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type pg from "pg";

/**
 * O CRON QUE RECUPERA O `lead.stage_changed` PERDIDO — a rede de segurança da CAPI.
 *
 * O emissor do evento é fire-and-forget: se o processo cai entre o UPDATE do
 * card e o `emit_event`, o movimento ficou no banco mas o evento não existe
 * nunca, e a conversão da Meta/Google não sai. A varredura reencontra o estado
 * exato (card num estágio de conversão sem linha em `event_log`) e reemite a
 * linha; quem a drena é o `event-log-drain`.
 *
 * Só o pool é dublado: a ROTA e a REGRA do módulo rodam de verdade contra ele,
 * e é a `pool.query` (o SQL de detecção + a regra de agrupamento) o que cada
 * caso controla. A auditoria segue a doutrina "cron que não fez nada não
 * audita".
 */

const SEGREDO = "segredo-do-cron";
const ORG_A = "a0000000-0000-4000-8000-000000000001";
const ORG_B = "b0000000-0000-4000-8000-000000000002";

const h = vi.hoisted(() => ({
  poolQuery: vi.fn(async () => ({ rows: [] as unknown[] })),
  poolThrow: false,
  auditar: vi.fn(),
  erroDeLog: vi.fn(),
}));

vi.mock("@/lib/auth/cron-auth", () => ({
  autorizaCron: (req: { headers: Headers }) => req.headers.get("authorization") === `Bearer ${SEGREDO}`,
}));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({
  getRequestPool: () => {
    if (h.poolThrow) throw new Error("SUPABASE_DB_URL ausente — rascunho da IA indisponível");
    return { query: h.poolQuery };
  },
}));
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => h.auditar(...a) }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: (...a: unknown[]) => h.erroDeLog(...a) },
}));
vi.mock("@/lib/env", () => ({
  env: { INTERNAL_CRON_SECRET: SEGREDO, INTERNAL_SECRET: "" },
}));

import { GET, POST } from "@/app/api/v1/cron/recover-lost-stage-events/route";
import { recuperarEventosDeEtapaPerdidos, JANELA_HISTORICO_MS, PISO_DA_EDADE_MS } from "@/lib/conversoes/recuperacao-etapa";

function chamar(segredo: string | null = SEGREDO): Promise<Response> {
  return GET(
    new NextRequest("http://localhost/api/v1/cron/recover-lost-stage-events", {
      headers: segredo ? { authorization: `Bearer ${segredo}` } : {},
    }),
  );
}

const corpo = async (res: Response) => (await res.json()) as { data?: Record<string, unknown> };

function devolverLinhas(linhas: Array<{ organization_id: string; lead_id: string; move_at: string }>) {
  h.poolQuery.mockResolvedValueOnce({ rows: linhas });
}

beforeEach(() => {
  h.poolThrow = false;
  h.poolQuery.mockReset().mockResolvedValue({ rows: [] });
  h.auditar.mockReset();
  h.erroDeLog.mockReset();
});

describe("GET /api/v1/cron/recover-lost-stage-events (rota)", () => {
  it("sem o segredo: 403, e nada é lido nem recuperado", async () => {
    const res = await chamar(null);
    expect(res.status).toBe(403);
    expect(h.poolQuery).not.toHaveBeenCalled();
    expect(h.auditar).not.toHaveBeenCalled();
  });

  it("sem pool direto (sem SUPABASE_DB_URL): sai degradado, sem recuperar nem auditar", async () => {
    h.poolThrow = true;
    const res = await chamar();
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toMatchObject({ pulado: "sem_conexao_direta" });
    expect(h.poolQuery).not.toHaveBeenCalled();
    expect(h.auditar).not.toHaveBeenCalled();
  });

  it("rodada que recuperou evento: responde 200 e audita o efeito, agrupado por organização", async () => {
    devolverLinhas([
      { organization_id: ORG_A, lead_id: "l1", move_at: "2026-11-01T10:00:00Z" },
      { organization_id: ORG_A, lead_id: "l2", move_at: "2026-11-01T10:00:00Z" },
      { organization_id: ORG_B, lead_id: "l3", move_at: "2026-11-01T09:00:00Z" },
    ]);
    const res = await chamar();
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toMatchObject({ recuperados: 3 });
    expect(h.auditar).toHaveBeenCalledTimes(1);
    expect(h.auditar.mock.calls[0]?.[0]).toMatchObject({
      action: "conversao.stage_event_recuperado",
      metadata: { recuperados: 3, por_organizacao: { [ORG_A]: 2, [ORG_B]: 1 } },
    });
  });

  it("rodada que não recuperou nada não audita", async () => {
    const res = await chamar();
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toMatchObject({ recuperados: 0 });
    expect(h.auditar).not.toHaveBeenCalled();
  });

  it("falha da varredura vira 500, loga e não audita", async () => {
    h.poolQuery.mockRejectedValueOnce(new Error("relação não encontrada"));
    const res = await chamar();
    expect(res.status).toBe(500);
    expect(h.erroDeLog).toHaveBeenCalledWith(
      expect.stringContaining("recover-lost-stage-events"),
      expect.objectContaining({ error: "relação não encontrada" }),
    );
    expect(h.auditar).not.toHaveBeenCalled();
  });

  it("o POST responde igual ao GET", async () => {
    devolverLinhas([{ organization_id: ORG_A, lead_id: "l1", move_at: "2026-11-01T10:00:00Z" }]);
    const res = await POST(
      new NextRequest("http://localhost/api/v1/cron/recover-lost-stage-events", {
        headers: { authorization: `Bearer ${SEGREDO}` },
      }),
    );
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toMatchObject({ recuperados: 1 });
  });
});

describe("a regra do módulo (detecção + agrupamento)", () => {
  it("uma consulta só; a leitura do retorno agrupa por organização e corta pela idade", async () => {
    const pool = {
      query: vi.fn(async () => ({
        rows: [
          { organization_id: ORG_A, lead_id: "l1", move_at: "2026-11-01T10:00:00Z" },
          { organization_id: ORG_B, lead_id: "l3", move_at: "2026-11-01T09:00:00Z" },
        ],
      })),
    } as unknown as Pick<pg.Pool, "query">;

    const agora = new Date("2026-11-01T12:00:00Z");
    const r = await recuperarEventosDeEtapaPerdidos(pool, agora);

    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(r.recuperados).toBe(2);
    expect(r.por_organizacao).toEqual({ [ORG_A]: 1, [ORG_B]: 1 });

    // Os dois cortes da janela entram como parâmetros posicionais.
    const [sql, params] = pool.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(params).toHaveLength(2);
    const [maisVelho, maisNovo] = params as [string, string];
    expect(new Date(maisVelho).getTime()).toBe(
      agora.getTime() - JANELA_HISTORICO_MS,
    );
    expect(new Date(maisNovo).getTime()).toBe(
      agora.getTime() - PISO_DA_EDADE_MS,
    );
    // A detecção é o anti-join contra event_log; a reemissão carrega a marca da origem.
    expect(sql).toContain("not exists");
    expect(sql).toContain("'lead.stage_changed'");
    expect(sql).toContain("'recover-lost-stage-events'");
    expect(sql).toContain("fn_org_operante");
  });

  it("fila vazia devolve zero, sem organização no mapa e sem log de efeito", async () => {
    const { recuperarEventosDeEtapaPerdidos: fn } = await import("@/lib/conversoes/recuperacao-etapa");
    const pool = { query: vi.fn(async () => ({ rows: [] })) } as unknown as Pick<pg.Pool, "query">;
    const r = await fn(pool, new Date());
    expect(r.recuperados).toBe(0);
    expect(r.por_organizacao).toEqual({});
  });
});
