/**
 * #5149 — `crm_list_dated_items`: a consulta datada que o agente usa.
 *
 * Mede o que a tool acrescenta à função pura (`lib/catalogo/periodo.ts`): o
 * filtro no banco (organização, ativo, janela e item que já passou), a ordem
 * por data, o teto próprio maior que 20, o termo DENTRO do período e o
 * resultado com a data pronta no fuso da organização.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { crmListDatedItems } from "@/lib/mcp/tools/comercio";
import { produtoCreateSchema, produtoPatchSchema } from "@/lib/schemas/produtos";
import type { McpContext } from "@/lib/mcp/types";

interface Chamada {
  metodo: string;
  args: unknown[];
}

interface Linha {
  id: string;
  codigo: string;
  nome: string;
  descricao: string | null;
  marca: string | null;
  categoria: string | null;
  capacidade: string | null;
  preco_cents: number;
  moeda: string;
  controla_estoque: boolean;
  quantidade: number;
  fotos: string[] | null;
  inicio_em: string;
  fim_em: string | null;
}

const SHOW: Linha = {
  id: "prod-1",
  codigo: "SHOW-JAZZ",
  nome: "Jazz no Bar",
  descricao: "Show de jazz",
  marca: null,
  categoria: "Show",
  capacidade: null,
  preco_cents: 5000,
  moeda: "BRL",
  controla_estoque: true,
  quantidade: 10,
  fotos: null,
  inicio_em: "2026-12-19T21:00:00-03:00",
  fim_em: null,
};

const RODA_DE_SAMBA: Linha = {
  ...SHOW,
  id: "prod-2",
  codigo: "RODA-SAMBA",
  nome: "Roda de Samba",
  inicio_em: "2026-12-20T18:00:00-03:00",
};

function montarMundo(opcoes: { timezone?: string | null; locale?: string | null; linhas?: Linha[] } = {}) {
  const chamadas: Chamada[] = [];
  let colunasOrg = "";

  const org = {
    select: (colunas: string) => {
      colunasOrg = colunas;
      return org;
    },
    eq: () => org,
    maybeSingle: async () => {
      if (colunasOrg.includes("timezone")) {
        return { data: { timezone: opcoes.timezone ?? "America/Sao_Paulo" }, error: null };
      }
      return { data: { locale: opcoes.locale ?? "pt-BR" }, error: null };
    },
  };

  const q: Record<string, unknown> = {};
  const registra = (metodo: string) => (...args: unknown[]) => {
    chamadas.push({ metodo, args });
    return q;
  };
  for (const m of ["select", "eq", "not", "lt", "or", "order", "limit"]) q[m] = registra(m);
  (q as { then: unknown }).then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: opcoes.linhas ?? [SHOW, RODA_DE_SAMBA], error: null }).then(resolve);

  const ctx = {
    organizationId: "org-1",
    role: "agent",
    actor: { type: "ai_agent", id: "ag-1" },
    apiTokenId: "tok-1",
    requestId: "req-1",
    supabase: {
      from: (tabela: string) => (tabela === "organizations" ? org : q),
    },
  } as unknown as McpContext;

  return { ctx, chamadas };
}

/** Wrapper do handler com o default que o Zod aplicaria ao limite. */
type EntradaDaLista = Omit<Parameters<typeof crmListDatedItems.handler>[0], "limite"> & {
  limite?: number;
};

function listar(ctx: McpContext, input: EntradaDaLista) {
  return crmListDatedItems.handler(
    { ...input, limite: input.limite ?? 50 } as Parameters<typeof crmListDatedItems.handler>[0],
    ctx,
  ) as Promise<{
    periodo?: string;
    intervalo?: { de: string; ate: string; rotulo: string };
    fuso?: string;
    itens: Array<{ codigo: string; quando: string; preco: string; disponivel: boolean }>;
    mensagem?: string;
    motivo?: string;
  }>;
}

beforeEach(() => {
  vi.useFakeTimers();
  // Quarta-feira 16/12/2026, 12:00 em São Paulo.
  vi.setSystemTime(new Date("2026-12-16T15:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("crm_list_dated_items — os quatro períodos no fuso da organização", () => {
  it.each([
    ["hoje", "2026-12-16", "2026-12-16", "16/12"],
    ["fim_de_semana", "2026-12-19", "2026-12-20", "de 19/12 a 20/12"],
    ["esta_semana", "2026-12-14", "2026-12-20", "de 14/12 a 20/12"],
    ["este_mes", "2026-12-01", "2026-12-31", "de 01/12 a 31/12"],
  ] as const)("%s devolve o intervalo usado e os itens com data pronta", async (periodo, de, ate, rotulo) => {
    const { ctx } = montarMundo();
    const r = await listar(ctx, { periodo });

    expect(r.periodo).toBe(periodo);
    expect(r.intervalo).toEqual({ de, ate, rotulo });
    expect(r.fuso).toBe("America/Sao_Paulo");
    expect(r.itens[0]).toMatchObject({
      codigo: "SHOW-JAZZ",
      quando: "sáb 19/12, 21h",
      disponivel: true,
    });
    expect(r.itens[0]?.preco).toContain("50,00");
    expect(r.itens[1]?.quando).toBe("dom 20/12, 18h");
  });

  it("a consulta filtra a janela no fuso, ordena por data e tem teto próprio maior que 20", async () => {
    const { ctx, chamadas } = montarMundo();
    await listar(ctx, { periodo: "fim_de_semana" });

    const eqs = chamadas.filter((c) => c.metodo === "eq").map((c) => c.args);
    expect(eqs).toContainEqual(["organization_id", "org-1"]);
    expect(eqs).toContainEqual(["ativo", true]);
    expect(chamadas.find((c) => c.metodo === "not")?.args).toEqual(["inicio_em", "is", null]);

    // fim exclusivo = segunda 00:00 em São Paulo (21/12 03:00Z).
    expect(chamadas.find((c) => c.metodo === "lt")?.args).toEqual(["inicio_em", "2026-12-21T03:00:00.000Z"]);
    expect(chamadas.filter((c) => c.metodo === "order").map((c) => c.args[0])).toEqual([
      "inicio_em",
      "id",
    ]);
    expect(chamadas.find((c) => c.metodo === "limit")?.args[0]).toBeGreaterThan(20);

    // Passado não aparece: data única que já começou é cortada em `agora`;
    // janela futura corta no início da janela (sábado 00:00 em SP).
    const or = String(chamadas.find((c) => c.metodo === "or")?.args[0] ?? "");
    expect(or).toContain("and(fim_em.is.null,inicio_em.gte.2026-12-19T03:00:00.000Z)");
    expect(or).toContain("fim_em.gte.2026-12-19T03:00:00.000Z");
  });

  it("em período futuro o corte é o início da janela, não agora", async () => {
    const { ctx, chamadas } = montarMundo();
    await listar(ctx, { periodo: "amanha" });
    const or = String(chamadas.find((c) => c.metodo === "or")?.args[0] ?? "");
    expect(or).toContain("inicio_em.gte.2026-12-17T03:00:00.000Z");
    expect(or).toContain("fim_em.gte.2026-12-17T03:00:00.000Z");
  });

  it("em hoje o corte é agora: show que já começou não aparece", async () => {
    const { ctx, chamadas } = montarMundo();
    await listar(ctx, { periodo: "hoje" });
    const or = String(chamadas.find((c) => c.metodo === "or")?.args[0] ?? "");
    expect(or).toContain("and(fim_em.is.null,inicio_em.gte.2026-12-16T15:00:00.000Z)");
    expect(or).toContain("fim_em.gte.2026-12-16T15:00:00.000Z");
  });

  it("termo filtra DENTRO do período, sem perder a ordem de data", async () => {
    const { ctx } = montarMundo();
    const r = await listar(ctx, { periodo: "fim_de_semana", termo: "jazz" });
    expect(r.itens.map((i) => i.codigo)).toEqual(["SHOW-JAZZ"]);
  });

  it("sem item no período, devolve a lista vazia dizendo o intervalo conferido", async () => {
    const { ctx } = montarMundo({ linhas: [] });
    const r = await listar(ctx, { periodo: "hoje" });
    expect(r.itens).toEqual([]);
    expect(r.mensagem).toContain("16/12");
  });

  it("o schema exige periodo do vocabulário fechado", () => {
    const shape = crmListDatedItems.inputSchema;
    expect(() => shape.periodo.parse(undefined)).toThrow();
    expect(() => shape.periodo.parse("semana")).toThrow();
    expect(shape.periodo.parse("esta_semana")).toBe("esta_semana");
    expect(shape.periodo.parse("fim_de_semana")).toBe("fim_de_semana");
  });
});

describe("produto aceita a data (#5149)", () => {
  it("inicio_em e fim_em entram no schema de criação e no de edição", () => {
    const criado = produtoCreateSchema.parse({
      codigo: "SHOW-1",
      nome: "Show de sábado",
      preco_cents: 5000,
      inicio_em: "2026-12-19T21:00:00-03:00",
      fim_em: "2026-12-20T01:00:00-03:00",
    });
    expect(criado.inicio_em).toBe("2026-12-19T21:00:00-03:00");
    expect(criado.fim_em).toBe("2026-12-20T01:00:00-03:00");

    const editado = produtoPatchSchema.parse({ fim_em: "2027-01-06T23:00:00-03:00" });
    expect(editado.fim_em).toBe("2027-01-06T23:00:00-03:00");
  });

  it("recusa data sem fuso (instante precisa dizer em que relógio)", () => {
    const r = produtoCreateSchema.safeParse({
      codigo: "SHOW-2",
      nome: "Show sem fuso",
      preco_cents: 5000,
      inicio_em: "2026-12-19T21:00:00",
    });
    expect(r.success).toBe(false);
  });
});
