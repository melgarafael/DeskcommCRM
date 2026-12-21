/**
 * GET /api/v1/admin/lgpd/requests — filtro de `risk_level` ANTES do corte da página (#6759).
 *
 * O filtro de risco era aplicado em memória depois do `limit(limit + 1)`: uma
 * página inteira de pedidos abertos de outro nível ocupava os 50 lugares, o
 * filtro descartava tudo e a resposta voltava vazia com `has_more: false` e
 * `cursor: null`, escondendo o pedido procurado na página seguinte.
 *
 * O conserto leva o recorte de `due_at` para a consulta (pela régua de
 * `computeRiskLevel`, via `faixaDeDueAtDoNivelDeRisco`) e pagina em laço até
 * encher a página ou esgotar os candidatos. Controles: encerrado nunca volta em
 * filtro de risco (nem `ok`, #6752); sem `risk_level` a primeira página mantém
 * 50 linhas.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  computeRiskLevel,
  faixaDeDueAtDoNivelDeRisco,
  type FaixaDeDueAtDoNivelDeRisco,
  type RiskLevel,
} from "@/lib/lgpd/balde-de-sla";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  createAdmin: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: mocks.requireAdmin,
  falhaDaEscritaDePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdmin }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

import { GET } from "@/app/api/v1/admin/lgpd/requests/route";

const AGORA = new Date("2026-12-21T12:00:00.000Z");
const PRAZO_FUTURO = "2027-01-15T00:00:00.000Z";
const PRAZO_VENCIDO_BASE = "2026-12-10T00:00:00.000Z";
const RECEBIDO = "2026-12-01T00:00:00.000Z";

interface LinhaLgpd {
  id: string;
  organization_id: string;
  request_type: string;
  status: string;
  received_at: string;
  due_at: string | null;
  completed_at: string | null;
  contact_id: string | null;
  external_customer_id: string | null;
  attempts: number;
  emergency: boolean;
  scope: string;
  error_message: string | null;
  organizations: { display_name: string; slug: string };
}

function linha(
  id: string,
  status: string,
  due_at: string | null,
  received_at: string = RECEBIDO,
): LinhaLgpd {
  return {
    id,
    organization_id: "org-1",
    request_type: "data_request",
    status,
    received_at,
    due_at,
    completed_at: null,
    contact_id: null,
    external_customer_id: null,
    attempts: 0,
    emergency: false,
    scope: "contact",
    error_message: null,
    organizations: { display_name: "Org Um", slug: "org-um" },
  };
}

/** Separa por vírgula respeitando parênteses (cláusulas `and(...)` do PostgREST). */
function separarClausulas(expr: string): string[] {
  const partes: string[] = [];
  let profundidade = 0;
  let inicio = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const c = expr.charAt(i);
    if (c === "(") profundidade += 1;
    else if (c === ")") profundidade -= 1;
    else if (c === "," && profundidade === 0) {
      partes.push(expr.slice(inicio, i));
      inicio = i + 1;
    }
  }
  partes.push(expr.slice(inicio));
  return partes.map((p) => p.trim()).filter(Boolean);
}

function avaliarClausula(row: LinhaLgpd, clausula: string): boolean {
  if (clausula.startsWith("and(") && clausula.endsWith(")")) {
    return separarClausulas(clausula.slice(4, -1)).every((c) => avaliarClausula(row, c));
  }
  const [campo = "", operador = "", ...resto] = clausula.split(".");
  const valor = resto.join(".");
  const bruto = (row as unknown as Record<string, unknown>)[campo];
  if (operador === "is" && valor === "null") return bruto === null;
  if (operador === "eq") return bruto === valor;
  if (typeof bruto !== "string") return false;
  const ms = Date.parse(bruto);
  const alvo = Date.parse(valor);
  if (operador === "gt") return ms > alvo;
  if (operador === "gte") return ms >= alvo;
  if (operador === "lt") return ms < alvo;
  if (operador === "lte") return ms <= alvo;
  throw new Error(`Cláusula não suportada no dublê: ${clausula}`);
}

function avaliarOr(row: LinhaLgpd, expr: string): boolean {
  return separarClausulas(expr).some((clausula) => avaliarClausula(row, clausula));
}

/**
 * Dublê da consulta: aplica `not status in`, `lt`/`gte` em `due_at`, `or`,
 * `eq`, `gt`, `limit` e devolve as linhas na ORDEM DE INSERÇÃO — é assim que
 * as 50 linhas `ok` ficam na frente da vencida no cenário da issue antes do
 * corte da página. Sem `order` para não mascarar o corte por `limit`.
 */
function clientePaginado(todas: LinhaLgpd[]) {
  let fora: string[] = [];
  const filtros: Array<(row: LinhaLgpd) => boolean> = [];
  let corte = Infinity;

  const consulta: Record<string, unknown> = {};
  for (const metodo of ["select", "order"]) {
    consulta[metodo] = () => consulta;
  }
  consulta.eq = (coluna: string, valor: unknown) => {
    filtros.push((row) => (row as unknown as Record<string, unknown>)[coluna] === valor);
    return consulta;
  };
  consulta.gt = (coluna: string, valor: string) => {
    const alvo = Date.parse(valor);
    filtros.push((row) => {
      const bruto = (row as unknown as Record<string, unknown>)[coluna];
      return typeof bruto === "string" && Date.parse(bruto) > alvo;
    });
    return consulta;
  };
  consulta.gte = (coluna: string, valor: string) => {
    const alvo = Date.parse(valor);
    filtros.push((row) => {
      const bruto = (row as unknown as Record<string, unknown>)[coluna];
      return typeof bruto === "string" && Date.parse(bruto) >= alvo;
    });
    return consulta;
  };
  consulta.lt = (coluna: string, valor: string) => {
    const alvo = Date.parse(valor);
    filtros.push((row) => {
      const bruto = (row as unknown as Record<string, unknown>)[coluna];
      return typeof bruto === "string" && Date.parse(bruto) < alvo;
    });
    return consulta;
  };
  consulta.or = (expr: string) => {
    filtros.push((row) => avaliarOr(row, expr));
    return consulta;
  };
  consulta.not = (coluna: string, operador: string, lista: string) => {
    expect([coluna, operador]).toEqual(["status", "in"]);
    fora = lista.replace(/[()]/g, "").split(",");
    filtros.push((row) => !fora.includes(row.status));
    return consulta;
  };
  consulta.limit = (n: number) => {
    corte = n;
    return consulta;
  };
  consulta.then = (
    onOk: (valor: unknown) => unknown,
    onErr?: (erro: unknown) => unknown,
  ) => {
    const pagina = todas.filter((row) => filtros.every((fn) => fn(row))).slice(0, corte);
    return Promise.resolve({ data: pagina, error: null }).then(onOk, onErr);
  };
  return { from: () => consulta };
}

interface Corpo {
  data: Array<{ id: string; status: string; risk_level: string }>;
  meta: { has_more: boolean; cursor: string | null };
}

async function listar(query: string): Promise<Corpo> {
  const resposta = await GET(
    new NextRequest(`http://localhost/api/v1/admin/lgpd/requests${query}`),
  );
  expect(resposta.status).toBe(200);
  return (await resposta.json()) as Corpo;
}

function faixaAceita(faixa: FaixaDeDueAtDoNivelDeRisco, dueAt: string | null): boolean {
  if (faixa.modo === "exato") {
    return dueAt !== null && Date.parse(dueAt) < Date.parse(faixa.antesDe);
  }
  if (dueAt === null) return faixa.incluiSemPrazo;
  const ms = Date.parse(dueAt);
  if (ms < Date.parse(faixa.aPartirDe)) return false;
  if (faixa.antesDe !== undefined && ms >= Date.parse(faixa.antesDe)) return false;
  return true;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  mocks.requireAdmin.mockResolvedValue({
    user: { id: "admin-1", email: "admin@teste", idioma: "pt-BR" },
    platformAdmin: { user_id: "admin-1", scope: "full", mfa_required: false },
  });
  mocks.audit.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("faixaDeDueAtDoNivelDeRisco — a mesma régua de computeRiskLevel", () => {
  it("nunca descarta uma linha do nível pedido e é exata em expired ao longo de 97 horas", () => {
    const recebido = "2026-12-01T00:00:00.000Z";
    const prazos = [
      "2026-12-20T00:00:00.000Z",
      "2026-12-21T00:00:00.000Z",
      "2026-12-22T00:00:00.000Z",
      "2026-12-25T00:00:00.000Z",
      "2027-01-15T00:00:00.000Z",
      null,
    ];
    const niveis: RiskLevel[] = ["expired", "at_risk", "warning", "ok"];

    for (let h = -48; h <= 48; h += 1) {
      const agora = new Date(Date.parse(PRAZO_VENCIDO_BASE) + h * 3_600_000);
      for (const dueAt of prazos) {
        const risco = computeRiskLevel(dueAt, recebido, agora);
        for (const nivel of niveis) {
          const faixa = faixaDeDueAtDoNivelDeRisco(nivel, agora);
          if (risco === nivel) {
            expect(
              faixaAceita(faixa, dueAt),
              `faixa de ${nivel} descartou due_at=${String(dueAt)} em ${agora.toISOString()}`,
            ).toBe(true);
          }
          if (nivel === "expired") {
            expect(faixaAceita(faixa, dueAt)).toBe(risco === "expired");
          }
        }
      }
    }
  });
});

describe("GET /api/v1/admin/lgpd/requests: filtro de risco antes do corte da página", () => {
  it("reprodução #6759: 50 ok na frente e 1 expired depois; risk_level=expired devolve a vencida", async () => {
    const ok = Array.from({ length: 50 }, (_, i) =>
      linha(`ok-${String(i + 1).padStart(2, "0")}`, "received", PRAZO_FUTURO),
    );
    const vencida = linha("vencida", "received", PRAZO_VENCIDO_BASE);
    mocks.createAdmin.mockReturnValue(clientePaginado([...ok, vencida]));

    const corpo = await listar("?risk_level=expired");

    expect(corpo.data.map((r) => r.id)).toEqual(["vencida"]);
    expect(corpo.data[0]?.risk_level).toBe("expired");
    expect(corpo.meta).toEqual({ has_more: false, cursor: null });
  });

  it("com limit menor, has_more e cursor apontam para o próximo vencido sem pular a página", async () => {
    const ok = Array.from({ length: 50 }, (_, i) =>
      linha(`ok-${String(i + 1).padStart(2, "0")}`, "processing", PRAZO_FUTURO),
    );
    const vencidas = [
      linha("vencida-1", "received", "2026-12-10T00:00:00.000Z"),
      linha("vencida-2", "received", "2026-12-11T00:00:00.000Z"),
      linha("vencida-3", "received", "2026-12-12T00:00:00.000Z"),
    ];
    mocks.createAdmin.mockReturnValue(clientePaginado([...ok, ...vencidas]));

    const primeira = await listar("?risk_level=expired&limit=2");
    expect(primeira.data.map((r) => r.id)).toEqual(["vencida-1", "vencida-2"]);
    expect(primeira.meta.has_more).toBe(true);
    expect(primeira.meta.cursor).not.toBeNull();

    const segunda = await listar(
      `?risk_level=expired&limit=2&cursor=${encodeURIComponent(primeira.meta.cursor!)}`,
    );
    expect(segunda.data.map((r) => r.id)).toEqual(["vencida-3"]);
    expect(segunda.meta).toEqual({ has_more: false, cursor: null });
  });

  it("controle: risk_level=ok não devolve encerrado, mesmo com due_at vencido", async () => {
    mocks.createAdmin.mockReturnValue(
      clientePaginado([
        linha("enc-ok", "completed", PRAZO_VENCIDO_BASE),
        linha("enc-falhou", "failed", PRAZO_FUTURO),
        linha("aberto-ok", "received", PRAZO_FUTURO),
      ]),
    );

    const corpo = await listar("?risk_level=ok");
    expect(corpo.data.map((r) => r.id)).toEqual(["aberto-ok"]);
    expect(corpo.meta).toEqual({ has_more: false, cursor: null });
  });

  it("controle: sem risk_level a primeira página mantém 50 linhas e has_more true", async () => {
    const ok = Array.from({ length: 50 }, (_, i) =>
      linha(`ok-${String(i + 1).padStart(2, "0")}`, "received", PRAZO_FUTURO),
    );
    const vencida = linha("vencida", "received", PRAZO_VENCIDO_BASE);
    mocks.createAdmin.mockReturnValue(clientePaginado([...ok, vencida]));

    const corpo = await listar("");
    expect(corpo.data).toHaveLength(50);
    expect(corpo.data[0]?.id).toBe("ok-01");
    expect(corpo.meta.has_more).toBe(true);
    expect(corpo.meta.cursor).not.toBeNull();
  });
});

describe("GET /api/v1/admin/lgpd/requests: filtro de risco na ordem real da consulta", () => {
  // Na consulta real (`due_at` asc), o vencido vem SEMPRE antes de qualquer aberto
  // de outro nível; quem fica escondido atrás de uma página cheia é `at_risk`,
  // `warning` ou `ok`. As linhas abaixo entram já na ordem de `due_at`.
  it("50 vencidos na frente não escondem o pedido em risco (at_risk)", async () => {
    const vencidas = Array.from({ length: 50 }, (_, i) =>
      linha(`vencida-${String(i + 1).padStart(2, "0")}`, "received", PRAZO_VENCIDO_BASE),
    );
    const emRisco = linha("em-risco", "received", "2026-12-21T00:00:00.000Z");
    mocks.createAdmin.mockReturnValue(clientePaginado([...vencidas, emRisco]));

    const corpo = await listar("?risk_level=at_risk");
    expect(corpo.data.map((r) => r.id)).toEqual(["em-risco"]);
    expect(corpo.data[0]?.risk_level).toBe("at_risk");
    expect(corpo.meta).toEqual({ has_more: false, cursor: null });
  });

  it("um lote inteiro (1.000) de outro nível não encerra a varredura: o ok do segundo lote aparece", async () => {
    const atencao = Array.from({ length: 1000 }, (_, i) =>
      linha(`atencao-${String(i + 1).padStart(4, "0")}`, "received", "2026-12-22T00:00:00.000Z"),
    );
    const noPrazo = linha("no-prazo", "received", PRAZO_FUTURO);
    expect(computeRiskLevel(atencao[0]!.due_at, RECEBIDO, AGORA)).toBe("warning");
    expect(computeRiskLevel(noPrazo.due_at, RECEBIDO, AGORA)).toBe("ok");
    mocks.createAdmin.mockReturnValue(clientePaginado([...atencao, noPrazo]));

    const corpo = await listar("?risk_level=ok");
    expect(corpo.data.map((r) => r.id)).toEqual(["no-prazo"]);
    expect(corpo.meta).toEqual({ has_more: false, cursor: null });
  });

  it("paginando pelo cursor através de vários lotes (1.200 Atenção + 120 No prazo): 50/50/20, sem repetir nem perder", async () => {
    const seg = (i: number) => new Date(Date.parse(RECEBIDO) + i * 1000).toISOString();
    const todas = [
      ...Array.from({ length: 1200 }, (_, i) =>
        linha(`atencao-${i}`, "received", "2026-12-22T00:00:00.000Z", seg(i)),
      ),
      ...Array.from({ length: 120 }, (_, i) =>
        linha(`no-prazo-${String(i).padStart(3, "0")}`, "received", PRAZO_FUTURO, seg(i)),
      ),
    ];
    mocks.createAdmin.mockImplementation(() => clientePaginado(todas));

    const vistos: string[] = [];
    const tamanhos: number[] = [];
    let cursor: string | null = null;
    for (let pagina = 0; pagina < 10; pagina += 1) {
      const sufixo = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
      const corpo = await listar(`?risk_level=ok${sufixo}`);
      tamanhos.push(corpo.data.length);
      vistos.push(...corpo.data.map((r) => r.id));
      if (!corpo.meta.has_more) {
        expect(corpo.meta.cursor).toBeNull();
        break;
      }
      cursor = corpo.meta.cursor;
    }

    expect(tamanhos).toEqual([50, 50, 20]);
    expect(vistos).toEqual(
      Array.from({ length: 120 }, (_, i) => `no-prazo-${String(i).padStart(3, "0")}`),
    );
  });
});
