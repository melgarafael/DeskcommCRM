/**
 * O cron de aniversários lê as organizações com regra `contact.birthday` e os
 * contatos aniversariantes de cada uma. Dois cortes silenciosos viviam aqui:
 * `slice(0, TAMANHO_DO_LOTE)` (100) nas organizações — usado como se fosse o
 * laço dos lotes, deixando a 101ª em diante sem processar em hora nenhuma — e
 * `.limit(200)` sem ordem nos contatos, numa organização que só tem uma rodada
 * por dia.
 *
 * O dublê imita o PostgREST: aplica `eq`/`in`/`order`/`range`/`limit` e corta
 * TODA resposta em `max_rows`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  admin: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { GET } from "./route";

type Linha = Record<string, unknown>;

interface Consulta {
  tabela: string;
  ordens: string[];
  faixas: Array<[number, number]>;
  limite: number | null;
}

function adminFalso(
  tabelas: Record<string, Linha[]>,
  maxRows = 1000,
  failedLookup?: "annual" | "legacy",
  failures = 1,
) {
  const consultas: Consulta[] = [];
  const emitidos: Array<{ entity_id: string; organization_id: string }> = [];

  const from = (tabela: string) => {
    const registro: Consulta = { tabela, ordens: [], faixas: [], limite: null };
    consultas.push(registro);
    const filtros: Array<(linha: Linha) => boolean> = [];
    const ordens: Array<{ coluna: string; asc: boolean }> = [];
    let pediuCount = false;
    let faixa: [number, number] | null = null;
    let limite: number | null = null;

    let history: "annual" | "legacy" = "annual";
    const executar = () => {
      if (tabela === "event_log" && failedLookup === history && failures > 0) {
        failures--;
        return { data: null, error: { message: "statement timeout" }, count: null };
      }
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
    b.in = (coluna: string, valores: unknown[]) => {
      const lista = new Set(valores.map((v) => String(v)));
      filtros.push((linha) => !(coluna in linha) || lista.has(String(linha[coluna])));
      return b;
    };
    b.not = () => b;
    b.gte = () => {
      history = "legacy";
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

  return {
    admin: {
      from,
      rpc: async (_nome: string, args: { p_entity_id: string; p_organization_id: string }) => {
        emitidos.push({ entity_id: args.p_entity_id, organization_id: args.p_organization_id });
        return { data: null, error: null };
      },
    },
    consultas,
    emitidos,
  };
}

const orgId = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

const regra = (i: number) => ({
  id: `rule-${String(i).padStart(4, "0")}`,
  organization_id: orgId(i),
  trigger_config: {},
  trigger_event: "contact.birthday",
  is_active: true,
});

const contato = (i: number, organization_id: string) => ({
  id: `contact-${String(i).padStart(6, "0")}`,
  organization_id,
  birthday_md: 914,
  is_blocked: false,
  phone_number: `+551199999${String(i).padStart(4, "0")}`,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  // 12:00 UTC = 09:00 em São Paulo, a hora de parabenizar.
  vi.setSystemTime(new Date("2026-09-14T12:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

it.each(["annual", "legacy"] as const)(
  "recovers the %s birthday history without repeating a greeting",
  async (history) => {
    const org = orgId(1);
    const sent = contato(0, org);
    const due = contato(1, org);
    const rule = regra(1);
    const cena = adminFalso(
      {
        automation_rules: [rule],
        organizations: [{ id: org, timezone: "America/Sao_Paulo" }],
        contacts: [sent, due],
        event_log: [{
          entity_id: sent.id,
          "payload->>rule_id": history === "annual" ? rule.id : null,
          payload: history === "annual" ? { rule_id: rule.id } : {},
        }],
      },
      1000,
      history,
    );
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(cena.emitidos).toEqual([{ entity_id: due.id, organization_id: org }]);
    expect((await res.json()).data.pulados).toEqual({ ja_emitido: 1 });
    expect(cena.consultas.filter((c) => c.tabela === "event_log")).toHaveLength(3);
  },
);

it.each(["annual", "legacy"] as const)(
  "skips only the unverified batch when the %s birthday history lookup fails",
  async (history) => {
    const org = orgId(1);
    const cena = adminFalso(
      {
        automation_rules: [regra(1)],
        organizations: [{ id: org, timezone: "America/Sao_Paulo" }],
        contacts: Array.from({ length: 101 }, (_, i) => contato(i, org)),
      },
      1000,
      history,
      2,
    );
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(cena.consultas.filter((c) => c.tabela === "event_log")).toHaveLength(history === "annual" ? 4 : 5);
    expect(cena.emitidos).toEqual([{ entity_id: contato(100, org).id, organization_id: org }]);
    expect((await res.json()).data.pulados).toEqual({ consulta_falhou: 100 });
  },
);

describe("GET /api/v1/cron/contact-birthdays — além dos tetos de 100 e 200 (#6458)", () => {
  it("processa todas as organizações acima do primeiro lote de 100 — hoje a 101ª fica de fora", async () => {
    const regras = Array.from({ length: 101 }, (_, i) => regra(i + 1));
    const organizacoes = regras.map((r) => ({ id: r.organization_id, timezone: "America/Sao_Paulo" }));
    const contatos = regras.map((r, i) => contato(i + 1, r.organization_id));
    const cena = adminFalso({
      automation_rules: regras,
      organizations: organizacoes,
      contacts: contatos,
      event_log: [],
    });
    h.admin.mockReturnValue(cena.admin as never);

    const res = await GET({} as never);
    const corpo = (await res.json()).data as { organizacoes: number; emitidos: number };

    expect(res.status).toBe(200);
    expect(corpo.organizacoes).toBe(101);
    expect(corpo.emitidos).toBe(101);
    expect(cena.emitidos.map((e) => e.organization_id)).toContain(orgId(101));
    const leituraDeRegras = cena.consultas.find((c) => c.tabela === "automation_rules");
    expect(leituraDeRegras?.ordens).toContain("id");
  });

  it("lê todos os contatos aniversariantes acima de 200 — hoje o 201º não recebe o evento", async () => {
    const org = orgId(1);
    const contatos = Array.from({ length: 250 }, (_, i) => contato(i + 1, org));
    const cena = adminFalso({
      automation_rules: [regra(1)],
      organizations: [{ id: org, timezone: "America/Sao_Paulo" }],
      contacts: contatos,
      event_log: [],
    });
    h.admin.mockReturnValue(cena.admin as never);

    const res = await GET({} as never);
    const corpo = (await res.json()).data as { examinados: number; emitidos: number };

    expect(res.status).toBe(200);
    expect(corpo.examinados).toBe(250);
    expect(corpo.emitidos).toBe(250);
    expect(cena.emitidos.map((e) => e.entity_id)).toContain("contact-000250");
    const leituraDeContatos = cena.consultas.find((c) => c.tabela === "contacts");
    expect(leituraDeContatos?.ordens).toContain("id");
    expect(leituraDeContatos?.faixas.length ?? 0).toBeGreaterThan(0);
  });

  it("o contato que volta na página seguinte é parabenizado uma vez só", async () => {
    const org = orgId(1);
    const contatos = Array.from({ length: 1001 }, (_, i) => contato(i + 1, org));
    const cena = adminFalso({
      automation_rules: [regra(1)],
      organizations: [{ id: org, timezone: "America/Sao_Paulo" }],
      contacts: contatos,
      event_log: [],
    });
    // Entre a página 1 e a 2, alguém passa a caber no filtro com `id` menor
    // que o último da página 1: o OFFSET anda uma casa e o contact-001000, o
    // último da página 1, volta no começo da página 2.
    const from = cena.admin.from;
    let paginasDeContatos = 0;
    cena.admin.from = (tabela: string) => {
      const consulta = from(tabela);
      if (tabela !== "contacts") return consulta;
      const executar = consulta.then as (ok: (v: unknown) => unknown, falhou?: (e: unknown) => unknown) => unknown;
      consulta.then = (ok: (v: unknown) => unknown, falhou?: (e: unknown) => unknown) =>
        executar((v) => {
          paginasDeContatos += 1;
          if (paginasDeContatos === 1) contatos.push(contato(0, org));
          return ok(v);
        }, falhou);
      return consulta;
    };
    h.admin.mockReturnValue(cena.admin as never);

    const res = await GET({} as never);
    const corpo = (await res.json()).data as { emitidos: number };
    const paraOUltimoDaPagina1 = cena.emitidos.filter((e) => e.entity_id === "contact-001000");

    expect(res.status).toBe(200);
    // Controle: a cena aconteceu — duas páginas, e a segunda trouxe o repetido.
    expect(paginasDeContatos).toBe(2);
    expect(paraOUltimoDaPagina1).toHaveLength(1);
    expect(corpo.emitidos).toBe(1001);
  });
});
