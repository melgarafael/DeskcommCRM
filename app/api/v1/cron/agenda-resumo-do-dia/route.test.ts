/**
 * O cron do resumo do dia é GLOBAL e lê as organizações que ligaram o aviso.
 * Sem paginação, o `.limit(200)` sem `order` cortava a leitura em 200 linhas
 * arbitrárias e o resto nunca recebia o resumo das 7h nem o lembrete ao dono.
 *
 * O dublê imita o PostgREST de verdade: corta TODA resposta em `max_rows`,
 * honra `eq`/`order`/`range`/`limit` e grava a ordem pedida. Sem `order`, as
 * linhas ficam na ordem física do array.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  aplicaResumo: vi.fn(),
  aplicaLembretes: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/agenda/aviso-de-agendamento", () => ({ aplicaResumoDoDia: h.aplicaResumo }));
vi.mock("@/lib/agenda/aviso-de-agendamento.handler", () => ({
  criarDepsDoAvisoDeAgendamento: async () => ({}),
}));
vi.mock("@/lib/agenda/lembrete-ao-dono", () => ({
  aplicaLembretesAoDono: h.aplicaLembretes,
  createSupabaseLembreteAoDonoDb: () => ({}),
}));
vi.mock("@/lib/organizacao/operante", () => ({ idsDeOrgsParadas: async () => [] }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createAdminClient } from "@/lib/supabase/admin";

import { GET } from "./route";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

type Linha = Record<string, unknown>;

interface Consulta {
  tabela: string;
  ordens: string[];
  faixas: Array<[number, number]>;
  limite: number | null;
}

function adminFalso(tabelas: Record<string, Linha[]>, maxRows = 1000) {
  const consultas: Consulta[] = [];
  const from = (tabela: string) => {
    const registro: Consulta = { tabela, ordens: [], faixas: [], limite: null };
    consultas.push(registro);
    const filtros: Array<(linha: Linha) => boolean> = [];
    const ordens: Array<{ coluna: string; asc: boolean }> = [];
    let pediuCount = false;
    let faixa: [number, number] | null = null;
    let limite: number | null = null;

    const executar = () => {
      let base = [...(tabelas[tabela] ?? [])].filter((l) => filtros.every((f) => f(l)));
      if (ordens.length > 0) {
        base = [...base].sort((a, b) => {
          for (const ordem of ordens) {
            const av = String(a[ordem.coluna]);
            const bv = String(b[ordem.coluna]);
            if (av === bv) continue;
            return (av < bv ? -1 : 1) * (ordem.asc ? 1 : -1);
          }
          return 0;
        });
      }
      const total = base.length;
      let fatia: Linha[];
      if (faixa) fatia = base.slice(faixa[0], faixa[1] + 1);
      else if (limite !== null) fatia = base.slice(0, Math.min(limite, maxRows));
      else fatia = base;
      fatia = fatia.slice(0, maxRows);
      return { data: fatia, error: null, count: pediuCount ? total : null };
    };

    const b: Record<string, unknown> = {};
    b.select = (_colunas: string, opcoes?: { count?: string }) => {
      if (opcoes?.count === "exact") pediuCount = true;
      return b;
    };
    b.eq = (coluna: string, valor: unknown) => {
      filtros.push((linha) => !(coluna in linha) || linha[coluna] === valor);
      return b;
    };
    b.order = (coluna: string, opcoes?: { ascending?: boolean }) => {
      registro.ordens.push(coluna);
      ordens.push({ coluna, asc: opcoes?.ascending !== false });
      return b;
    };
    b.range = (inicio: number, fim: number) => {
      registro.faixas.push([inicio, fim]);
      faixa = [inicio, fim];
      return b;
    };
    b.limit = (n: number) => {
      registro.limite = n;
      limite = n;
      return b;
    };
    b.then = (ok: (v: unknown) => unknown, falhou?: (e: unknown) => unknown) =>
      Promise.resolve(executar()).then(ok, falhou);
    return b;
  };
  return { admin: { from }, consultas };
}

const organizacao = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

beforeEach(() => {
  vi.clearAllMocks();
  h.aplicaResumo.mockResolvedValue({ status: "ok" });
  h.aplicaLembretes.mockResolvedValue({ enviados: 0, desfechos: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/v1/cron/agenda-resumo-do-dia — organizações além do teto (#6458)", () => {
  it("lê TODAS as organizações acima de 200, em ordem estável — hoje a 201ª não recebe o resumo", async () => {
    const linhas = Array.from({ length: 250 }, (_, i) => ({ organization_id: organizacao(i + 1), ligado: true }));
    // Fora da ordem de id, como a tabela física pode estar.
    const embaralhadas = [...linhas].reverse();
    const cena = adminFalso({ config_aviso_de_agendamento: embaralhadas });
    vi.mocked(createAdminClient).mockReturnValue(cena.admin as never);

    const res = await GET({} as never);
    const corpo = (await res.json()).data as { organizacoes: number; enviados: number };

    expect(res.status).toBe(200);
    expect(corpo.organizacoes).toBe(250);
    const processadas = h.aplicaResumo.mock.calls.map((c) => c[1]);
    expect(processadas).toHaveLength(250);
    expect(processadas).toContain(organizacao(201));
    expect(processadas).toContain(organizacao(250));

    const leitura = cena.consultas.find((c) => c.tabela === "config_aviso_de_agendamento");
    expect(leitura?.ordens).toContain("organization_id");
    expect(leitura?.faixas.length ?? 0).toBeGreaterThan(0);
  });
});
