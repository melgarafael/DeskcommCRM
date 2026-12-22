import { createHmac } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { assinaturaDoAvisoValida } from "@/lib/pagamentos/aviso-do-gateway";
import {
  receberAvisoDoGateway,
  type CobrancaDoAviso,
  type DependenciasDaConfirmacao,
} from "@/lib/pagamentos/confirmacao-do-gateway";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const COBRANCA = "dddddddd-0000-4000-8000-000000000004";
const admin = {} as unknown as SupabaseClient;

const GATEWAY = {
  provider: "asaas" as const,
  modo: "teste" as const,
  apiKey: "chave-de-teste-da-organizacao",
  webhookSecret: "segredo-do-webhook-da-organizacao",
  origem: "organizacao" as const,
};

const cobrancaPendente: CobrancaDoAviso = {
  id: COBRANCA,
  organization_id: ORG,
  estado: "pendente",
  valor_cents: 15000,
  provedor: "asaas",
  provedor_cobranca_id: "pay_123",
  conversation_id: "bbbbbbbb-0000-4000-8000-000000000002",
  link_url: "https://pay.exemplo.com/abc",
};

const corpoAviso = JSON.stringify({
  id: "evt_1",
  event: "PAYMENT_RECEIVED",
  payment: { id: "pay_123" },
});

function dependencias(parciais: Partial<DependenciasDaConfirmacao> = {}): DependenciasDaConfirmacao {
  return {
    moduloLigado: vi.fn().mockResolvedValue(true),
    buscarCobranca: vi.fn().mockResolvedValue(cobrancaPendente),
    resolverGateway: vi.fn().mockResolvedValue({ ok: true, gateway: GATEWAY }),
    consultarNoGateway: vi.fn().mockResolvedValue({
      ok: true,
      consulta: {
        provedorCobrancaId: "pay_123",
        status: "paga",
        valorPagoCents: 15000,
        comprovanteUrl: "https://gateway.exemplo.com/comprovante/123",
      },
    }),
    marcarPaga: vi.fn().mockResolvedValue("atualizada"),
    anexarComprovante: vi.fn().mockResolvedValue(undefined),
    agora: vi.fn().mockReturnValue(new Date("2026-12-17T12:00:00Z")),
    auditar: vi.fn().mockResolvedValue(undefined),
    ...parciais,
  };
}

function headers(segredo = "segredo-do-webhook-da-organizacao"): Headers {
  return new Headers({ "asaas-access-token": segredo });
}

describe("assinatura do aviso do gateway", () => {
  it("Asaas: só o token igual ao segredo da organização vale", () => {
    expect(assinaturaDoAvisoValida("asaas", corpoAviso, headers(), GATEWAY.webhookSecret)).toBe(true);
    expect(assinaturaDoAvisoValida("asaas", corpoAviso, headers("outro-segredo"), GATEWAY.webhookSecret)).toBe(false);
    expect(assinaturaDoAvisoValida("asaas", corpoAviso, new Headers(), GATEWAY.webhookSecret)).toBe(false);
    expect(assinaturaDoAvisoValida("asaas", corpoAviso, headers(), null)).toBe(false);
  });

  it("Stripe: confere HMAC-SHA256 de t.corpo e recusa assinatura/timestamp inválidos", () => {
    const segredo = "whsec_test_123";
    const t = 1_766_000_000;
    const esperado = createHmac("sha256", segredo).update(`${t}.${corpoAviso}`, "utf8").digest("hex");
    const ok = new Headers({ "stripe-signature": `t=${t},v1=${esperado}` });
    expect(assinaturaDoAvisoValida("stripe", corpoAviso, ok, segredo, () => t * 1000)).toBe(true);
    const errado = new Headers({ "stripe-signature": `t=${t},v1=deadbeef` });
    expect(assinaturaDoAvisoValida("stripe", corpoAviso, errado, segredo, () => t * 1000)).toBe(false);
    // Fora da janela de 5 minutos.
    expect(assinaturaDoAvisoValida("stripe", corpoAviso, ok, segredo, () => (t + 301) * 1000)).toBe(false);
  });
});

describe("confirmar o pagamento pelo aviso do gateway", () => {
  const entrada = { provedor: "asaas" as const, corpoCru: corpoAviso, cabecalhos: headers(), requestId: "req-1" };

  it("módulo desligado: 404 e não procura cobrança", async () => {
    const deps = dependencias({ moduloLigado: vi.fn().mockResolvedValue(false) });

    const r = await receberAvisoDoGateway(admin, entrada, deps);

    expect(r).toMatchObject({ ok: false, codigo: "modulo_desligado", status: 404 });
    expect(deps.buscarCobranca).not.toHaveBeenCalled();
  });

  it("cobrança desconhecida: 200 ignorado, sem consultar gateway", async () => {
    const deps = dependencias({ buscarCobranca: vi.fn().mockResolvedValue(null) });

    const r = await receberAvisoDoGateway(admin, entrada, deps);

    expect(r).toMatchObject({ ok: true, resultado: "ignorado" });
    expect(deps.resolverGateway).not.toHaveBeenCalled();
  });

  it("aviso com assinatura errada: 401 e nada muda", async () => {
    const deps = dependencias();
    const r = await receberAvisoDoGateway(admin, { ...entrada, cabecalhos: headers("segredo-errado") }, deps);

    expect(r).toMatchObject({ ok: false, codigo: "assinatura_invalida", status: 401 });
    expect(deps.consultarNoGateway).not.toHaveBeenCalled();
    expect(deps.marcarPaga).not.toHaveBeenCalled();
  });

  it("aviso válido: relê no gateway, marca paga e anexa o comprovante", async () => {
    const deps = dependencias();

    const r = await receberAvisoDoGateway(admin, entrada, deps);

    expect(r).toMatchObject({
      ok: true,
      resultado: "confirmado",
      cobrancaId: COBRANCA,
      valorPagoCents: 15000,
    });
    expect(deps.buscarCobranca).toHaveBeenCalledWith("asaas", "pay_123");
    expect(deps.consultarNoGateway).toHaveBeenCalledWith(GATEWAY, "pay_123");
    expect(deps.marcarPaga).toHaveBeenCalledWith(COBRANCA, ORG, {
      valorPagoCents: 15000,
      pagoEm: "2026-12-17T12:00:00.000Z",
    });
    expect(deps.anexarComprovante).toHaveBeenCalledWith({
      organizationId: ORG,
      cobrancaId: COBRANCA,
      url: "https://gateway.exemplo.com/comprovante/123",
      origem: "gateway",
    });
    expect(deps.auditar).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG,
        cobrancaId: COBRANCA,
        provedor: "asaas",
        valorPagoCents: 15000,
      }),
    );
  });

  it("cobrança já paga: reentrega devolve ja_pago sem nova consulta nem efeito", async () => {
    const deps = dependencias({
      buscarCobranca: vi.fn().mockResolvedValue({ ...cobrancaPendente, estado: "paga" }),
    });

    const r = await receberAvisoDoGateway(admin, entrada, deps);

    expect(r).toMatchObject({ ok: true, resultado: "ja_pago", cobrancaId: COBRANCA });
    expect(deps.consultarNoGateway).not.toHaveBeenCalled();
    expect(deps.marcarPaga).not.toHaveBeenCalled();
  });

  it("gateway ainda não confirmou: 200 ignorado e nada muda", async () => {
    const deps = dependencias({
      consultarNoGateway: vi.fn().mockResolvedValue({
        ok: true,
        consulta: {
          provedorCobrancaId: "pay_123",
          status: "pendente",
          valorPagoCents: null,
          comprovanteUrl: null,
        },
      }),
    });

    const r = await receberAvisoDoGateway(admin, entrada, deps);

    expect(r).toMatchObject({ ok: true, resultado: "ignorado" });
    expect(deps.marcarPaga).not.toHaveBeenCalled();
    expect(deps.anexarComprovante).not.toHaveBeenCalled();
  });

  it("valor pago menor que o cobrado: NÃO marca paga", async () => {
    const deps = dependencias({
      consultarNoGateway: vi.fn().mockResolvedValue({
        ok: true,
        consulta: {
          provedorCobrancaId: "pay_123",
          status: "paga",
          valorPagoCents: 10000,
          comprovanteUrl: "https://gateway.exemplo.com/comprovante/123",
        },
      }),
    });

    const r = await receberAvisoDoGateway(admin, entrada, deps);

    expect(r).toMatchObject({ ok: true, resultado: "ignorado" });
    expect(deps.marcarPaga).not.toHaveBeenCalled();
  });

  it("valor pago maior que o cobrado: confirma (a maior) e grava quanto foi pago", async () => {
    const deps = dependencias({
      consultarNoGateway: vi.fn().mockResolvedValue({
        ok: true,
        consulta: {
          provedorCobrancaId: "pay_123",
          status: "paga",
          valorPagoCents: 16000,
          comprovanteUrl: "https://gateway.exemplo.com/comprovante/123",
        },
      }),
    });

    const r = await receberAvisoDoGateway(admin, entrada, deps);

    expect(r).toMatchObject({ ok: true, resultado: "confirmado", valorPagoCents: 16000 });
    expect(deps.marcarPaga).toHaveBeenCalledWith(
      COBRANCA,
      ORG,
      expect.objectContaining({ valorPagoCents: 16000 }),
    );
  });

  it("sem URL de comprovante do gateway, anexa o link da cobrança como comprovante", async () => {
    const deps = dependencias({
      consultarNoGateway: vi.fn().mockResolvedValue({
        ok: true,
        consulta: {
          provedorCobrancaId: "pay_123",
          status: "paga",
          valorPagoCents: 15000,
          comprovanteUrl: null,
        },
      }),
    });

    await receberAvisoDoGateway(admin, entrada, deps);

    expect(deps.anexarComprovante).toHaveBeenCalledWith(
      expect.objectContaining({ url: cobrancaPendente.link_url, origem: "gateway" }),
    );
  });

  it("evento que não confirma não consulta o gateway", async () => {
    const deps = dependencias();
    const corpo = JSON.stringify({ id: "evt_2", event: "PAYMENT_CREATED", payment: { id: "pay_123" } });

    const r = await receberAvisoDoGateway(admin, { ...entrada, corpoCru: corpo }, deps);

    expect(r).toMatchObject({ ok: true, resultado: "ignorado" });
    expect(deps.consultarNoGateway).not.toHaveBeenCalled();
  });
});
