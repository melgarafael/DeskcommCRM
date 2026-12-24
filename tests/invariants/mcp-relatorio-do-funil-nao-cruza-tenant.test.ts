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
 * ─── Qual caso vigia qual filtro ─────────────────────────────────────────
 *
 * A montagem tem cinco filtros de organização, mais o `p_org` da contra-métrica
 * e o `id` da leitura da moeda. O cálculo só emite linha para funil com negócio
 * ou passagem lidos (`lib/metrics/funil.ts`, "funis vivos"), então dado alheio
 * lido por um filtro que caiu pode ser descartado antes da saída. Por isso a
 * fixture cruza de propósito o que o schema deixa cruzar, o `payload` das
 * passagens, que é `jsonb` sem chave estrangeira:
 *
 *   crm_leads              origem e ids de B na saída de A; a empresa vazia
 *   pré-conferência        o funil de B pedido por A
 *   crm_lead_activities    a passagem de B que aponta para as etapas de A; a
 *                          empresa vazia
 *   crm_stages             a passagem de A que aponta para as etapas de B
 *   fn_atrito_metrics      o descadastro que só B tem
 *   organizations (moeda)  a moeda de cada uma num ganho sem moeda própria
 *
 * A LISTA de `crm_pipelines` não tem caso, e não por esquecimento: ela só dá
 * NOME a funil que já entrou na saída por um negócio ou uma etapa lidos, e as
 * chaves compostas (`tests/invariants/integridade-funil-etapa.test.ts`) impedem
 * que negócio ou etapa de uma organização aponte para funil de outra. Sozinho,
 * sem os outros filtros terem caído, esse filtro não muda byte nenhum da saída.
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
// O `pg` devolve `bigint` (OID 20) como STRING e o PostgREST o devolve como
// NÚMERO. `value_cents` é `bigint`, e `separarValoresDoPeriodo` só soma número:
// sem isto o ganho de 12345 centavos sairia 0, defeito do dublê e não do produto.
pg.types.setTypeParser(20, (valor) => (valor === null ? null : Number(valor)));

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
/** Existe e não tem funil, negócio nem passagem: o que ela ler é dos outros. */
const ORG_VAZIA = "f0a11e00-0000-4000-8000-00000000000c";
const NAO_EXISTE = "f0a11e00-0000-4000-8000-0000000dead0";

interface Semeada {
  funil: string;
  primeira: string;
  segunda: string;
  ganho: string;
  /** Negócio criado antes da janela: não é lido, mas as passagens dele são. */
  antigo: string;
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

/**
 * Um funil de três etapas: um negócio que nasceu na primeira e passou para a
 * segunda, um ganho SEM moeda própria (a moeda dele na saída é a da
 * organização) e um negócio antigo, de antes da janela.
 */
async function semear(id: string, slug: string, marca: string, moeda: string): Promise<Semeada> {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name, currency)
     values ($1, $2, 'Funil LTDA', 'Funil', $3) on conflict (id) do nothing`,
    [id, slug, moeda],
  );
  const { rows: p } = await pool.query<{ id: string }>(
    `insert into crm_pipelines (organization_id, name, slug, position)
     values ($1, 'Funil ' || $2, 'funil-' || $3, 100) returning id`,
    [id, marca, slug],
  );
  const funil = p[0]!.id;
  const etapa = async (nome: string, posicao: number, ganha = false) =>
    (
      await pool.query<{ id: string }>(
        `insert into crm_stages (organization_id, pipeline_id, name, slug, position, is_won)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [id, funil, `${nome} ${marca}`, `${slug}-${posicao}`, posicao, ganha],
      )
    ).rows[0]!.id;
  const primeira = await etapa("Contato", 1);
  const segunda = await etapa("Proposta", 2);
  const ganho = await etapa("Ganho", 3, true);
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
  // Nasce na etapa de ganho: o gatilho do banco fecha o negócio como ganho, agora.
  await pool.query(
    `insert into crm_leads (organization_id, pipeline_id, stage_id, title, source, value_cents, currency)
     values ($1, $2, $3, 'Ganho ' || $4, 'origem-' || $5, 12345, null)`,
    [id, funil, ganho, marca, slug],
  );
  const { rows: velho } = await pool.query<{ id: string }>(
    `insert into crm_leads (organization_id, pipeline_id, stage_id, title, source, created_at)
     values ($1, $2, $3, 'Antigo ' || $4, 'origem-' || $5, now() - interval '60 days') returning id`,
    [id, funil, primeira, marca, slug],
  );
  return { funil, primeira, segunda, ganho, antigo: velho[0]!.id };
}

/** Uma passagem de etapa gravada em `org`, num negócio de `org`, apontando para as etapas de `alvo`. */
async function passagemCruzada(org: string, lead: string, alvo: Semeada): Promise<void> {
  await pool.query(
    `insert into crm_lead_activities (organization_id, lead_id, source_module, type, payload)
     values ($1, $2, 'crm', 'stage_changed', $3::jsonb)`,
    [org, lead, JSON.stringify({ from_stage_id: alvo.primeira, to_stage_id: alvo.segunda })],
  );
}

interface Saida {
  taxa_do_funil: { criados: number | null; ganhos: number | null; taxa: number | null };
  conversao: {
    etapas: Array<{
      pipeline_id: string;
      etapa: { id: string };
      entraram: number;
      passaram: number;
      saidas_sem_entrada_na_janela: number;
    }>;
  };
  origem: { linhas: Array<{ origem: string }> };
  contra_metrica: { opt_outs: { quantidade: number | null } | null };
  valores_do_periodo: {
    moeda: string | null;
    unico: { centavos: number | null; negocios: number };
  };
  vazio: unknown;
}

const relatorio = async (org: string, entrada: Parameters<typeof crmGetFunnelReport.handler>[0]) =>
  crmGetFunnelReport.handler(entrada, ctx(org));

beforeAll(async () => {
  a = await semear(ORG_A, "funil-a", "LEGITIMO", "USD");
  b = await semear(ORG_B, "funil-b", "SECRETO", "EUR");
  // O `payload` é jsonb, sem chave estrangeira: o banco aceita as duas linhas.
  await passagemCruzada(ORG_B, b.antigo, a); // de B, apontando para as etapas de A
  await passagemCruzada(ORG_A, a.antigo, b); // de A, apontando para as etapas de B
  await pool.query(
    `insert into contacts (organization_id, display_name, blocked_at, is_blocked)
     values ($1, 'Descadastrado', now(), true)`,
    [ORG_B],
  );
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'funil-vazia', 'Vazia LTDA', 'Vazia') on conflict (id) do nothing`,
    [ORG_VAZIA],
  );
});

afterAll(async () => {
  await pool.query("delete from organizations where id = any($1)", [[ORG_A, ORG_B, ORG_VAZIA]]);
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
      [ORG_A]: 2,
      [ORG_B]: 2,
    });
    // O ganho de cada uma fechou agora e NÃO tem moeda própria: sem isto, a
    // moeda da saída viria do negócio e a leitura da organização não seria medida.
    const { rows: ganhos } = await pool.query<{ organization_id: string; n: number }>(
      `select organization_id, count(*)::int as n from crm_leads
        where organization_id = any($1) and status = 'won' and currency is null
          and closed_at > now() - interval '1 hour' group by 1`,
      [[ORG_A, ORG_B]],
    );
    expect(Object.fromEntries(ganhos.map((r) => [r.organization_id, r.n]))).toEqual({
      [ORG_A]: 1,
      [ORG_B]: 1,
    });
    const { rows: vazia } = await pool.query<{ n: number }>(
      `select (select count(*) from crm_leads where organization_id = $1)::int
            + (select count(*) from crm_lead_activities where organization_id = $1)::int as n`,
      [ORG_VAZIA],
    );
    expect(vazia[0]!.n).toBe(0);
  });

  it("a organização A recebe o próprio funil COM dados — sem isto, 'não vazou' seria lista vazia", async () => {
    const saida = (await relatorio(ORG_A, {})) as Saida;
    expect(saida.vazio).toBeNull();
    expect([...new Set(saida.conversao.etapas.map((e) => e.pipeline_id))]).toEqual([a.funil]);
    expect(saida.conversao.etapas.find((e) => e.etapa.id === a.primeira)).toMatchObject({
      entraram: 1,
      passaram: 1,
    });
    // A taxa do funil inteiro: o aberto e o ganho da janela. O antigo, de 60
    // dias atrás, fica fora; lidos os negócios de B, seriam 4 criados.
    expect(saida.taxa_do_funil).toMatchObject({ criados: 2, ganhos: 1, taxa: 0.5 });
    // Uma linha por origem × situação: A tem um aberto e um ganho na mesma origem.
    expect([...new Set(saida.origem.linhas.map((l) => l.origem))]).toEqual(["origem-funil-a"]);
  });

  it("a passagem de etapa gravada em B não entra na conta de A, mesmo apontando para as etapas de A", async () => {
    const saida = (await relatorio(ORG_A, {})) as Saida;
    const linha = (id: string) => saida.conversao.etapas.find((e) => e.etapa.id === id);
    // Lida, a passagem de B somaria uma entrada na segunda etapa de A e uma
    // saída sem entrada na primeira.
    expect(linha(a.segunda)).toMatchObject({ entraram: 1, saidas_sem_entrada_na_janela: 0 });
    expect(linha(a.primeira)).toMatchObject({ entraram: 1, saidas_sem_entrada_na_janela: 0 });
  });

  it("a empresa sem dado nenhum recebe 'sem dado', e não o movimento das outras", async () => {
    const saida = (await relatorio(ORG_VAZIA, {})) as Saida;
    expect(saida.vazio).not.toBeNull();
    expect(saida.taxa_do_funil).toMatchObject({ criados: 0, ganhos: 0, taxa: null });
    expect(saida.conversao.etapas).toEqual([]);
    expect(saida.origem.linhas).toEqual([]);
  });

  it("a contra-métrica conta o descadastro de quem pediu, não o da outra", async () => {
    const daA = (await relatorio(ORG_A, {})) as Saida;
    const daB = (await relatorio(ORG_B, {})) as Saida;
    expect(daA.contra_metrica.opt_outs).toMatchObject({ quantidade: 0 });
    // Controle positivo: o descadastro existe, e o token da B o conta.
    expect(daB.contra_metrica.opt_outs).toMatchObject({ quantidade: 1 });
  });

  it("a moeda do período é a da organização de quem pediu", async () => {
    const daA = (await relatorio(ORG_A, {})) as Saida;
    const daB = (await relatorio(ORG_B, {})) as Saida;
    expect(daA.valores_do_periodo).toMatchObject({
      moeda: "USD",
      unico: { centavos: 12345, negocios: 1 },
    });
    expect(daB.valores_do_periodo).toMatchObject({ moeda: "EUR" });
  });

  it("NADA da organização B aparece no relatório de A", async () => {
    const texto = JSON.stringify(await relatorio(ORG_A, {}));
    for (const segredo of ["SECRETO", "origem-funil-b", b.funil, b.primeira, b.segunda, b.ganho]) {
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
