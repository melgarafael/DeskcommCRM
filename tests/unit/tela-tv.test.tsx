/**
 * A TELA DE TV (#6429, fatia 1) — meta do mês por loja com projeção pelo
 * ritmo, ranking do mês e faixa «Hoje», mais a atualização automática e a
 * garantia de que «Somente leitura» não recebe ação nenhuma.
 *
 * Cada caso prende uma promessa:
 *   1. os três blocos aparecem com dados de exemplo e números calculados;
 *   2. o intervalo é de 20 s e é limpo no desmonte;
 *   3. «Somente leitura» abre a tela, mas não há botão nem link de ação;
 *   4. os dados de outra organização NÃO entram em bloco nenhum (o filtro de
 *      `organization_id` é provado pelo banco falso, que guarda as duas orgs);
 *   5. papel fora dos papéis humanos é recusado ANTES de qualquer consulta.
 */
import { createElement, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lerTelaTv } from "@/lib/tv/ler-tela-tv";
import { projetarPeloRitmo, type TelaTvDados } from "@/lib/tv/resumo-tela-tv";

import { TelaTv } from "@/app/app/tv/_components/TelaTv";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";
const V3 = "33333333-3333-4333-8333-333333333333";
const VX = "99999999-9999-4999-8999-999999999999";
const AGORA = new Date("2026-12-17T15:00:00.000Z"); // 12:00 em São Paulo

function comIdioma(no: ReactNode, locale: "pt-BR" | "es" = "pt-BR") {
  return render(createElement(IdiomaProvider, { locale, children: no }));
}

function telaExemplo(patch: Partial<TelaTvDados> = {}): TelaTvDados {
  return {
    periodo: "2026-12-01",
    dia: "2026-12-17",
    fuso: "America/Sao_Paulo",
    gerado_em: AGORA.toISOString(),
    moeda: "BRL",
    metas_por_loja: [
      {
        loja_id: "setor-a",
        loja_nome: "Loja A",
        indicador: "valor_vendido",
        alvo: 300_000,
        vendido: 250_000,
        percentual: 83,
        atingida: false,
        projecao: 455_882,
      },
      {
        loja_id: "setor-b",
        loja_nome: "Loja B",
        indicador: "vendas_ganhas",
        alvo: 4,
        vendido: 1,
        percentual: 25,
        atingida: false,
        projecao: 2,
      },
    ],
    ranking: [
      { posicao: 1, vendedor_id: V2, nome: "Bruno", vendas: 2, centavos: 150_000 },
      { posicao: 2, vendedor_id: V1, nome: "Ana", vendas: 3, centavos: 100_000 },
    ],
    hoje: { leads_novos: 3, passados_pela_ia: 2, visitas: 1, propostas: 4, vendas: 5 },
    truncado: false,
    ...patch,
  };
}

// ─── Banco falso: aplica filtros de verdade, e guarda as DUAS organizações ───

type Linha = Record<string, unknown>;
type Filtro =
  | { op: "eq" | "gte" | "lt" | "is"; col: string; val: unknown }
  | { op: "in"; col: string; val: unknown[] };

interface Resultado {
  data: Linha[] | null;
  error: { message: string } | null;
  count: number | null;
}

const TABELAS: Record<string, Linha[]> = {
  crm_metas: [
    { organization_id: ORG, vendedor_id: V1, indicador: "valor_vendido", alvo: 100_000, periodo: "2026-12-01" },
    { organization_id: ORG, vendedor_id: V2, indicador: "valor_vendido", alvo: 200_000, periodo: "2026-12-01" },
    { organization_id: ORG, vendedor_id: V3, indicador: "vendas_ganhas", alvo: 4, periodo: "2026-12-01" },
    { organization_id: OUTRA_ORG, vendedor_id: VX, indicador: "valor_vendido", alvo: 99_999_999, periodo: "2026-12-01" },
    { organization_id: OUTRA_ORG, vendedor_id: VX, indicador: "vendas_ganhas", alvo: 50, periodo: "2026-12-01" },
  ],
  attendant_sectors: [
    { organization_id: ORG, id: "setor-a", name: "Loja A" },
    { organization_id: ORG, id: "setor-b", name: "Loja B" },
    { organization_id: OUTRA_ORG, id: "setor-x", name: "Outra Loja" },
  ],
  attendant_sector_members: [
    { organization_id: ORG, sector_id: "setor-a", user_id: V1 },
    { organization_id: ORG, sector_id: "setor-a", user_id: V2 },
    { organization_id: ORG, sector_id: "setor-b", user_id: V3 },
    { organization_id: OUTRA_ORG, sector_id: "setor-x", user_id: VX },
  ],
  crm_leads: [
    // Loja A: R$ 1.000 + R$ 1.500; um ganho em dólar conta como venda, não soma valor.
    { organization_id: ORG, id: "d1", status: "won", closed_at: "2026-12-10T15:00:00.000Z", owner_user_id: V1, value_cents: 100_000, currency: "BRL", created_at: "2026-12-01T12:00:00.000Z" },
    { organization_id: ORG, id: "d2", status: "won", closed_at: "2026-12-17T14:00:00.000Z", owner_user_id: V2, value_cents: 150_000, currency: "BRL", created_at: "2026-12-10T12:00:00.000Z" },
    { organization_id: ORG, id: "d4", status: "won", closed_at: "2026-12-11T15:00:00.000Z", owner_user_id: V1, value_cents: 50_000, currency: "USD", created_at: "2026-12-05T12:00:00.000Z" },
    // Loja B: um ganho de valor, para contar no ranking (a meta dela é por quantidade).
    { organization_id: ORG, id: "d3", status: "won", closed_at: "2026-12-12T15:00:00.000Z", owner_user_id: V3, value_cents: 50_000, currency: "BRL", created_at: "2026-12-02T12:00:00.000Z" },
    // Ganho sem dono: entra no ranking com o rótulo genérico.
    { organization_id: ORG, id: "d5", status: "won", closed_at: "2026-12-16T15:00:00.000Z", owner_user_id: null, value_cents: 70_000, currency: "BRL", created_at: "2026-12-03T12:00:00.000Z" },
    // Perdido: nunca entra.
    { organization_id: ORG, id: "d6", status: "lost", closed_at: "2026-12-13T15:00:00.000Z", owner_user_id: V2, value_cents: 900_000, currency: "BRL", created_at: "2026-12-03T12:00:00.000Z" },
    // Lead novo de hoje (aberto) — conta na faixa «Hoje».
    { organization_id: ORG, id: "l1", status: "open", closed_at: null, owner_user_id: null, value_cents: null, currency: null, created_at: "2026-12-17T12:00:00.000Z" },
    // Lead de ontem: não conta em «leads novos».
    { organization_id: ORG, id: "l2", status: "open", closed_at: null, owner_user_id: null, value_cents: null, currency: null, created_at: "2026-12-16T12:00:00.000Z" },
    // Outra organização: valores enormes e lead novo de hoje — se o org-scope
    // sumir de qualquer consulta, os números deste teste deixam de bater.
    { organization_id: OUTRA_ORG, id: "dx", status: "won", closed_at: "2026-12-17T14:00:00.000Z", owner_user_id: VX, value_cents: 99_999_999, currency: "BRL", created_at: "2026-12-17T12:00:00.000Z" },
  ],
  passagens_de_atendimento: [
    { organization_id: ORG, id: "p1", criado_em: "2026-12-17T13:00:00.000Z" },
    { organization_id: ORG, id: "p2", criado_em: "2026-12-16T13:00:00.000Z" },
    { organization_id: OUTRA_ORG, id: "px", criado_em: "2026-12-17T13:00:00.000Z" },
  ],
  calendar_event_types: [
    { organization_id: ORG, id: "vt1", category: "visita" },
    { organization_id: ORG, id: "rt1", category: "retorno" },
    { organization_id: OUTRA_ORG, id: "vtx", category: "visita" },
  ],
  calendar_appointments: [
    { organization_id: ORG, id: "a1", event_type_id: "vt1", starts_at: "2026-12-17T14:00:00.000Z", cancelled_at: null },
    { organization_id: ORG, id: "a2", event_type_id: "vt1", starts_at: "2026-12-17T15:00:00.000Z", cancelled_at: "2026-12-17T10:00:00.000Z" },
    { organization_id: ORG, id: "a3", event_type_id: "vt1", starts_at: "2026-12-18T14:00:00.000Z", cancelled_at: null },
    { organization_id: ORG, id: "a4", event_type_id: "rt1", starts_at: "2026-12-17T14:00:00.000Z", cancelled_at: null },
    { organization_id: OUTRA_ORG, id: "ax", event_type_id: "vtx", starts_at: "2026-12-17T14:00:00.000Z", cancelled_at: null },
  ],
  crm_proposals: [
    { organization_id: ORG, id: "pr1", sent_at: "2026-12-17T13:00:00.000Z" },
    { organization_id: ORG, id: "pr2", sent_at: "2026-12-16T13:00:00.000Z" },
    { organization_id: OUTRA_ORG, id: "prx", sent_at: "2026-12-17T13:00:00.000Z" },
  ],
};

function passaNoFiltro(linha: Linha, filtro: Filtro): boolean {
  const valor = linha[filtro.col];
  if (filtro.op === "eq") return valor === filtro.val;
  if (filtro.op === "is") return valor === filtro.val;
  if (filtro.op === "in") return filtro.val.includes(valor);
  if (typeof valor !== "string" || typeof filtro.val !== "string") return false;
  if (filtro.op === "gte") return valor >= filtro.val;
  return valor < filtro.val;
}

function bancoFalso(): { db: SupabaseClient; consultas: () => number; tabelasLidas: string[] } {
  let consultas = 0;
  const tabelasLidas: string[] = [];

  function cadeia(tabela: string) {
    const filtros: Filtro[] = [];
    let contar = false;
    let head = false;
    const ordens: Array<{ col: string; asc: boolean }> = [];
    let faixa: [number, number] | null = null;
    let limite: number | null = null;

    const executar = (): Resultado => {
      tabelasLidas.push(tabela);
      const linhas = (TABELAS[tabela] ?? []).filter((l) => filtros.every((f) => passaNoFiltro(l, f)));
      for (const ordem of [...ordens].reverse()) {
        linhas.sort((a, b) => {
          const va = a[ordem.col];
          const vb = b[ordem.col];
          const cmp = va === vb ? 0 : String(va ?? "") < String(vb ?? "") ? -1 : 1;
          return ordem.asc ? cmp : -cmp;
        });
      }
      const total = linhas.length;
      let pedaco = faixa ? linhas.slice(faixa[0], faixa[1] + 1) : linhas;
      if (limite !== null) pedaco = pedaco.slice(0, limite);
      return { data: head ? null : pedaco, error: null, count: contar ? total : null };
    };

    const c = {
      select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
        contar = opts?.count === "exact";
        head = opts?.head === true;
        return c;
      },
      eq: (col: string, val: unknown) => (filtros.push({ op: "eq", col, val }), c),
      gte: (col: string, val: unknown) => (filtros.push({ op: "gte", col, val }), c),
      lt: (col: string, val: unknown) => (filtros.push({ op: "lt", col, val }), c),
      in: (col: string, val: unknown[]) => (filtros.push({ op: "in", col, val }), c),
      is: (col: string, val: unknown) => (filtros.push({ op: "is", col, val }), c),
      order: (col: string, opts?: { ascending?: boolean }) => {
        ordens.push({ col, asc: opts?.ascending !== false });
        return c;
      },
      range: (ini: number, fim: number) => {
        faixa = [ini, fim];
        return c;
      },
      limit: (n: number) => {
        limite = n;
        return c;
      },
      then: (onfulfilled: (v: Resultado) => unknown) => Promise.resolve(executar()).then(onfulfilled),
    };
    return c;
  }

  const db = {
    from: (tabela: string) => {
      consultas += 1;
      return cadeia(tabela);
    },
  } as unknown as SupabaseClient;
  return { db, consultas: () => consultas, tabelasLidas };
}

async function lerComFake(role: "viewer" | "agent" | "manager" | "admin" | "ai_operator" = "viewer") {
  const banco = bancoFalso();
  const nomes = vi.fn(async (ids: string[]) => {
    const mapa = new Map<string, string | null>();
    for (const id of ids) {
      if (id === V1) mapa.set(id, "Ana");
      if (id === V2) mapa.set(id, "Bruno");
      if (id === V3) mapa.set(id, "Carla");
    }
    return mapa;
  });
  const r = await lerTelaTv({
    db: banco.db,
    orgId: ORG,
    role,
    fuso: "America/Sao_Paulo",
    moeda: "BRL",
    nomeDaOrganizacao: "Empresa Exemplo",
    agora: AGORA,
    nomesDaEquipe: nomes,
  });
  return { r, ...banco, nomes };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("TelaTv (componente)", () => {
  it("renderiza meta do mês por loja com projeção, ranking e faixa «Hoje»", () => {
    comIdioma(createElement(TelaTv, { tela: telaExemplo() }));

    expect(screen.getByText("Tela de TV")).toBeTruthy();
    expect(screen.getByTestId("tv-metas").textContent).toContain("Loja A");
    expect(screen.getByTestId("tv-metas").textContent).toContain("Loja B");

    // O formatador usa espaço inseparável depois do símbolo da moeda.
    const semNbsp = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\u00a0/g, " ");
    const linhaA = document.querySelector('[data-meta-loja="Loja A"]');
    expect(semNbsp(linhaA?.querySelector("[data-meta-vendido]"))).toBe("R$ 2.500,00");
    expect(semNbsp(linhaA?.querySelector("[data-meta-alvo]"))).toBe("R$ 3.000,00");
    expect(semNbsp(linhaA?.querySelector("[data-meta-percentual]"))).toBe("83%");
    expect(semNbsp(linhaA?.querySelector("[data-meta-projecao]"))).toBe("R$ 4.558,82");

    const linhaB = document.querySelector('[data-meta-loja="Loja B"]');
    expect(linhaB?.querySelector("[data-meta-vendido]")?.textContent).toBe("1");
    expect(linhaB?.querySelector("[data-meta-alvo]")?.textContent).toBe("4");
    expect(linhaB?.querySelector("[data-meta-projecao]")?.textContent).toBe("2");

    const ranking = screen.getByTestId("tv-ranking");
    expect(ranking.textContent).toContain("Bruno");
    expect(ranking.textContent).toContain("Ana");
    expect(semNbsp(ranking.querySelector('[data-ranking-vendedor="' + V2 + '"] [data-ranking-valor]'))).toBe("R$ 1.500,00");

    const hoje = screen.getByTestId("tv-hoje");
    expect(hoje.querySelector('[data-hoje="leads_novos"]')?.textContent).toContain("3");
    expect(hoje.querySelector('[data-hoje="passados_pela_ia"]')?.textContent).toContain("2");
    expect(hoje.querySelector('[data-hoje="visitas"]')?.textContent).toContain("1");
    expect(hoje.querySelector('[data-hoje="propostas"]')?.textContent).toContain("4");
    expect(hoje.querySelector('[data-hoje="vendas"]')?.textContent).toContain("5");

    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("atualiza sozinha a cada 20 s e limpa o temporizador no desmonte", () => {
    vi.useFakeTimers();
    const vista = comIdioma(createElement(TelaTv, { tela: telaExemplo() }));
    expect(router.refresh).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(19_999);
    });
    expect(router.refresh).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(router.refresh).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(router.refresh).toHaveBeenCalledTimes(2);

    vista.unmount();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it("só leitura: papel viewer abre a tela e não recebe nenhum botão de ação", async () => {
    const { r, consultas } = await lerComFake("viewer");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(consultas()).toBeGreaterThan(0);

    comIdioma(createElement(TelaTv, { tela: r.tela }));
    expect(screen.getByTestId("tela-tv")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(document.querySelector("input, select, textarea")).toBeNull();
  });
});

describe("lerTelaTv", () => {
  it("calcula meta por loja (soma dos vendedores), projeção pelo ritmo, ranking e «Hoje»", async () => {
    const { r, nomes } = await lerComFake("viewer");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { tela } = r;

    // A meta de Loja A é R$ 1.000 + R$ 2.000 = R$ 3.000; vendido R$ 2.500
    // (o ganho em dólar conta como venda, mas não soma no valor em BRL).
    expect(tela.metas_por_loja).toHaveLength(2);
    const a = tela.metas_por_loja.find((m) => m.loja_nome === "Loja A");
    expect(a).toMatchObject({
      indicador: "valor_vendido",
      alvo: 300_000,
      vendido: 250_000,
      percentual: 83,
      atingida: false,
      projecao: 455_882, // 250_000 ÷ 17 dias × 31 dias
    });
    const b = tela.metas_por_loja.find((m) => m.loja_nome === "Loja B");
    expect(b).toMatchObject({
      indicador: "vendas_ganhas",
      alvo: 4,
      vendido: 1,
      percentual: 25,
      projecao: 2,
    });

    // Ranking do mês: Bruno (1500), Ana (1000), sem dono (700), Carla (500).
    expect(tela.ranking.map((l) => [l.nome, l.vendas, l.centavos])).toEqual([
      ["Bruno", 1, 150_000],
      ["Ana", 2, 100_000],
      [null, 1, 70_000],
      ["Carla", 1, 50_000],
    ]);
    expect(tela.ranking[0]?.posicao).toBe(1);
    expect(nomes).toHaveBeenCalledTimes(1);
    expect(nomes.mock.calls[0]?.[0]).not.toContain(VX);

    expect(tela.hoje).toEqual({
      leads_novos: 1,
      passados_pela_ia: 1,
      visitas: 1,
      propostas: 1,
      vendas: 1,
    });
    expect(tela.truncado).toBe(false);
  });

  it("isola a organização: dados da outra org não aparecem em bloco nenhum", async () => {
    const { r } = await lerComFake("viewer");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const texto = JSON.stringify(r.tela);

    // Nenhum valor da outra organização (R$ 999.999,99 / 50 vendas / 1 venda de hoje).
    expect(texto).not.toContain("99999999");
    expect(texto).not.toContain(VX);
    expect(texto).not.toContain("Outra Loja");
    expect(r.tela.metas_por_loja.some((m) => m.alvo === 99_999_999 || m.alvo === 50)).toBe(false);
    expect(r.tela.ranking.some((l) => l.vendedor_id === VX)).toBe(false);
    expect(r.tela.hoje.vendas).toBe(1);
    expect(r.tela.hoje.leads_novos).toBe(1);
    expect(r.tela.hoje.passados_pela_ia).toBe(1);
    expect(r.tela.hoje.visitas).toBe(1);
    expect(r.tela.hoje.propostas).toBe(1);
  });

  it.each(["ai_operator", "desconhecido", null] as const)(
    "recusa papel %s antes de consultar o banco",
    async (papel) => {
      const banco = bancoFalso();
      const r = await lerTelaTv({
        db: banco.db,
        orgId: ORG,
        role: papel,
        fuso: "America/Sao_Paulo",
        moeda: "BRL",
        nomeDaOrganizacao: "Empresa Exemplo",
        agora: AGORA,
      });
      expect(r).toEqual({ ok: false, motivo: "sem_permissao" });
      expect(banco.consultas()).toBe(0);
      expect(banco.tabelasLidas).toEqual([]);
    },
  );
});

describe("projetarPeloRitmo", () => {
  it("é vendido do mês até hoje ÷ dias corridos × dias do mês", () => {
    expect(projetarPeloRitmo({ vendido: 250_000, diasCorridos: 17, diasDoMes: 31 })).toBe(455_882);
    expect(projetarPeloRitmo({ vendido: 0, diasCorridos: 17, diasDoMes: 31 })).toBe(0);
    expect(projetarPeloRitmo({ vendido: 10, diasCorridos: 0, diasDoMes: 31 })).toBeNull();
  });
});
