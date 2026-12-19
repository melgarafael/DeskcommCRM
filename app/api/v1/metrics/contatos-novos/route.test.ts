/**
 * GET /api/v1/metrics/contatos-novos — contatos que chegaram no período, por
 * anúncio de primeiro toque (#5627).
 *
 * Sem banco: o client é um duplo que registra os filtros e devolve páginas. A
 * conta em si mora em `lib/metrics/contatos-novos.test.ts`; aqui se mede o que
 * é DA ROTA — organização do cookie, janela de até 90 dias, leitura paginada,
 * a recusa em devolver total cortado e o read-only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const JANELA = "?from=2026-09-01T00:00:00.000Z&to=2026-10-01T00:00:00.000Z";
const URL = `http://localhost/api/v1/metrics/contatos-novos${JANELA}`;

function usuario(): AuthUser {
  return {
    id: USER_ID,
    email: "a@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR",
    organizations: [{ organization_id: ORG_ID, organization_name: "Org", role: "agent" }],
  } as AuthUser;
}

interface Pagina {
  data: unknown[] | null;
  count?: number | null;
  error?: { message: string } | null;
}

interface RegistroDeLeitura {
  tabela: string;
  colunas?: string;
  opcoes?: { count?: string };
  filtros: Record<string, unknown>;
  ordens: Array<[string, unknown]>;
  range?: [number, number];
}

/** Duplo do client: registra a consulta de contatos e entrega as páginas na ordem. */
function fakeBanco(paginas: Pagina[], fuso = "America/Sao_Paulo") {
  const consultas: RegistroDeLeitura[] = [];

  const client = {
    from(tabela: string) {
      if (tabela === "organizations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { timezone: fuso, currency: "BRL" }, error: null }),
            }),
          }),
        };
      }

      const registro: RegistroDeLeitura = { tabela, filtros: {}, ordens: [] };
      consultas.push(registro);
      const q = {
        select(colunas: string, opcoes?: { count?: string }) {
          registro.colunas = colunas;
          registro.opcoes = opcoes;
          return q;
        },
        eq(coluna: string, valor: unknown) {
          registro.filtros[`eq:${coluna}`] = valor;
          return q;
        },
        is(coluna: string, valor: unknown) {
          registro.filtros[`is:${coluna}`] = valor;
          return q;
        },
        gte(coluna: string, valor: unknown) {
          registro.filtros[`gte:${coluna}`] = valor;
          return q;
        },
        lt(coluna: string, valor: unknown) {
          registro.filtros[`lt:${coluna}`] = valor;
          return q;
        },
        order(coluna: string, opcoes: unknown) {
          registro.ordens.push([coluna, opcoes]);
          return q;
        },
        range(de: number, ate: number) {
          registro.range = [de, ate];
          return Promise.resolve(paginas.shift() ?? { data: [], count: null, error: null });
        },
      };
      return q;
    },
  };

  return { consultas, client };
}

/** Contato cru como o PostgREST devolve: só as duas colunas da leitura. */
function contato(
  ad_id: string | null,
  ad_title: string | null,
  extra: Record<string, unknown> = {},
) {
  return {
    created_at: "2026-09-10T12:00:00.000Z",
    source_metadata: ad_id
      ? {
          ad_platform: "meta_ads",
          ad_id,
          ad_title,
          ad_captured_at: "2026-09-10T11:59:00.000Z",
          ...extra,
        }
      : {},
  };
}

async function chamar(url = URL): Promise<Response> {
  const { GET } = await import("./route");
  return GET(new NextRequest(url));
}

function permitido(): void {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: usuario(),
    org: { orgId: ORG_ID, name: "Org", role: "agent" },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/v1/metrics/contatos-novos", () => {
  it("devolve o total do período e a quebra por anúncio, com a linha `sem_anuncio`", async () => {
    permitido();
    const { consultas, client } = fakeBanco([
      {
        data: [
          contato("120210000000000001", "Promo de verão"),
          contato("120210000000000001", "Promo de verão"),
          contato("120210000000000002", "Black Friday"),
          contato(null, null),
        ],
        count: 4,
        error: null,
      },
    ]);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: Record<string, unknown> };

    expect(corpo.data.window).toEqual({
      from: "2026-09-01T00:00:00.000Z",
      to: "2026-10-01T00:00:00.000Z",
    });
    expect(corpo.data.total).toBe(4);
    expect(corpo.data.com_anuncio).toBe(3);
    expect(corpo.data.sem_anuncio).toBe(1);
    expect(corpo.data.anuncios).toEqual([
      { ad_id: "120210000000000001", titulo: "Promo de verão", total: 2 },
      { ad_id: "120210000000000002", titulo: "Black Friday", total: 1 },
    ]);

    // A organização vem do COOKIE validado, nunca da query — e o recorte é o
    // mesmo da lista de contatos (cadastro absorvido por outro não conta duas vezes).
    const [leitura] = consultas;
    expect(leitura?.tabela).toBe("contacts");
    expect(leitura?.colunas).toBe("id, created_at, source_metadata, source");
    expect(leitura?.filtros).toMatchObject({
      "eq:organization_id": ORG_ID,
      "is:is_merged_into": null,
      "gte:created_at": "2026-09-01T00:00:00.000Z",
      "lt:created_at": "2026-10-01T00:00:00.000Z",
    });
    expect(leitura?.range).toEqual([0, 999]);
    expect(leitura?.opcoes).toEqual({ count: "exact" });
  });

  it("sem `from`/`to` a janela é de 30 dias, semiaberta", async () => {
    permitido();
    const { consultas, client } = fakeBanco([{ data: [], count: 0, error: null }]);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar("http://localhost/api/v1/metrics/contatos-novos");
    expect(res.status).toBe(200);
    const filtros = consultas[0]?.filtros as Record<string, string>;
    const dias =
      (Date.parse(filtros["lt:created_at"]!) - Date.parse(filtros["gte:created_at"]!)) / 86_400_000;
    expect(dias).toBe(30);
  });

  it("janela acima do teto de 90 dias é recusada COM o motivo, sem ler contatos", async () => {
    permitido();
    const { consultas, client } = fakeBanco([]);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar(
      "http://localhost/api/v1/metrics/contatos-novos?from=2026-01-01T00:00:00.000Z&to=2026-10-01T00:00:00.000Z",
    );
    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { message: string } };
    expect(corpo.error.message).toContain("no máximo 90 dias");
    expect(consultas).toHaveLength(0);
  });

  it("aceita o 90º dia civil com recuo de relógio e recusa o ISO avulso de 91 dias", async () => {
    permitido();
    const { consultas, client } = fakeBanco(
      [{ data: [], count: 0, error: null }],
      "America/New_York",
    );
    vi.mocked(createClient).mockResolvedValue(client as never);

    const rota = "http://localhost/api/v1/metrics/contatos-novos";
    const valido = await chamar(`${rota}?from=2026-09-01T04:00:00Z&to=2026-11-30T05:00:00Z`);
    expect(valido.status).toBe(200);
    expect(consultas).toHaveLength(3);

    const avulso = await chamar(`${rota}?from=2026-09-01T04:00:00Z&to=2026-11-30T05:01:00Z`);
    expect(avulso.status).toBe(422);
    expect(consultas).toHaveLength(3);
  });

  it("`from` depois de `to` é 422, e a leitura não acontece", async () => {
    permitido();
    const { consultas, client } = fakeBanco([]);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar(
      "http://localhost/api/v1/metrics/contatos-novos?from=2026-10-01T00:00:00.000Z&to=2026-09-01T00:00:00.000Z",
    );
    expect(res.status).toBe(422);
    expect(consultas).toHaveLength(0);
  });

  it("pagina a leitura e fecha o total com o `count` exato (o PostgREST corta em 1000)", async () => {
    permitido();
    const primeira = Array.from({ length: 1000 }, () => contato(null, null));
    const { consultas, client } = fakeBanco([
      { data: primeira, count: 1001, error: null },
      { data: [contato("120210000000000009", "Último")], count: 1001, error: null },
    ]);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as {
      data: { total: number; sem_anuncio: number; anuncios: unknown[] };
    };

    expect(consultas.filter((c) => c.tabela === "contacts")).toHaveLength(2);
    expect(consultas).toHaveLength(4);
    expect(consultas[1]?.range).toEqual([1000, 1999]);
    expect(consultas[1]?.opcoes).toBeUndefined();
    expect(corpo.data.total).toBe(1001);
    expect(corpo.data.sem_anuncio).toBe(1000);
    expect(corpo.data.anuncios).toEqual([
      { ad_id: "120210000000000009", titulo: "Último", total: 1 },
    ]);
  });

  it("acima do teto de leitura recusa com o motivo em vez de devolver total cortado", async () => {
    permitido();
    const primeira = Array.from({ length: 1000 }, () => contato(null, null));
    const { consultas, client } = fakeBanco([{ data: primeira, count: 60_000, error: null }]);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { message: string } };
    expect(corpo.error.message).toContain("no máximo 50000 contatos");
    // Recusou, não cortou: parou na primeira página.
    expect(consultas).toHaveLength(1);
  });

  it("falha na leitura vira 500 com a razão, nunca dado pela metade", async () => {
    permitido();
    const { client } = fakeBanco([
      { data: null, count: null, error: { message: "leitura indisponível" } },
    ]);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(500);
  });

  it("leitura recusada para quem não é agent", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: fail("forbidden_role", "Papel insuficiente.", 403, {}),
    } as never);

    const res = await chamar();
    expect(res.status).toBe(403);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("calcula propostas, vendas, valor fechado e conversão por anúncio e campanha", async () => {
    permitido();
    const base = contato("120210000000000001", "Promo de verão", {
      utm_campaign: "Campanha A",
    });
    const { consultas, client } = fakeBanco([
      {
        data: [
          { ...base, id: "contato-1" },
          { ...base, id: "contato-2" },
        ],
        count: 2,
        error: null,
      },
      {
        data: [
          {
            id: "negocio-1",
            contact_id: "contato-2",
            status: "open",
            value_cents: null,
            currency: "BRL",
            created_at: "2026-09-12T12:00:00.000Z",
            closed_at: null,
          },
        ],
        count: 1,
        error: null,
      },
      {
        data: [
          {
            id: "negocio-2",
            contact_id: "contato-1",
            status: "won",
            value_cents: 5000,
            currency: "BRL",
            created_at: "2026-09-10T12:00:00.000Z",
            closed_at: "2026-09-15T12:00:00.000Z",
          },
        ],
        count: 1,
        error: null,
      },
    ]);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as {
      data: {
        total: number;
        conversao: {
          moeda: string;
          total: Record<string, number>;
          por_anuncio: Array<Record<string, unknown>>;
          por_campanha: Array<Record<string, unknown>>;
        };
      };
    };

    expect(corpo.data.total).toBe(2);
    expect(corpo.data.conversao.moeda).toBe("BRL");
    expect(corpo.data.conversao.total).toMatchObject({
      contatos: 2,
      propostas: 2,
      vendas: 1,
      valor_fechado_centavos: 5000,
      taxa_conversao: 0.5,
    });
    expect(corpo.data.conversao.por_anuncio).toEqual([
      {
        ad_id: "120210000000000001",
        titulo: "Promo de verão",
        contatos: 2,
        propostas: 2,
        vendas: 1,
        valor_fechado_centavos: 5000,
        taxa_conversao: 0.5,
      },
    ]);
    expect(corpo.data.conversao.por_campanha).toEqual([
      {
        campanha: "Campanha A",
        contatos: 2,
        propostas: 2,
        vendas: 1,
        valor_fechado_centavos: 5000,
        taxa_conversao: 0.5,
      },
    ]);

    const leiturasDeNegocios = consultas.filter((c) => c.tabela === "crm_leads");
    expect(leiturasDeNegocios).toHaveLength(2);
    expect(leiturasDeNegocios[0]?.filtros).toMatchObject({
      "eq:organization_id": ORG_ID,
      "gte:created_at": "2026-09-01T00:00:00.000Z",
      "lt:created_at": "2026-10-01T00:00:00.000Z",
    });
    expect(leiturasDeNegocios[1]?.filtros).toMatchObject({
      "eq:organization_id": ORG_ID,
      "eq:status": "won",
      "gte:closed_at": "2026-09-01T00:00:00.000Z",
      "lt:closed_at": "2026-10-01T00:00:00.000Z",
    });
  });

  it("acima do teto de leitura de negócios recusa com o motivo em vez de cortar a conversão", async () => {
    permitido();
    const primeira = Array.from({ length: 1000 }, (_, i) => ({
      id: `negocio-${i}`,
      contact_id: "contato-1",
      status: "open",
      value_cents: null,
      currency: "BRL",
      created_at: "2026-09-12T12:00:00.000Z",
      closed_at: null,
    }));
    const { client } = fakeBanco([
      { data: [], count: 0, error: null },
      { data: primeira, count: 60_000, error: null },
    ]);
    vi.mocked(createClient).mockResolvedValue(client as never);

    const res = await chamar();
    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { message: string } };
    expect(corpo.error.message).toContain("no máximo 50000 negócios");
  });

  it("read-only: o handler não emite NENHUM evento de audit e não usa o client admin", async () => {
    const fonte = readFileSync(
      join(process.cwd(), "app", "api", "v1", "metrics", "contatos-novos", "route.ts"),
      "utf8",
    );
    expect(fonte).not.toContain("@/lib/audit");
    expect(fonte).not.toMatch(/\baudit\s*\(/);
    expect(fonte).not.toContain("supabase/admin");
  });
});
