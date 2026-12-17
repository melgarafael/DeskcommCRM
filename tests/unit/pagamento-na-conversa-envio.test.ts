import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import {
  criarCobrancaNaConversa,
  formatarReais,
  montarMensagemDaCobranca,
  type DependenciasDaCobranca,
} from "@/lib/pagamentos/cobranca-na-conversa";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const CONVERSA = "bbbbbbbb-0000-4000-8000-000000000002";
const USUARIO = "cccccccc-0000-4000-8000-000000000003";
const COBRANCA = "dddddddd-0000-4000-8000-000000000004";
const admin = {} as unknown as SupabaseClient;

const GATEWAY = {
  provider: "asaas" as const,
  modo: "teste" as const,
  apiKey: "chave-de-teste-da-organizacao",
  webhookSecret: "segredo-do-webhook-da-organizacao",
  origem: "organizacao" as const,
};

function dependencias(parciais: Partial<DependenciasDaCobranca> = {}): DependenciasDaCobranca {
  return {
    moduloLigado: vi.fn().mockResolvedValue(true),
    lerConversa: vi.fn().mockResolvedValue({
      id: CONVERSA,
      contact_id: "contato-1",
      contatoNome: "Maria",
      contatoEmail: "maria@exemplo.com",
      contatoTelefone: "+5511999999999",
    }),
    lerNegocioAberto: vi.fn().mockResolvedValue("negocio-1"),
    resolverGateway: vi.fn().mockResolvedValue({ ok: true, gateway: GATEWAY }),
    criarNoGateway: vi
      .fn()
      .mockResolvedValue({ ok: true, provedorCobrancaId: "pay_123", linkUrl: "https://pay.exemplo.com/abc" }),
    gravarCobranca: vi.fn().mockResolvedValue({ ok: true }),
    enviarMensagem: vi.fn().mockResolvedValue({ ok: true, mensagemId: "msg-1" }),
    gravarEnvio: vi.fn().mockResolvedValue(undefined),
    gerarId: vi.fn().mockReturnValue(COBRANCA),
    agora: vi.fn().mockReturnValue(new Date("2026-12-17T12:00:00Z")),
    auditar: vi.fn().mockResolvedValue(undefined),
    ...parciais,
  };
}

const entrada = {
  organizationId: ORG,
  conversationId: CONVERSA,
  userId: USUARIO,
  descricao: "Consulta de rotina",
  valorCents: 15000,
  vencimento: "2026-12-20",
};

describe("mensagem da cobrança", () => {
  it("formata reais em pt-BR e monta o texto com link e vencimento", () => {
    expect(formatarReais(15000)).toBe("R$ 150,00");
    expect(formatarReais(123456)).toBe("R$ 1.234,56");
    const texto = montarMensagemDaCobranca({
      descricao: "Consulta de rotina",
      valorCents: 15000,
      linkUrl: "https://pay.exemplo.com/abc",
      vencimento: "2026-12-20",
    });
    expect(texto).toContain("Cobrança: Consulta de rotina");
    expect(texto).toContain("Valor: R$ 150,00");
    expect(texto).toContain("Vencimento: 20/12/2026");
    expect(texto).toContain("Pague por aqui: https://pay.exemplo.com/abc");
  });
});

describe("gerar a cobrança e enviar na conversa", () => {
  it("módulo desligado: 404 antes de ler conversa, gateway ou enviar mensagem", async () => {
    const deps = dependencias({ moduloLigado: vi.fn().mockResolvedValue(false) });

    const r = await criarCobrancaNaConversa(admin, entrada, deps);

    expect(r).toMatchObject({ ok: false, codigo: "modulo_desligado", status: 404 });
    expect(deps.lerConversa).not.toHaveBeenCalled();
    expect(deps.resolverGateway).not.toHaveBeenCalled();
    expect(deps.criarNoGateway).not.toHaveBeenCalled();
    expect(deps.enviarMensagem).not.toHaveBeenCalled();
  });

  it("módulo ligado: emite no gateway DA ORGANIZAÇÃO, grava uma cobrança e envia o link", async () => {
    const deps = dependencias();

    const r = await criarCobrancaNaConversa(admin, entrada, deps);

    expect(r).toMatchObject({
      ok: true,
      cobranca: {
        id: COBRANCA,
        conversation_id: CONVERSA,
        link_url: "https://pay.exemplo.com/abc",
        provedor: "asaas",
        provedor_cobranca_id: "pay_123",
        valor_cents: 15000,
      },
      mensagemId: "msg-1",
    });
    expect(deps.resolverGateway).toHaveBeenCalledWith(ORG);
    expect(deps.criarNoGateway).toHaveBeenCalledWith(
      GATEWAY,
      expect.objectContaining({
        referencia: COBRANCA,
        descricao: "Consulta de rotina",
        valorCents: 15000,
        vencimento: "2026-12-20",
        pagador: expect.objectContaining({ nome: "Maria", contatoId: "contato-1" }),
      }),
    );
    expect(deps.gravarCobranca).toHaveBeenCalledWith(
      expect.objectContaining({
        id: COBRANCA,
        organization_id: ORG,
        conversation_id: CONVERSA,
        lead_id: "negocio-1",
        contact_id: "contato-1",
        estado: "pendente",
        provedor: "asaas",
        provedor_cobranca_id: "pay_123",
        link_url: "https://pay.exemplo.com/abc",
        created_by_user_id: USUARIO,
      }),
    );
    expect(deps.enviarMensagem).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG,
        conversationId: CONVERSA,
        userId: USUARIO,
        cobrancaId: COBRANCA,
        texto: expect.stringContaining("https://pay.exemplo.com/abc"),
      }),
    );
    expect(deps.gravarEnvio).toHaveBeenCalledWith({
      organizationId: ORG,
      cobrancaId: COBRANCA,
      conversationId: CONVERSA,
      mensagemId: "msg-1",
      userId: USUARIO,
    });
    expect(deps.auditar).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG, userId: USUARIO, cobrancaId: COBRANCA }),
    );
  });

  it("sem gateway da organização: recusa e não grava nem envia", async () => {
    const deps = dependencias({
      resolverGateway: vi.fn().mockResolvedValue({ ok: false, erro: "sem_gateway" }),
    });

    const r = await criarCobrancaNaConversa(admin, entrada, deps);

    expect(r).toMatchObject({ ok: false, codigo: "sem_gateway", status: 422 });
    expect(deps.criarNoGateway).not.toHaveBeenCalled();
    expect(deps.gravarCobranca).not.toHaveBeenCalled();
    expect(deps.enviarMensagem).not.toHaveBeenCalled();
  });

  it("gateway recusou a emissão: não grava cobrança nem manda link quebrado", async () => {
    const deps = dependencias({
      criarNoGateway: vi.fn().mockResolvedValue({ ok: false, motivo: "gateway_recusou" }),
    });

    const r = await criarCobrancaNaConversa(admin, entrada, deps);

    expect(r).toMatchObject({ ok: false, codigo: "gateway_recusou", status: 502 });
    expect(deps.gravarCobranca).not.toHaveBeenCalled();
    expect(deps.enviarMensagem).not.toHaveBeenCalled();
  });

  it("falha ao enviar a mensagem: cobrança fica gravada e a recusa devolve o link", async () => {
    const deps = dependencias({
      enviarMensagem: vi.fn().mockResolvedValue({ ok: false }),
    });

    const r = await criarCobrancaNaConversa(admin, entrada, deps);

    expect(r).toMatchObject({
      ok: false,
      codigo: "envio_falhou",
      status: 502,
      detalhes: { cobranca_id: COBRANCA, link_url: "https://pay.exemplo.com/abc" },
    });
    expect(deps.gravarCobranca).toHaveBeenCalled();
    expect(deps.gravarEnvio).not.toHaveBeenCalled();
  });

  it("valor zero ou descrição vazia: 422 antes de chamar o gateway", async () => {
    const deps = dependencias();

    const r1 = await criarCobrancaNaConversa(admin, { ...entrada, valorCents: 0 }, deps);
    const r2 = await criarCobrancaNaConversa(admin, { ...entrada, descricao: "   " }, deps);

    expect(r1).toMatchObject({ ok: false, codigo: "validation_failed", status: 422 });
    expect(r2).toMatchObject({ ok: false, codigo: "validation_failed", status: 422 });
    expect(deps.criarNoGateway).not.toHaveBeenCalled();
  });

  it("conversa de outra organização/inexistente: 404 sem tocar no gateway", async () => {
    const deps = dependencias({ lerConversa: vi.fn().mockResolvedValue(null) });

    const r = await criarCobrancaNaConversa(admin, entrada, deps);

    expect(r).toMatchObject({ ok: false, codigo: "not_found", status: 404 });
    expect(deps.resolverGateway).not.toHaveBeenCalled();
    expect(deps.criarNoGateway).not.toHaveBeenCalled();
  });
});
