/**
 * GET /api/v1/metrics/funil — a rota da análise do funil (issue #1750).
 *
 * Dados fixados, sem banco: a rota devolve conversão com amostra, mediana de
 * dias que declara ser mediana, ganho × perda por origem com valor por moeda e
 * a contra-métrica no MESMO corpo. Caso sem dado responde vazio explicando —
 * nunca NaN, nunca 0 fingindo medição.
 *
 * O falso NÃO é ingênuo (issue #2548): ele impõe o `max_rows = 1000` do
 * PostgREST — um `.limit(5000)` devolveria 1000 linhas caladas e o `truncado`
 * nunca ligaria — aplica os filtros no dataset de cada tabela (é assim que as
 * duas leituras de `crm_leads`, criados e encerrados, se separam) e só devolve
 * `count` quando a rota pede `exact`. Sem este teto o corte não aparece no
 * teste nenhum.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { temNaN } from "@/lib/metrics/funil";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
// A moeda da organização vem do cliente de serviço (Spec 33, R3); aqui, sem moeda.
vi.mock("@/lib/metrics/moeda-da-organizacao", () => ({
  moedaDaOrganizacao: vi.fn(async () => null),
}));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const JANELA = "?from=2026-09-01T00:00:00.000Z&to=2026-10-01T00:00:00.000Z";
const URL = `http://localhost/api/v1/metrics/funil${JANELA}`;

/**
 * `supabase/config.toml` → `max_rows = 1000` (e é o padrão do Supabase
 * Cloud): o PostgREST corta a RESPOSTA nesse tanto, sem erro, mesmo com
 * `.limit()` maior. É este número que o falso aplica em TODA leitura.
 */
const MAX_ROWS = 1000;
/** O teto declarado na rota: 5 páginas de 1000 = 5000. */
const PAGINAS_MAXIMAS = 5;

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
type Resposta = { data: unknown; error: { message: string } | null };

/**
 * Query builder mínimo com a régua do SERVIDOR.
 *
 * Cada tabela tem um dataset de linhas; os filtros são aplicados nele (é
 * assim que a leitura de `created_at` e a de `closed_at` se separam sem
 * `.or()`), `range` fatia o dataset e TODA resposta é cortada em `MAX_ROWS`.
 * `count` só vem quando a rota pede `exact` na primeira página.
 */
function fakeSupabase(dados: Record<string, Linha[]>, rpc: Resposta, erroEm?: string) {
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

      const executar = (faixa: [number, number] | null): Resposta & { count: number | null } => {
        if (erroEm === tabela) return { data: null, count: null, error: { message: "falhou" } };
        const base = (dados[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
        const fatia = faixa ? base.slice(faixa[0], faixa[1] + 1) : base;
        return {
          data: fatia.slice(0, MAX_ROWS),
          count: pediuCount ? base.length : null,
          error: null,
        };
      };

      const builder: Record<string, unknown> = {};
      builder.select = (_colunas: string, opcoes?: { count?: string }) => {
        pediuCount = opcoes?.count === "exact";
        registro.contou = pediuCount;
        return builder;
      };
      builder.eq = (coluna: string, valor: unknown) => {
        registro.filtros.push([coluna, valor]);
        // Coluna ausente no dataset (ex.: `organization_id` de teste) não filtra.
        filtros.push((l) => !(coluna in l) || l[coluna] === valor);
        return builder;
      };
      builder.in = (coluna: string, valores: readonly unknown[]) => {
        registro.filtros.push([coluna, [...valores]]);
        filtros.push((l) => !(coluna in l) || valores.includes(l[coluna]));
        return builder;
      };
      // `payload->>chave` com `null`: a chave ausente é NULL, como no Postgres.
      builder.is = (caminho: string, valor: null) => {
        registro.filtros.push([caminho, valor]);
        const [coluna = "", chave = ""] = caminho.split("->>");
        filtros.push((l) => ((l[coluna] ?? {}) as Linha)[chave] == null);
        return builder;
      };
      builder.gte = (coluna: string, valor: unknown) => {
        registro.filtros.push([`${coluna} >=`, valor]);
        filtros.push(
          (l) =>
            l[coluna] !== null && l[coluna] !== undefined && String(l[coluna]) >= String(valor),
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
      builder.order = (coluna: string) => {
        registro.ordens.push(coluna);
        return builder;
      };
      builder.range = (inicio: number, fim: number) => {
        registro.faixas.push([inicio, fim]);
        return Promise.resolve(executar([inicio, fim]));
      };
      // O caminho de quem NÃO paginou (e o da sabotagem): também cortado em 1000.
      builder.limit = (n: number) => {
        const resposta = executar(null);
        return Promise.resolve({
          ...resposta,
          data: ((resposta.data as Linha[] | null) ?? []).slice(0, Math.min(n, MAX_ROWS)),
        });
      };
      builder.then = (
        ok?: (v: Resposta & { count: number | null }) => unknown,
        erro?: (e: unknown) => unknown,
      ): Promise<unknown> => Promise.resolve(executar(null)).then(ok, erro);
      return builder;
    },
    rpc: () => Promise.resolve(rpc),
  };
  return { consultas, client };
}

const ETAPAS: Linha[] = [
  { id: "A", name: "Contato", pipeline_id: "f1", position: 1 },
  { id: "B", name: "Proposta", pipeline_id: "f1", position: 2 },
];
const FUNIS: Linha[] = [{ id: "f1", name: "Vendas", position: 1 }];
const RPC_OK: Resposta = {
  data: { cliente: { turnos_p50: 6, turnos_p90: 12, descadastros: 2 } },
  error: null,
};

function lead(id: string, parcial: Record<string, unknown>): Linha {
  return {
    id,
    pipeline_id: "f1",
    stage_id: "A",
    status: "open",
    source: "instagram",
    value_cents: null,
    currency: null,
    created_at: "2026-09-10T12:00:00.000Z",
    closed_at: null,
    ...parcial,
  };
}

function atividade(leadId: string, quando: string): Linha {
  return {
    lead_id: leadId,
    payload: { from_stage_id: "A", to_stage_id: "B" },
    performed_at: quando,
  };
}

/** Fixture feliz: 4 nasceram em A, 3 passaram para B; 2 ganhos fecharam. */
function alegria(): Record<string, Linha[]> {
  return {
    crm_lead_activities: [
      atividade("l1", "2026-09-12T10:00:00.000Z"),
      atividade("l2", "2026-09-13T10:00:00.000Z"),
      atividade("l3", "2026-09-14T10:00:00.000Z"),
    ],
    crm_leads: [
      lead("l1", { stage_id: "B" }),
      lead("l2", { stage_id: "B" }),
      lead("l3", { stage_id: "B" }),
      lead("l4", { stage_id: "A" }),
      lead("g1", {
        status: "won",
        stage_id: "W",
        source: "site",
        value_cents: 120_00,
        currency: "BRL",
        created_at: "2026-09-01T00:00:00.000Z",
        closed_at: "2026-09-03T00:00:00.000Z",
      }),
      // g1 e g2 aparecem NAS DUAS leituras (criado e encerrado na janela): o
      // resultado é unido por id, então a origem não pode contá-los duas vezes.
      lead("g2", {
        status: "won",
        stage_id: "W",
        source: "site",
        value_cents: 90_00,
        currency: "BRL",
        created_at: "2026-09-01T00:00:00.000Z",
        closed_at: "2026-09-05T00:00:00.000Z",
      }),
    ],
    crm_stages: ETAPAS,
    crm_pipelines: FUNIS,
  };
}

async function chamar(): Promise<Response> {
  const { GET } = await import("./route");
  return GET(new NextRequest(URL));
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
});

describe("GET /api/v1/metrics/funil", () => {
  /**
   * O fecho pelos botões, pela IA e pelo pagamento grava `demand_closed`, não
   * `stage_changed`. Seis negócios de setembro, contados à mão:
   *   n1..n4 nasceram em Contato e foram arrastados para Proposta;
   *   n1 e n2 ganhos e n3 perdido pelo botão; n4 levado para outro funil;
   *   n5 nasceu em Proposta e foi ganho pelo botão, sem arrasto nenhum;
   *   n6 nasceu em Proposta e foi levado para outro funil.
   * Proposta: entraram os 6, passaram para Ganho n1, n2 e n5 → 3/6 = 50%.
   */
  it("ganho e perda pelo botão contam na passagem; ida para outro funil não é perda", async () => {
    permitido();
    const dia = (n: number) => `2026-09-${String(n).padStart(2, "0")}T10:00:00.000Z`;
    const move = (id: string) => ({ ...atividade(id, dia(12)), type: "stage_changed" });
    const fecha = (id: string, para: "W" | "P", extra: Linha = {}): Linha => ({
      lead_id: id,
      type: "demand_closed",
      performed_at: dia(20),
      payload: { ...extra, desfecho: para === "W" ? "won" : "lost", from_stage_id: "B", to_stage_id: para },
    });
    const ida = { to_pipeline_id: "f2", to_lead_id: "copia" };
    const fechado = (id: string, etapa: "W" | "P") =>
      lead(id, { stage_id: etapa, status: etapa === "W" ? "won" : "lost", closed_at: dia(20) });
    const { client } = fakeSupabase(
      {
        crm_pipelines: FUNIS,
        crm_stages: [
          ...ETAPAS,
          { id: "W", name: "Ganho", pipeline_id: "f1", position: 3 },
          { id: "P", name: "Perdido", pipeline_id: "f1", position: 4 },
        ],
        crm_leads: [
          fechado("n1", "W"),
          fechado("n2", "W"),
          fechado("n3", "P"),
          fechado("n4", "P"),
          fechado("n5", "W"),
          fechado("n6", "P"),
        ],
        crm_lead_activities: [
          ...["n1", "n2", "n3", "n4"].map(move),
          fecha("n1", "W"),
          fecha("n2", "W"),
          fecha("n3", "P"),
          fecha("n4", "P", ida),
          fecha("n5", "W"),
          fecha("n6", "P", ida),
          // Encerrar o ATENDIMENTO usa o mesmo tipo, sem etapa: não é passagem.
          { lead_id: "n1", type: "demand_closed", performed_at: dia(21), payload: { demanda_id: "d1", desfecho: "resolvida" } },
        ],
      },
      RPC_OK,
    );
    vi.mocked(createClient).mockResolvedValue(client as never);

    const corpo = ((await (await chamar()).json()) as { data: Record<string, unknown> }).data;
    const etapas = (corpo.conversao as { etapas: Array<{ etapa: { id: string } } & Linha> }).etapas;
    const da = (id: string) => etapas.find((l) => l.etapa.id === id);
    expect(da("A")).toMatchObject({ entraram: 4, passaram: 4, taxa: 1 });
    expect(da("B")).toMatchObject({ entraram: 6, passaram: 3, taxa: 0.5, desvios: 1 });
    expect(da("W")).toMatchObject({ entraram: 3 });
    expect(da("P")).toMatchObject({ entraram: 1 });
  });

  /**
   * O perdido que o contato reabriu ao voltar a escrever (`lead_reopened`, só com
   * a etapa de destino). Quatro negócios nasceram em Proposta, contados à mão:
   *   r1 perdido, reaberto e ganho; r2 perdido, reaberto e ainda aberto;
   *   n1 ganho direto; n2 perdido.
   * Mais r3: perdido em agosto, reaberto em setembro e ganho.
   * Proposta: entraram os 5, passaram para Ganho r1, n1 e r3 → 3/5 = 60%.
   * Sem ler a reabertura: entraram 4 (r3 não), passou só n1 → 25%.
   */
  it("o perdido reaberto volta à etapa: o ganho dele conta como passagem", async () => {
    permitido();
    const dia = (n: number) => `2026-09-${String(n).padStart(2, "0")}T10:00:00.000Z`;
    const fecha = (id: string, para: "W" | "P", n: number): Linha => ({
      lead_id: id,
      type: "demand_closed",
      performed_at: dia(n),
      payload: { desfecho: para === "W" ? "won" : "lost", from_stage_id: "B", to_stage_id: para },
    });
    const reabre = (id: string, n: number): Linha => ({
      lead_id: id,
      type: "lead_reopened",
      performed_at: dia(n),
      payload: { conversation_id: "c", etapa_da_perda: "B", etapa_de_volta: "B", lost_reason: "preco", janela_dias: 30 },
    });
    const { client } = fakeSupabase(
      {
        crm_pipelines: FUNIS,
        crm_stages: [
          ...ETAPAS,
          { id: "W", name: "Ganho", pipeline_id: "f1", position: 3 },
          { id: "P", name: "Perdido", pipeline_id: "f1", position: 4 },
        ],
        crm_leads: [
          lead("r1", { stage_id: "W", status: "won", closed_at: dia(20) }),
          lead("r2", { stage_id: "B" }),
          lead("n1", { stage_id: "W", status: "won", closed_at: dia(20) }),
          lead("n2", { stage_id: "P", status: "lost", closed_at: dia(14) }),
          lead("r3", { stage_id: "W", status: "won", created_at: "2026-08-05T10:00:00.000Z", closed_at: dia(20) }),
        ],
        crm_lead_activities: [
          fecha("r1", "P", 14),
          reabre("r1", 16),
          fecha("r1", "W", 20),
          fecha("r2", "P", 14),
          reabre("r2", 16),
          fecha("n1", "W", 20),
          fecha("n2", "P", 14),
          reabre("r3", 2),
          fecha("r3", "W", 20),
        ],
      },
      RPC_OK,
    );
    vi.mocked(createClient).mockResolvedValue(client as never);

    const corpo = ((await (await chamar()).json()) as { data: Record<string, unknown> }).data;
    const etapas = (corpo.conversao as { etapas: Array<{ etapa: { id: string } } & Linha> }).etapas;
    const da = (id: string) => etapas.find((l) => l.etapa.id === id);
    expect(da("B")).toMatchObject({ entraram: 5, passaram: 3, taxa: 0.6, saidas_sem_entrada_na_janela: 0 });
    expect(da("W")).toMatchObject({ entraram: 3 });
    // A perda que houve continua contada: r1, r2 e n2 passaram por Perdido.
    expect(da("P")).toMatchObject({ entraram: 3 });
  });

  it("devolve conversão com amostra, mediana de dias e ganho × perda por origem", async () => {
    permitido();
    const { consultas, client } = fakeSupabase(alegria(), RPC_OK);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = ((await res.json()) as { data: Record<string, unknown> }).data;

    const conversao = corpo.conversao as {
      etapas: Array<{
        etapa: { id: string };
        entraram: number;
        passaram: number;
        taxa: number | null;
        amostra: number;
      }>;
    };
    const a = conversao.etapas.find((l) => l.etapa.id === "A");
    expect(a?.entraram).toBe(4);
    expect(a?.passaram).toBe(3);
    expect(a?.taxa).toBe(0.75);
    expect(a?.amostra).toBe(4);

    const dias = corpo.dias_ate_fechar as {
      medida: string;
      mediana: number | null;
      amostra: number;
    };
    expect(dias.medida).toBe("mediana");
    expect(dias.mediana).toBe(3);
    expect(dias.amostra).toBe(2);

    const origem = corpo.origem as {
      linhas: Array<{ origem: string; status: string; quantidade: number; por_moeda: unknown[] }>;
      valor_por_moeda: boolean;
    };
    expect(origem.valor_por_moeda).toBe(true);
    expect(origem.linhas.map((l) => `${l.origem}:${l.status}`)).toEqual([
      "instagram:open",
      "site:won",
    ]);
    // Dedup: g1 veio das DUAS leituras e conta uma vez só.
    expect(origem.linhas.find((l) => l.status === "won")?.quantidade).toBe(2);
    expect(origem.linhas.find((l) => l.status === "won")?.por_moeda).toEqual([
      { moeda: "BRL", quantidade: 2, valor_cents: 210_00 },
    ]);

    const contra = corpo.contra_metrica as {
      turnos: { p50: number | null } | null;
      opt_outs: { quantidade: number | null } | null;
      nota: string;
    };
    expect(contra.turnos?.p50).toBe(6);
    expect(contra.opt_outs?.quantidade).toBe(2);
    expect(contra.nota).toContain("turnos até o desfecho");

    expect(corpo.truncado).toBe(false);
    expect(corpo.vazio).toBeNull();
    expect(temNaN(corpo)).toBe(false);

    // Janela aplicada em TODAS as leituras, com a coluna certa em cada uma.
    const atividades = consultas.find((c) => c.tabela === "crm_lead_activities");
    expect(atividades?.filtros).toEqual([
      ["organization_id", ORG_ID],
      ["type", ["stage_changed", "demand_closed", "lead_reopened"]],
      ["payload->>demanda_id", null],
      ["performed_at >=", "2026-09-01T00:00:00.000Z"],
      ["performed_at <", "2026-10-01T00:00:00.000Z"],
    ]);
    const leads = consultas.filter((c) => c.tabela === "crm_leads");
    expect(leads).toHaveLength(2);
    expect(leads[0]?.filtros.map((f) => f[0])).toEqual([
      "organization_id",
      "created_at >=",
      "created_at <",
    ]);
    expect(leads[1]?.filtros.map((f) => f[0])).toEqual([
      "organization_id",
      "closed_at >=",
      "closed_at <",
    ]);
    expect(consultas).toHaveLength(5);
  });

  it("lê 1.200 linhas inteiras apesar do teto de 1.000 do PostgREST (issue #2548)", async () => {
    permitido();
    const N = 1200;
    const { consultas, client } = fakeSupabase(
      {
        crm_lead_activities: Array.from({ length: N }, (_, i) =>
          atividade(`x${i}`, "2026-09-12T10:00:00.000Z"),
        ),
        crm_leads: Array.from({ length: N }, (_, i) => lead(`x${i}`, { stage_id: "B" })),
        crm_stages: ETAPAS,
        crm_pipelines: FUNIS,
      },
      RPC_OK,
    );
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = ((await res.json()) as { data: Record<string, unknown> }).data;

    // Com `.limit(LIMITE)` isto seria 1000 (o servidor corta em max_rows).
    const conversao = corpo.conversao as {
      etapas: Array<{ etapa: { id: string }; entraram: number; passaram: number }>;
    };
    const a = conversao.etapas.find((l) => l.etapa.id === "A");
    expect(a?.entraram).toBe(N);
    expect(a?.passaram).toBe(N);
    // Página 2 veio CURTA (200 linhas) e ainda assim não é fim: o fim veio do count.
    expect(corpo.truncado).toBe(false);
    expect(temNaN(corpo)).toBe(false);

    const paginas = consultas
      .filter((c) => c.tabela === "crm_lead_activities")
      .map((c) => c.faixas[0]);
    expect(paginas).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    const ordens = consultas.filter((c) => c.tabela === "crm_lead_activities").map((c) => c.ordens);
    expect(ordens).toEqual([
      ["performed_at", "id"],
      ["performed_at", "id"],
    ]);
    // `count` exato SÓ na primeira página — é ele que prova o fim.
    expect(
      consultas.filter((c) => c.tabela === "crm_lead_activities").map((c) => c.contou),
    ).toEqual([true, false]);

    const criados = consultas.filter(
      (c) => c.tabela === "crm_leads" && c.filtros.some((f) => f[0] === "created_at >="),
    );
    expect(criados.map((c) => c.faixas[0])).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(criados.map((c) => c.ordens[0])).toEqual(["created_at", "created_at"]);
    const encerrados = consultas.filter(
      (c) => c.tabela === "crm_leads" && c.filtros.some((f) => f[0] === "closed_at >="),
    );
    expect(encerrados).toHaveLength(1);
    expect(encerrados[0]?.ordens).toEqual(["closed_at", "id"]);
  });

  it("acima do teto de 5.000 linhas responde truncado: true", async () => {
    permitido();
    const N = PAGINAS_MAXIMAS * 1000 + 1;
    const { consultas, client } = fakeSupabase(
      {
        crm_lead_activities: Array.from({ length: N }, (_, i) =>
          atividade(`x${i}`, "2026-09-12T10:00:00.000Z"),
        ),
        crm_leads: [lead("x0", { stage_id: "B" })],
        crm_stages: ETAPAS,
        crm_pipelines: FUNIS,
      },
      RPC_OK,
    );
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = ((await res.json()) as { data: Record<string, unknown> }).data;

    expect(corpo.truncado).toBe(true);
    const paginas = consultas
      .filter((c) => c.tabela === "crm_lead_activities")
      .map((c) => c.faixas[0]);
    expect(paginas).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
      [3000, 3999],
      [4000, 4999],
    ]);
  });

  it("erro numa das leituras paginadas vira 500 apontando a tabela", async () => {
    permitido();
    const { client } = fakeSupabase({ crm_lead_activities: [] }, RPC_OK, "crm_leads");
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(500);
    const erro = (await res.json()) as { error: { code?: string; message: string } };
    expect(erro.error.message).toContain("crm_leads");
  });

  it("conta a passagem gravada como { de, para } (agente, handoff, agenda)", async () => {
    permitido();
    const fila = alegria();
    // l3 movido pela IA: lib/leads/agent-stage-sync.ts grava `{ de, para }`.
    fila.crm_lead_activities = [
      atividade("l1", "2026-09-12T10:00:00.000Z"),
      atividade("l2", "2026-09-13T10:00:00.000Z"),
      {
        lead_id: "l3",
        payload: { passo_do_agente: "qualificou", de: "A", para: "B" },
        performed_at: "2026-09-14T10:00:00.000Z",
      },
    ];
    const { client } = fakeSupabase(fila, RPC_OK);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = ((await res.json()) as { data: Record<string, unknown> }).data;
    const conversao = corpo.conversao as {
      etapas: Array<{
        etapa: { id: string };
        entraram: number;
        passaram: number;
        taxa: number | null;
      }>;
    };
    const a = conversao.etapas.find((l) => l.etapa.id === "A");
    expect(a?.passaram).toBe(3);
    expect(a?.taxa).toBe(0.75);
  });

  it("sem dado nenhum: devolve vazio explicando, com números nulos e sem NaN", async () => {
    permitido();
    const { client } = fakeSupabase(
      {
        crm_lead_activities: [],
        crm_leads: [],
        crm_stages: ETAPAS,
        crm_pipelines: FUNIS,
      },
      { data: { cliente: { turnos_p50: null, turnos_p90: null, descadastros: 0 } }, error: null },
    );
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = ((await res.json()) as { data: Record<string, unknown> }).data;

    const vazio = corpo.vazio as { motivo: string } | null;
    expect(vazio?.motivo).toContain("sem dado");
    expect((corpo.conversao as { etapas: unknown[] }).etapas).toEqual([]);
    expect((corpo.dias_ate_fechar as { mediana: number | null }).mediana).toBeNull();
    expect((corpo.origem as { linhas: unknown[] }).linhas).toEqual([]);
    expect(temNaN(corpo)).toBe(false);
  });

  it("falha na RPC de contra-métrica não derruba a rota: vem null com a razão", async () => {
    permitido();
    const { client } = fakeSupabase(
      {
        crm_lead_activities: [],
        crm_leads: [],
        crm_stages: ETAPAS,
        crm_pipelines: FUNIS,
      },
      { data: null, error: { message: "RPC indisponível" } },
    );
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = ((await res.json()) as { data: Record<string, unknown> }).data;
    const contra = corpo.contra_metrica as { turnos: unknown; nota: string };
    expect(contra.turnos).toBeNull();
    expect(contra.nota).toContain("não medida");
    expect(temNaN(corpo)).toBe(false);
  });

  // ─── As duas parcelas do período (fatia 2, item 1, da #3602) ──────────────

  it("devolve vendido único (R$ 3.000) e recorrência nova (R$ 500/mês) SEPARADOS", async () => {
    permitido();
    const dados = alegria();
    dados.crm_leads = [
      lead("g1", {
        status: "won",
        stage_id: "W",
        source: "site",
        value_cents: 300_000,
        recurring_value_cents: 50_000,
        recurring_period: "monthly",
        currency: "BRL",
        created_at: "2026-09-01T00:00:00.000Z",
        closed_at: "2026-09-03T00:00:00.000Z",
      }),
      // O segundo ganho da janela não tem recorrência: entra no único.
      lead("g2", {
        status: "won",
        stage_id: "W",
        source: "site",
        value_cents: null,
        currency: "BRL",
        created_at: "2026-09-01T00:00:00.000Z",
        closed_at: "2026-09-05T00:00:00.000Z",
      }),
    ];
    const { client } = fakeSupabase(dados, RPC_OK);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = ((await res.json()) as { data: Record<string, unknown> }).data;

    // Antes do conserto o bloco não existia: a matriz por origem somava só
    // `value_cents` e a recorrência nova do mês não aparecia em número nenhum.
    expect(corpo).toHaveProperty("valores_do_periodo");

    const valores = corpo.valores_do_periodo as {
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
    expect(valores.truncado).toBe(false);

    // A fronteira: nada somado — nem campo, nem valor.
    expect(valores).not.toHaveProperty("total");
    expect(valores).not.toHaveProperty("total_centavos");
    expect(JSON.stringify(corpo)).not.toContain("350000");
    expect(temNaN(corpo)).toBe(false);
  });

  it("retrocompatível: sem recorrência o único é o de sempre e a recorrência é zero", async () => {
    permitido();
    const { client } = fakeSupabase(alegria(), RPC_OK);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    const corpo = ((await res.json()) as { data: Record<string, unknown> }).data;
    const valores = corpo.valores_do_periodo as {
      unico: { centavos: number | null; negocios: number };
      recorrente_mensal: { centavos: number | null; negocios: number };
      negocios_com_recorrencia: number;
    };
    // A fixture da alegria soma 120,00 + 90,00 nos dois ganhos — o mesmo número
    // que a matriz por origem já mostrava. Nada muda para quem não usa o campo.
    expect(valores.unico.centavos).toBe(210_00);
    expect(valores.unico.negocios).toBe(2);
    expect(valores.recorrente_mensal.centavos).toBe(0);
    expect(valores.recorrente_mensal.negocios).toBe(0);
    expect(valores.negocios_com_recorrencia).toBe(0);
  });

  it("período respeitado: ganho FORA da janela não conta em nenhuma das duas parcelas", async () => {
    permitido();
    const dados = alegria();
    dados.crm_leads = [
      lead("g4", {
        status: "won",
        stage_id: "W",
        source: "site",
        value_cents: 300_000,
        recurring_value_cents: 50_000,
        recurring_period: "monthly",
        currency: "BRL",
        created_at: "2026-08-01T00:00:00.000Z",
        closed_at: "2026-08-31T23:00:00.000Z",
      }),
      lead("g1", {
        status: "won",
        stage_id: "W",
        source: "site",
        value_cents: 200_000,
        currency: "BRL",
        created_at: "2026-09-01T00:00:00.000Z",
        closed_at: "2026-09-10T00:00:00.000Z",
      }),
    ];
    const { client } = fakeSupabase(dados, RPC_OK);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    const corpo = ((await res.json()) as { data: Record<string, unknown> }).data;
    const valores = corpo.valores_do_periodo as {
      unico: { centavos: number | null; negocios: number };
      recorrente_mensal: { centavos: number | null };
      negocios_com_recorrencia: number;
    };
    expect(valores.unico.centavos).toBe(200_000);
    expect(valores.unico.negocios).toBe(1);
    expect(valores.recorrente_mensal.centavos).toBe(0);
    expect(valores.negocios_com_recorrencia).toBe(0);
  });

  it("leitura recusada para quem não é agent", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: fail("forbidden_role", "Papel insuficiente.", 403, {}),
    } as never);

    const { GET } = await import("./route");
    const res = await GET(new NextRequest(URL));
    expect(res.status).toBe(403);
    expect(createClient).not.toHaveBeenCalled();
  });
});

/**
 * CARACTERIZAÇÃO — o corpo INTEIRO, não campo a campo.
 *
 * Os casos acima conferem os campos que cada um discute. Estes fixam a resposta
 * toda, para que mover a montagem para `lib/metrics/funil-da-organizacao.ts`
 * (a mesma que a ferramenta `crm_get_funnel_report` chama) não mude nem uma
 * chave do que a tela e as integrações já leem. Foram gravados ANTES da
 * extração, com a montagem ainda dentro da rota.
 */
describe("GET /api/v1/metrics/funil — o corpo inteiro (caracterização)", () => {
  it("fixture feliz: a resposta completa", async () => {
    permitido();
    const { client } = fakeSupabase(alegria(), RPC_OK);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toMatchInlineSnapshot(`
      {
        "base": "Negócios criados OU encerrados na janela; passagens de etapa registradas na janela. Negócios classificados como NÃO comerciais ficam fora da conta comercial (#4191).",
        "contra_metrica": {
          "fonte": "fn_atrito_metrics (mesma janela; a rota /api/v1/metrics/atrito mede o restante do índice)",
          "nota": "Doutrina §3.3: a taxa de conversão é publicada junto do custo de empurrá-la — turnos até o desfecho e opt-outs.",
          "opt_outs": {
            "denominador": "contatos bloqueados na janela",
            "quantidade": 2,
          },
          "turnos": {
            "denominador": "demandas encerradas na janela",
            "p50": 6,
            "p90": 12,
          },
        },
        "conversao": {
          "amostra": 7,
          "etapas": [
            {
              "amostra": 4,
              "desvios": 0,
              "entraram": 4,
              "etapa": {
                "id": "A",
                "nome": "Contato",
                "posicao": 1,
              },
              "funil": "Vendas",
              "passaram": 3,
              "pipeline_id": "f1",
              "proxima": {
                "id": "B",
                "nome": "Proposta",
                "posicao": 2,
              },
              "saidas_sem_entrada_na_janela": 0,
              "taxa": 0.75,
            },
            {
              "amostra": 3,
              "desvios": 0,
              "entraram": 3,
              "etapa": {
                "id": "B",
                "nome": "Proposta",
                "posicao": 2,
              },
              "funil": "Vendas",
              "passaram": 0,
              "pipeline_id": "f1",
              "proxima": null,
              "saidas_sem_entrada_na_janela": 0,
              "taxa": null,
            },
          ],
          "notas": [
            "Contagem por lead distinto em cada coluna; a taxa é passaram ÷ entraram, com a amostra da própria linha.",
            "Entraram = criados na etapa ou movidos para ela DENTRO da janela; saídas de quem já estava antes saem em saidas_sem_entrada_na_janela.",
            "Só conta a passagem para a etapa imediatamente seguinte por posição; saltos e retrocessos ficam em desvios.",
          ],
        },
        "dias_ate_fechar": {
          "amostra": 2,
          "exclui": "Só ganhos com fechamento na janela: abertos e perdidos ficam de fora.",
          "ignorados": 0,
          "mediana": 3,
          "medida": "mediana",
          "p25": 2.5,
          "p75": 3.5,
          "por_funil": [
            {
              "amostra": 2,
              "funil": "Vendas",
              "mediana": 3,
              "p25": 2.5,
              "p75": 3.5,
              "pipeline_id": "f1",
            },
          ],
        },
        "janela": {
          "from": "2026-09-01T00:00:00.000Z",
          "to": "2026-10-01T00:00:00.000Z",
        },
        "origem": {
          "linhas": [
            {
              "origem": "instagram",
              "por_moeda": [
                {
                  "moeda": "sem moeda",
                  "quantidade": 4,
                  "valor_cents": 0,
                },
              ],
              "quantidade": 4,
              "status": "open",
            },
            {
              "origem": "site",
              "por_moeda": [
                {
                  "moeda": "BRL",
                  "quantidade": 2,
                  "valor_cents": 21000,
                },
              ],
              "quantidade": 2,
              "status": "won",
            },
          ],
          "valor_por_moeda": true,
        },
        "truncado": false,
        "valores_do_periodo": {
          "base": "Negócios GANHOS com \`closed_at\` dentro da janela; valor único é \`value_cents\` e recorrência nova é \`recurring_value_cents\` mensal. As duas parcelas nunca são somadas.",
          "moeda": "BRL",
          "moeda_mista": false,
          "negocios_com_recorrencia": 0,
          "nota": null,
          "por_moeda": [
            {
              "moeda": "BRL",
              "negocios": 2,
              "negocios_com_recorrencia": 0,
              "recorrente_mensal_centavos": 0,
              "unico_centavos": 21000,
            },
          ],
          "recorrente_mensal": {
            "centavos": 0,
            "negocios": 0,
          },
          "truncado": false,
          "unico": {
            "centavos": 21000,
            "negocios": 2,
          },
        },
        "vazio": null,
      }
    `);
  });

  it("sem dado e com a contra-métrica falhando: a resposta completa", async () => {
    permitido();
    const { client } = fakeSupabase(
      { crm_lead_activities: [], crm_leads: [], crm_stages: ETAPAS, crm_pipelines: FUNIS },
      { data: null, error: { message: "RPC indisponível" } },
    );
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toMatchInlineSnapshot(`
      {
        "base": "Negócios criados OU encerrados na janela; passagens de etapa registradas na janela. Negócios classificados como NÃO comerciais ficam fora da conta comercial (#4191).",
        "contra_metrica": {
          "fonte": "fn_atrito_metrics",
          "nota": "Contra-métrica não medida nesta resposta: RPC indisponível",
          "opt_outs": null,
          "turnos": null,
        },
        "conversao": {
          "amostra": 0,
          "etapas": [],
          "notas": [
            "Contagem por lead distinto em cada coluna; a taxa é passaram ÷ entraram, com a amostra da própria linha.",
            "Entraram = criados na etapa ou movidos para ela DENTRO da janela; saídas de quem já estava antes saem em saidas_sem_entrada_na_janela.",
            "Só conta a passagem para a etapa imediatamente seguinte por posição; saltos e retrocessos ficam em desvios.",
          ],
        },
        "dias_ate_fechar": {
          "amostra": 0,
          "exclui": "Só ganhos com fechamento na janela: abertos e perdidos ficam de fora.",
          "ignorados": 0,
          "mediana": null,
          "medida": "mediana",
          "p25": null,
          "p75": null,
          "por_funil": [],
        },
        "janela": {
          "from": "2026-09-01T00:00:00.000Z",
          "to": "2026-10-01T00:00:00.000Z",
        },
        "origem": {
          "linhas": [],
          "valor_por_moeda": true,
        },
        "truncado": false,
        "valores_do_periodo": {
          "base": "Negócios GANHOS com \`closed_at\` dentro da janela; valor único é \`value_cents\` e recorrência nova é \`recurring_value_cents\` mensal. As duas parcelas nunca são somadas.",
          "moeda": null,
          "moeda_mista": false,
          "negocios_com_recorrencia": 0,
          "nota": null,
          "por_moeda": [],
          "recorrente_mensal": {
            "centavos": 0,
            "negocios": 0,
          },
          "truncado": false,
          "unico": {
            "centavos": 0,
            "negocios": 0,
          },
        },
        "vazio": {
          "motivo": "Nenhum ganho, perda ou aberto a contar na janela, e nenhuma passagem de etapa. Isto é 'sem dado', não 'conversão zero' — a taxa fica nula até chegar amostra.",
        },
      }
    `);
  });

  it("erro de leitura: código e mensagem exatos", async () => {
    permitido();
    const { client } = fakeSupabase({ crm_lead_activities: [] }, RPC_OK, "crm_stages");
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: unknown }).error).toMatchInlineSnapshot(`
      {
        "code": "internal_error",
        "message": "crm_stages: falhou",
      }
    `);
  });

  it.each([
    ["data sem fuso", "?from=2026-09-01&to=2026-10-01T00:00:00.000Z"],
    ["janela invertida", "?from=2026-10-01T00:00:00.000Z&to=2026-09-01T00:00:00.000Z"],
  ])("janela recusada (%s): 422 e nenhuma leitura", async (_caso, query) => {
    permitido();
    const { consultas, client } = fakeSupabase(alegria(), RPC_OK);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const { GET } = await import("./route");
    const res = await GET(new NextRequest(`http://localhost/api/v1/metrics/funil${query}`));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "validation_failed",
    );
    expect(consultas).toHaveLength(0);
  });
});

describe("GET /api/v1/metrics/funil: origem e troca de funil", () => {
  const SET = (dia: number) => `2026-09-${String(dia).padStart(2, "0")}T12:00:00.000Z`;
  const MOTIVO = "moved_to_another_pipeline";
  const saida = (parcial: Record<string, unknown> = {}) =>
    lead("o1", { status: "lost", lost_reason: MOTIVO, closed_at: SET(10), ...parcial });
  const copia = (parcial: Record<string, unknown> = {}) =>
    lead("d1", { pipeline_id: "f2", status: "won", created_at: SET(10), closed_at: SET(20), retomado_de_lead_id: null, ...parcial });

  let consultas: ReturnType<typeof fakeSupabase>["consultas"] = [];
  async function origemDe(leads: Linha[], atividades: Linha[] = []): Promise<string[]> {
    permitido();
    const falso = fakeSupabase(
      { crm_pipelines: FUNIS, crm_stages: ETAPAS, crm_lead_activities: atividades, crm_leads: leads },
      RPC_OK,
    );
    consultas = falso.consultas;
    vi.mocked(createClient).mockResolvedValue(falso.client as never);
    const corpo = ((await (await chamar()).json()) as { data: Record<string, unknown> }).data;
    return (corpo.origem as { linhas: Array<{ status: string; quantidade: number }> }).linhas.map(
      (l) => `${l.status}:${l.quantidade}`,
    );
  }

  it("troca com o motivo próprio: o cartão de saída não é perdido; a cópia ganha conta uma vez", async () => {
    expect(await origemDe([saida(), copia()])).toEqual(["won:1"]);
  });

  it("troca só com o vínculo e outro motivo: também não é perdido", async () => {
    const vinculada = saida({ lost_reason: "price", levado_para: "d1" });
    expect(await origemDe([vinculada, copia()])).toEqual(["won:1"]);
  });

  it("criada antes da janela e levada dentro dela: sai de origem", async () => {
    // Motivo comum com vínculo: só a leitura das cópias sobre a união (criados + encerrados) a reconhece.
    const antiga = saida({ created_at: "2026-07-01T12:00:00.000Z", lost_reason: "price", levado_para: "d1" });
    expect(await origemDe([antiga, copia()])).toEqual(["won:1"]);
  });

  it("nova tentativa em outro funil (origem encerrada, cópia aponta para ela): a perda continua", async () => {
    const origem = saida({ lost_reason: "price", levado_para: "d1" });
    const tentativa = copia({ status: "open", closed_at: null, retomado_de_lead_id: "o1" });
    expect(await origemDe([origem, tentativa])).toEqual(["lost:1", "open:1"]);
  });

  it("vínculo para cópia que não existe, com outro motivo: a perda continua", async () => {
    expect(await origemDe([saida({ lost_reason: "price", levado_para: "sumiu" })])).toEqual(["lost:1"]);
  });

  it("perda sem motivo continua perda", async () => {
    expect(await origemDe([saida({ lost_reason: null })])).toEqual(["lost:1"]);
  });

  // ─── A perda depois de reabrir: o vínculo é de um fecho ANTERIOR ────────────
  const ORG = { organization_id: ORG_ID };
  /** A linha que a troca grava no card de saída, logo depois de fechá-lo. */
  const ida = (quando: string, parcial: Linha = {}): Linha => ({
    ...ORG,
    lead_id: "o1",
    type: "demand_closed",
    performed_at: quando,
    payload: { desfecho: "lost", to_pipeline_id: "f2", to_lead_id: "d1" },
    ...parcial,
  });
  const vinculada = (parcial: Linha = {}) =>
    saida({ lost_reason: "price", levado_para: "d1", ...parcial });
  const copiaDaOrigem = (parcial: Linha = {}) => copia({ copia_de: "o1", ...parcial });

  it("levado, reaberto e perdido de verdade: a perda conta", async () => {
    const leads = [vinculada({ closed_at: SET(25) }), copiaDaOrigem()];
    expect(await origemDe(leads, [ida(SET(10))])).toEqual(["won:1", "lost:1"]);
  });

  it("o fecho da perda de verdade não é uma ida: não a transforma em troca", async () => {
    const perda = ida(SET(25), { payload: { desfecho: "lost", to_stage_id: "P" } });
    const leads = [vinculada({ closed_at: SET(25) }), copiaDaOrigem()];
    expect(await origemDe(leads, [perda, ida(SET(10))])).toEqual(["won:1", "lost:1"]);
  });

  it("reaberto e levado de novo com a cópia reaproveitada: é troca", async () => {
    const leads = [vinculada({ closed_at: SET(25) }), copiaDaOrigem()];
    const idas = [ida(SET(10)), ida("2026-09-25T12:00:01.000Z")];
    expect(await origemDe(leads, idas)).toEqual(["won:1"]);
    expect(await origemDe(leads, [...idas].reverse())).toEqual(["won:1"]);
  });

  it("troca sem a atividade de ida gravada: continua troca", async () => {
    expect(await origemDe([vinculada(), copiaDaOrigem()])).toEqual(["won:1"]);
    // A ida de OUTRO card não fala deste.
    const deOutro = ida(SET(1), { lead_id: "o2" });
    expect(await origemDe([vinculada(), copiaDaOrigem()], [deOutro])).toEqual(["won:1"]);
  });

  it("vínculo herdado da origem (a cópia é de outro card): a perda conta", async () => {
    expect(await origemDe([vinculada(), copiaDaOrigem({ copia_de: "outro" })])).toEqual([
      "won:1",
      "lost:1",
    ]);
  });

  it("nova tentativa continua perda, mesmo com uma ida gravada depois do fecho", async () => {
    const tentativa = copiaDaOrigem({ status: "open", closed_at: null, retomado_de_lead_id: "o1" });
    expect(await origemDe([vinculada(), tentativa], [ida(SET(12))])).toEqual(["lost:1", "open:1"]);
  });

  // `closed_at` e `performed_at` vêm em microssegundos e sem os zeros do fim.
  it.each([
    ["1 µs antes", "123455", "123456", ["won:1", "lost:1"]],
    ["antes, com os zeros do fim cortados", "123", "123456", ["won:1", "lost:1"]],
    ["no mesmo instante", "123456", "123456", ["won:1"]],
    ["1 µs depois", "123457", "123456", ["won:1"]],
    ["depois, com os zeros do fim cortados", "1235", "123456", ["won:1"]],
  ])("ida %s do fecho atual", async (_caso, daIda, doFecho, esperado) => {
    const em = (fracao: string) => `2026-09-10T12:00:00.${fracao}+00:00`;
    const leads = [vinculada({ closed_at: em(doFecho) }), copiaDaOrigem()];
    expect(await origemDe(leads, [ida(em(daIda))])).toEqual(esperado);
  });

  it("só pergunta pelas idas dos cards em dúvida, na organização; sem dúvida, nenhuma consulta", async () => {
    const lidas = () => consultas.filter((c) => c.tabela === "crm_lead_activities").slice(1);
    await origemDe([
      saida({ levado_para: "d1" }), // motivo próprio: já sai
      vinculada({ id: "o2" }), // a cópia é de outro card
      vinculada({ id: "o3", levado_para: "sumiu" }),
      vinculada({ id: "o4", levado_para: undefined }),
      vinculada({ id: "o5", status: "won" }),
      copiaDaOrigem(),
    ]);
    expect(lidas()).toEqual([]);

    await origemDe([vinculada(), vinculada({ id: "o2" }), copiaDaOrigem()], [ida(SET(10))]);
    expect(lidas()).toHaveLength(1);
    expect(lidas()[0]?.filtros).toEqual([
      ["organization_id", ORG_ID],
      ["type", "demand_closed"],
      ["payload->>demanda_id", null],
      ["lead_id", ["o1"]],
    ]);
    expect(lidas()[0]?.ordens).toEqual(["performed_at", "id"]);
  });

  it("a leitura das idas cortada no teto avisa em `truncado`; com erro, a rota responde 500", async () => {
    const agosto = Array.from({ length: PAGINAS_MAXIMAS * MAX_ROWS + 1 }, () =>
      ida("2026-08-10T12:00:00.000Z"),
    );
    const base = { crm_pipelines: FUNIS, crm_stages: ETAPAS, crm_leads: [vinculada(), copiaDaOrigem()] };
    permitido();
    const cortado = fakeSupabase({ ...base, crm_lead_activities: agosto }, RPC_OK);
    vi.mocked(createClient).mockResolvedValue(cortado.client as never);
    const corpo = (await (await chamar()).json()) as { data: { truncado: boolean } };
    expect(corpo.data.truncado).toBe(true);

    // Só a SEGUNDA leitura de atividades falha: a primeira é a da janela.
    const bom = fakeSupabase({ ...base, crm_lead_activities: [] }, RPC_OK);
    const ruim = fakeSupabase({}, RPC_OK, "crm_lead_activities");
    let leituras = 0;
    const client = {
      ...bom.client,
      from: (t: string) =>
        (t === "crm_lead_activities" && ++leituras === 2 ? ruim : bom).client.from(t),
    };
    vi.mocked(createClient).mockResolvedValue(client as never);
    expect((await chamar()).status).toBe(500);
    expect(leituras).toBe(2);
  });
});
