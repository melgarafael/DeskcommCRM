/**
 * O «MODO TV» DO DESEMPENHO (#6429, decisão A') — a tela de TV deixou de ser
 * página própria (`/app/tv` foi removida) e virou um modo de `/app/metrics`,
 * em tela cheia, com as contas do Desempenho.
 *
 * Cada caso prende uma promessa do CR:
 *   1. não existe página `/app/tv`; o modo TV é um modo do Desempenho e o link
 *      «Abrir modo TV» é a porta;
 *   2. a meta por loja usa a MESMA projeção do painel «Meta do mês»
 *      (`projetarFimDaJanela`), não a régua antiga `vendido ÷ dias corridos`;
 *   3. pessoa em dois setores conta em UM só setor (não conta em dobro);
 *   4. o componente está em tela cheia, é só leitura (sem botão/campo), avisa
 *      quando a conta não é «Somente leitura», e atualiza sozinho a cada 20 s;
 *   5. `lerTelaTv` só lê ranking e «Hoje» — não tem leitura própria de meta;
 *   6. os dados de outra organização NÃO entram (filtro por `organization_id`),
 *      e papel fora dos humanos é recusado ANTES de qualquer consulta.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { SupabaseClient } from "@supabase/supabase-js";
import { projetarFimDaJanela } from "@/lib/metrics/meta-em-valor";
import { agruparMetasPorLoja, type SetorComMembros } from "@/lib/metrics/meta-por-loja";
import { lerTelaTv } from "@/lib/tv/ler-tela-tv";
import type { TelaTvDados } from "@/lib/tv/resumo-tela-tv";

import { AbrirModoTv } from "@/app/app/metrics/_components/AbrirModoTv";
import { ModoTvDoDesempenho } from "@/app/app/metrics/_components/ModoTvDoDesempenho";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const RAIZ = join(__dirname, "..", "..");
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";
const V3 = "33333333-3333-4333-8333-333333333333";
const VX = "99999999-9999-4999-8999-999999999999";
const AGORA = new Date("2026-12-17T15:00:00.000Z"); // 12:00 em São Paulo
const JANELA_DO_MES = { from: "2026-12-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" };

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
    ranking: [
      { posicao: 1, vendedor_id: V2, nome: "Bruno", vendas: 2, centavos: 150_000 },
      { posicao: 2, vendedor_id: V1, nome: "Ana", vendas: 3, centavos: 100_000 },
    ],
    hoje: { leads_novos: 3, passados_pela_ia: 2, visitas: 1, propostas: 4, vendas: 5 },
    truncado: false,
    ...patch,
  };
}

function lojasExemplo() {
  return [
    {
      loja_id: "setor-a",
      loja_nome: "Loja A",
      indicador: "valor_vendido" as const,
      alvo: 300_000,
      realizado: 250_000,
      percentual: 83,
      falta: 50_000,
      atingida: false,
      projecao: 466_165,
    },
    {
      loja_id: "setor-b",
      loja_nome: "Loja B",
      indicador: "vendas_ganhas" as const,
      alvo: 4,
      realizado: 1,
      percentual: 25,
      falta: 3,
      atingida: false,
      projecao: 2,
    },
  ];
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
  crm_leads: [
    // Loja A: R$ 1.000 + R$ 1.500; um ganho em dólar conta como venda, não soma valor.
    { organization_id: ORG, id: "d1", status: "won", closed_at: "2026-12-10T15:00:00.000Z", owner_user_id: V1, value_cents: 100_000, currency: "BRL", created_at: "2026-12-01T12:00:00.000Z" },
    { organization_id: ORG, id: "d2", status: "won", closed_at: "2026-12-17T14:00:00.000Z", owner_user_id: V2, value_cents: 150_000, currency: "BRL", created_at: "2026-12-10T12:00:00.000Z" },
    { organization_id: ORG, id: "d4", status: "won", closed_at: "2026-12-11T15:00:00.000Z", owner_user_id: V1, value_cents: 50_000, currency: "USD", created_at: "2026-12-05T12:00:00.000Z" },
    // Loja B: um ganho de valor, para contar no ranking.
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

describe("modo TV dentro do Desempenho (estrutura)", () => {
  it("não existe página própria /app/tv; o modo é de /app/metrics e tem porta no Desempenho", () => {
    expect(existsSync(join(RAIZ, "app", "app", "tv"))).toBe(false);
    const pagina = readFileSync(join(RAIZ, "app", "app", "metrics", "page.tsx"), "utf8");
    expect(pagina).toContain('modo === "tv"');
    expect(pagina).toContain("ModoTvDoDesempenho");
    expect(pagina).toContain("AbrirModoTv");
  });

  it("o link «Abrir modo TV» aponta para /app/metrics?modo=tv", () => {
    comIdioma(createElement(AbrirModoTv));
    const link = screen.getByRole("link", { name: "Abrir modo TV" });
    expect(link.getAttribute("href")).toBe("/app/metrics?modo=tv");
  });
});

describe("ModoTvDoDesempenho (componente)", () => {
  it("quem tem uma venda só aparece com «1 venda», e não «1 vendas»", () => {
    const ranking = [{ posicao: 1, vendedor_id: V2, nome: "Bruno", vendas: 1, centavos: 150_000 }];
    comIdioma(createElement(ModoTvDoDesempenho, { tela: telaExemplo({ ranking }), lojas: lojasExemplo(), papel: "viewer" }));
    expect(document.querySelector("[data-ranking-vendas]")?.textContent).toBe("1 venda");
  });

  it("renderiza em tela cheia a meta por loja, o ranking e a faixa «Hoje»", () => {
    comIdioma(createElement(ModoTvDoDesempenho, { tela: telaExemplo(), lojas: lojasExemplo(), papel: "viewer" }));

    const raiz = screen.getByTestId("modo-tv");
    expect(raiz.getAttribute("data-tela-cheia")).toBe("true");
    expect(raiz.className).toContain("fixed");
    expect(raiz.className).toContain("inset-0");
    expect(screen.getByText("Modo TV")).toBeTruthy();

    expect(screen.getByTestId("tv-metas").textContent).toContain("Loja A");
    expect(screen.getByTestId("tv-metas").textContent).toContain("Loja B");

    const semNbsp = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\u00a0/g, " ");
    const linhaA = document.querySelector('[data-meta-loja="Loja A"]');
    expect(semNbsp(linhaA?.querySelector("[data-meta-vendido]"))).toBe("R$ 2.500,00");
    expect(semNbsp(linhaA?.querySelector("[data-meta-alvo]"))).toBe("R$ 3.000,00");
    expect(semNbsp(linhaA?.querySelector("[data-meta-percentual]"))).toBe("83%");
    expect(semNbsp(linhaA?.querySelector("[data-meta-projecao]"))).toBe("R$ 4.661,65");

    const linhaB = document.querySelector('[data-meta-loja="Loja B"]');
    expect(linhaB?.querySelector("[data-meta-vendido]")?.textContent).toBe("1");
    expect(linhaB?.querySelector("[data-meta-alvo]")?.textContent).toBe("4");
    expect(linhaB?.querySelector("[data-meta-projecao]")?.textContent).toBe("2");

    const ranking = screen.getByTestId("tv-ranking");
    expect(ranking.textContent).toContain("Bruno");
    expect(ranking.textContent).toContain("Ana");
    expect(semNbsp(ranking.querySelector('[data-ranking-vendedor="' + V2 + '"] [data-ranking-valor]'))).toBe("R$ 1.500,00");

    expect(semNbsp(ranking.querySelector("[data-ranking-vendas]"))).toBe("2 vendas");

    const hoje = screen.getByTestId("tv-hoje");
    expect(hoje.querySelector('[data-hoje="leads_novos"]')?.textContent).toContain("3");
    expect(hoje.querySelector('[data-hoje="passados_pela_ia"]')?.textContent).toContain("2");
    expect(hoje.querySelector('[data-hoje="visitas"]')?.textContent).toContain("1");
    expect(hoje.querySelector('[data-hoje="propostas"]')?.textContent).toContain("4");
    expect(hoje.querySelector('[data-hoje="vendas"]')?.textContent).toContain("5");

    // Só leitura: nenhum botão/campo; o único link é a saída para o Desempenho.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelector("input, select, textarea")).toBeNull();
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("/app/metrics");
  });

  it("avisa quando a conta não é «Somente leitura» e não avisa no viewer", () => {
    const vista = comIdioma(
      createElement(ModoTvDoDesempenho, { tela: telaExemplo(), lojas: lojasExemplo(), papel: "agent" }),
    );
    expect(document.querySelector("[data-aviso-papel]")?.textContent).toContain("Somente leitura");
    vista.unmount();

    comIdioma(createElement(ModoTvDoDesempenho, { tela: telaExemplo(), lojas: lojasExemplo(), papel: "viewer" }));
    expect(document.querySelector("[data-aviso-papel]")).toBeNull();
  });

  it("atualiza sozinha a cada 20 s e limpa o temporizador no desmonte", () => {
    vi.useFakeTimers();
    const vista = comIdioma(
      createElement(ModoTvDoDesempenho, { tela: telaExemplo(), lojas: lojasExemplo(), papel: "viewer" }),
    );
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
});

describe("agruparMetasPorLoja (a conta do modo TV)", () => {
  it("usa a MESMA projeção do Desempenho (projetarFimDaJanela), não a régua antiga por dias corridos", () => {
    const setores: SetorComMembros[] = [
      { id: "setor-a", name: "Loja A", membros: [V1, V2] },
      { id: "setor-b", name: "Loja B", membros: [V3] },
    ];
    const lojas = agruparMetasPorLoja({
      metas: [
        { escopo: "vendedor", indicador: "valor_vendido", vendedor_id: V1, alvo: 100_000, realizado: 100_000 },
        { escopo: "vendedor", indicador: "valor_vendido", vendedor_id: V2, alvo: 200_000, realizado: 150_000 },
        { escopo: "vendedor", indicador: "vendas_ganhas", vendedor_id: V3, alvo: 4, realizado: 1 },
      ],
      setores,
      janela: JANELA_DO_MES,
      agora: AGORA,
      nomeDaOrganizacao: "Empresa Exemplo",
    });

    const a = lojas.find((l) => l.loja_nome === "Loja A");
    expect(a).toMatchObject({ indicador: "valor_vendido", alvo: 300_000, realizado: 250_000, percentual: 83, atingida: false });
    // 250.000 ÷ fração decorrida do mês (31 dias, 16d15h) = 466.165. A régua
    // antiga (250.000 ÷ 17 × 31) daria 455.882 — é este número que não pode aparecer.
    expect(a?.projecao).toBe(466_165);
    expect(a?.projecao).toBe(projetarFimDaJanela({ realizado: 250_000, janela: JANELA_DO_MES, agora: AGORA }));
    expect(a?.projecao).not.toBe(455_882);

    const b = lojas.find((l) => l.loja_nome === "Loja B");
    expect(b).toMatchObject({ indicador: "vendas_ganhas", alvo: 4, realizado: 1, percentual: 25, projecao: 2 });
  });

  it("pessoa em DOIS setores conta em um só (o primeiro por nome) e não soma em dobro", () => {
    const metas = [
      { escopo: "vendedor" as const, indicador: "valor_vendido" as const, vendedor_id: V1, alvo: 100_000, realizado: 60_000 },
      { escopo: "vendedor" as const, indicador: "valor_vendido" as const, vendedor_id: V2, alvo: 50_000, realizado: 90_000 },
      { escopo: "vendedor" as const, indicador: "valor_vendido" as const, vendedor_id: V3, alvo: 40_000, realizado: 20_000 },
    ];
    // V1 está nas duas lojas; V2 só na A; V3 só na B. A ordem de entrada é a
    // inversa de propósito: a regra depende do NOME, não da ordem do banco.
    const setores: SetorComMembros[] = [
      { id: "setor-b", name: "Loja B", membros: [V3, V1] },
      { id: "setor-a", name: "Loja A", membros: [V2, V1] },
    ];
    const lojas = agruparMetasPorLoja({
      metas,
      setores,
      janela: JANELA_DO_MES,
      agora: AGORA,
      nomeDaOrganizacao: "Empresa Exemplo",
    });

    const a = lojas.find((l) => l.loja_id === "setor-a");
    const b = lojas.find((l) => l.loja_id === "setor-b");
    // Loja A (primeira por nome) fica com V1 + V2: 150.000 de alvo, 150.000 de realizado.
    expect(a).toMatchObject({ alvo: 150_000, realizado: 150_000 });
    // Loja B fica SÓ com V3: a meta e as vendas de V1 não entram aqui.
    expect(b).toMatchObject({ alvo: 40_000, realizado: 20_000 });
    // A soma das lojas é a da empresa: 190.000 de alvo, sem V1 contado duas vezes.
    expect(lojas.reduce((soma, l) => soma + l.alvo, 0)).toBe(190_000);
    expect(lojas.reduce((soma, l) => soma + l.realizado, 0)).toBe(170_000);
  });

  it("sem setor cadastrado a empresa é uma loja só; vendedor fora de setor não desaparece", () => {
    const metas = [
      { escopo: "vendedor" as const, indicador: "vendas_ganhas" as const, vendedor_id: V1, alvo: 10, realizado: 2 },
    ];
    const umaLoja = agruparMetasPorLoja({
      metas,
      setores: [],
      janela: JANELA_DO_MES,
      agora: AGORA,
      nomeDaOrganizacao: "Empresa Exemplo",
    });
    expect(umaLoja).toHaveLength(1);
    expect(umaLoja[0]).toMatchObject({ loja_id: null, loja_nome: "Empresa Exemplo", alvo: 10, realizado: 2 });

    const semLoja = agruparMetasPorLoja({
      metas,
      setores: [{ id: "setor-a", name: "Loja A", membros: [V2] }],
      janela: JANELA_DO_MES,
      agora: AGORA,
      nomeDaOrganizacao: "Empresa Exemplo",
    });
    expect(semLoja).toHaveLength(1);
    expect(semLoja[0]).toMatchObject({ loja_id: null, loja_nome: null, alvo: 10, realizado: 2 });
  });
});

describe("lerTelaTv", () => {
  it("calcula ranking e «Hoje» e NÃO tem leitura própria de meta (a meta é a do Desempenho)", async () => {
    const { r, nomes, tabelasLidas } = await lerComFake("viewer");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { tela } = r;

    expect("metas_por_loja" in tela).toBe(false);
    expect(tabelasLidas).not.toContain("crm_metas");
    expect(tabelasLidas).not.toContain("attendant_sectors");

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

    expect(texto).not.toContain("99999999");
    expect(texto).not.toContain(VX);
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
        agora: AGORA,
      });
      expect(r).toEqual({ ok: false, motivo: "sem_permissao" });
      expect(banco.consultas()).toBe(0);
      expect(banco.tabelasLidas).toEqual([]);
    },
  );
});
