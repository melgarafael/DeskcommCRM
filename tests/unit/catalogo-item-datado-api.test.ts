/**
 * #5149 — o item datado pela API (POST/PATCH /api/v1/products).
 *
 * Mede os itens 1 e 3 do pedido do mantenedor: a chave da empresa
 * `capacidade_do_produto` desligada recusa `inicio_em`/`fim_em` com 422 (como já
 * fazia com `capacidade`), e `fim_em` antes de `inicio_em` é 422 — no schema
 * quando as duas pontas vêm juntas e no `23514` do banco quando o PATCH manda
 * só uma ponta contra a linha guardada — nunca 500.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PATCH } from "@/app/api/v1/products/[id]/route";
import { POST } from "@/app/api/v1/products/route";
import { requireRole } from "@/lib/auth/require-role";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
// O custo volta pelo servidor (lib/catalogo/custo-do-produto.ts), coberto em tests/unit/custo-do-produto-por-papel.test.ts.
vi.mock("@/lib/catalogo/custo-do-produto", () => ({
  comCustoDoCatalogo: vi.fn(async (_org: string, produtos: Array<{ id: string }>) =>
    produtos.map((p) => ({ ...p, custo_cents: null })),
  ),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: vi.fn(async () => "BRL") }));
vi.mock("@/lib/catalogo/fotos-por-url", () => ({ guardarFotosPorUrl: vi.fn() }));
vi.mock("@/lib/catalogo/fotos-no-bucket", () => ({ apagarDoBucket: vi.fn(async () => undefined) }));
vi.mock("@/lib/organizacao/capacidades", () => ({ capacidadesDaOrganizacao: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const PRODUTO = "33333333-3333-4333-8333-333333333333";

const BASE = { codigo: "SHOW-API", nome: "Show pela API", preco_cents: 5000 };
const DATAS = {
  inicio_em: "2026-12-19T21:00:00-03:00",
  fim_em: "2026-12-20T01:00:00-03:00",
};
const DATAS_INVERTIDAS = {
  inicio_em: "2026-12-20T21:00:00-03:00",
  fim_em: "2026-12-19T21:00:00-03:00",
};

let insercoes: Array<Record<string, unknown>> = [];
let atualizacoes: Array<Record<string, unknown>> = [];
let linhaAtual: { id: string; fotos: string[] | null } | null = null;
let erroDoBanco: { code: string; message?: string } | null = null;

function consulta(resolver: () => { data: unknown; error: unknown }) {
  const elo: Record<string, unknown> = {};
  elo.eq = () => elo;
  elo.neq = () => elo;
  elo.or = () => elo;
  elo.in = () => elo;
  elo.order = () => elo;
  elo.limit = () => elo;
  elo.maybeSingle = async () => resolver();
  elo.single = async () => resolver();
  elo.select = () => elo;
  return elo;
}

function montarMundo() {
  insercoes = [];
  atualizacoes = [];
  linhaAtual = null;
  erroDoBanco = null;

  vi.mocked(requireRole).mockImplementation(
    async () =>
      ({
        ok: true,
        user: { id: USER, idioma: "pt-BR" },
        org: { orgId: ORG, name: "Casa de Shows", role: "manager" },
      }) as never,
  );
  vi.mocked(capacidadesDaOrganizacao).mockResolvedValue(["capacidade_do_produto"]);

  const from = () => ({
    insert: (linha: Record<string, unknown>) => {
      insercoes.push(linha);
      const gravado = { ...linha, id: (linha.id as string) ?? PRODUTO };
      return consulta(() =>
        erroDoBanco ? { data: null, error: erroDoBanco } : { data: gravado, error: null },
      );
    },
    update: (mudanca: Record<string, unknown>) => {
      atualizacoes.push(mudanca);
      if (erroDoBanco) return consulta(() => ({ data: null, error: erroDoBanco }));
      return consulta(() => ({
        data: linhaAtual ? { ...linhaAtual, ...mudanca, id: linhaAtual.id } : null,
        error: null,
      }));
    },
    select: () => consulta(() => ({ data: linhaAtual, error: null })),
    delete: () => consulta(() => ({ data: null, error: null })),
  });

  vi.mocked(createClient).mockResolvedValue({ from } as never);
}

function corpo(json: unknown): NextRequest {
  return new NextRequest("http://localhost/api/v1/products", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(json),
  });
}

function pedidoDePatch(id: string, json: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/v1/products/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(json),
  });
}

type RespostaDeErro = {
  error: { code: string; message: string; details?: { fim_em?: string[] } };
};

describe("#5149 — item datado na API de produtos", () => {
  beforeEach(() => {
    montarMundo();
  });

  it("POST recusa fim_em antes de inicio_em com 422 e não grava", async () => {
    const resposta = await POST(corpo({ ...BASE, ...DATAS_INVERTIDAS }));
    const json = (await resposta.json()) as RespostaDeErro;

    expect(resposta.status).toBe(422);
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.details?.fim_em?.length).toBeGreaterThan(0);
    expect(insercoes).toHaveLength(0);
  });

  it("PATCH recusa fim_em antes de inicio_em com 422 e não atualiza", async () => {
    const resposta = await PATCH(pedidoDePatch(PRODUTO, DATAS_INVERTIDAS), {
      params: Promise.resolve({ id: PRODUTO }),
    });
    const json = (await resposta.json()) as RespostaDeErro;

    expect(resposta.status).toBe(422);
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.details?.fim_em?.length).toBeGreaterThan(0);
    expect(atualizacoes).toHaveLength(0);
  });

  it("PATCH com só uma ponta e 23514 do banco responde 422, não 500", async () => {
    erroDoBanco = { code: "23514", message: "check constraint" };
    const resposta = await PATCH(pedidoDePatch(PRODUTO, { fim_em: DATAS.fim_em }), {
      params: Promise.resolve({ id: PRODUTO }),
    });
    const json = (await resposta.json()) as RespostaDeErro;

    expect(resposta.status).toBe(422);
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.message).toContain("fim");
    expect(json.error.details?.fim_em?.length).toBeGreaterThan(0);
    expect(atualizacoes).toHaveLength(1);
  });

  it("com a chave desligada, POST recusa inicio_em/fim_em com 422 e não grava", async () => {
    vi.mocked(capacidadesDaOrganizacao).mockResolvedValue([]);
    const resposta = await POST(corpo({ ...BASE, ...DATAS }));
    const json = (await resposta.json()) as RespostaDeErro;

    expect(resposta.status).toBe(422);
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.message).toContain("desligada");
    expect(insercoes).toHaveLength(0);
  });

  it("com a chave desligada, PATCH recusa fim_em com 422 e não atualiza", async () => {
    vi.mocked(capacidadesDaOrganizacao).mockResolvedValue([]);
    const resposta = await PATCH(pedidoDePatch(PRODUTO, { fim_em: DATAS.fim_em }), {
      params: Promise.resolve({ id: PRODUTO }),
    });
    const json = (await resposta.json()) as RespostaDeErro;

    expect(resposta.status).toBe(422);
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.message).toContain("desligada");
    expect(atualizacoes).toHaveLength(0);
  });

  it("com a chave ligada, POST grava as duas datas", async () => {
    const resposta = await POST(corpo({ ...BASE, ...DATAS }));
    expect(resposta.status).toBe(201);
    expect(insercoes).toHaveLength(1);
    expect(insercoes[0]).toMatchObject(DATAS);
  });

  it("com a chave ligada, PATCH de uma ponta passa pelo schema e grava", async () => {
    linhaAtual = { id: PRODUTO, fotos: [] };
    const resposta = await PATCH(pedidoDePatch(PRODUTO, { fim_em: DATAS.fim_em }), {
      params: Promise.resolve({ id: PRODUTO }),
    });
    expect(resposta.status).toBe(200);
    expect(atualizacoes).toHaveLength(1);
    expect(atualizacoes[0]).toMatchObject({ fim_em: DATAS.fim_em });
  });
});
