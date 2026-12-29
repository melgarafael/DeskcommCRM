/**
 * A porta que cria organizações por API nasce FECHADA (doc 38, opção b).
 *
 * O caso que mais importa aqui é o primeiro: numa instalação que não definiu
 * `TENANT_PROVISIONING_SECRET`, a rota não existe para ninguém — nem com um
 * Bearer qualquer, nem com um vazio. O resto prova a ordem das guardas: limite
 * antes do segredo (é o limite que segura quem tenta adivinhá-lo), segredo antes
 * do corpo, e o provisionamento só roda depois das três.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ProvisionModule from "@/lib/auth/provision";

const h = vi.hoisted(() => ({
  env: { TENANT_PROVISIONING_SECRET: "" },
  provision: vi.fn(),
  rotate: vi.fn(),
  limite: vi.fn(),
  espiar: vi.fn(),
  enviarLink: vi.fn(),
  linhas: {} as Record<string, unknown>,
  emailDoDono: "dona@clinica.test" as string | null,
}));

vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: h.limite,
  peekRateLimit: h.espiar,
}));
vi.mock("@/lib/tenants/api-key", () => ({ rotateIntegrationApiKey: h.rotate }));
vi.mock("@/lib/auth/provision", async (original) => {
  const real = await original<typeof ProvisionModule>();
  return {
    ProvisionConflictError: real.ProvisionConflictError,
    EmailJaTemContaError: real.EmailJaTemContaError,
    provisionExternalTenant: h.provision,
  };
});

vi.mock("@/lib/auth/primeiro-acesso", () => ({ linkDoPrimeiroAcesso: (id: string) => `https://app.test/entrar/${id}` }));
vi.mock("@/lib/auth/link-de-criar-senha", () => ({ enviarLinkDeCriarSenha: h.enviarLink }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: h.linhas[tabela] ?? null, error: null }) };
      return q;
    },
    auth: { admin: { getUserById: async () => ({ data: { user: h.emailDoDono === null ? null : { email: h.emailDoDono } } }) } },
  }),
}));

const { POST } = await import("./route");
const { ProvisionConflictError, EmailJaTemContaError } = await import("@/lib/auth/provision");

const SEGREDO = "s".repeat(40);
const CORPO = {
  integration: "clinicfx",
  external_id: "clinica-42",
  organization_name: "Clínica Sorriso",
  owner_email: "dona@clinica.test",
  owner_name: "Dona da Clínica",
};

function pedido(
  bearer: string | null,
  corpo: unknown = CORPO,
  extra: Record<string, string> = { "x-forwarded-for": "203.0.113.7" },
): NextRequest {
  return new NextRequest("http://localhost/api/v1/tenants/provision", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...extra,
      ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
    },
    body: JSON.stringify(corpo),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.env.TENANT_PROVISIONING_SECRET = SEGREDO;
  h.limite.mockResolvedValue({ allowed: true, count: 1, limit: 10, window_sec: 60 });
  h.espiar.mockResolvedValue(0);
  h.provision.mockResolvedValue({ organizationId: "org-1", ownerId: "user-1", replay: false });
  h.rotate.mockResolvedValue("dsk_abcd1234_segredo");
  h.enviarLink.mockResolvedValue(true);
  h.emailDoDono = "dona@clinica.test";
  h.linhas = {
    organizations: { locale: "es", timezone: "America/Mexico_City" },
    cobranca_assinaturas: { estado: "trial", trial_ate: "2027-01-06T12:00:00Z" },
  };
});

describe("desligada por padrão", () => {
  it("sem o segredo da instalação, a rota não existe — nem com Bearer", async () => {
    h.env.TENANT_PROVISIONING_SECRET = "";
    for (const bearer of [null, "", "qualquer-coisa", SEGREDO]) {
      const res = await POST(pedido(bearer));
      expect(res.status, `bearer=${String(bearer)}`).toBe(404);
    }
    expect(h.provision).not.toHaveBeenCalled();
  });

  it("segredo curto demais também deixa a rota desligada", async () => {
    h.env.TENANT_PROVISIONING_SECRET = "s".repeat(31);
    expect((await POST(pedido("s".repeat(31)))).status).toBe(404);
    expect(h.provision).not.toHaveBeenCalled();
  });
});

describe("ligada: as guardas, em ordem", () => {
  it("Bearer errado ou ausente → 401, sem provisionar", async () => {
    expect((await POST(pedido("s".repeat(39) + "x"))).status).toBe(401);
    expect((await POST(pedido(null))).status).toBe(401);
    expect(h.provision).not.toHaveBeenCalled();
  });

  it("acima do limite → 429 com Retry-After, antes de olhar o segredo", async () => {
    // Segredo ERRADO de propósito: com o certo, este caso passaria igual se a
    // ordem das guardas estivesse invertida. Errado e ainda 429 prova a ordem.
    h.espiar.mockResolvedValue(10);
    const res = await POST(pedido("s".repeat(39) + "x"));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(res.headers.get("X-RateLimit-Limit")).toBe("10");
    expect(h.limite).not.toHaveBeenCalled();
    expect(h.provision).not.toHaveBeenCalled();
  });

  it("o balde é por IP e só conta FALHA: acertar o segredo não gasta o limite", async () => {
    await POST(pedido("s".repeat(39) + "x"));
    expect(h.espiar).toHaveBeenCalledWith("tenants_provision:falha:ip:203.0.113.7", 60);
    expect(h.limite).toHaveBeenCalledWith("tenants_provision:falha:ip:203.0.113.7", 10, 60);

    h.limite.mockClear();
    expect((await POST(pedido(SEGREDO))).status).toBe(201);
    expect(h.limite).not.toHaveBeenCalled();
  });

  it("sem IP identificável não há balde — nunca um balde compartilhado por todos", async () => {
    // O kit self-host expõe o app sem proxy: sem `x-forwarded-for` é o caso
    // NORMAL. Um sentinela ("desconhecido") juntaria atacante e integração no
    // mesmo balde e derrubaria a rota da instalação inteira.
    const res = await POST(pedido("s".repeat(39) + "x", CORPO, {}));
    expect(res.status).toBe(401);
    expect(h.espiar).not.toHaveBeenCalled();
    expect(h.limite).not.toHaveBeenCalled();
  });

  it("o Bearer segue o extrator do resto da API: minúscula e espaço extra passam", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/v1/tenants/provision", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `bearer   ${SEGREDO}` },
        body: JSON.stringify(CORPO),
      }),
    );
    expect(res.status).toBe(201);
  });

  it("corpo inválido → 422, sem provisionar", async () => {
    const res = await POST(pedido(SEGREDO, { ...CORPO, integration: "tem espaço" }));
    expect(res.status).toBe(422);
    expect(h.provision).not.toHaveBeenCalled();
  });

  it("campo a mais no corpo é recusado — organization_id não entra pelo cliente", async () => {
    const res = await POST(pedido(SEGREDO, { ...CORPO, organization_id: "org-de-outro" }));
    expect(res.status).toBe(422);
    expect(h.provision).not.toHaveBeenCalled();
  });
});

describe("ligada: o provisionamento", () => {
  it("cria → 201 com a chave, uma vez, e o escopo da integração", async () => {
    const res = await POST(pedido(SEGREDO));
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      data: { organization_id: "org-1", api_key: "dsk_abcd1234_segredo", replay: false },
    });
    expect(h.provision).toHaveBeenCalledWith({
      integration: "clinicfx",
      externalId: "clinica-42",
      organizationName: "Clínica Sorriso",
      ownerEmail: "dona@clinica.test",
      ownerName: "Dona da Clínica",
      requestId: expect.any(String),
    });
    expect(h.rotate).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        createdBy: "user-1",
        integrationScope: "integration:clinicfx",
      }),
    );
  });

  it("replay → 200", async () => {
    h.provision.mockResolvedValue({ organizationId: "org-1", ownerId: "user-1", replay: true });
    expect((await POST(pedido(SEGREDO))).status).toBe(200);
  });

  it("e-mail que já tem conta → 409 com o caminho certo, sem chave (decisão do dono, 19/09)", async () => {
    h.provision.mockRejectedValue(new EmailJaTemContaError());
    const res = await POST(pedido(SEGREDO));
    expect(res.status).toBe(409);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("owner_email_ja_tem_conta");
    expect(corpo.error.message).toContain("convide a pessoa pela tela da empresa");
    expect(h.rotate).not.toHaveBeenCalled();
  });

  it("#2846 a instalação oferece planos sem padrão: 409 plano_obrigatorio que o integrador entende, não 500", async () => {
    h.provision.mockRejectedValue(new Error("provisioning: org insert failed: plano_obrigatorio"));
    const res = await POST(pedido(SEGREDO));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("plano_obrigatorio");
    expect(h.rotate).not.toHaveBeenCalled();
  });

  it("slug de organização que não nasceu deste provisionamento → 409, sem chave", async () => {
    h.provision.mockRejectedValue(new ProvisionConflictError());
    expect((await POST(pedido(SEGREDO))).status).toBe(409);
    expect(h.rotate).not.toHaveBeenCalled();
  });
});

describe("com access_email: a pessoa entra pelas telas (formulário de teste grátis)", () => {
  const TESTE = { ...CORPO, access_email: true, locale: "es", timezone: "America/Mexico_City", country: "mx", client_ip: "198.51.100.4" };

  it("⭐ manda o link de criar a senha e NÃO devolve chave de API", async () => {
    const res = await POST(pedido(SEGREDO, TESTE));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      data: { organization_id: "org-1", replay: false, access_email_sent: true, trial_ends_at: "2027-01-06T12:00:00Z" },
    });
    expect(h.rotate).not.toHaveBeenCalled();
    expect(h.enviarLink).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org-1",
      email: "dona@clinica.test",
      idioma: "es",
      teste: { ate: new Date("2027-01-06T12:00:00Z"), fuso: "America/Mexico_City" },
    });
  });

  it("⭐ a empresa nasce no idioma, no fuso e na moeda de quem preencheu", async () => {
    await POST(pedido(SEGREDO, TESTE));
    expect(h.provision).toHaveBeenCalledWith(
      expect.objectContaining({ perfil: { locale: "es", timezone: "America/Mexico_City", currency: "MXN" } }),
    );
  });

  it("⭐ repetir o pedido com OUTRO e-mail manda o link só ao dono registrado", async () => {
    h.provision.mockResolvedValue({ organizationId: "org-1", ownerId: "user-1", replay: true });
    const res = await POST(pedido(SEGREDO, { ...TESTE, owner_email: "intruso@fora.test" }));
    expect(res.status).toBe(200);
    expect(h.enviarLink).toHaveBeenCalledTimes(1);
    expect(h.enviarLink.mock.calls[0]?.[1]).toMatchObject({ email: "dona@clinica.test" });
    expect(JSON.stringify(await res.json())).not.toContain("dona@clinica.test");
  });

  it("⭐ o limite é por PESSOA: o IP do formulário, não o do servidor que chama", async () => {
    h.limite.mockImplementation(async (balde: string) => ({ allowed: !balde.includes(":pessoa:"), count: 6, limit: 5, window_sec: 3600 }));
    const res = await POST(pedido(SEGREDO, TESTE));
    expect(res.status).toBe(429);
    expect(h.limite).toHaveBeenCalledWith("tenants_provision:pessoa:clinicfx:198.51.100.4", 5, 3600);
    expect(h.provision).not.toHaveBeenCalled();
  });

  it("acima de 3 links por hora para a mesma empresa: responde, mas não manda outro", async () => {
    h.limite.mockImplementation(async (balde: string) => ({ allowed: !balde.includes(":acesso:"), count: 4, limit: 3, window_sec: 3600 }));
    const res = await POST(pedido(SEGREDO, TESTE));
    expect(res.status).toBe(201);
    expect(((await res.json()) as { data: { access_email_sent: boolean } }).data.access_email_sent).toBe(false);
    expect(h.enviarLink).not.toHaveBeenCalled();
  });

  it("empresa fora do teste (isenta ou já paga): o e-mail não promete data", async () => {
    h.linhas.cobranca_assinaturas = null;
    await POST(pedido(SEGREDO, TESTE));
    expect(h.enviarLink.mock.calls[0]?.[1]).toMatchObject({ teste: { ate: null } });
  });

  it("⭐ access_link: a conta nova volta com o link do botão; sem pedir, não volta", async () => {
    const dados = async (corpo: unknown) => ((await (await POST(pedido(SEGREDO, corpo))).json()) as { data: Record<string, unknown> }).data;
    expect((await dados({ ...TESTE, access_link: true })).access_link).toBe("https://app.test/entrar/user-1");
    expect(await dados(TESTE)).not.toHaveProperty("access_link");
  });

  it("⭐ access_link NUNCA no replay: quem só sabe o número da pessoa não recebe a conta dela", async () => {
    h.provision.mockResolvedValue({ organizationId: "org-1", ownerId: "user-1", replay: true });
    const res = await POST(pedido(SEGREDO, { ...TESTE, owner_email: "intruso@fora.test", access_link: true }));
    expect(JSON.stringify(await res.json())).not.toContain("entrar");
  });

  it("idioma que a instalação não oferece → 422, sem criar nada", async () => {
    expect((await POST(pedido(SEGREDO, { ...TESTE, locale: "xx" }))).status).toBe(422);
    expect(h.provision).not.toHaveBeenCalled();
  });
});
