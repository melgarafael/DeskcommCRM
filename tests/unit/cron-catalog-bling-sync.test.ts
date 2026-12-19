/**
 * A rota `GET/POST /api/v1/cron/catalog-bling-sync` (#5217): auth de cron,
 * leitura das conexões ativas, chamada do conector e auditoria.
 *
 * O conector em si é provado em `tests/unit/bling-catalogo.test.ts`; aqui o que
 * se mede é a fiação: a rota não foge do contrato de cron nem do tenant.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";

const estado = vi.hoisted(() => ({
  autorizado: true,
  credenciais: [] as { organization_id: string }[],
  conexoes: null as unknown[] | null,
  erroDaLeitura: null as { message: string } | null,
}));

const pendurado = (valor: unknown) => {
  const passo: Record<string, unknown> = {};
  for (const verbo of ["select", "eq", "limit"]) {
    passo[verbo] = () => passo;
  }
  passo.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(valor).then(resolve, reject);
  return passo;
};

const adminFalso = {
  from: () => pendurado({ data: estado.credenciais, error: estado.erroDaLeitura }),
};

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => estado.autorizado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminFalso }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/integracoes/bling/sincronizar", () => ({
  sincronizarConexoesBling: vi.fn(async () => estado.conexoes),
}));

import { audit } from "@/lib/audit";
import { sincronizarConexoesBling } from "@/lib/integracoes/bling/sincronizar";

const pedido = () => new NextRequest("http://localhost/api/v1/cron/catalog-bling-sync");
const dadosDe = async (res: Response) =>
  ((await res.json()) as { data: Record<string, unknown> }).data;

beforeEach(() => {
  vi.clearAllMocks();
  estado.autorizado = true;
  estado.credenciais = [];
  estado.conexoes = null;
  estado.erroDaLeitura = null;
});

describe("GET /api/v1/cron/catalog-bling-sync", () => {
  it("sem segredo de cron responde 401 e não lê nada", async () => {
    estado.autorizado = false;
    const { GET } = await import("@/app/api/v1/cron/catalog-bling-sync/route");
    const res = await GET(pedido());
    expect(res.status).toBe(401);
    expect(sincronizarConexoesBling).not.toHaveBeenCalled();
  });

  it("sem conexão ativa sai com a lista vazia sem chamar o conector", async () => {
    const { GET } = await import("@/app/api/v1/cron/catalog-bling-sync/route");
    const res = await GET(pedido());
    const dados = await dadosDe(res);
    expect(res.status).toBe(200);
    expect(dados.conexoes).toEqual([]);
    expect(sincronizarConexoesBling).not.toHaveBeenCalled();
  });

  it("módulo desligado: devolve o pulado e não audita", async () => {
    estado.credenciais = [{ organization_id: ORG }];
    estado.conexoes = null;
    const { GET } = await import("@/app/api/v1/cron/catalog-bling-sync/route");
    const res = await GET(pedido());
    const dados = await dadosDe(res);
    expect(res.status).toBe(200);
    expect(dados.pulado).toBe("modulo_desligado");
    expect(audit).not.toHaveBeenCalled();
  });

  it("passa os ids das conexões, devolve o resumo e audita quando há efeito", async () => {
    estado.credenciais = [{ organization_id: ORG }];
    estado.conexoes = [
      {
        organization_id: ORG,
        criados: 1,
        atualizados: 2,
        desativados: 0,
        inalterados: 3,
        erros: 0,
        vinculados: 1,
      },
    ];
    const { GET } = await import("@/app/api/v1/cron/catalog-bling-sync/route");
    const res = await GET(pedido());
    const dados = await dadosDe(res);
    expect(res.status).toBe(200);
    expect(sincronizarConexoesBling).toHaveBeenCalledWith(expect.anything(), [ORG]);
    expect(dados.conexoes).toEqual(estado.conexoes);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "catalog_products.synced_from_bling" }),
    );
  });
});
