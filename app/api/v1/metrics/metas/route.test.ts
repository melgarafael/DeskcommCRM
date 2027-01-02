/**
 * GET /api/v1/metrics/metas — a meta mensal e o progresso (issue #3025, fatia 1).
 *
 * Dados fixados, sem banco: a rota devolve o alvo da empresa no MÊS da janela
 * pedida, o REALIZADO contado naquela janela (status `won` e `closed_at` entre
 * `from` e `to`) e o derivado — percentual, quanto falta e se foi atingida.
 * Caso sem meta responde vazio explicando: nunca NaN, nunca 0 fingindo medição.
 *
 * O falso NÃO é ingênuo: ele APLICA os filtros no dataset de cada tabela
 * (`.eq`/`.gte`/`.lt`), respeita `head: true` (que é como a contagem por
 * `count: "exact"` chega sem trazer linha) e o `select` da tabela-base sem
 * contagem. É por isso que ele também mede a JANELA: um ganho fechado fora dela
 * só deixa de contar se a rota de fato filtrar `closed_at` — a sabotagem que
 * remove esse filtro tem de derrubar estes casos, e derruba.
 *
 * A organização vem do `requireRole` (cookie validado); o falso filtra por
 * `organization_id`, então uma meta cadastrada na org do vizinho NÃO aparece —
 * é o mesmo eixo que o invariante de RLS mede em banco de verdade.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { moedaDaOrganizacao } from "@/lib/metrics/moeda-da-organizacao";
import type { AuthUser } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
// The organization currency comes from a separate service-role read (Spec 33, R3).
vi.mock("@/lib/metrics/moeda-da-organizacao", () => ({
  moedaDaOrganizacao: vi.fn(),
}));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const ORG_VIZINHA = "33333333-3333-4333-8333-333333333333";
const USER_ID = "11111111-1111-4111-8111-111111111111";
/** Setembro de 2026: a janela que a meta da fixture refere. */
const DE = "2026-09-01T00:00:00.000Z";
const ATE = "2026-10-01T00:00:00.000Z";
const URL = `http://localhost/api/v1/metrics/metas?from=${DE}&to=${ATE}`;
const PERIODO = "2026-09-01";

function usuario(): AuthUser {
  return {
    id: USER_ID,
    email: "a@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR",
    organizations: [{ organization_id: ORG_ID, organization_name: "Org", role: "manager" }],
  } as AuthUser;
}

type Linha = Record<string, unknown>;
type Resposta = { data: unknown; count: number | null; error: { message: string } | null };

/**
 * Query builder mínimo com a régua do SERVIDOR.
 *
 * `select(colunas, { count, head })`: `head: true` devolve `data: null` e só o
 * `count`, exatamente como o PostgREST — é o caminho da contagem do realizado.
 */
function fakeSupabase(dados: Record<string, Linha[]>, erroEm?: string) {
  const consultas: Array<{
    tabela: string;
    filtros: Array<[string, unknown]>;
    ordens: string[];
    faixas: Array<[number, number]>;
    contou: boolean;
  }> = [];

  const client = {
    from(tabela: string) {
      const registro = {
        tabela,
        filtros: [] as Array<[string, unknown]>,
        ordens: [] as string[],
        faixas: [] as Array<[number, number]>,
        contou: false,
      };
      consultas.push(registro);

      const filtros: Array<(linha: Linha) => boolean> = [];
      let pediuCount = false;
      let pediuHead = false;

      const executar = (): Resposta => {
        if (erroEm === tabela) return { data: null, count: null, error: { message: "falhou" } };
        const base = (dados[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
        return {
          data: pediuHead ? null : base,
          count: pediuCount ? base.length : null,
          error: null,
        };
      };

      const builder: Record<string, unknown> = {};
      builder.select = (_colunas: string, opcoes?: { count?: string; head?: boolean }) => {
        pediuCount = opcoes?.count === "exact";
        pediuHead = opcoes?.head === true;
        registro.contou = pediuCount;
        return builder;
      };
      builder.eq = (coluna: string, valor: unknown) => {
        registro.filtros.push([coluna, valor]);
        filtros.push((l) => !(coluna in l) || l[coluna] === valor);
        return builder;
      };
      // `.in` entrou com a #4796: a rota lê os DOIS indicadores de meta.
      // Coluna ausente passa, como no `.eq` — é assim que a meta antiga, sem o
      // campo `indicador`, continua sendo lida por quantidade.
      builder.in = (coluna: string, valores: unknown[]) => {
        registro.filtros.push([coluna, valores]);
        filtros.push(
          (l) => !(coluna in l) || l[coluna] === undefined || valores.includes(l[coluna]),
        );
        return builder;
      };
      builder.gte = (coluna: string, valor: unknown) => {
        registro.filtros.push([`${coluna} >=`, valor]);
        filtros.push(
          (l) => l[coluna] !== null && l[coluna] !== undefined && String(l[coluna]) >= String(valor),
        );
        return builder;
      };
      builder.lt = (coluna: string, valor: unknown) => {
        registro.filtros.push([`${coluna} <`, valor]);
        filtros.push(
          (l) => l[coluna] !== null && l[coluna] !== undefined && String(l[coluna]) < String(valor),
        );
        return builder;
      };
      builder.lte = (coluna: string, valor: unknown) => {
        registro.filtros.push([`${coluna} <=`, valor]);
        filtros.push((l) => String(l[coluna]) <= String(valor));
        return builder;
      };
      // A partir da #3602 a rota faz uma leitura PAGINADA própria (as duas
      // parcelas do período): `.order()` e `.range()` precisam existir aqui com
      // a régua do servidor — `range` fatia o dataset e o `count` continua
      // sendo o total ANTES do corte, como no PostgREST.
      builder.order = (coluna: string) => {
        registro.ordens.push(coluna);
        return builder;
      };
      builder.range = (inicio: number, fim: number) => {
        registro.faixas.push([inicio, fim]);
        const resposta = executar();
        return Promise.resolve({
          ...resposta,
          data: ((resposta.data as Linha[] | null) ?? []).slice(inicio, fim + 1),
        });
      };
      // O fuso da organização (sem `from`, o mês é o dela): `organizations`
      // é lida por `id`, e `.eq` já filtra a linha.
      builder.maybeSingle = () => {
        const resposta = executar();
        return Promise.resolve({ ...resposta, data: (resposta.data as Linha[] | null)?.[0] ?? null });
      };
      builder.then = (
        ok?: (v: Resposta) => unknown,
        erro?: (e: unknown) => unknown,
      ): Promise<unknown> => Promise.resolve(executar()).then(ok, erro);
      return builder;
    },
  };
  return { consultas, client };
}

function meta(id: string, parcial: Record<string, unknown>): Linha {
  return {
    id,
    organization_id: ORG_ID,
    indicador: "vendas_ganhas",
    periodo: PERIODO,
    pipeline_id: null,
    alvo: 10,
    ...parcial,
  };
}

/**
 * Um negócio ganho: `status` e `closed_at` são o par que define o realizado.
 * `pipeline_id` nulo = o funil não recorta (a meta da empresa conta tudo).
 */
function lead(id: string, parcial: Record<string, unknown>): Linha {
  return {
    id,
    organization_id: ORG_ID,
    status: "won",
    pipeline_id: null,
    closed_at: "2026-09-10T12:00:00.000Z",
    currency: "BRL",
    value_cents: null,
    // O trio da fatia 1 (#3602): "não preenchido" é `null` — e é o que a
    // maioria das organizações tem, então é o default da fixture.
    recurring_value_cents: null,
    recurring_period: null,
    ...parcial,
  };
}

/**
 * Fixture feliz: alvo 10, TRÊS ganhos fechados na janela — e três armadilhas
 * que só contam se a rota estiver errada: um ganho fechado em AGOSTO (fora da
 * janela), um perdido DENTRO da janela e um ganho sem `closed_at`.
 */
function setembro(): Record<string, Linha[]> {
  return {
    crm_metas: [meta("m1", { alvo: 10 })],
    crm_leads: [
      lead("g1", {}),
      lead("g2", { closed_at: "2026-09-20T12:00:00.000Z" }),
      lead("g3", { closed_at: "2026-09-30T23:00:00.000Z" }),
      lead("g4", { closed_at: "2026-08-31T23:00:00.000Z" }),
      lead("p1", { status: "lost" }),
      lead("o1", { status: "open", closed_at: null }),
      // O vizinho: a MESMA meta, na outra organização. Não pode aparecer.
      meta("m2", { organization_id: ORG_VIZINHA, alvo: 999 }),
      lead("v1", { organization_id: ORG_VIZINHA }),
    ],
    crm_pipelines: [{ id: "f1", name: "Comercial", organization_id: ORG_ID }],
  };
}

type MetaNaResposta = {
  escopo: string;
  pipeline_id: string | null;
  alvo: number;
  realizado: number;
  percentual: number;
  falta: number;
  atingida: boolean;
};

async function chamar(url = URL): Promise<{ status: number; data: Record<string, unknown> }> {
  const { GET } = await import("./route");
  const res = await GET(new NextRequest(url));
  return { status: res.status, data: ((await res.json()) as { data: Record<string, unknown> }).data };
}

function permitido(): void {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: usuario(),
    org: { orgId: ORG_ID, name: "Org", role: "manager" },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(moedaDaOrganizacao).mockResolvedValue("BRL");
});

describe("GET /api/v1/metrics/metas", () => {
  it("com meta: devolve alvo, realizado da janela, percentual e quanto falta", async () => {
    permitido();
    const { consultas, client } = fakeSupabase(setembro());
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar();
    expect(status).toBe(200);
    expect(data.periodo).toBe(PERIODO);
    expect(data.motivo).toBeNull();

    const metas = data.metas as MetaNaResposta[];
    expect(metas).toHaveLength(1);
    const m = metas[0]!;
    expect(m.escopo).toBe("empresa");
    expect(m.pipeline_id).toBeNull();
    expect(m.alvo).toBe(10);
    // Três ganhos na janela: o de agosto, o perdido e o sem `closed_at` NÃO entram.
    expect(m.realizado).toBe(3);
    expect(m.percentual).toBe(30);
    expect(m.falta).toBe(7);
    expect(m.atingida).toBe(false);

    // A contagem foi pedida como `head` + `count exact` — não é um `.limit()`.
    const contagem = consultas.find((c) => c.tabela === "crm_leads")!;
    expect(contagem.contou).toBe(true);
    expect(contagem.filtros).toContainEqual(["status", "won"]);
    expect(contagem.filtros).toContainEqual(["closed_at >=", DE]);
    expect(contagem.filtros).toContainEqual(["closed_at <", ATE]);
  });

  it("a janela é o recorte: ganho fechado FORA dela não entra no realizado", async () => {
    permitido();
    const dados = setembro();
    // Só o ganho de AGOSTO, fora da janela: o realizado tem de ser zero.
    dados.crm_leads = [lead("g4", { closed_at: "2026-08-31T23:00:00.000Z" })];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const m = (data.metas as MetaNaResposta[])[0]!;
    expect(m.realizado).toBe(0);
    expect(m.percentual).toBe(0);
    expect(m.falta).toBe(10);
  });

  it("meta do vizinho não aparece: o escopo é a organização da sessão", async () => {
    permitido();
    const { client } = fakeSupabase(setembro());
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const metas = data.metas as MetaNaResposta[];
    expect(metas).toHaveLength(1);
    expect(metas[0]!.alvo).toBe(10);
    expect(metas.some((m) => m.alvo === 999)).toBe(false);
    // E o ganho do vizinho também não foi contado.
    expect(metas[0]!.realizado).toBe(3);
  });

  it("meta atingida: percentual passa de 100 e o que falta zera (nunca negativo)", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [meta("m1", { alvo: 2 })];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const m = (data.metas as MetaNaResposta[])[0]!;
    expect(m.alvo).toBe(2);
    expect(m.realizado).toBe(3);
    expect(m.percentual).toBe(150);
    expect(m.falta).toBe(0);
    expect(m.atingida).toBe(true);
  });

  it("sem meta: responde vazio EXPLICANDO, e nenhum número vira NaN", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar();
    expect(status).toBe(200);
    expect(data.metas).toEqual([]);
    expect(data.motivo).toBe("sem_meta");
    expect(typeof data.explicacao).toBe("string");
    expect((data.explicacao as string).length).toBeGreaterThan(20);
    // A prova de que não há medição fingida: nenhum campo numérico de meta.
    expect(JSON.stringify(data)).not.toContain("NaN");
    expect(JSON.stringify(data)).not.toContain("null,\"alvo\"");
  });

  it("meta de outro indicador/período não é lida como se fosse deste mês", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [
      meta("m1", { periodo: "2026-08-01" }),
      // Indicador desconhecido (nem quantidade, nem valor): não vira meta.
      meta("m2", { indicador: "negocios_novos" }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    expect(data.metas).toEqual([]);
    expect(data.motivo).toBe("sem_meta");
  });

  it("leitura falhando na tabela de metas devolve 500, não um zero silencioso", async () => {
    permitido();
    const { client } = fakeSupabase(setembro(), "crm_metas");
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { GET } = await import("./route");
    const res = await GET(new NextRequest(URL));
    expect(res.status).toBe(500);
    const corpo = (await res.json()) as { error?: { code?: string } };
    expect(corpo.error?.code).toBe("internal_error");
  });

  // ─── As duas parcelas do período (fatia 2, item 1, da #3602) ──────────────
  //
  // O defeito medido antes do conserto: a rota devolvia só a contagem e o
  // painel mostrava o setup como se fosse o contrato inteiro — a mensalidade
  // nova do mês não aparecia em número nenhum.

  it("devolve vendido único (R$ 3.000) e recorrência nova (R$ 500/mês) SEPARADOS", async () => {
    permitido();
    const dados = setembro();
    dados.crm_leads = [
      lead("g1", {
        value_cents: 300_000,
        recurring_value_cents: 50_000,
        recurring_period: "monthly",
      }),
      // O outro ganho da janela não tem recorrência: entra no único, não na
      // recorrência.
      lead("g2", { value_cents: null }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar();
    expect(status).toBe(200);

    // Antes do conserto o bloco não existia: o painel somava só `value_cents` e
    // a recorrência nova do mês não aparecia em número nenhum.
    expect(data).toHaveProperty("valores_do_periodo");

    const valores = data.valores_do_periodo as {
      base: string;
      moeda: string | null;
      moeda_mista: boolean;
      unico: { centavos: number | null; negocios: number };
      recorrente_mensal: { centavos: number | null; negocios: number };
      negocios_com_recorrencia: number;
      truncado: boolean;
    };
    expect(valores.unico.centavos).toBe(300_000);
    expect(valores.unico.negocios).toBe(2);
    expect(valores.recorrente_mensal.centavos).toBe(50_000);
    expect(valores.recorrente_mensal.negocios).toBe(1);
    expect(valores.negocios_com_recorrencia).toBe(1);
    expect(valores.moeda).toBe("BRL");
    expect(valores.moeda_mista).toBe(false);
    expect(valores.truncado).toBe(false);

    // A fronteira: NENHUM número somado. Nem campo, nem valor, na resposta.
    expect(valores).not.toHaveProperty("total");
    expect(valores).not.toHaveProperty("total_centavos");
    expect(JSON.stringify(data)).not.toContain("350000");

    // E o que já existia continua igual: a meta conta VENDAS, não valor.
    const m = (data.metas as MetaNaResposta[])[0]!;
    expect(m.realizado).toBe(2);
    expect(m.alvo).toBe(10);
    expect(m.percentual).toBe(20);
  });

  it("retrocompatível: negócio sem recorrência não entra na recorrência e o resto não muda", async () => {
    permitido();
    const dados = setembro();
    dados.crm_leads = [lead("g1", { value_cents: 300_000 })];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const valores = data.valores_do_periodo as {
      unico: { centavos: number | null; negocios: number };
      recorrente_mensal: { centavos: number | null; negocios: number };
      negocios_com_recorrencia: number;
      por_moeda: Array<{ moeda: string; unico_centavos: number }>;
    };
    // O único é o de sempre (o `value_cents` que a tela já mostrava)…
    expect(valores.unico.centavos).toBe(300_000);
    // …e a recorrência é ZERO, não o valor do negócio repetido.
    expect(valores.recorrente_mensal.centavos).toBe(0);
    expect(valores.recorrente_mensal.negocios).toBe(0);
    expect(valores.negocios_com_recorrencia).toBe(0);
    expect(valores.por_moeda).toEqual([
      {
        moeda: "BRL",
        unico_centavos: 300_000,
        recorrente_mensal_centavos: 0,
        negocios: 1,
        negocios_com_recorrencia: 0,
      },
    ]);

    const m = (data.metas as MetaNaResposta[])[0]!;
    expect(m.realizado).toBe(1);
    expect(m.alvo).toBe(10);
  });

  it("período respeitado: ganho FORA da janela não conta em nenhuma das duas parcelas", async () => {
    permitido();
    const dados = setembro();
    dados.crm_leads = [
      // Fechado em agosto, com setup e mensalidade: fora da janela.
      lead("g4", {
        closed_at: "2026-08-31T23:00:00.000Z",
        value_cents: 300_000,
        recurring_value_cents: 50_000,
        recurring_period: "monthly",
      }),
      lead("g1", { closed_at: "2026-09-10T12:00:00.000Z", value_cents: 200_000 }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const valores = data.valores_do_periodo as {
      unico: { centavos: number | null; negocios: number };
      recorrente_mensal: { centavos: number | null; negocios: number };
      negocios_com_recorrencia: number;
    };
    expect(valores.unico.centavos).toBe(200_000);
    expect(valores.unico.negocios).toBe(1);
    expect(valores.recorrente_mensal.centavos).toBe(0);
    expect(valores.negocios_com_recorrencia).toBe(0);
  });

  it("sem meta cadastrada as parcelas continuam saindo: 'sem alvo' não é 'sem valor'", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [];
    dados.crm_leads = [
      lead("g1", { value_cents: 300_000, recurring_value_cents: 50_000, recurring_period: "monthly" }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    expect(data.motivo).toBe("sem_meta");
    const valores = data.valores_do_periodo as {
      unico: { centavos: number | null };
      recorrente_mensal: { centavos: number | null };
    };
    expect(valores.unico.centavos).toBe(300_000);
    expect(valores.recorrente_mensal.centavos).toBe(50_000);
  });

  // ─── A META EM VALOR (#4796, fatia 2 da #3025) ────────────────────────────

  it("meta em VALOR: realizado é a soma de value_cents dos ganhos da janela", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [
      meta("mv", { indicador: "valor_vendido", alvo: 500_000_00 }),
    ];
    dados.crm_leads = [
      lead("g1", { value_cents: 300_000 }),
      lead("g2", { closed_at: "2026-09-20T12:00:00.000Z", value_cents: 800_000 }),
      // Fora da janela (agosto), perdido e sem valor: nenhum entra.
      lead("g4", { closed_at: "2026-08-31T23:00:00.000Z", value_cents: 5_000_000 }),
      lead("p1", { status: "lost", value_cents: 900_000 }),
      lead("s1", { value_cents: null }),
      lead("s2", { value_cents: 0 }),
    ];
    const { consultas, client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar();
    expect(status).toBe(200);

    const m = (data.metas as Array<MetaNaResposta & { indicador: string; moeda: string | null }>)[0]!;
    expect(m.indicador).toBe("valor_vendido");
    // R$ 3.000 + R$ 8.000 = R$ 11.000 em centavos; o card sem preço NÃO vira
    // venda de R$ 0 e o perdido não soma.
    expect(m.realizado).toBe(1_100_000);
    expect(m.alvo).toBe(50_000_000);
    expect(m.percentual).toBe(2);
    expect(m.falta).toBe(48_900_000);
    expect(m.atingida).toBe(false);
    expect(m.moeda).toBe("BRL");

    // A soma em valor usa a MESMA janela da contagem: `won` + `closed_at`.
    const leitura = consultas.find(
      (c) => c.tabela === "crm_leads" && c.contou && c.faixas.length > 0,
    )!;
    expect(leitura.filtros).toContainEqual(["status", "won"]);
    expect(leitura.filtros).toContainEqual(["closed_at >=", DE]);
    expect(leitura.filtros).toContainEqual(["closed_at <", ATE]);
  });

  it("refuses to calculate a monetary goal when the organization currency read is unavailable", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [meta("mv", { indicador: "valor_vendido", alvo: 300_000 })];
    dados.crm_leads = [
      lead("g1", { currency: "BRL", value_cents: 200_000 }),
      lead("g2", { currency: "USD", value_cents: 200_000 }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);
    vi.mocked(moedaDaOrganizacao).mockResolvedValueOnce(null);

    const { GET } = await import("./route");
    const res = await GET(new NextRequest(URL));
    const corpo = await res.json();
    expect(corpo).toMatchObject({
      error: { code: "internal_error", details: { motivo: "moeda_da_organizacao_indisponivel" } },
    });
    expect(res.status).toBe(500);
    expect(corpo.data).toBeUndefined();

    // Recovering the currency restores the correct result, below the goal.
    const retry = await chamar();
    const m = (retry.data.metas as MetaNaResposta[])[0]!;
    expect(retry.status).toBe(200);
    expect(m.realizado).toBe(200_000);
    expect(m.atingida).toBe(false);
  });

  it("still counts won deals and keeps currency buckets separate for a quantity-only goal", async () => {
    permitido();
    const dados = setembro();
    dados.crm_leads = [
      lead("g1", { currency: "BRL", value_cents: 200_000 }),
      lead("g2", { currency: "USD", value_cents: 200_000 }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);
    vi.mocked(moedaDaOrganizacao).mockResolvedValueOnce(null);

    const { status, data } = await chamar();
    expect(status).toBe(200);
    expect((data.metas as MetaNaResposta[])[0]!.realizado).toBe(2);
    expect(data.valores_do_periodo).toMatchObject({
      moeda: null,
      moeda_mista: true,
      unico: { centavos: null, negocios: 2 },
      por_moeda: [
        { moeda: "BRL", unico_centavos: 200_000 },
        { moeda: "USD", unico_centavos: 200_000 },
      ],
    });
  });

  it("meta antiga, SEM indicador, continua valendo por QUANTIDADE", async () => {
    permitido();
    const dados = setembro();
    // A linha legada não tem a coluna `indicador` — é o que a 0756 gravava
    // antes de o campo existir. Ela NÃO pode passar a somar valor.
    dados.crm_metas = [{ ...meta("antiga", { alvo: 10 }), indicador: undefined }];
    dados.crm_leads = [lead("g1", { value_cents: 900_000 }), lead("g2", { value_cents: 100_000 })];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const m = (data.metas as Array<MetaNaResposta & { indicador: string }>)[0]!;
    expect(m.indicador).toBe("vendas_ganhas");
    // Duas vendas, não R$ 10.000.
    expect(m.realizado).toBe(2);
    expect(m.alvo).toBe(10);
  });

  it("meta em valor do VENDEDOR soma só os negócios dele, na mesma janela", async () => {
    permitido();
    const dados = setembro();
    dados.crm_metas = [
      meta("me", { indicador: "valor_vendido", alvo: 100_000_00 }),
      meta("mv", { indicador: "valor_vendido", alvo: 50_000_00, vendedor_id: "u1" }),
    ];
    dados.crm_leads = [
      lead("g1", { owner_user_id: "u1", value_cents: 300_000 }),
      lead("g2", { owner_user_id: "u2", value_cents: 800_000 }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar();
    const metas = data.metas as Array<
      MetaNaResposta & { indicador: string; escopo: string; vendedor_id: string | null }
    >;
    const daEmpresa = metas.find((m) => m.escopo === "empresa")!;
    const doVendedor = metas.find((m) => m.escopo === "vendedor")!;
    expect(daEmpresa.realizado).toBe(1_100_000);
    expect(doVendedor.realizado).toBe(300_000);
    expect(doVendedor.vendedor_id).toBe("u1");
    expect(doVendedor.percentual).toBe(6);
  });

  it("meta em valor com janela ABERTA devolve projeção; janela fechada devolve null", async () => {
    permitido();
    const agora = new Date();
    const inicioDoMes = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1));
    const fimDoMes = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() + 1, 1));
    const periodoAtual = `${inicioDoMes.toISOString().slice(0, 7)}-01`;

    const dados = setembro();
    dados.crm_metas = [
      meta("mv", {
        indicador: "valor_vendido",
        alvo: 100_000_00,
        periodo: periodoAtual,
      }),
    ];
    dados.crm_leads = [
      lead("g1", { closed_at: inicioDoMes.toISOString(), value_cents: 1_000_000 }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { data } = await chamar(
      `http://localhost/api/v1/metrics/metas?from=${inicioDoMes.toISOString()}&to=${fimDoMes.toISOString()}`,
    );
    const m = (data.metas as Array<MetaNaResposta & { projecao: number | null }>)[0]!;
    // A janela está em curso: a projeção existe e é MAIOR que o realizado de
    // um dia (o mês não acabou).
    expect(typeof m.projecao).toBe("number");
    expect(m.projecao!).toBeGreaterThan(m.realizado);
  });

  it("janela inválida (from >= to) é recusada antes de qualquer leitura", async () => {
    permitido();
    const { consultas, client } = fakeSupabase(setembro());
    vi.mocked(createClient).mockResolvedValue(client as never);

    const url = `http://localhost/api/v1/metrics/metas?from=${ATE}&to=${DE}`;
    const { GET } = await import("./route");
    const res = await GET(new NextRequest(url));
    expect(res.status).toBe(422);
    expect(consultas).toHaveLength(0);
  });

  it("lojas: agrupa meta de vendedor por setor, sem contar em dobro quem está em dois setores, com a projeção do painel", async () => {
    permitido();
    const V1 = "aaaaaaaa-1111-4111-8111-111111111111";
    const V2 = "bbbbbbbb-2222-4222-8222-222222222222";
    const agora = new Date();
    const inicioDoMes = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1));
    const fimDoMes = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() + 1, 1));
    const periodoAtual = `${inicioDoMes.toISOString().slice(0, 7)}-01`;

    const dados = setembro();
    dados.crm_metas = [
      meta("mv1", { indicador: "valor_vendido", alvo: 100_000, vendedor_id: V1, periodo: periodoAtual }),
      meta("mv2", { indicador: "valor_vendido", alvo: 50_000, vendedor_id: V2, periodo: periodoAtual }),
    ];
    dados.crm_leads = [
      lead("g1", { owner_user_id: V1, value_cents: 60_000, closed_at: inicioDoMes.toISOString() }),
      lead("g2", { owner_user_id: V2, value_cents: 90_000, closed_at: inicioDoMes.toISOString() }),
    ];
    // V1 está nas DUAS lojas; a regra do modo TV manda ele contar só na
    // primeira por nome (Loja A). V2 só está na B.
    dados.attendant_sectors = [
      { organization_id: ORG_ID, id: "setor-a", name: "Loja A" },
      { organization_id: ORG_ID, id: "setor-b", name: "Loja B" },
    ];
    dados.attendant_sector_members = [
      { organization_id: ORG_ID, sector_id: "setor-a", user_id: V1 },
      { organization_id: ORG_ID, sector_id: "setor-b", user_id: V1 },
      { organization_id: ORG_ID, sector_id: "setor-b", user_id: V2 },
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar(
      `http://localhost/api/v1/metrics/metas?from=${inicioDoMes.toISOString()}&to=${fimDoMes.toISOString()}`,
    );
    expect(status).toBe(200);

    const metas = data.metas as Array<
      MetaNaResposta & { vendedor_id: string | null; projecao: number | null; indicador: string }
    >;
    const lojas = data.lojas as Array<{
      loja_id: string | null;
      loja_nome: string | null;
      indicador: string;
      alvo: number;
      realizado: number;
      projecao: number | null;
    }>;
    expect(Array.isArray(lojas)).toBe(true);
    // Só duas linhas de loja (A e B): V1 não aparece uma segunda vez na B.
    expect(lojas).toHaveLength(2);
    const a = lojas.find((l) => l.loja_id === "setor-a")!;
    const b = lojas.find((l) => l.loja_id === "setor-b")!;
    expect(a).toMatchObject({ loja_nome: "Loja A", alvo: 100_000, realizado: 60_000, percentual: 60 });
    expect(b).toMatchObject({ loja_nome: "Loja B", alvo: 50_000, realizado: 90_000, percentual: 180 });
    // A meta de V1 (100.000) não foi somada duas vezes.
    expect(lojas.reduce((soma, l) => soma + l.alvo, 0)).toBe(150_000);

    // A projeção de cada loja é a MESMA que o painel «Meta do mês» calcula para
    // o vendedor daquela loja (`projetarFimDaJanela`), e não a régua antiga.
    const metaDeV1 = metas.find((m) => m.vendedor_id === V1)!;
    const metaDeV2 = metas.find((m) => m.vendedor_id === V2)!;
    expect(a.projecao).toBe(metaDeV1.projecao);
    expect(b.projecao).toBe(metaDeV2.projecao);
  });
});

/**
 * Sem `from`, o mês é o da ORGANIZAÇÃO. Visto no e2e do #7561 às 00:14Z de
 * 01/01/2027: em UTC a rota já estava em janeiro, a empresa em São Paulo ainda
 * em dezembro, e a meta de dezembro sumia (`sem_meta`) das 21h à meia-noite.
 */
describe("GET /api/v1/metrics/metas sem `from`: o mês no fuso da organização", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function naOrganizacaoDeSaoPaulo(dados: Record<string, Linha[]>): Record<string, Linha[]> {
    return { ...dados, organizations: [{ id: ORG_ID, timezone: "America/Sao_Paulo" }] };
  }

  it("21h14 de 31/12 em São Paulo: período de dezembro, janela desde 01/12 00h local", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T00:14:00.000Z"));
    permitido();
    const dados = naOrganizacaoDeSaoPaulo(setembro());
    dados.crm_metas = [meta("m1", { alvo: 10, periodo: "2026-12-01" })];
    dados.crm_leads = [
      // 20h30 de 31/12 em São Paulo: dentro.
      lead("g1", { closed_at: "2026-12-31T23:30:00.000Z" }),
      // 20h30 de 30/11 em São Paulo: novembro, fora.
      lead("g2", { closed_at: "2026-11-30T23:30:00.000Z" }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar("http://localhost/api/v1/metrics/metas");
    expect(status).toBe(200);
    expect(data.periodo).toBe("2026-12-01");
    expect(data.motivo).toBeNull();
    expect((data.window as { from: string }).from).toBe("2026-12-01T03:00:00.000Z");
    const metas = data.metas as MetaNaResposta[];
    expect(metas).toHaveLength(1);
    expect(metas[0]!.realizado).toBe(1);
  });

  it("controle: 00h05 de 01/01 em São Paulo já é janeiro, e 22h de 31/12 fica fora", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T03:05:00.000Z"));
    permitido();
    const dados = naOrganizacaoDeSaoPaulo(setembro());
    dados.crm_metas = [meta("m1", { alvo: 10, periodo: "2027-01-01" })];
    dados.crm_leads = [
      // 00h02 de 01/01 em São Paulo: dentro.
      lead("g1", { closed_at: "2027-01-01T03:02:00.000Z" }),
      // 22h de 31/12 em São Paulo: dezembro, fora (em UTC já contava como janeiro).
      lead("g2", { closed_at: "2027-01-01T01:00:00.000Z" }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar("http://localhost/api/v1/metrics/metas");
    expect(status).toBe(200);
    expect(data.periodo).toBe("2027-01-01");
    expect((data.window as { from: string }).from).toBe("2027-01-01T03:00:00.000Z");
    const metas = data.metas as MetaNaResposta[];
    expect(metas).toHaveLength(1);
    expect(metas[0]!.realizado).toBe(1);
  });

  it("Tóquio (UTC+9): 00h30 de 01/01 lá, ainda 31/12 em UTC e em São Paulo, já é janeiro", async () => {
    // Fuso diferente do padrão: se a rota ignorasse `organizations.timezone` e
    // caísse em São Paulo (ou em UTC), o período seria dezembro.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T15:30:00.000Z"));
    permitido();
    const dados: Record<string, Linha[]> = {
      ...setembro(),
      organizations: [{ id: ORG_ID, timezone: "Asia/Tokyo" }],
    };
    dados.crm_metas = [meta("m1", { alvo: 10, periodo: "2027-01-01" })];
    dados.crm_leads = [
      // 00h10 de 01/01 em Tóquio: dentro.
      lead("g1", { closed_at: "2026-12-31T15:10:00.000Z" }),
      // 23h50 de 31/12 em Tóquio: dezembro, fora.
      lead("g2", { closed_at: "2026-12-31T14:50:00.000Z" }),
    ];
    const { client } = fakeSupabase(dados);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { status, data } = await chamar("http://localhost/api/v1/metrics/metas");
    expect(status).toBe(200);
    expect(data.periodo).toBe("2027-01-01");
    expect((data.window as { from: string }).from).toBe("2026-12-31T15:00:00.000Z");
    const metas = data.metas as MetaNaResposta[];
    expect(metas).toHaveLength(1);
    expect(metas[0]!.realizado).toBe(1);
  });
});

/**
 * A venda registrada na meta em VALOR: conta pelo dia dela, como no Painel de
 * vendas. Setembro em São Paulo, meta de R$ 10.000, com a conta feita à mão:
 *
 *   A: ganho em agosto, vendeu R$ 5.000 em 10/08 e R$ 3.000 em 12/09
 *   B: ainda aberto, vendeu R$ 2.000 em 30/09
 *   C: ganho em setembro por R$ 1.000, sem venda registrada
 *   D: ganho em setembro, vendeu R$ 4.000 em 01/09 e R$ 1.500 em 01/10
 *
 *   setembro = 3.000 + 2.000 + 1.000 + 4.000 = R$ 10.000
 */
describe("GET /api/v1/metrics/metas: a venda registrada na meta em valor", () => {
  const url = (de: string, ate: string) => `http://localhost/api/v1/metrics/metas?from=${de}&to=${ate}`;
  const SETEMBRO = url("2026-09-01T03:00:00.000Z", "2026-10-01T03:00:00.000Z");
  const AGOSTO = url("2026-08-01T03:00:00.000Z", "2026-09-01T03:00:00.000Z");

  function venda(id: string, lead_id: string | null, data: string, valor_cents: number, parcial: Linha = {}): Linha {
    return {
      id,
      organization_id: ORG_ID,
      lead_id,
      contact_id: "c1",
      data,
      valor_cents,
      currency: "BRL",
      created_by: "quem-registrou",
      ...parcial,
    };
  }

  function exemplo(): Record<string, Linha[]> {
    return {
      organizations: [{ id: ORG_ID, timezone: "America/Sao_Paulo" }],
      crm_metas: [
        meta("set", { indicador: "valor_vendido", alvo: 10_000_00 }),
        meta("ago", { indicador: "valor_vendido", alvo: 10_000_00, periodo: "2026-08-01" }),
      ],
      crm_pipelines: [{ id: "f1", name: "Comercial", organization_id: ORG_ID }],
      contacts: [{ id: "c1", organization_id: ORG_ID }],
      crm_leads: [
        // O valor do card é a soma das vendas dele, como o gatilho da 9450 grava.
        lead("A", {
          closed_at: "2026-08-10T15:00:00.000Z",
          value_cents: 8_000_00,
          valor_pelas_vendas: true,
          owner_user_id: "u1",
          pipeline_id: "f1",
        }),
        lead("B", {
          status: "open",
          closed_at: null,
          value_cents: 2_000_00,
          valor_pelas_vendas: true,
          owner_user_id: "u2",
        }),
        lead("C", { closed_at: "2026-09-20T15:00:00.000Z", value_cents: 1_000_00, owner_user_id: "u1" }),
        lead("D", {
          closed_at: "2026-09-01T15:00:00.000Z",
          value_cents: 5_500_00,
          valor_pelas_vendas: true,
          owner_user_id: "u2",
          pipeline_id: "f1",
        }),
      ],
      vendas_registradas: [
        venda("a1", "A", "2026-08-10", 5_000_00),
        venda("a2", "A", "2026-09-12", 3_000_00),
        venda("b1", "B", "2026-09-30", 2_000_00),
        venda("d1", "D", "2026-09-01", 4_000_00),
        venda("d2", "D", "2026-10-01", 1_500_00),
      ],
    };
  }

  async function ler(dados: Record<string, Linha[]>, pedido = SETEMBRO, erroEm?: string) {
    permitido();
    const { client, consultas } = fakeSupabase(dados, erroEm);
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { status, data } = await chamar(pedido);
    const metas = (data?.metas ?? []) as Array<MetaNaResposta & { id: string; realizado_truncado: boolean }>;
    return { status, consultas, metas, realizado: Object.fromEntries(metas.map((m) => [m.id, m.realizado])) };
  }

  it("cada venda conta no mês dela, em qualquer etapa, e o ganho com venda não conta de novo", async () => {
    const { metas } = await ler(exemplo());
    expect(metas[0]).toMatchObject({ realizado: 10_000_00, percentual: 100, falta: 0, atingida: true });
  });

  it("a recompra de setembro não muda a meta de agosto, que já fechou", async () => {
    expect((await ler(exemplo(), AGOSTO)).realizado).toEqual({ ago: 5_000_00 });
  });

  it("a venda é do responsável pelo negócio e do funil dele", async () => {
    const dados = exemplo();
    dados.crm_metas = [
      meta("u1", { indicador: "valor_vendido", alvo: 1, vendedor_id: "u1" }),
      meta("u2", { indicador: "valor_vendido", alvo: 1, vendedor_id: "u2" }),
      meta("f1", { indicador: "valor_vendido", alvo: 1, pipeline_id: "f1" }),
      meta("quem-registrou", { indicador: "valor_vendido", alvo: 1, vendedor_id: "quem-registrou" }),
    ];
    // Sem negócio, a venda é de quem a registrou e não tem funil.
    dados.vendas_registradas!.push(venda("s1", null, "2026-09-15", 700_00));
    expect((await ler(dados)).realizado).toEqual({
      u1: 4_000_00,
      u2: 6_000_00,
      f1: 7_000_00,
      "quem-registrou": 700_00,
    });
  });

  it("fica de fora a venda de negócio ou de contato que quem pede não lê, e a de outra moeda", async () => {
    const dados = exemplo();
    dados.vendas_registradas!.push(
      venda("x1", "negocio-escondido", "2026-09-15", 900_00),
      venda("x2", null, "2026-09-15", 900_00, { contact_id: "contato-escondido" }),
      venda("x3", "A", "2026-09-15", 900_00, { currency: "USD" }),
      venda("x4", "A", "2026-09-15", 900_00, { organization_id: ORG_VIZINHA }),
    );
    expect((await ler(dados)).realizado).toEqual({ set: 10_000_00 });
  });

  it("lê além da primeira página, e diz quando a leitura parou no teto", async () => {
    const dados = exemplo();
    const muitas = (n: number) => Array.from({ length: n }, (_, i) => venda(`m${i}`, "B", "2026-09-15", 1_00));
    dados.vendas_registradas = muitas(1_200);
    expect((await ler(dados)).metas[0]).toMatchObject({ realizado: 2_200_00, realizado_truncado: false });
    dados.vendas_registradas = muitas(5_001);
    expect((await ler(dados)).metas[0]).toMatchObject({ realizado: 6_000_00, realizado_truncado: true });
  });

  it("a meta por quantidade continua contando negócios ganhos, sem ler as vendas", async () => {
    const dados = exemplo();
    dados.crm_metas = [meta("q", { alvo: 10 })];
    const { realizado, consultas } = await ler(dados);
    expect(realizado).toEqual({ q: 2 });
    expect(consultas.some((c) => c.tabela === "vendas_registradas")).toBe(false);
  });

  it.each(["vendas_registradas", "contacts"])("falha ao ler %s é erro, nunca uma meta menor", async (tabela) => {
    const dados = exemplo();
    dados.vendas_registradas!.push(venda("s1", null, "2026-09-15", 700_00));
    expect((await ler(dados, SETEMBRO, tabela)).status).toBe(500);
  });
});

/**
 * Triagem #7603: aparelho num fuso diferente do da organização (São Paulo).
 * A janela vem do mês LOCAL do aparelho; uma venda registrada tem de cair em
 * UM mês só — nunca em dois meses seguidos.
 */
describe("triagem #7603: venda registrada com o aparelho em outro fuso", () => {
  const u = (de: string, ate: string) =>
    `http://localhost/api/v1/metrics/metas?from=${encodeURIComponent(de)}&to=${encodeURIComponent(ate)}`;
  function dados(periodos: string[], data: string): Record<string, Linha[]> {
    return {
      organizations: [{ id: ORG_ID, timezone: "America/Sao_Paulo" }],
      crm_metas: periodos.map((p) => meta(p, { indicador: "valor_vendido", alvo: 1_000_00, periodo: p })),
      crm_pipelines: [],
      contacts: [{ id: "c1", organization_id: ORG_ID }],
      crm_leads: [lead("B", { status: "open", closed_at: null, value_cents: 100_00, valor_pelas_vendas: true })],
      vendas_registradas: [
        { id: "v1", organization_id: ORG_ID, lead_id: "B", contact_id: "c1", data, valor_cents: 100_00, currency: "BRL", created_by: null },
      ],
    };
  }
  async function realizado(d: Record<string, Linha[]>, url: string) {
    permitido();
    const { client } = fakeSupabase(d);
    vi.mocked(createClient).mockResolvedValue(client as never);
    const { data } = await chamar(url);
    return ((data?.metas ?? []) as Array<{ realizado: number }>).map((m) => m.realizado);
  }

  it("Manaus (UTC-4): a venda de 01/02 conta em fevereiro e NÃO em janeiro", async () => {
    const jan = await realizado(dados(["2027-01-01"], "2027-02-01"), u("2027-01-01T00:00:00-04:00", "2027-02-01T00:00:00-04:00"));
    const fev = await realizado(dados(["2027-02-01"], "2027-02-01"), u("2027-02-01T00:00:00-04:00", "2027-03-01T00:00:00-04:00"));
    expect({ jan, fev }).toEqual({ jan: [0], fev: [100_00] });
  });

  it("Lisboa (UTC+0), virada do ano: a venda de 31/12 conta em dezembro e NÃO em janeiro", async () => {
    const dez = await realizado(dados(["2026-12-01"], "2026-12-31"), u("2026-12-01T00:00:00+00:00", "2027-01-01T00:00:00+00:00"));
    const jan = await realizado(dados(["2027-01-01"], "2026-12-31"), u("2027-01-01T00:00:00+00:00", "2027-02-01T00:00:00+00:00"));
    expect({ dez, jan }).toEqual({ dez: [100_00], jan: [0] });
  });

  it("controle: aparelho em São Paulo, a venda de 31/12 às 22h (dia 31) fica em dezembro", async () => {
    const dez = await realizado(dados(["2026-12-01"], "2026-12-31"), u("2026-12-01T00:00:00-03:00", "2027-01-01T00:00:00-03:00"));
    const jan = await realizado(dados(["2027-01-01"], "2026-12-31"), u("2027-01-01T00:00:00-03:00", "2027-02-01T00:00:00-03:00"));
    expect({ dez, jan }).toEqual({ dez: [100_00], jan: [0] });
  });
});
