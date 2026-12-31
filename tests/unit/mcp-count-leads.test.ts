/**
 * crm_count_leads — conta negócios sem listar (nenhum dado pessoal no payload).
 *
 * Motivo: crm_list_leads só pagina por cursor, sem total. Um agente que precisa
 * responder "quantos negócios?" acaba paginando a lista inteira e levando todos
 * ao modelo. Esta tool devolve só números.
 *
 * Prova, contra o handler REAL (ctx.supabase stub):
 *  - toda contagem filtra organization_id (o client do MCP é service-role);
 *  - sem filtro de status: total + by_status{open,won,lost}; com status: só o total;
 *  - filtros de funil/etapa são repassados;
 *  - contato pessoal fica de fora (mesma régua da listagem);
 *  - em conversa de atendimento, conta só o contato do turno;
 *  - o payload não tem negócio, nome nem id;
 *  - erro do banco propaga (nunca devolve 0 silencioso).
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  isServiceRoleConfigured: () => false,
}));

import { crmCountLeads } from "@/lib/mcp/tools/leads";
import { allTools } from "@/lib/mcp/tools";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import type { McpContext } from "@/lib/mcp/types";

const ORG = "22222222-2222-4222-8222-222222222222";
const PIPE = "44444444-4444-4444-8444-444444444444";
const STAGE = "55555555-5555-4555-8555-555555555551";
const CONTATO_TURNO = "88888888-8888-4888-8888-888888888888";

interface Call {
  table: string;
  opts: Record<string, unknown> | undefined;
  eqs: Record<string, unknown>;
  nots: Array<[string, string, string]>;
  ors: string[];
  orders: string[];
}

type Counts = { all?: number; open?: number; won?: number; lost?: number };

function makeCtx(
  counts: Counts,
  opts: {
    perdas?: (string | null)[];
    error?: string;
    contatoDoTurno?: string;
    /** Etapas devolvidas pela tabela `crm_stages`, na ordem do quadro. */
    etapas?: string[];
    /** Contagem por `stage_id` (quando a consulta filtra etapa). */
    porEtapa?: Record<string, number>;
  } = {},
): { ctx: McpContext; calls: Call[] } {
  const calls: Call[] = [];
  const from = (table: string) => {
    const call: Call = { table, opts: undefined, eqs: {}, nots: [], ors: [], orders: [] };
    calls.push(call);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: (_cols: string, o?: Record<string, unknown>) => {
        call.opts = o;
        return chain;
      },
      eq: (col: string, val: unknown) => {
        call.eqs[col] = val;
        return chain;
      },
      not: (col: string, op: string, val: string) => {
        call.nots.push([col, op, val]);
        return chain;
      },
      or: (expr: string) => {
        call.ors.push(expr);
        return chain;
      },
      limit: () => chain,
      order: (col: string) => {
        call.orders.push(col);
        return chain;
      },
      then: (res: (v: unknown) => unknown) => {
        if (table === "crm_stages") {
          return Promise.resolve({
            data: (opts.etapas ?? []).map((id) => ({ id })),
            error: null,
          }).then(res);
        }
        if (opts.error) {
          return Promise.resolve({ count: null, error: { message: opts.error } }).then(res);
        }
        const etapa = call.eqs.stage_id as string | undefined;
        if (etapa && opts.porEtapa) {
          return Promise.resolve({ count: opts.porEtapa[etapa] ?? 0, error: null }).then(res);
        }
        const status = call.eqs.status as keyof Counts | undefined;
        if (status === "lost" && opts.perdas) {
          const motivo = call.ors[0]?.match(/^lost_reason\.is\.null,lost_reason\.neq\.(.+)$/)?.[1];
          const count = opts.perdas.filter((valor) => valor !== motivo).length;
          return Promise.resolve({ count, error: null }).then(res);
        }
        return Promise.resolve({ count: counts[status ?? "all"] ?? 0, error: null }).then(res);
      },
    };
    return chain;
  };
  const ctx = {
    organizationId: ORG,
    role: "agent",
    actor: { type: "ai_agent", id: "run_1", role: "agent", api_token_id: "tok" },
    apiTokenId: "tok",
    requestId: "req",
    contatoDoTurno: opts.contatoDoTurno,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase: { from } as any,
  } as McpContext;
  return { ctx, calls };
}

const soLeads = (calls: Call[]) => calls.filter((c) => c.table === "crm_leads");

describe("crm_count_leads", () => {
  it("sem filtro de status devolve total e by_status, sempre com organization_id", async () => {
    const { ctx, calls } = makeCtx({ all: 1391, open: 1300, won: 3, lost: 88 });
    const out = await crmCountLeads.handler({}, ctx);
    expect(out).toEqual({ total: 1391, by_status: { open: 1300, won: 3, lost: 88 } });
    const leads = soLeads(calls);
    expect(leads).toHaveLength(4);
    for (const c of leads) {
      expect(c.eqs.organization_id).toBe(ORG);
      // head + count exato: não traz nenhuma linha
      expect(c.opts).toEqual({ count: "exact", head: true });
    }
  });

  it("desconta a troca só em by_status.lost e mantém a perda sem motivo (#7388)", async () => {
    const { ctx, calls } = makeCtx(
      { all: 4, open: 1 },
      {
        perdas: ["preço", null, "moved_to_another_pipeline"],
        etapas: [STAGE],
        porEtapa: { [STAGE]: 4 },
      },
    );
    const out = await crmCountLeads.handler({ pipeline_id: PIPE, por_etapa: true }, ctx);
    expect(out).toEqual({
      total: 4,
      by_status: { open: 1, won: 0, lost: 2 },
      por_etapa: [{ stage_id: STAGE, total: 4 }],
    });
    expect(soLeads(calls).filter((c) => c.ors.length)).toHaveLength(1);
    expect(await crmCountLeads.handler({ status: "lost" }, ctx)).toEqual({ total: 3 });
  });

  it("com status devolve só o total e uma contagem", async () => {
    const { ctx, calls } = makeCtx({ won: 3 });
    const out = await crmCountLeads.handler({ status: "won" }, ctx);
    expect(out).toEqual({ total: 3 });
    const leads = soLeads(calls);
    expect(leads).toHaveLength(1);
    expect(leads[0]?.eqs).toMatchObject({ organization_id: ORG, status: "won" });
  });

  it("repassa funil e etapa", async () => {
    const { ctx, calls } = makeCtx({ all: 7, open: 7 });
    await crmCountLeads.handler({ pipeline_id: PIPE, stage_id: STAGE }, ctx);
    for (const c of soLeads(calls)) {
      expect(c.eqs).toMatchObject({
        organization_id: ORG,
        pipeline_id: PIPE,
        stage_id: STAGE,
      });
    }
  });

  it("contato pessoal fica de fora via campo calculado, como na listagem", async () => {
    const { ctx, calls } = makeCtx({ all: 5, open: 5 });
    await crmCountLeads.handler({}, ctx);
    // Novo contrato (migration 9765): cada contagem vai com
    // `.eq("contato_pessoal", false)`; acabou o `.or(contact_id.is.null,...)`
    // com lista de ids e a consulta prévia de contacts.
    for (const c of soLeads(calls)) {
      expect(c.eqs.contato_pessoal).toBe(false);
      expect(c.nots).toEqual([]);
      expect(c.ors.join(",")).not.toContain("contact_id");
    }
    expect(calls.some((c) => c.table === "contacts")).toBe(false);
  });

  it("em conversa de atendimento conta só o contato do turno", async () => {
    const { ctx, calls } = makeCtx({ all: 1, open: 1 }, { contatoDoTurno: CONTATO_TURNO });
    await crmCountLeads.handler({}, ctx);
    for (const c of soLeads(calls)) {
      expect(c.eqs.contact_id).toBe(CONTATO_TURNO);
    }
  });

  it("não expõe negócios nem dados pessoais", async () => {
    const { ctx } = makeCtx({ all: 5, open: 5 });
    const out = (await crmCountLeads.handler({}, ctx)) as Record<string, unknown>;
    expect(Object.keys(out).sort()).toEqual(["by_status", "total"]);
    expect(JSON.stringify(out)).not.toMatch(/name|phone|email|uuid|[0-9a-f]{8}-/i);
  });

  it("erro do banco propaga em vez de devolver 0", async () => {
    const { ctx } = makeCtx({}, { error: "boom" });
    await expect(crmCountLeads.handler({}, ctx)).rejects.toThrow("boom");
  });

  describe("por_etapa", () => {
    const S1 = "55555555-5555-4555-8555-555555555551";
    const S2 = "55555555-5555-4555-8555-555555555552";

    it("devolve uma linha por etapa do funil, na ordem do quadro, só ids e números", async () => {
      const { ctx, calls } = makeCtx(
        { all: 10, open: 8, won: 1, lost: 1 },
        { etapas: [S1, S2], porEtapa: { [S1]: 6, [S2]: 4 } },
      );
      const out = await crmCountLeads.handler({ pipeline_id: PIPE, por_etapa: true }, ctx);
      expect(out).toEqual({
        total: 10,
        by_status: { open: 8, won: 1, lost: 1 },
        por_etapa: [
          { stage_id: S1, total: 6 },
          { stage_id: S2, total: 4 },
        ],
      });
      // as etapas vêm do funil DA organização
      const stages = calls.find((c) => c.table === "crm_stages");
      expect(stages?.eqs).toMatchObject({ organization_id: ORG, pipeline_id: PIPE });
      // ordem do quadro, com desempate por id (etapas podem repetir `position`)
      expect(stages?.orders).toEqual(["position", "id"]);
      // toda contagem por etapa continua com organização, funil e head/count
      const porEtapa = soLeads(calls).filter((c) => c.eqs.stage_id);
      expect(porEtapa).toHaveLength(2);
      for (const c of porEtapa) {
        expect(c.eqs).toMatchObject({ organization_id: ORG, pipeline_id: PIPE });
        expect(c.opts).toEqual({ count: "exact", head: true });
      }
    });

    it("com status, conta cada etapa só nesse status", async () => {
      const { ctx, calls } = makeCtx({ won: 3 }, { etapas: [S1], porEtapa: { [S1]: 2 } });
      const out = await crmCountLeads.handler(
        { pipeline_id: PIPE, status: "won", por_etapa: true },
        ctx,
      );
      expect(out).toEqual({ total: 3, por_etapa: [{ stage_id: S1, total: 2 }] });
      for (const c of soLeads(calls)) expect(c.eqs.status).toBe("won");
    });

    it("contato pessoal e contato do turno valem em cada etapa", async () => {
      const { ctx, calls } = makeCtx(
        { all: 1, open: 1 },
        {
          etapas: [S1],
          porEtapa: { [S1]: 1 },
          contatoDoTurno: CONTATO_TURNO,
        },
      );
      await crmCountLeads.handler({ pipeline_id: PIPE, por_etapa: true }, ctx);
      for (const c of soLeads(calls)) {
        // O corte de pessoal é o eq do campo calculado, em toda contagem
        // (total, status e cada etapa); o escopo do turno é o eq contact_id.
        expect(c.eqs.contato_pessoal).toBe(false);
        expect(c.ors.join(",")).not.toContain("contact_id");
        expect(c.eqs.contact_id).toBe(CONTATO_TURNO);
      }
    });

    it("funil sem etapas (ou de outra organização) devolve lista vazia, não contagem alheia", async () => {
      const { ctx } = makeCtx({ all: 0, open: 0 }, { etapas: [] });
      const out = (await crmCountLeads.handler({ pipeline_id: PIPE, por_etapa: true }, ctx)) as {
        por_etapa?: unknown[];
      };
      expect(out.por_etapa).toEqual([]);
    });

    it("exige pipeline_id e não combina com stage_id", async () => {
      const { ctx } = makeCtx({});
      await expect(crmCountLeads.handler({ por_etapa: true }, ctx)).rejects.toThrow(/pipeline_id/);
      await expect(
        crmCountLeads.handler({ pipeline_id: PIPE, stage_id: S1, por_etapa: true }, ctx),
      ).rejects.toThrow(/stage_id/);
    });

    it("o schema da ferramenta aceita por_etapa (o MCP não rejeita o parâmetro)", () => {
      const schema = z.object(crmCountLeads.inputSchema);
      expect(schema.parse({ pipeline_id: PIPE, por_etapa: true }).por_etapa).toBe(true);
      expect(() => schema.parse({ pipeline_id: PIPE, por_etapa: "sim" })).toThrow();
    });

    it("sem por_etapa o payload é o de antes (sem a chave)", async () => {
      const { ctx } = makeCtx({ all: 5, open: 5 });
      const out = (await crmCountLeads.handler({ pipeline_id: PIPE }, ctx)) as Record<
        string,
        unknown
      >;
      expect(Object.keys(out).sort()).toEqual(["by_status", "total"]);
    });
  });

  it("é leitura, role agent, scope mcp:read, e está no índice e no catálogo", () => {
    expect(crmCountLeads.category).toBe("read");
    expect(crmCountLeads.requiresRole).toBe("agent");
    expect(crmCountLeads.requiresScope).toBe("mcp:read");
    expect(allTools.map((t) => t.name)).toContain("crm_count_leads");
    expect(TOOL_CATALOG.map((t) => t.name)).toContain("crm_count_leads");
  });
});
