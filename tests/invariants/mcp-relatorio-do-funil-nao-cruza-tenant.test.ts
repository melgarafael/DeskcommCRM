import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { crmGetFunnelReport } from "@/lib/mcp/tools/relatorios";
import type { McpContext } from "@/lib/mcp/types";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * O RELATÓRIO DO FUNIL DE UMA ORGANIZAÇÃO NÃO CONTA O FUNIL DE OUTRA.
 *
 * `crm_get_funnel_report` roda com o cliente de serviço do servidor MCP, que
 * ignora a RLS: o isolamento é o filtro de `organization_id` que a montagem
 * (`lib/metrics/funil-da-organizacao.ts`) escreve em cada leitura. O teste de
 * unidade (`lib/mcp/tools/relatorios.test.ts`) mede isso contra um banco falso
 * em memória; aqui as MESMAS consultas rodam no schema de verdade, com duas
 * organizações. `pgComoSupabase` conecta como `postgres`, sem RLS, que é como o
 * cliente de serviço vê o banco.
 *
 * O que este arquivo NÃO mede: a RLS (o caminho de sessão da rota REST), a
 * paginação além da primeira página e o custo numa organização grande.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 3,
});

/**
 * `lerPaginado` pede `.range(inicio, fim)`, e o adaptador não tem `range`. A
 * fixture cabe inteira na primeira página, onde `range(0, n)` é um
 * `limit(n + 1)`. Qualquer outra faixa ESTOURA: devolver vazio em silêncio
 * faria o teste passar medindo nada.
 */
function comPrimeiraPagina<T extends object>(consulta: T): T {
  const envolvida: T = new Proxy(consulta, {
    get(alvo, prop) {
      if (prop === "range") {
        return (inicio: number, fim: number) => {
          if (inicio !== 0) throw new Error(`range(${inicio}, ${fim}): só a primeira página`);
          return comPrimeiraPagina((alvo as unknown as { limit(n: number): T }).limit(fim + 1));
        };
      }
      const valor: unknown = Reflect.get(alvo, prop, alvo);
      if (typeof valor !== "function") return valor;
      return (...args: unknown[]) => {
        const saida: unknown = (valor as (...a: unknown[]) => unknown).apply(alvo, args);
        return saida === alvo ? envolvida : saida;
      };
    },
  });
  return envolvida;
}

/** O pedaço do adaptador que a montagem usa: leitura e a chamada da contra-métrica. */
const cru = pgComoSupabase(pool) as unknown as {
  from(tabela: string): { select(colunas?: string, opcoes?: { count?: "exact" }): object };
  rpc(nome: string, args: Record<string, unknown>): unknown;
};
const db = {
  from(tabela: string) {
    return {
      select: (colunas?: string, opcoes?: { count?: "exact" }) =>
        comPrimeiraPagina(cru.from(tabela).select(colunas, opcoes)),
    };
  },
  rpc: (nome: string, args: Record<string, unknown>) => cru.rpc(nome, args),
} as unknown as McpContext["supabase"];

const ORG_A = "f0a11e00-0000-4000-8000-00000000000a";
const ORG_B = "f0a11e00-0000-4000-8000-00000000000b";
const NAO_EXISTE = "f0a11e00-0000-4000-8000-0000000dead0";

interface Semeada {
  funil: string;
  primeira: string;
  segunda: string;
}
let a: Semeada;
let b: Semeada;

function ctx(organizationId: string): McpContext {
  return {
    organizationId,
    role: "manager",
    actor: { type: "user", id: "f0a11e00-0000-4000-8000-000000000009" },
    apiTokenId: "tok-funil",
    tokenScopes: ["mcp:read"],
    requestId: "req-funil-cross-tenant",
    supabase: db,
  };
}

/** Um funil de duas etapas, com um negócio que nasceu na primeira e passou para a segunda. */
async function semear(id: string, slug: string, marca: string): Promise<Semeada> {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Funil LTDA', 'Funil') on conflict (id) do nothing`,
    [id, slug],
  );
  const { rows: p } = await pool.query<{ id: string }>(
    `insert into crm_pipelines (organization_id, name, slug, position)
     values ($1, 'Funil ' || $2, 'funil-' || $3, 100) returning id`,
    [id, marca, slug],
  );
  const funil = p[0]!.id;
  const etapa = async (nome: string, posicao: number) =>
    (
      await pool.query<{ id: string }>(
        `insert into crm_stages (organization_id, pipeline_id, name, slug, position)
         values ($1, $2, $3, $4, $5) returning id`,
        [id, funil, `${nome} ${marca}`, `${slug}-${posicao}`, posicao],
      )
    ).rows[0]!.id;
  const primeira = await etapa("Contato", 1);
  const segunda = await etapa("Proposta", 2);
  const { rows: l } = await pool.query<{ id: string }>(
    `insert into crm_leads (organization_id, pipeline_id, stage_id, title, source)
     values ($1, $2, $3, 'Negócio ' || $4, 'origem-' || $5) returning id`,
    [id, funil, segunda, marca, slug],
  );
  await pool.query(
    `insert into crm_lead_activities (organization_id, lead_id, source_module, type, payload)
     values ($1, $2, 'crm', 'stage_changed', $3::jsonb)`,
    [id, l[0]!.id, JSON.stringify({ from_stage_id: primeira, to_stage_id: segunda })],
  );
  return { funil, primeira, segunda };
}

interface Saida {
  conversao: {
    etapas: Array<{
      pipeline_id: string;
      etapa: { id: string };
      entraram: number;
      passaram: number;
    }>;
  };
  origem: { linhas: Array<{ origem: string }> };
  vazio: unknown;
}

const relatorio = async (org: string, entrada: Parameters<typeof crmGetFunnelReport.handler>[0]) =>
  crmGetFunnelReport.handler(entrada, ctx(org));

beforeAll(async () => {
  a = await semear(ORG_A, "funil-a", "LEGITIMO");
  b = await semear(ORG_B, "funil-b", "SECRETO");
});

afterAll(async () => {
  await pool.query("delete from organizations where id = any($1)", [[ORG_A, ORG_B]]);
  await pool.end();
});

describe("o relatório do funil pelo servidor MCP", () => {
  it("o cenário está montado — sem isto, os casos abaixo medem o vazio", async () => {
    const { rows } = await pool.query<{ organization_id: string; n: number }>(
      `select organization_id, count(*)::int as n from crm_lead_activities
        where organization_id = any($1) and type = 'stage_changed' group by 1`,
      [[ORG_A, ORG_B]],
    );
    expect(Object.fromEntries(rows.map((r) => [r.organization_id, r.n]))).toEqual({
      [ORG_A]: 1,
      [ORG_B]: 1,
    });
  });

  it("a organização A recebe o próprio funil COM dados — sem isto, 'não vazou' seria lista vazia", async () => {
    const saida = (await relatorio(ORG_A, {})) as Saida;
    expect(saida.vazio).toBeNull();
    expect([...new Set(saida.conversao.etapas.map((e) => e.pipeline_id))]).toEqual([a.funil]);
    expect(saida.conversao.etapas.find((e) => e.etapa.id === a.primeira)).toMatchObject({
      entraram: 1,
      passaram: 1,
    });
    expect(saida.origem.linhas.map((l) => l.origem)).toEqual(["origem-funil-a"]);
  });

  it("NADA da organização B aparece no relatório de A", async () => {
    const texto = JSON.stringify(await relatorio(ORG_A, {}));
    for (const segredo of ["SECRETO", "origem-funil-b", b.funil, b.primeira, b.segunda]) {
      expect(texto).not.toContain(segredo);
    }
    // Controle positivo: os segredos existem, e o token da B os lê.
    const daB = JSON.stringify(await relatorio(ORG_B, {}));
    expect(daB).toContain("SECRETO");
    expect(daB).not.toContain("LEGITIMO");
  });

  it("o funil de B pedido por A dá a mesma recusa de um id que não existe", async () => {
    const alheio = await relatorio(ORG_A, { funil_id: b.funil });
    const inventado = await relatorio(ORG_A, { funil_id: NAO_EXISTE });
    expect(alheio).toEqual(inventado);
    expect(alheio).toMatchObject({ erro: "funil_nao_encontrado" });
    expect(JSON.stringify(alheio)).not.toContain("SECRETO");
    // Controle positivo: o próprio funil é aceito.
    const proprio = (await relatorio(ORG_A, { funil_id: a.funil })) as Saida;
    expect(proprio.conversao.etapas.map((e) => e.pipeline_id)).toContain(a.funil);
  });
});
