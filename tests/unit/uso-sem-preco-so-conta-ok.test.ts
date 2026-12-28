/**
 * ADMIN › USO — "CHAMADAS SEM PREÇO" CONTA O QUE DE FATO FICOU SEM PREÇO.
 *
 * A rota somava em `ai_unpriced_count` TODA linha de `llm_calls` com
 * `cost_cents` nulo, sem olhar `status` nem a origem da linha. Duas linhas
 * entravam sem serem furo nenhum:
 *
 *  - a de FALHA (`status = 'erro'`): o provedor recusou, zero token cobrado;
 *  - a de transcrição feita pelo SERVIÇO próprio da instalação (`purpose =
 *    'transcricao_de_audio'` com `origem_da_escolha` na lista dos serviços):
 *    custo nulo legítimo, o serviço cobra por conta própria.
 *
 * Numa instalação medida na issue (#5021) isso dava **2.461** transcrições com
 * erro contadas como "sem preço" — a tela acusava um número inflado e escondia
 * a divergência real.
 *
 * A régua certa já existia: `lib/ai/budget/check.ts` conta só `status = 'ok'` e
 * exclui a transcrição por serviço pela ORIGEM gravada na linha (o degrau 4 da
 * escada, transcrição pelo modelo da organização, CONTINUA contando — é LLM
 * cobrado por token). Esta rota passa a usar a MESMA régua
 * (`chamadaSemPrecoConta`, em `lib/ai/budget/sem-preco.ts`), e o teste roda a
 * rota de verdade para medir a RESPOSTA, não a intenção.
 *
 * O resto da resposta não muda: `ai_invocations_count`, `ai_tokens_total` e
 * `ai_cost_cents` continuam somando todas as linhas do período — inclusive as
 * que falharam. É por isso que cada caso compara o tenant INTEIRO.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import type { UsageData } from "@/app/api/v1/admin/usage/route";

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: vi.fn(async () => ({ user: { id: "admin-1" } })),
  falhaDaEscritaDePlatformAdmin: vi.fn(() => {
    throw new Error("requirePlatformAdmin não deveria falhar neste teste");
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const { GET } = await import("@/app/api/v1/admin/usage/route");
const { createAdminClient } = await import("@/lib/supabase/admin");

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";

type Linha = Record<string, unknown>;

/**
 * Dublê do PostgREST que APLICA os filtros que a rota usa.
 *
 * Um dublê que devolve as linhas escritas à mão passaria com e sem o filtro de
 * `status` — e o defeito desta issue é exatamente um filtro que falta no lado
 * de cá do banco. Aqui `eq`/`in`/`is` deixam passar só a linha que casa, e cada
 * `select` é registrado para o teste poder afirmar o que a rota PEDIU.
 */
function bancoFalso(tabelas: Record<string, Linha[]>) {
  const selects: Array<{ tabela: string; colunas: string }> = [];
  const linhas = (tabela: string) => tabelas[tabela] ?? [];

  const consulta = (tabela: string) => {
    const condicoes: Array<(l: Linha) => boolean> = [];
    let ordem: { coluna: string; ascendente: boolean } | null = null;
    let limite: number | null = null;

    const executar = () => {
      let saida = linhas(tabela).filter((l) => condicoes.every((c) => c(l)));
      if (ordem) {
        const { coluna, ascendente } = ordem;
        saida = [...saida].sort((a, b) =>
          ascendente
            ? String(a[coluna] ?? "").localeCompare(String(b[coluna] ?? ""))
            : String(b[coluna] ?? "").localeCompare(String(a[coluna] ?? "")),
        );
      }
      if (limite !== null) saida = saida.slice(0, limite);
      return { data: saida.map((l) => ({ ...l })), error: null };
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const construtor: any = {
      select(cols: string) {
        selects.push({ tabela, colunas: cols });
        return construtor;
      },
      eq(coluna: string, valor: unknown) {
        condicoes.push((l) => l[coluna] === valor);
        return construtor;
      },
      in(coluna: string, valores: readonly unknown[]) {
        condicoes.push((l) => valores.includes(l[coluna]));
        return construtor;
      },
      is(coluna: string, valor: unknown) {
        condicoes.push((l) => (l[coluna] ?? null) === valor);
        return construtor;
      },
      not(coluna: string, operador: string, valor: unknown) {
        if (operador === "is") {
          // `not("x", "is", null)` — a coluna PRECISA estar preenchida.
          condicoes.push((l) => (l[coluna] ?? null) !== (valor === "null" ? null : valor));
          return construtor;
        }
        if (operador !== "in") throw new Error(`not.${operador} não usado pela rota`);
        const lista = String(valor)
          .replace(/^\(|\)$/g, "")
          .split(",");
        condicoes.push((l) => !lista.includes(String(l[coluna] ?? "")));
        return construtor;
      },
      gte(coluna: string, valor: unknown) {
        condicoes.push((l) => String(l[coluna] ?? "") >= String(valor));
        return construtor;
      },
      lt(coluna: string, valor: unknown) {
        condicoes.push((l) => String(l[coluna] ?? "") < String(valor));
        return construtor;
      },
      gt(coluna: string, valor: unknown) {
        condicoes.push((l) => String(l[coluna] ?? "") > String(valor));
        return construtor;
      },
      order(coluna: string, opcoes?: { ascending?: boolean }) {
        ordem = { coluna, ascendente: opcoes?.ascending !== false };
        return construtor;
      },
      limit(n: number) {
        limite = n;
        return construtor;
      },
      then(aoResolver?: (v: unknown) => unknown, aoRejeitar?: (e: unknown) => unknown) {
        return Promise.resolve(executar()).then(aoResolver, aoRejeitar);
      },
    };
    return construtor;
  };

  const cliente = {
    from: (tabela: string) => ({
      select: (cols: string) => consulta(tabela).select(cols),
    }),
  };

  const colunasPedidas = (tabela: string) =>
    selects.filter((s) => s.tabela === tabela).map((s) => s.colunas);

  return { cliente, colunasPedidas };
}

/** Uma linha de `llm_calls` como o banco a guarda; o que varia é o resto. */
const chamada = (extra: Linha): Linha => ({
  id: "00000000-0000-4000-8000-000000000000",
  organization_id: ORG,
  created_at: new Date().toISOString(),
  input_tokens: 0,
  output_tokens: 0,
  cost_cents: null,
  status: "ok",
  purpose: "agent_turn",
  origem_da_escolha: null,
  ...extra,
});

async function usarUso(chamadas: Linha[]) {
  const { cliente } = bancoFalso({
    organizations: [
      { id: ORG, display_name: "Clínica A", slug: "clinica-a" },
      { id: OUTRA_ORG, display_name: "Clínica B", slug: "clinica-b" },
    ],
    contacts: [],
    messages: [
      { id: "m1", organization_id: ORG, created_at: new Date().toISOString() },
      { id: "m2", organization_id: OUTRA_ORG, created_at: new Date().toISOString() },
    ],
    conversations: [{ id: "v1", organization_id: ORG, created_at: new Date().toISOString() }],
    llm_calls: chamadas,
    ai_agents: [],
  });
  vi.mocked(createAdminClient).mockReturnValue(
    cliente as unknown as ReturnType<typeof createAdminClient>,
  );
  const resposta = await GET(new NextRequest("http://localhost/api/v1/admin/usage?range=30d"));
  const corpo = (await resposta.json()) as { data: UsageData };
  const tenant = corpo.data.tenants.find((t) => t.organization_id === ORG);
  if (!tenant) throw new Error("a organização do caso não voltou na resposta");
  return { tenant, corpo, resposta };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("'chamadas sem preço' conta o que de fato ficou sem preço", () => {
  it("três linhas nulas, duas delas com erro: a resposta diz 1, não 3", async () => {
    // O caso medido na issue, reduzido: 2 falhas sem custo (o provedor recusou)
    // e 1 chamada que terminou bem e continua sem preço conhecido.
    const { tenant } = await usarUso([
      chamada({ id: "c1", status: "erro", input_tokens: 120 }),
      chamada({ id: "c2", status: "erro", input_tokens: 80 }),
      chamada({ id: "c3", input_tokens: 50, output_tokens: 10 }),
    ]);

    // ANTES desta correção este campo valia 3 — as falhas entravam como furo.
    expect(tenant.ai_unpriced_count).toBe(1);
    // O resto da linha NÃO muda: as três chamadas aconteceram e os tokens delas
    // foram gastos, mesmo nas que falharam.
    expect(tenant).toEqual({
      organization_id: ORG,
      tenant_name: "Clínica A",
      tenant_slug: "clinica-a",
      messages_count: 1,
      ai_invocations_count: 3,
      ai_tokens_total: 260,
      ai_cost_cents: 0,
      ai_unpriced_count: 1,
      ai_reserva_da_assinatura_count: 0,
      conversations_count: 1,
      agent_name: null,
    });
  });

  it("transcrição ok pelo serviço próprio da instalação fica FORA da contagem", async () => {
    // Custo nulo legítimo: o serviço transcreve por conta própria e não informou
    // custo. É a mesma exclusão que o orçamento já faz (check.ts).
    const { tenant } = await usarUso([
      chamada({ id: "c1", input_tokens: 50 }),
      chamada({
        id: "c2",
        purpose: "transcricao_de_audio",
        origem_da_escolha: "servico_da_instalacao",
      }),
    ]);

    expect(tenant.ai_unpriced_count).toBe(1);
    expect(tenant.ai_invocations_count).toBe(2);
    expect(tenant.ai_tokens_total).toBe(50);
    expect(tenant.ai_cost_cents).toBe(0);
  });

  it("mas a transcrição pelo MODELO da organização sem preço CONTA — é LLM por token", async () => {
    // A exclusão é pela origem, não pelo `purpose`: excluir a transcrição
    // inteira apagaria o furo real do degrau 4 da escada.
    const { tenant } = await usarUso([
      chamada({
        id: "c1",
        purpose: "transcricao_de_audio",
        origem_da_escolha: "modelo_da_organizacao",
      }),
      // E transcrição SEM origem gravada conta: na dúvida, avisa.
      chamada({ id: "c2", purpose: "transcricao_de_audio" }),
    ]);

    expect(tenant.ai_unpriced_count).toBe(2);
  });

  it("a rota pede as colunas que a régua precisa ler", async () => {
    // Sem elas no `select`, `status` e `origem_da_escolha` chegam `undefined` e
    // a régua passaria a contar só o que é `ok` por acidente — o filtro da
    // transcrição viraria "tudo que não tem origem conhecida".
    const { cliente, colunasPedidas } = bancoFalso({
      organizations: [{ id: ORG, display_name: "Clínica A", slug: "clinica-a" }],
      contacts: [],
      messages: [],
      conversations: [],
      llm_calls: [],
      ai_agents: [],
    });
    vi.mocked(createAdminClient).mockReturnValue(
      cliente as unknown as ReturnType<typeof createAdminClient>,
    );
    await GET(new NextRequest("http://localhost/api/v1/admin/usage"));
    const pedidas = colunasPedidas("llm_calls").join(" ");
    for (const coluna of ["status", "purpose", "origem_da_escolha", "cost_cents"]) {
      expect(pedidas, `a rota não pede \`${coluna}\``).toContain(coluna);
    }
  });

  it("a mesma régua responde igual no orçamento e na tela (fonte única)", async () => {
    // `chamadaSemPrecoConta` é a régua em memória; o filtro PostgREST do
    // orçamento sai da MESMA lista de termos. Aqui se prende o contrato que os
    // dois lados precisam respeitar, para uma futura mudança de um lado só
    // reprovar.
    const { chamadaSemPrecoConta, FILTRO_DE_CHAMADA_SEM_PRECO } =
      await import("@/lib/ai/budget/sem-preco");
    const okSemPreco = {
      cost_cents: null,
      status: "ok",
      purpose: "agent_turn",
      origem_da_escolha: null,
    };
    expect(chamadaSemPrecoConta(okSemPreco)).toBe(true);
    expect(chamadaSemPrecoConta({ ...okSemPreco, status: "erro" })).toBe(false);
    expect(chamadaSemPrecoConta({ ...okSemPreco, cost_cents: 0 })).toBe(false);
    expect(
      chamadaSemPrecoConta({
        ...okSemPreco,
        purpose: "transcricao_de_audio",
        origem_da_escolha: "servico_da_instalacao",
      }),
    ).toBe(false);
    // O filtro SQL continua nomeando as mesmas colunas e o mesmo ponto.
    expect(FILTRO_DE_CHAMADA_SEM_PRECO).toContain("purpose.neq.transcricao_de_audio");
    expect(FILTRO_DE_CHAMADA_SEM_PRECO).toContain("origem_da_escolha.is.null");
    expect(FILTRO_DE_CHAMADA_SEM_PRECO).toContain("origem_da_escolha.not.in.(");
  });
});
