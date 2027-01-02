/**
 * Pagar primeiro, ganhar a conta depois. O que estes casos seguram é o que custa
 * caro: conta criada sem pagamento, empresa duplicada pelas duas portas (página e
 * webhook), e-mail de senha em dobro, e sessão ou empresa dada a quem só DIGITOU o
 * e-mail de outra pessoa.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const PLANO = "22222222-2222-4222-8222-222222222222";
const CLIENTE = "33333333-3333-4333-8333-333333333333";
const CHECKOUT = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  compra: null as unknown,
  iniciar: vi.fn(),
  vincular: vi.fn(),
  provisionar: vi.fn(),
  sincronizar: vi.fn(),
  sendEmail: vi.fn(),
  audit: vi.fn(),
  modulo: true,
  semCompra: false,
}));

vi.mock("@/lib/auth/provision", () => ({
  EmailJaTemContaError: class extends Error {},
  provisionExternalTenant: h.provisionar,
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => h.modulo }));
vi.mock("@/lib/cobranca/configuracao", () => ({ provedorDaInstalacao: async () => "polar" }));
vi.mock("@/lib/cobranca/provedores", () => ({
  adaptador: () => (h.semCompra ? {} : { compraDireta: { iniciar: h.iniciar, ler: async () => h.compra, vincular: h.vincular } }),
  modoDoProvedor: async () => "teste",
}));
vi.mock("@/lib/cobranca/sincronizar", () => ({ sincronizar: h.sincronizar }));
vi.mock("@/lib/email/roteador", () => ({ sendEmail: h.sendEmail }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/branding/saida", async (original) => ({
  ...(await original<typeof Saida>()),
  marcaDaSaida: async () => ({ nome: "Marca", logoUrl: null, accent: "#000000", accentForeground: "#ffffff" }),
}));

import { EmailJaTemContaError } from "@/lib/auth/provision";
import type * as Saida from "@/lib/branding/saida";
import { abrirCompraDireta, concluirCompraDireta, planoDaCompra, rastroDoAnuncio } from "./compra-direta";

const trilha: { email_enviado?: boolean } = {};
const apagada = { sim: false };
/** A linha de `cobranca_assinaturas`, com o compare-and-set de verdade. */
function banco(linha: { provedor_cliente_id: string | null; organization_id: string } | null, planos: unknown[] = []) {
  delete trilha.email_enviado;
  const estado = { linha, gravado: null as Record<string, unknown> | null };
  const admin = {
    auth: { admin: { generateLink: vi.fn(async () => ({ data: { properties: { hashed_token: "tok" } }, error: null })) } },
    from: (tabela: string) => {
      const filtros: [string, unknown][] = [];
      let campos: Record<string, unknown> | null = null;
      const casa = () => estado.linha !== null && filtros.every(([k, v]) => k === "provedor" || (estado.linha as Record<string, unknown>)[k] === v);
      const q: Record<string, unknown> = {
        select: () => q,
        order: async () => ({ data: planos, error: null }),
        eq: (k: string, v: unknown) => { filtros.push([k, v]); return q; },
        is: (k: string, v: unknown) => { filtros.push([k, v]); return q; },
        limit: () => q,
        update: (c: Record<string, unknown>) => { campos = c; return q; },
        maybeSingle: async () => {
          if (tabela === "cobranca_planos") return { data: { id: PLANO, trial_dias: 7 }, error: null };
          if (tabela === "organizations") return { data: apagada.sim ? null : { id: ORG, settings: { provisioning: { integration: "compra-direta", external_id: CLIENTE } } }, error: null };
          if (tabela === "api_audit_log") return { data: { metadata: trilha }, error: null };
          if (!casa()) return { data: null, error: null };
          if (campos) { estado.gravado = campos; Object.assign(estado.linha as object, campos); }
          return { data: estado.linha, error: null };
        },
      };
      return q;
    },
  };
  return { admin: admin as never, estado, generateLink: admin.auth.admin.generateLink };
}

const paga = (extra: Record<string, unknown> = {}) => ({
  situacao: "paga", planoId: PLANO, idioma: "es", clienteRef: CLIENTE, email: "ana@loja.com", nome: null, pais: "MX", organizacao: null, ...extra,
});
const concluir = (admin: never) => concluirCompraDireta(admin, { checkoutRef: CHECKOUT });

beforeEach(() => {
  vi.clearAllMocks();
  h.modulo = true;
  h.semCompra = false;
  apagada.sim = false;
  h.compra = paga();
  h.provisionar.mockResolvedValue({ organizationId: ORG, ownerId: "u", replay: false });
  h.sincronizar.mockResolvedValue({ tipo: "aplicada" });
  h.sendEmail.mockResolvedValue({ ok: true, via: "smtp" });
  h.vincular.mockResolvedValue(undefined);
});

describe("concluirCompraDireta", () => {
  it("⭐ paga: cria a empresa em espanhol e pesos mexicanos, liga a assinatura e manda UM e-mail de criar senha", async () => {
    const { admin, estado } = banco({ organization_id: ORG, provedor_cliente_id: null });
    expect(await concluir(admin)).toEqual({ tipo: "pronta", organizationId: ORG, email: "ana@loja.com", contaNova: true, emailEnviado: true });
    expect(h.provisionar).toHaveBeenCalledWith(expect.objectContaining({
      externalId: CLIENTE, ownerEmail: "ana@loja.com", organizationName: "ana", planoId: PLANO,
      perfil: { locale: "es", currency: "MXN", timezone: "America/Mexico_City" },
    }));
    expect(estado.gravado).toMatchObject({ provedor: "polar", modo: "teste", provedor_cliente_id: CLIENTE, plano_id: PLANO });
    expect(h.vincular).toHaveBeenCalledWith(CLIENTE, ORG);
    expect(h.sincronizar).toHaveBeenCalledTimes(1);
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
    const email = h.sendEmail.mock.calls[0]![0] as { to: string; subject: string; text: string };
    expect(email.to).toBe("ana@loja.com");
    expect(email.subject).toContain("crea tu contraseña");
    expect(email.text).toContain("/auth/confirm?type=recovery&token_hash=tok");
  });

  it("⭐ a segunda porta (webhook depois da página) não cria nem manda e-mail de novo", async () => {
    const { admin } = banco({ organization_id: ORG, provedor_cliente_id: null });
    await concluir(admin);
    // A página lê da trilha se o e-mail que o webhook mandou saiu: nunca afirma envio que falhou.
    trilha.email_enviado = false;
    expect(await concluir(admin)).toEqual({ tipo: "pronta", organizationId: ORG, email: "ana@loja.com", contaNova: true, emailEnviado: false });
    expect(h.provisionar).toHaveBeenCalledTimes(1);
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
  });

  it.each([["pendente", "pendente"], ["encerrada", "encerrada"]])("⭐ %s: nada nasce sem pagamento", async (situacao, tipo) => {
    h.compra = paga({ situacao });
    expect(await concluir(banco(null).admin)).toEqual({ tipo });
    expect(h.provisionar).not.toHaveBeenCalled();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("checkout de outra instalação ou que não é compra direta: não encontrada", async () => {
    h.compra = null;
    expect(await concluir(banco(null).admin)).toEqual({ tipo: "nao_encontrada" });
  });

  it("⭐ e-mail que já tem conta: nenhuma empresa, nenhum vínculo e nenhum e-mail — quem pagou só DIGITOU o endereço", async () => {
    h.provisionar.mockRejectedValue(new EmailJaTemContaError());
    const { admin, estado } = banco({ organization_id: ORG, provedor_cliente_id: null });
    expect(await concluir(admin)).toEqual({ tipo: "email_ja_tem_conta", email: "ana@loja.com" });
    expect(estado.gravado).toBeNull();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("corrida: a conta que 'já existe' é a que a outra porta acabou de criar → a segunda tentativa a acha", async () => {
    h.provisionar.mockRejectedValueOnce(new EmailJaTemContaError()).mockResolvedValueOnce({ organizationId: ORG, ownerId: "u", replay: true });
    expect(await concluir(banco({ organization_id: ORG, provedor_cliente_id: null }).admin)).toMatchObject({ tipo: "pronta" });
  });

  it("cliente que o painel já ligou a uma empresa: a compra é dela, sem empresa nova nem e-mail", async () => {
    h.compra = paga({ organizacao: ORG });
    expect(await concluir(banco({ organization_id: ORG, provedor_cliente_id: null }).admin)).toMatchObject({ tipo: "pronta", contaNova: false, emailEnviado: null });
    expect(h.provisionar).not.toHaveBeenCalled();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("⭐ quem volta depois de a empresa ter sido apagada (o Polar guarda o id velho): ganha empresa nova", async () => {
    h.compra = paga({ organizacao: "99999999-9999-4999-8999-999999999999" });
    apagada.sim = true;
    expect(await concluir(banco({ organization_id: ORG, provedor_cliente_id: null }).admin)).toMatchObject({ tipo: "pronta", organizationId: ORG, contaNova: true });
    expect(h.provisionar).toHaveBeenCalledTimes(1);
  });

  it("empresa que já paga por OUTRO cliente: falha alto, nunca troca o vínculo em silêncio", async () => {
    h.compra = paga({ organizacao: ORG });
    await expect(concluir(banco({ organization_id: ORG, provedor_cliente_id: "outro" }).admin)).rejects.toThrow(/não aceitou/);
  });

  it("e-mail que não sai não desfaz a compra: a tela oferece criar a senha por ela", async () => {
    h.sendEmail.mockResolvedValue({ ok: false, error: "send_failed" });
    expect(await concluir(banco({ organization_id: ORG, provedor_cliente_id: null }).admin)).toMatchObject({ tipo: "pronta", emailEnviado: false });
  });
});

describe("abrirCompraDireta", () => {
  const oferecido = { id: PLANO, nome: "Básico", preco_cents: 7900, moeda: "USD", intervalo: "mes", trial_dias: 7 };

  it("abre o checkout do plano do cadastro com os dias de teste do plano", async () => {
    h.iniciar.mockResolvedValue({ url: "https://pagar" });
    const rastro = { meta_fbc: "fb.1.1.a" };
    expect(await abrirCompraDireta(banco(null, [oferecido]).admin, { plano: null, idioma: "es", ip: "1.2.3.4", rastro })).toBe("https://pagar");
    expect(h.iniciar).toHaveBeenCalledWith(expect.objectContaining({ trialDias: 7, idioma: "es", ip: "1.2.3.4", rastro, plano: expect.objectContaining({ id: PLANO, precoCents: 7900 }) }));
  });

  it.each([["módulo desligado", () => { h.modulo = false; }], ["provedor sem compra direta", () => { h.semCompra = true; }]])("%s: null", async (_n, preparar) => {
    preparar();
    expect(await abrirCompraDireta(banco(null, [oferecido]).admin, { plano: null, idioma: null, ip: null })).toBeNull();
    expect(h.iniciar).not.toHaveBeenCalled();
  });

  it("⭐ plano que só o dono atribui não se compra por id na URL", () => {
    const p = oferecido;
    expect(planoDaCompra({ oferecidos: [p], padraoId: PLANO }, ORG)).toBeNull();
    expect(planoDaCompra({ oferecidos: [], padraoId: PLANO }, null)).toBeNull();
    expect(planoDaCompra({ oferecidos: [p], padraoId: null }, null)).toBe(p);
    expect(planoDaCompra({ oferecidos: [p, { ...p, id: ORG }], padraoId: null }, null)).toBeNull();
  });
});

describe("rastroDoAnuncio", () => {
  const ler = (busca: string, navegador: string | null = "Mozilla/5.0") => rastroDoAnuncio(new URLSearchParams(busca), navegador);

  it("⭐ leva o clique, o cookie e o navegador", () => {
    expect(ler("fbc=fb.1.1798039900907.IwAR0_x-Y_aem_z&fbp=fb.1.1798039900907.123456789&plano=x")).toEqual({
      meta_fbc: "fb.1.1798039900907.IwAR0_x-Y_aem_z",
      meta_fbp: "fb.1.1798039900907.123456789",
      navegador: "Mozilla/5.0",
    });
  });

  it("⭐ sem anúncio não guarda nada da pessoa, e valor inventado é ignorado", () => {
    expect(ler("")).toEqual({});
    expect(ler("fbc=<script>&fbp=qualquer")).toEqual({});
    expect(ler(`fbc=fb.1.1.${"a".repeat(451)}`)).toEqual({});
  });

  it("⭐ nenhum valor passa do teto do provedor (500)", () => {
    const r = ler(`fbc=fb.1.${"9".repeat(16)}.${"a".repeat(450)}`, "N".repeat(900));
    expect(Object.values(r)).toHaveLength(2);
    expect(Math.max(...Object.values(r).map((v) => v.length))).toBeLessThanOrEqual(500);
    expect(ler("fbp=fb.1.1.2", null)).toEqual({ meta_fbp: "fb.1.1.2" });
  });
});
