import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  admin: vi.fn(),
  autoriza: vi.fn(() => true),
  audit: vi.fn(),
  atividade: vi.fn(async () => undefined),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: h.autoriza }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: h.atividade }));
// O aviso nasce no idioma da organização; o dicionário fica de fora deste teste.
vi.mock("@/lib/i18n/idioma-do-aviso", () => ({ idiomaDoAviso: async () => "pt-BR" }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { encontrarPropostasVencidas, GET } from "./route";

const FUSOS = new Map<string, string>();

describe("encontrarPropostasVencidas", () => {
  it("proposta enviada com valid_until no passado: vencida", () => {
    const r = encontrarPropostasVencidas(
      [{ id: "p1", organization_id: "org-1", lead_id: "l1", contact_id: "c1", status: "enviada", valid_until: "2026-09-01" }],
      new Date("2026-09-17"),
      FUSOS,
    );
    expect(r).toHaveLength(1);
  });

  it("valid_until no futuro: não vence", () => {
    const r = encontrarPropostasVencidas(
      [{ id: "p1", organization_id: "org-1", lead_id: "l1", contact_id: "c1", status: "enviada", valid_until: "2026-12-01" }],
      new Date("2026-09-17"),
      FUSOS,
    );
    expect(r).toHaveLength(0);
  });

  it("status já decidido (aceita/recusada): não vence de novo", () => {
    const r = encontrarPropostasVencidas(
      [{ id: "p1", organization_id: "org-1", lead_id: "l1", contact_id: "c1", status: "aceita", valid_until: "2026-09-01" }],
      new Date("2026-09-17"),
      FUSOS,
    );
    expect(r).toHaveLength(0);
  });

  it("valid_until nulo: nunca vence (rascunho sem prazo definido não deveria chegar aqui, mas se chegar, não quebra)", () => {
    const r = encontrarPropostasVencidas(
      [{ id: "p1", organization_id: "org-1", lead_id: "l1", contact_id: "c1", status: "enviada", valid_until: null }],
      new Date("2026-09-17"),
      FUSOS,
    );
    expect(r).toHaveLength(0);
  });

  it("duas organizações em fusos diferentes: 'hoje' é calculado POR ORGANIZAÇÃO, não globalmente (D8)", () => {
    // 2026-06-16T02:00:00Z: já é 15/06 às 23h em America/Sao_Paulo (UTC-3),
    // mas já é 16/06 em Europe/Lisbon (verão europeu, UTC+1 => 03h).
    const agora = new Date("2026-06-16T02:00:00Z");
    const fusoPorOrganizacao = new Map([["org-sp", "America/Sao_Paulo"], ["org-lisboa", "Europe/Lisbon"]]);
    const propostas = [
      { id: "p1", organization_id: "org-sp", lead_id: "l1", contact_id: "c1", status: "enviada", valid_until: "2026-06-15" },
      { id: "p2", organization_id: "org-lisboa", lead_id: "l2", contact_id: "c2", status: "enviada", valid_until: "2026-06-15" },
    ];
    const vencidas = encontrarPropostasVencidas(propostas, agora, fusoPorOrganizacao);
    // org-sp: "hoje" ainda é 15/06 lá — a proposta NÃO venceu ainda.
    // org-lisboa: "hoje" já é 16/06 lá — a proposta VENCEU.
    expect(vencidas.map((p) => p.id)).toEqual(["p2"]);
  });
});

// ---------------------------------------------------------------------------
// A RODADA INTEIRA, com um admin de mentira (#4871).
//
// O cron é GLOBAL: uma execução lê as propostas de todas as empresas. A camada
// por empresa (`organization_modules`) só muda alguma coisa se a rodada souber
// pular UMA empresa e processar a VIZINHA no mesmo passo — por isso os cinco
// estados do piso são medidos aqui, e não na função pura.
// ---------------------------------------------------------------------------

interface PropostaDaCena {
  id: string;
  organization_id: string;
  lead_id: string;
  contact_id: string;
  status: string;
  valid_until: string | null;
}

interface Cena {
  propostas?: PropostaDaCena[];
  /** A linha `MODULO_PROPOSTAS` da instalação existe e vale `ligado`. */
  instalacaoLigada?: boolean;
  linhas?: Array<{ organization_id: string; modulo: string; estado: string }>;
  /** A leitura de `organization_modules` falhou (RLS, rede, banco fora). */
  erroLinhas?: string;
}

/** Banco falso que HONRA o filtro de empresa — é o que separa A de B. */
function adminFalso(cena: Cena) {
  const lidas: string[] = [];
  const vencidas: string[] = [];
  const avisos: Array<{ organization_id: string }> = [];
  const leiturasDePropostas: Array<{ ordemId: boolean; faixa: [number, number] | null; limite: number | null }> = [];

  function consulta(tabela: string) {
    lidas.push(tabela);
    const filtros: Record<string, unknown> = {};
    let escrita: Record<string, unknown> | null = null;
    let ordenouPorId = false;
    let faixa: [number, number] | null = null;
    let limite: number | null = null;
    let gtId: string | null = null;
    let pediuCount = false;
    const MAX_ROWS = 1000;

    const resolver = (): { data: unknown; error: unknown; count?: number | null } => {
      if (tabela === "platform_config") {
        return {
          data: cena.instalacaoLigada ? [{ chave: "MODULO_PROPOSTAS", valor: "ligado" }] : [],
          error: null,
          count: null,
        };
      }
      if (tabela === "organization_modules") {
        return cena.erroLinhas
          ? { data: null, error: { message: cena.erroLinhas, code: "XX000" }, count: null }
          : {
              data: (cena.linhas ?? []).filter((l) => l.organization_id === filtros.organization_id),
              error: null,
              count: null,
            };
      }
      if (tabela === "crm_proposals") {
        if (escrita !== null) {
          vencidas.push(String(filtros.id));
          return { data: null, error: null, count: null };
        }
        let base = (cena.propostas ?? []).filter(
          (p) => filtros.status === undefined || p.status === filtros.status,
        );
        const depoisDe = gtId;
        if (depoisDe !== null) base = base.filter((p) => String(p.id) > depoisDe);
        if (ordenouPorId) {
          base = [...base].sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
        }
        const total = base.length;
        leiturasDePropostas.push({ ordemId: ordenouPorId, faixa, limite });
        let fatia: PropostaDaCena[];
        if (faixa) fatia = base.slice(faixa[0], faixa[1] + 1);
        else if (limite !== null) fatia = base.slice(0, Math.min(limite, MAX_ROWS));
        else fatia = base.slice(0, MAX_ROWS);
        return { data: fatia.slice(0, MAX_ROWS), error: null, count: pediuCount ? total : null };
      }
      return { data: [], error: null, count: null };
    };

    // Encadeamento do PostgREST: todo verbo devolve a própria consulta.
    const api: Record<string, unknown> = {};
    const devolver = () => api;
    api.select = (_colunas?: unknown, opcoes?: { count?: string }) => {
      if (opcoes?.count === "exact") pediuCount = true;
      return api;
    };
    api.in = devolver;
    api.not = devolver;
    api.lt = devolver;
    api.eq = (coluna: string, valor: unknown) => {
      filtros[coluna] = valor;
      return api;
    };
    api.order = (coluna: string) => {
      if (coluna === "id") ordenouPorId = true;
      return api;
    };
    api.range = (inicio: number, fim: number) => {
      faixa = [inicio, fim];
      return api;
    };
    api.limit = (n: number) => {
      limite = n;
      return api;
    };
    api.gt = (coluna: string, valor: unknown) => {
      if (coluna === "id") gtId = String(valor);
      return api;
    };
    api.update = (dados: Record<string, unknown>) => {
      escrita = dados;
      return api;
    };
    api.insert = async (linha: { organization_id: string }) => {
      avisos.push(linha);
      return { error: null };
    };
    api.maybeSingle = async () => ({ data: null, error: null });
    api.then = (ok: (v: unknown) => unknown, falhou?: (e: unknown) => unknown) =>
      Promise.resolve(resolver()).then(ok, falhou);
    return api;
  }

  return { admin: { from: (tabela: string) => consulta(tabela) }, lidas, vencidas, avisos, leiturasDePropostas };
}

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const proposta = (id: string, org: string): PropostaDaCena => ({
  id,
  organization_id: org,
  lead_id: `lead-${id}`,
  contact_id: `contato-${id}`,
  status: "enviada",
  valid_until: "2020-01-01",
});

describe("GET /api/v1/cron/proposal-expiry — a rodada por empresa (#4871)", () => {
  it("instalação desligada: não roda, e nem lê as propostas", async () => {
    const cena = adminFalso({ propostas: [proposta("p-a", A)], instalacaoLigada: false });
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { pulado: "modulo_desligado" } });
    expect(cena.lidas).not.toContain("crm_proposals");
    expect(cena.vencidas).toEqual([]);
  });

  it("MESMA execução: a empresa que desligou `propostas` não vence, a ligada vence", async () => {
    const cena = adminFalso({
      propostas: [proposta("p-a", A), proposta("p-b", B)],
      instalacaoLigada: true,
      linhas: [{ organization_id: A, modulo: "propostas", estado: "desligado" }],
    });
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { vencidas: 1 } });
    expect(cena.vencidas).toEqual(["p-b"]);
    expect(cena.avisos.map((a) => a.organization_id)).toEqual([B]);
  });

  it("empresa SEM linha herda a instalação: as duas vencem", async () => {
    const cena = adminFalso({
      propostas: [proposta("p-a", A), proposta("p-b", B)],
      instalacaoLigada: true,
      linhas: [],
    });
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(await res.json()).toMatchObject({ data: { vencidas: 2 } });
    expect(cena.vencidas.sort()).toEqual(["p-a", "p-b"]);
  });

  it("falha de leitura das linhas da empresa não processa ninguém", async () => {
    const cena = adminFalso({
      propostas: [proposta("p-a", A), proposta("p-b", B)],
      instalacaoLigada: true,
      linhas: [{ organization_id: A, modulo: "propostas", estado: "ligado" }],
      erroLinhas: "permission denied for table organization_modules",
    });
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    // 200 com `vencidas: 0` é o resultado de uma rodada que não teve permissão
    // de saber; o que NÃO pode acontecer é escrever para quem não foi liberado.
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { vencidas: 0 } });
    expect(cena.vencidas).toEqual([]);
    expect(cena.avisos).toEqual([]);
  });

  it("lê TODAS as propostas acima do teto de 1.000, em ordem estável — hoje a vencida além da milésima não vira vencida", async () => {
    const futuras = Array.from({ length: 1000 }, (_, i) => ({
      ...proposta(`p-futura-${String(i + 1).padStart(4, "0")}`, A),
      valid_until: "2099-01-01",
    }));
    const vencidasAlemDoTeto = Array.from({ length: 60 }, (_, i) =>
      proposta(`p-vencida-${String(i + 1).padStart(4, "0")}`, A),
    );
    const cena = adminFalso({
      propostas: [...futuras, ...vencidasAlemDoTeto],
      instalacaoLigada: true,
      linhas: [],
    });
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { vencidas: 60 } });
    expect(cena.vencidas.sort()).toEqual(vencidasAlemDoTeto.map((p) => p.id).sort());
    // A leitura paginou por `range` com ordem por `id` — sem isso a página
    // cortada no `max_rows` deixaria as 60 vencidas de fora.
    expect(cena.leiturasDePropostas.some((l) => l.ordemId && l.faixa !== null)).toBe(true);
  });

  it("a proposta que volta na página seguinte vence uma vez só", async () => {
    h.atividade.mockClear();
    const propostas = Array.from({ length: 1001 }, (_, i) => proposta(`p-${String(i + 1).padStart(4, "0")}`, A));
    const cena = adminFalso({ propostas, instalacaoLigada: true, linhas: [] });
    // Entre a página 1 e a 2, uma proposta passa a caber no filtro com `id`
    // menor que o último da página 1: o OFFSET anda uma casa e a p-1000, a
    // última da página 1, volta no começo da página 2.
    const from = cena.admin.from;
    let inseriu = false;
    cena.admin.from = (tabela: string) => {
      const consulta = from(tabela);
      if (tabela !== "crm_proposals") return consulta;
      const executar = consulta.then as (ok: (v: unknown) => unknown, falhou?: (e: unknown) => unknown) => unknown;
      consulta.then = (ok: (v: unknown) => unknown, falhou?: (e: unknown) => unknown) =>
        executar((v) => {
          if (!inseriu && cena.leiturasDePropostas.length === 1) {
            inseriu = true;
            propostas.push(proposta("p-0000", A));
          }
          return ok(v);
        }, falhou);
      return consulta;
    };
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);
    const atividadesDaP1000 = h.atividade.mock.calls.filter(
      (c) => (c as unknown as [unknown, { sourceId: string }])[1].sourceId === "p-1000",
    );

    expect(res.status).toBe(200);
    // Controle: a cena aconteceu — duas leituras, e a segunda trouxe o repetido.
    expect(cena.leiturasDePropostas).toHaveLength(2);
    expect(cena.vencidas.filter((id) => id === "p-1000")).toHaveLength(1);
    expect(atividadesDaP1000).toHaveLength(1);
    expect(await res.json()).toMatchObject({ data: { vencidas: 1001 } });
  });
});
