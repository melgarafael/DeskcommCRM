import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { argumentos, bancoFalso, comoAReativacao, filtros, operacao, type BancoFalso, type Cadeia, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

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

import { POST } from "./route";

const TENANT = "bbbbbbbb-0000-4000-8000-000000000001";

let m: {
  org: Record<string, unknown> | null;
  linha: Record<string, unknown> | null;
  intervalo: string;
  rpc: Resposta;
};
function responder(c: Cadeia): Resposta {
  if (c.tabela === "organizations") return { data: m.org };
  if (c.tabela === "cobranca_planos") {
    return { data: { id: "plano-1", intervalo: m.intervalo, trial_dias: 14, max_assentos: null, max_canais: null, arquivado_em: null } };
  }
  if (c.tabela === "cobranca_assinaturas") {
    if (operacao(c) === "update") return { data: m.linha ? { organization_id: TENANT } : null };
    return { data: m.linha };
  }
  return {};
}
const ctx = (id = TENANT) => ({ params: Promise.resolve({ id }) });
const pedido = (body: unknown) =>
  new NextRequest(`http://localhost/api/v1/admin/tenants/${TENANT}/assinatura/pagamento`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
  });
const updates = () => h.banco.cadeias.filter((c) => c.tabela === "cobranca_assinaturas" && operacao(c) === "update");

const LINHA = {
  plano_id: "plano-1",
  estado: "em_atraso",
  proximo_vencimento: null as string | null,
  provedor: null as string | null,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.ligada = true;
  h.escrita.mockResolvedValue({ user: { id: h.ator }, platformAdmin: { user_id: h.ator, scope: "full", mfa_required: false } });
  m = { org: { id: TENANT, status: "active", suspended_kind: null }, linha: { ...LINHA }, intervalo: "mes", rpc: { data: { changed: true } } };
  h.banco = bancoFalso(responder, () => comoAReativacao(m.org, m.rpc));
});

describe("POST /admin/tenants/[id]/assinatura/pagamento — Registrar pagamento manual (issue #5430)", () => {
  it("⭐ sem provedor: ativa até o fim do período pago, com a trilha de quem confirmou", async () => {
    const res = await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10", referencia: "PIX 8891" }), ctx());
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({
      estado: "ativa",
      periodo_inicio: "2026-03-10T00:00:00.000Z",
      periodo_fim: "2026-04-10T00:00:00.000Z",
      reativada: false,
    });

    const [update] = updates();
    const gravado = argumentos(update!, "update")?.[0] as Record<string, unknown>;
    expect(Object.keys(gravado).sort()).toEqual([
      "estado", "pagamento_inicial_pendente", "pagamento_manual_confirmado_em", "pagamento_manual_em",
      "pagamento_manual_por", "pagamento_manual_referencia", "pagamento_manual_valor_cents", "periodo_pago_desde",
      "prazo_extra_ate", "proximo_vencimento", "ultimo_aviso", "ultimo_aviso_em", "updated_at", "vencida_desde",
    ]);
    expect(gravado).toMatchObject({
      estado: "ativa",
      proximo_vencimento: "2026-04-10T00:00:00.000Z",
      periodo_pago_desde: "2026-03-10T00:00:00.000Z",
      vencida_desde: null,
      prazo_extra_ate: null,
      ultimo_aviso: null,
      ultimo_aviso_em: null,
      pagamento_inicial_pendente: false,
      pagamento_manual_em: "2026-03-10",
      pagamento_manual_valor_cents: 150_000,
      pagamento_manual_referencia: "PIX 8891",
      pagamento_manual_por: h.ator,
    });
    expect(filtros(update!)).toEqual([["eq", "organization_id", TENANT]]);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "cobranca.pagamento_registrado",
      organizationId: TENANT,
      metadata: expect.objectContaining({ valor_cents: 150_000, pago_em: "2026-03-10", ate: "2026-04-10T00:00:00.000Z", reativada: false }),
    }));
  });

  it("⭐ com provedor conectado o registro NÃO ativa: quem confirma é o provedor (409, nada gravado)", async () => {
    m.linha = { ...LINHA, provedor: "stripe" };
    const res = await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10" }), ctx());
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("com_provedor");
    expect(updates()).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("renovação antecipada: o período novo começa no vencimento atual", async () => {
    m.linha = { ...LINHA, estado: "ativa", proximo_vencimento: "2026-12-15T12:00:00.000Z" };
    const res = await POST(pedido({ valor_cents: 90_000, pago_em: "2026-03-10" }), ctx());
    expect(res.status).toBe(200);
    expect((await res.json()).data.periodo_fim).toBe("2027-01-15T12:00:00.000Z");
    expect(argumentos(updates()[0]!, "update")?.[0]).toMatchObject({ proximo_vencimento: "2027-01-15T12:00:00.000Z" });
  });

  it("⭐ o MESMO pagamento registrado de novo não compra um segundo período (duplo clique, \"Tente de novo\")", async () => {
    m.linha = {
      ...LINHA,
      estado: "ativa",
      proximo_vencimento: "2026-04-10T00:00:00+00:00",
      periodo_pago_desde: "2026-03-10T00:00:00+00:00",
      pagamento_manual_em: "2026-03-10",
      pagamento_manual_valor_cents: 150_000,
      pagamento_manual_referencia: "PIX 8891",
    };
    const res = await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10", referencia: "PIX 8891" }), ctx());
    expect(res.status).toBe(200);
    expect((await res.json()).data.periodo_fim).toBe("2026-04-10T00:00:00.000Z");
    expect(argumentos(updates()[0]!, "update")?.[0]).toMatchObject({ proximo_vencimento: "2026-04-10T00:00:00.000Z" });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ repeticao: true }) }));
  });

  it("outro pagamento no mesmo dia e valor, com referência diferente, renova", async () => {
    m.linha = {
      ...LINHA,
      estado: "ativa",
      proximo_vencimento: "2099-04-10T00:00:00+00:00",
      periodo_pago_desde: "2099-03-10T00:00:00+00:00",
      pagamento_manual_em: "2026-03-10",
      pagamento_manual_valor_cents: 150_000,
      pagamento_manual_referencia: "PIX 8891",
    };
    const res = await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10", referencia: "PIX 8892" }), ctx());
    expect((await res.json()).data.periodo_fim).toBe("2099-05-10T00:00:00.000Z");
  });

  it("plano anual: um ano, não 60 dias", async () => {
    m.intervalo = "ano";
    const res = await POST(pedido({ valor_cents: 1_200_000, pago_em: "2026-03-10" }), ctx());
    expect((await res.json()).data.periodo_fim).toBe("2027-03-10T00:00:00.000Z");
  });

  it("suspensa por cobrança: reativa na hora pela função", async () => {
    m.org = { id: TENANT, status: "suspended", suspended_kind: "cobranca" };
    expect((await (await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10" }), ctx())).json()).data.reativada).toBe(true);
    expect(h.banco.rpcs).toEqual([{ nome: "fn_reativar_organizacao", args: { p_org: TENANT, p_kind_exigido: "cobranca", p_ator: h.ator } }]);
  });

  it("empresa isenta (sem linha) → 404, sem audit", async () => {
    m.linha = null;
    expect((await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10" }), ctx())).status).toBe(404);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["valor zero", { valor_cents: 0, pago_em: "2026-03-10" }],
    ["valor fracionado", { valor_cents: 10.5, pago_em: "2026-03-10" }],
    ["sem pago_em", { valor_cents: 150_000 }],
    ["pago_em não é dia", { valor_cents: 150_000, pago_em: "10/03/2026" }],
    ["referência gigante", { valor_cents: 150_000, pago_em: "2026-03-10", referencia: "x".repeat(201) }],
  ])("%s → 400, nada gravado", async (_caso, body) => {
    expect((await POST(pedido(body), ctx())).status).toBe(400);
    expect(updates()).toEqual([]);
  });

  it("pago_em no futuro → 422, nada gravado", async () => {
    const futuro = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    expect((await POST(pedido({ valor_cents: 150_000, pago_em: futuro }), ctx())).status).toBe(422);
    expect(updates()).toEqual([]);
  });

  it("reativação que falha → 500 (o pagamento já está gravado)", async () => {
    m.org = { id: TENANT, status: "suspended", suspended_kind: "cobranca" };
    m.rpc = { data: null, error: { code: "XX000", message: "boom" } };
    expect((await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10" }), ctx())).status).toBe(500);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "cobranca.pagamento_registrado",
      metadata: expect.objectContaining({ reativada: false }),
    }));
  });

  it("chave desligada → 404; support_readonly → 403; id inválido → 404", async () => {
    h.ligada = false;
    expect((await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10" }), ctx())).status).toBe(404);
    h.ligada = true;
    h.escrita.mockRejectedValueOnce(new EscritaDePlatformAdminNegada("forbidden_scope", "somente leitura"));
    expect((await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10" }), ctx())).status).toBe(403);
    expect((await POST(pedido({ valor_cents: 150_000, pago_em: "2026-03-10" }), ctx("x"))).status).toBe(404);
    expect(h.banco.cadeias).toEqual([]);
  });
});
