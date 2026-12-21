/**
 * AS ROTAS DO ADMIN NÃO RECUSAM NEM CONTAM O PEDIDO LGPD RECUSADO (#6740).
 *
 * 1. `GET /api/v1/admin/lgpd/requests?status=refused` precisa aceitar o status
 *    (antes o `z.enum` respondia 400/422 de validação) e filtrar por ele;
 * 2. o KPI e a lista de alertas de risco do dashboard filtram os encerrados a
 *    partir de `STATUS_ENCERRADOS` — um pedido `refused` não entra na contagem
 *    nem na lista de "LGPD em risco".
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  criarCliente: (() => {
    throw new Error("cliente não preparado no teste");
  }) as () => unknown,
  chamadas: [] as Array<{ metodo: string; args: unknown[] }>,
}));

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: vi.fn(async () => ({
    user: { id: "admin-1", email: "admin@teste", idioma: "pt-BR" },
    platformAdmin: { user_id: "admin-1", scope: "full", mfa_required: false },
  })),
  falhaDaEscritaDePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => estado.criarCliente(),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({
  getRequestPool: () => ({ query: async () => ({ rows: [] }) }),
}));

import { GET as listarPedidos } from "@/app/api/v1/admin/lgpd/requests/route";
import { GET as lerKpis } from "@/app/api/v1/admin/dashboard/kpis/route";

function clienteDaLista() {
  const consulta: Record<string, unknown> = {};
  for (const metodo of ["select", "order", "limit", "eq", "or", "gt"]) {
    consulta[metodo] = (...args: unknown[]) => {
      estado.chamadas.push({ metodo, args });
      return consulta;
    };
  }
  consulta.then = (
    onOk: (valor: unknown) => unknown,
    onErr?: (erro: unknown) => unknown,
  ) => Promise.resolve({ data: [], error: null }).then(onOk, onErr);
  return { from: () => consulta };
}

interface LinhaLgpd {
  id: string;
  status: string;
  due_at: string;
  organization_id: string;
  created_at: string;
  organizations: { display_name: string };
}

const linhasLgpd: LinhaLgpd[] = [
  {
    id: "lgpd-recebido",
    status: "received",
    due_at: "2026-11-20T00:00:00.000Z",
    organization_id: "org-1",
    created_at: "2026-11-10T00:00:00.000Z",
    organizations: { display_name: "Org Um" },
  },
  {
    id: "lgpd-recusado",
    status: "refused",
    due_at: "2026-11-20T00:00:00.000Z",
    organization_id: "org-1",
    created_at: "2026-11-10T00:00:00.000Z",
    organizations: { display_name: "Org Um" },
  },
  {
    id: "lgpd-concluido",
    status: "completed",
    due_at: "2026-11-20T00:00:00.000Z",
    organization_id: "org-1",
    created_at: "2026-11-10T00:00:00.000Z",
    organizations: { display_name: "Org Um" },
  },
];

function clienteDoKpi() {
  const generica = () => {
    const consulta: Record<string, unknown> = {};
    for (const metodo of ["select", "eq", "lt", "or", "order", "limit", "gte"]) {
      consulta[metodo] = () => consulta;
    }
    consulta.then = (
      onOk: (valor: unknown) => unknown,
      onErr?: (erro: unknown) => unknown,
    ) => Promise.resolve({ data: [], count: 0, error: null }).then(onOk, onErr);
    return consulta;
  };

  const lgpd = () => {
    let head = false;
    let limiteDeLinhas: number | null = null;
    let encerradosExcluidos: string[] = [];
    let limiteDueAt: number | null = null;
    const consulta: Record<string, unknown> = {};
    consulta.select = (_colunas: string, opcoes?: { head?: boolean }) => {
      head = Boolean(opcoes?.head);
      return consulta;
    };
    consulta.not = (coluna: string, operador: string, lista: string) => {
      estado.chamadas.push({ metodo: "not", args: [coluna, operador, lista] });
      if (coluna !== "status" || operador !== "in") {
        throw new Error(`filtro inesperado no dublê: ${coluna} ${operador} ${lista}`);
      }
      encerradosExcluidos = lista
        .replace(/^\(|\)$/g, "")
        .split(",")
        .map((s) => s.trim());
      return consulta;
    };
    consulta.lte = (coluna: string, valor: string) => {
      if (coluna === "due_at") limiteDueAt = Date.parse(valor);
      return consulta;
    };
    consulta.order = () => consulta;
    consulta.limit = (n: number) => {
      limiteDeLinhas = n;
      return consulta;
    };
    consulta.eq = () => consulta;
    consulta.gte = () => consulta;
    consulta.then = (
      onOk: (valor: unknown) => unknown,
      onErr?: (erro: unknown) => unknown,
    ) => {
      const filtradas = linhasLgpd.filter(
        (linha) =>
          !encerradosExcluidos.includes(linha.status) &&
          (limiteDueAt === null || Date.parse(linha.due_at) <= limiteDueAt),
      );
      const pagina = limiteDeLinhas ? filtradas.slice(0, limiteDeLinhas) : filtradas;
      const resultado = head
        ? { data: null, count: filtradas.length, error: null }
        : { data: pagina, count: filtradas.length, error: null };
      return Promise.resolve(resultado).then(onOk, onErr);
    };
    return consulta;
  };

  return {
    from(tabela: string) {
      if (tabela === "lgpd_requests") return lgpd();
      return generica();
    },
  };
}

beforeEach(() => {
  estado.chamadas.length = 0;
});

describe("GET /api/v1/admin/lgpd/requests", () => {
  it("aceita status=refused e filtra por ele, sem 422", async () => {
    estado.criarCliente = clienteDaLista;
    const resposta = await listarPedidos(
      new NextRequest("http://localhost/api/v1/admin/lgpd/requests?status=refused"),
    );
    expect(resposta.status).toBe(200);
    const filtroDeStatus = estado.chamadas.find(
      (chamada) => chamada.metodo === "eq" && chamada.args[0] === "status",
    );
    expect(filtroDeStatus?.args).toEqual(["status", "refused"]);
    const corpo = (await resposta.json()) as { data: unknown[] };
    expect(corpo.data).toEqual([]);
  });

  it("controle: status fora do vocabulário continua recusado na validação", async () => {
    estado.criarCliente = clienteDaLista;
    const resposta = await listarPedidos(
      new NextRequest("http://localhost/api/v1/admin/lgpd/requests?status=inventado"),
    );
    expect(resposta.status).toBe(400);
  });
});

describe("GET /api/v1/admin/dashboard/kpis", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-17T12:00:00.000Z"));
    estado.criarCliente = clienteDoKpi;
  });
  afterEach(() => vi.useRealTimers());

  it("pedido refused não conta em lgpd_at_risk nem aparece nos alertas", async () => {
    const resposta = await lerKpis(
      new NextRequest("http://localhost/api/v1/admin/dashboard/kpis"),
    );
    expect(resposta.status).toBe(200);
    const corpo = (await resposta.json()) as {
      data: { lgpd_at_risk: number; alerts: Array<{ id: string }> };
    };
    expect(corpo.data.lgpd_at_risk).toBe(1);
    const idsDeAlerta = corpo.data.alerts.map((alerta) => alerta.id);
    expect(idsDeAlerta).not.toContain("lgpd-lgpd-recusado");
    expect(idsDeAlerta).not.toContain("lgpd-lgpd-concluido");
    expect(idsDeAlerta).toContain("lgpd-lgpd-recebido");

    const filtrosIn = estado.chamadas
      .filter((chamada) => chamada.metodo === "not")
      .map((chamada) => chamada.args[2]);
    expect(filtrosIn.length).toBe(2);
    for (const filtro of filtrosIn) expect(filtro).toBe("(completed,failed,refused)");
  });
});
