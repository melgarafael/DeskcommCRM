import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { argumentos, bancoFalso, operacao, type BancoFalso, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  ator: "aaaaaaaa-0000-4000-8000-000000000001",
  escrita: vi.fn(),
  audit: vi.fn(),
  ligada: true,
  banco: undefined as unknown as BancoFalso,
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: async () => false, loadAuthUser: async () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdminEscrita: h.escrita,
}));
vi.mock("@/lib/instalacao/modulos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/instalacao/modulos")>()),
  moduloLigado: async (_db: unknown, modulo: string) => modulo === "cobranca" && h.ligada,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));

import { EscritaDePlatformAdminNegada } from "@/lib/auth/requirePlatformAdmin";

import { PATCH, POST } from "./route";

const INDICADORA = "0b7c1f2e-1111-4a2b-9c3d-4e5f60718293";
const REPASSE_ID = "cccccccc-3333-4333-8333-333333333333";
const CORPO = {
  indicador_organization_id: INDICADORA,
  competencia: "2026-12",
  valor_cents: 998,
  moeda: "BRL",
  pago_em: "2026-12-10",
};
const LINHA = {
  id: REPASSE_ID,
  organization_id: INDICADORA,
  indicadora_nome: "Indicadora",
  competencia: "2026-12",
  valor_cents: 998,
  moeda: "BRL",
  pago_em: "2026-12-10",
  marcado_por: "aaaaaaaa-0000-4000-8000-000000000001",
  estornado_em: null,
  estornado_por: null,
  created_at: "2026-12-10T12:00:00.000Z",
};
const pedido = (body: unknown, method = "POST") =>
  new NextRequest("http://localhost/api/v1/admin/cobranca/indicacoes/repasses", {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.ligada = true;
  h.escrita.mockResolvedValue({
    user: { id: h.ator },
    platformAdmin: { user_id: h.ator, scope: "full", mfa_required: false },
  });
  h.banco = bancoFalso((c) => {
    if (c.tabela === "organizations") return { data: { id: INDICADORA, display_name: "Indicadora" } } as Resposta;
    if (c.tabela === "indicacao_repasses" && operacao(c) === "insert") return { data: LINHA } as Resposta;
    return { data: null } as Resposta;
  });
});

describe("POST /api/v1/admin/cobranca/indicacoes/repasses", () => {
  it("⭐ marca o mês como pago, grava quem marcou e audita cobranca.indicacao_paga", async () => {
    const res = await POST(pedido(CORPO));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data).toMatchObject({ id: REPASSE_ID, valorCents: 998, competencia: "2026-12", ja_existia: false });

    const insercao = h.banco.cadeias.find((c) => c.tabela === "indicacao_repasses" && operacao(c) === "insert");
    expect(argumentos(insercao!, "insert")?.[0]).toEqual({
      organization_id: INDICADORA,
      indicadora_nome: "Indicadora",
      competencia: "2026-12",
      valor_cents: 998,
      moeda: "BRL",
      pago_em: "2026-12-10",
      marcado_por: h.ator,
    });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "cobranca.indicacao_paga",
        actorUserId: h.ator,
        actingAsPlatformAdmin: true,
        bypassedRls: true,
        resourceType: "indicacao_repasse",
        resourceId: REPASSE_ID,
        metadata: {
          indicador_organization_id: INDICADORA,
          competencia: "2026-12",
          valor_cents: 998,
          moeda: "BRL",
          pago_em: "2026-12-10",
        },
      }),
    );
  });

  it("⭐ repetir o mesmo mês devolve a linha já gravada com 200 e ja_existia=true, sem duplicar nem auditar de novo", async () => {
    const existente = { ...LINHA, valor_cents: 900, pago_em: "2026-12-01" };
    h.banco = bancoFalso((c) => {
      if (c.tabela === "organizations") return { data: { id: INDICADORA } } as Resposta;
      if (c.tabela === "indicacao_repasses" && operacao(c) === "insert") {
        return { error: { code: "23505", message: "duplicate key value violates unique constraint" } } as Resposta;
      }
      if (c.tabela === "indicacao_repasses") return { data: existente } as Resposta;
      return { data: null } as Resposta;
    });

    const res = await POST(pedido({ ...CORPO, valor_cents: 1200 }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toMatchObject({ id: REPASSE_ID, valorCents: 900, pagoEm: "2026-12-01", ja_existia: true });
    expect(h.banco.cadeias.filter((c) => c.tabela === "indicacao_repasses" && operacao(c) === "insert")).toHaveLength(1);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("chave da cobrança desligada → 404 e o banco nem é tocado", async () => {
    h.ligada = false;
    expect((await POST(pedido(CORPO))).status).toBe(404);
    expect(h.banco.cadeias).toEqual([]);
  });

  it("support_readonly → 403 forbidden_scope", async () => {
    h.escrita.mockRejectedValueOnce(new EscritaDePlatformAdminNegada("forbidden_scope", "somente leitura"));
    const res = await POST(pedido(CORPO));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden_scope");
    expect(h.banco.cadeias).toEqual([]);
  });

  it.each([
    ["competência fora do formato", { ...CORPO, competencia: "2026-13" }],
    ["valor zero", { ...CORPO, valor_cents: 0 }],
    ["valor negativo", { ...CORPO, valor_cents: -1 }],
    ["moeda fora do vocabulário", { ...CORPO, moeda: "JPY" }],
    ["data impossível", { ...CORPO, pago_em: "2026-02-31" }],
    ["data em formato errado", { ...CORPO, pago_em: "10/12/2026" }],
    ["indicadora não é uuid", { ...CORPO, organization_id: "nao-e-uuid" }],
  ])("%s → 400, nada gravado nem auditado", async (_caso, corpo) => {
    const res = await POST(pedido(corpo));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation_failed");
    expect(h.banco.cadeias).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("indicadora inexistente → 404, nada gravado", async () => {
    h.banco = bancoFalso(() => ({ data: null }) as Resposta);
    const res = await POST(pedido(CORPO));
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("not_found");
    expect(h.banco.cadeias.some((c) => c.tabela === "indicacao_repasses")).toBe(false);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("erro do banco → 500 sem audit", async () => {
    h.banco = bancoFalso((c) => {
      if (c.tabela === "organizations") return { data: { id: INDICADORA } } as Resposta;
      return { error: { code: "XX000", message: "boom" } } as Resposta;
    });
    const res = await POST(pedido(CORPO));
    expect(res.status).toBe(500);
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/v1/admin/cobranca/indicacoes/repasses — estorno auditado", () => {
  it("⭐ estorna a linha sem apagar: grava estornado_em/estornado_por e audita cobranca.indicacao_estornada", async () => {
    const estornada = { ...LINHA, estornado_em: "2026-12-20T10:00:00.000Z", estornado_por: h.ator };
    h.banco = bancoFalso((c) => {
      if (c.tabela === "indicacao_repasses" && operacao(c) === "update") return { data: estornada } as Resposta;
      return { data: null } as Resposta;
    });

    const res = await PATCH(pedido({ id: REPASSE_ID }, "PATCH"));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toMatchObject({
      id: REPASSE_ID,
      estornadoEm: "2026-12-20T10:00:00.000Z",
      estornadoPor: h.ator,
      ja_estornado: false,
    });

    const update = h.banco.cadeias.find((c) => c.tabela === "indicacao_repasses" && operacao(c) === "update");
    expect(argumentos(update!, "update")?.[0]).toMatchObject({ estornado_por: h.ator });
    expect(typeof (argumentos(update!, "update")?.[0] as { estornado_em: string }).estornado_em).toBe("string");
    expect(argumentos(update!, "eq")).toEqual(["id", REPASSE_ID]);
    expect(argumentos(update!, "is")).toEqual(["estornado_em", null]);
    expect(h.banco.cadeias.some((c) => operacao(c) === "delete")).toBe(false);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "cobranca.indicacao_estornada",
        actorUserId: h.ator,
        actingAsPlatformAdmin: true,
        bypassedRls: true,
        resourceType: "indicacao_repasse",
        resourceId: REPASSE_ID,
        metadata: {
          indicador_organization_id: INDICADORA,
          competencia: "2026-12",
          valor_cents: 998,
          moeda: "BRL",
          pago_em: "2026-12-10",
        },
      }),
    );
  });

  it("⭐ repetir o estorno devolve 200 ja_estornado=true sem auditar de novo", async () => {
    const jaEstornada = { ...LINHA, estornado_em: "2026-12-19T10:00:00.000Z", estornado_por: "outro-ator" };
    h.banco = bancoFalso((c) => {
      if (c.tabela === "indicacao_repasses" && operacao(c) === "update") return { data: null } as Resposta;
      if (c.tabela === "indicacao_repasses") return { data: jaEstornada } as Resposta;
      return { data: null } as Resposta;
    });

    const res = await PATCH(pedido({ id: REPASSE_ID }, "PATCH"));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toMatchObject({ id: REPASSE_ID, ja_estornado: true, estornadoPor: "outro-ator" });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("repasse inexistente → 404 e nada auditado", async () => {
    h.banco = bancoFalso(() => ({ data: null }) as Resposta);
    const res = await PATCH(pedido({ id: REPASSE_ID }, "PATCH"));
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("not_found");
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["id não é uuid", { id: "nao-e-uuid" }],
    ["corpo sem id", {}],
  ])("%s → 400, nada gravado nem auditado", async (_caso, corpo) => {
    const res = await PATCH(pedido(corpo, "PATCH"));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation_failed");
    expect(h.banco.cadeias).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("support_readonly → 403 forbidden_scope e o banco nem é tocado", async () => {
    h.escrita.mockRejectedValueOnce(new EscritaDePlatformAdminNegada("forbidden_scope", "somente leitura"));
    const res = await PATCH(pedido({ id: REPASSE_ID }, "PATCH"));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden_scope");
    expect(h.banco.cadeias).toEqual([]);
  });
});
