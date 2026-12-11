import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  destinoDoLink,
  listarLinks,
  metricasLinks,
} from "@/lib/plataformas-de-anuncio/rastreio/links";
import {
  linkSchema,
  mensagemComRef,
  utmsDoLink,
  type LinkRastreavel,
} from "@/lib/plataformas-de-anuncio/rastreio/contrato";
import { isPublicPath } from "@/lib/auth/public-paths";
import { logger } from "@/lib/logger";
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const link: LinkRastreavel = {
  id: "11223344-1111-4111-8111-112233445566",
  organization_id: "org-a",
  name: "Campanha",
  whatsapp_e164: "+5511999999999",
  message_template: "Quero saber mais [ref:ANTIGO]",
  use_case: "site",
  utm: { utm_source: "instagram" },
  enabled: true,
};
const make = (error: unknown = null) => {
  const insert = vi.fn().mockResolvedValue({ error });
  const from = vi.fn(() => ({ insert }));
  return { admin: { from } as unknown as SupabaseClient, from, insert };
};
describe("links rastreáveis", () => {
  it("o nome do link não vira campanha nem site vira origem explícita do Google", async () => {
    const { admin, insert } = make();
    await destinoDoLink(admin, { ...link, utm: {} }, new URLSearchParams({ gclid: "clique" }));
    expect(insert.mock.calls[0]![0].query_raw).toEqual({ gclid: "clique" });
  });
  it("o link nomeado guarda os rótulos da URL e IDs sem substituí-los pelo nome do link", async () => {
    const { admin, insert } = make();
    await destinoDoLink(
      admin,
      link,
      new URLSearchParams({
        gclid: "clique",
        utm_campaign: "Pesquisa Rio",
        utm_adset: "Grupo Barra",
        utm_ad: "Criativo A",
        campaignid: "90071992547409930001",
        adgroupid: "456",
        creative: "789",
        google_customer_id: "1234567890",
        private_token: "nao-guardar",
      }),
    );
    expect(insert.mock.calls[0]![0].query_raw).toEqual({
      gclid: "clique",
      utm_source: "instagram",
      utm_campaign: "Pesquisa Rio",
      utm_adset: "Grupo Barra",
      utm_ad: "Criativo A",
      google_campaign_id: "90071992547409930001",
      google_adgroup_id: "456",
      google_ad_id: "789",
      google_customer_id: "1234567890",
    });
  });
  it.each(["gclid", "gbraid", "wbraid"])(
    "guarda %s com tenant/link e transporta o token para o WhatsApp",
    async (key) => {
      const { admin, from, insert } = make();
      const dest = new URL(
        await destinoDoLink(
          admin,
          link,
          new URLSearchParams({ [key]: "clique-real", email: "privado", utm_source: "google" }),
        ),
      );
      expect(from).toHaveBeenCalledWith("google_ads_click_refs");
      const row = insert.mock.calls[0]![0];
      expect(row.organization_id).toBe("org-a");
      expect(row.tracking_link_id).toBe(link.id);
      expect(row[key]).toBe("clique-real");
      expect(row.query_raw).not.toHaveProperty("email");
      expect(dest.origin + dest.pathname).toBe("https://wa.me/5511999999999");
      expect(dest.searchParams.get("text")).toBe(`Quero saber mais [ref:${row.token}]`);
    },
  );
  it("macro não vira identificador pago; tráfego orgânico recebe apenas UTMs", async () => {
    const { admin, from, insert } = make();
    await destinoDoLink(
      admin,
      { ...link, use_case: "organico", utm: {} },
      new URLSearchParams("gclid={gclid}&utm_source={source}&password=abc"),
    );
    expect(from).toHaveBeenCalledWith("meta_ads_click_refs");
    expect(insert.mock.calls[0]![0].query_raw).toEqual({
      utm_source: "organico",
      utm_campaign: "Campanha",
    });
  });
  it.each(["resposta", "excecao"])(
    "preserva atendimento sem código falso quando gravação falha: %s",
    async (mode) => {
      const { admin, insert } = make({ code: "503", message: "indisponível" });
      if (mode === "excecao") insert.mockRejectedValue(new Error("rede"));
      const dest = new URL(await destinoDoLink(admin, link, new URLSearchParams("gclid=real")));
      expect(dest.searchParams.get("text")).toBe("Quero saber mais");
    },
  );
  it("elimina marcadores antigos e mantém só um ref", () =>
    expect(mensagemComRef("Olá [ref:AAAAAA] [ref:{token}] {token}")).toBe("Olá [ref:{token}]"));
  it("rejeita telefone inválido e aplica lista permitida de UTMs", () => {
    expect(linkSchema.safeParse({ ...link, whatsapp_e164: "5511" }).success).toBe(false);
    expect(utmsDoLink(link, new URLSearchParams("email=privado&utm_campaign=nova"))).toEqual({
      utm_source: "instagram",
      utm_campaign: "nova",
    });
  });
  it("leituras e métricas recebem a organização resolvida", async () => {
    const q = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    const rpcRange = vi.fn().mockResolvedValue({ data: [], error: null });
    const rpc = vi.fn(() => ({ order: () => ({ range: rpcRange }) }));
    const admin = { from: vi.fn(() => q), rpc } as unknown as SupabaseClient;
    await listarLinks(admin, "org-a");
    await metricasLinks(admin, "org-a");
    expect(q.eq).toHaveBeenCalledWith("organization_id", "org-a");
    expect(rpc).toHaveBeenCalledWith("fn_metricas_links_rastreaveis", { p_org: "org-a" });
    rpcRange.mockResolvedValue({ data: null, error: { message: "erro" } });
    await expect(metricasLinks(admin, "org-a")).rejects.toThrow();
  });
  it("lê todas as fatias de links e métricas", async () => {
    const registros = Array.from({ length: 1001 }, (_, i) => ({ id: `l-${i}`, link_id: `l-${i}` }));
    const range = vi.fn(async (inicio: number, fim: number) => ({
      data: registros.slice(inicio, fim + 1),
      error: null,
    }));
    const q = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range,
    };
    const admin = { from: vi.fn(() => q), rpc: vi.fn(() => q) } as unknown as SupabaseClient;
    expect(await listarLinks(admin, "org-a")).toHaveLength(1001);
    expect(await metricasLinks(admin, "org-a")).toHaveLength(1001);
    expect(range).toHaveBeenCalledWith(1000, 1999);
  });
  it("a liberação pública só alcança um UUID, nunca subrotas", () => {
    expect(isPublicPath(`/api/v1/rastreio/${link.id}`)).toBe(true);
    expect(isPublicPath(`/api/v1/rastreio/${link.id}/editar`)).toBe(false);
    expect(isPublicPath("/api/v1/rastreio/admin")).toBe(false);
  });

  it("no ramo da Meta guarda fbc/fbp válidos no query_raw sem colocá-los no utm (#5391)", async () => {
    const fbc = "fb.1.1700000000123.IwSinteticoLink";
    const fbp = "fb.1.1700000000123.1098115397";
    const { admin, from, insert } = make();
    await destinoDoLink(
      admin,
      link,
      new URLSearchParams({ fbc, fbp, utm_campaign: "Lancamento", email: "privado" }),
    );
    expect(from).toHaveBeenCalledWith("meta_ads_click_refs");
    const row = insert.mock.calls[0]![0];
    expect(row.utm).toEqual({ utm_source: "instagram", utm_campaign: "Lancamento" });
    expect(row.query_raw).toEqual({
      utm_source: "instagram",
      utm_campaign: "Lancamento",
      fbc,
      fbp,
    });
  });

  it("no ramo da Meta preserva fbc com cauda maior que 200 caracteres sem cortar (C6)", async () => {
    const fbcLongo = `fb.1.1700000000123.IwZXh0bgNhZW0_aem_${"A1b2".repeat(60)}xy`;
    const { admin, insert } = make();
    await destinoDoLink(admin, link, new URLSearchParams({ fbc: fbcLongo }));
    const row = insert.mock.calls[0]![0];
    expect(row.query_raw.fbc).toBe(fbcLongo);
    expect(String(row.query_raw.fbc).length).toBeGreaterThan(270);
    expect(row.utm).not.toHaveProperty("fbc");
  });

  it("no ramo da Meta descarta fbc/fbp inválidos sem cortar", async () => {
    const { admin, insert } = make();
    await destinoDoLink(
      admin,
      link,
      new URLSearchParams({
        fbc: `fb.1.1700000000123.${"x".repeat(513)}`,
        fbp: "fb.1.1700000000123.abc",
      }),
    );
    const row = insert.mock.calls[0]![0];
    expect(row.utm).not.toHaveProperty("fbc");
    expect(row.utm).not.toHaveProperty("fbp");
    expect(row.query_raw).not.toHaveProperty("fbc");
    expect(row.query_raw).not.toHaveProperty("fbp");
  });

  it.each(["gclid", "gbraid", "wbraid"])(
    "no ramo do Google (%s) ignora fbc e fbp mesmo quando chegam na query (C21)",
    async (idGoogle) => {
      const { admin, from, insert } = make();
      await destinoDoLink(
        admin,
        link,
        new URLSearchParams({
          [idGoogle]: `clique-${idGoogle}`,
          fbc: "fb.1.1700000000123.IwSintetico",
          fbp: "fb.1.1700000000123.1098115397",
        }),
      );
      expect(from).toHaveBeenCalledWith("google_ads_click_refs");
      expect(insert.mock.calls[0]![0].query_raw).not.toHaveProperty("fbc");
      expect(insert.mock.calls[0]![0].query_raw).not.toHaveProperty("fbp");
    },
  );

  it("no ramo da Meta com evidência de clique (fbclid ou fbc válido) grava IPv4, IPv6, IPv4 mapeado e navegador válidos no clique (K5/K5-ter)", async () => {
    const ua = "NavegadorSintetico/1.0 (Mobile; Teste)";

    // Evidência por fbclid
    const v4 = make();
    await destinoDoLink(
      v4.admin,
      link,
      new URLSearchParams({ fbclid: "IwSinteticoV4", utm_campaign: "Lancamento" }),
      new Headers({ "x-forwarded-for": "192.0.2.33, 198.51.100.2", "user-agent": ` ${ua} ` }),
    );
    expect(v4.from).toHaveBeenCalledWith("meta_ads_click_refs");
    expect(v4.insert.mock.calls[0]![0].client_ip_address).toBe("192.0.2.33");
    expect(v4.insert.mock.calls[0]![0].client_user_agent).toBe(ua);

    // Evidência por fbc válido
    const v6 = make();
    await destinoDoLink(
      v6.admin,
      link,
      new URLSearchParams({ fbc: "fb.1.1700000000123.IwSinteticoV6", utm_campaign: "Lancamento" }),
      new Headers({ "x-forwarded-for": "2001:db8::99", "user-agent": ua }),
    );
    expect(v6.insert.mock.calls[0]![0].client_ip_address).toBe("2001:db8::99");
    expect(v6.insert.mock.calls[0]![0].client_user_agent).toBe(ua);

    // IPv4 mapeado com evidência válida (fbclid)
    const v4Mapeado = make();
    await destinoDoLink(
      v4Mapeado.admin,
      link,
      new URLSearchParams({ fbclid: "IwSinteticoV4Map", utm_campaign: "Lancamento" }),
      new Headers({ "x-forwarded-for": "::ffff:192.0.2.8", "user-agent": ua }),
    );
    expect(v4Mapeado.insert.mock.calls[0]![0].client_ip_address).toBe("::ffff:192.0.2.8");
    expect(v4Mapeado.insert.mock.calls[0]![0].client_user_agent).toBe(ua);

    // Link orgânico que chega com fbclid válido também grava IP e navegador (evidência de clique da Meta prevalece)
    const orgComFbclid = make();
    await destinoDoLink(
      orgComFbclid.admin,
      { ...link, use_case: "organico", utm: {} },
      new URLSearchParams({ fbclid: "IwSinteticoOrg" }),
      new Headers({ "x-forwarded-for": "192.0.2.34", "user-agent": ua }),
    );
    expect(orgComFbclid.insert.mock.calls[0]![0].client_ip_address).toBe("192.0.2.34");
    expect(orgComFbclid.insert.mock.calls[0]![0].client_user_agent).toBe(ua);

    // UTM do Google sem auto-tag MAS com fbc válido: fbc comprova clique da Meta e grava IP/navegador
    const googleUtmComFbc = make();
    await destinoDoLink(
      googleUtmComFbc.admin,
      { ...link, utm: {} },
      new URLSearchParams({
        utm_source: "google",
        utm_medium: "cpc",
        fbc: "fb.1.1700000000123.IwSinteticoMisto",
      }),
      new Headers({ "x-forwarded-for": "192.0.2.35", "user-agent": ua }),
    );
    expect(googleUtmComFbc.from).toHaveBeenCalledWith("meta_ads_click_refs");
    expect(googleUtmComFbc.insert.mock.calls[0]![0].client_ip_address).toBe("192.0.2.35");
    expect(googleUtmComFbc.insert.mock.calls[0]![0].client_user_agent).toBe(ua);
  });

  it("no ramo da Meta com evidência descarta IP com zona/CIDR/lixo e navegador inválido para null (K5)", async () => {
    for (const ipRuim of ["fe80::1%eth0", "192.0.2.0/24", "lixo"]) {
      const m = make();
      await destinoDoLink(
        m.admin,
        link,
        new URLSearchParams({ fbclid: "IwSinteticoRuim", utm_campaign: "Lancamento" }),
        new Headers({ "x-forwarded-for": ipRuim, "user-agent": "x".repeat(513) }),
      );
      expect(m.insert.mock.calls[0]![0].client_ip_address).toBeNull();
      expect(m.insert.mock.calls[0]![0].client_user_agent).toBeNull();
    }
  });

  it("sem evidência de clique da Meta (orgânico, site sem fbclid/fbc, Google por UTM sem auto-tag, só fbp ou parâmetros Meta inválidos) grava ref e UTMs SEM IP nem navegador (K5-ter)", async () => {
    const cabecalhos = new Headers({
      "x-forwarded-for": "192.0.2.55",
      "user-agent": "NavegadorSintetico/1.0 (NaoDeveGravar)",
    });
    const fbpValido = "fb.1.1700000000123.1098115397";

    // 1) Link orgânico sem evidência
    const organico = make();
    await destinoDoLink(
      organico.admin,
      { ...link, use_case: "organico", utm: {} },
      new URLSearchParams({ utm_campaign: "Bio" }),
      cabecalhos,
    );
    expect(organico.from).toHaveBeenCalledWith("meta_ads_click_refs");
    const rowOrg = organico.insert.mock.calls[0]![0];
    expect(rowOrg.utm).toEqual({ utm_source: "organico", utm_campaign: "Bio" });
    expect(rowOrg.client_ip_address ?? null).toBeNull();
    expect(rowOrg.client_user_agent ?? null).toBeNull();

    // 2) Link orgânico só com fbp válido: fbp é cookie de navegador e NÃO indica clique
    const organicoSoFbp = make();
    await destinoDoLink(
      organicoSoFbp.admin,
      { ...link, use_case: "organico", utm: {} },
      new URLSearchParams({ utm_campaign: "Bio", fbp: fbpValido }),
      cabecalhos,
    );
    const rowOrgFbp = organicoSoFbp.insert.mock.calls[0]![0];
    expect(rowOrgFbp.query_raw.fbp).toBe(fbpValido);
    expect(rowOrgFbp.client_ip_address ?? null).toBeNull();
    expect(rowOrgFbp.client_user_agent ?? null).toBeNull();

    // 3) Link de site sem fbclid/fbc (mesmo com utm_source da Meta e fbp válido)
    const siteSemMeta = make();
    await destinoDoLink(
      siteSemMeta.admin,
      link,
      new URLSearchParams({ utm_campaign: "Lancamento", fbp: fbpValido }),
      cabecalhos,
    );
    const rowSite = siteSemMeta.insert.mock.calls[0]![0];
    expect(rowSite.utm).toEqual({ utm_source: "instagram", utm_campaign: "Lancamento" });
    expect(rowSite.client_ip_address ?? null).toBeNull();
    expect(rowSite.client_user_agent ?? null).toBeNull();

    // 4) Google por UTM sem auto-tag (sem gclid/gbraid/wbraid)
    const googleSemAutoTag = make();
    await destinoDoLink(
      googleSemAutoTag.admin,
      { ...link, utm: {} },
      new URLSearchParams({ utm_source: "google", utm_medium: "cpc", utm_campaign: "Pesquisa" }),
      cabecalhos,
    );
    const rowGoogleUtm = googleSemAutoTag.insert.mock.calls[0]![0];
    expect(rowGoogleUtm.utm).toEqual({
      utm_source: "google",
      utm_medium: "cpc",
      utm_campaign: "Pesquisa",
    });
    expect(rowGoogleUtm.client_ip_address ?? null).toBeNull();
    expect(rowGoogleUtm.client_user_agent ?? null).toBeNull();

    // 5) Google por UTM sem auto-tag COM fbp válido: fbp sozinho não ativa coleta de IP/navegador
    const googleUtmComFbp = make();
    await destinoDoLink(
      googleUtmComFbp.admin,
      { ...link, utm: {} },
      new URLSearchParams({
        utm_source: "google",
        utm_medium: "cpc",
        utm_campaign: "Pesquisa",
        fbp: fbpValido,
      }),
      cabecalhos,
    );
    const rowGoogleFbp = googleUtmComFbp.insert.mock.calls[0]![0];
    expect(rowGoogleFbp.utm).toEqual({
      utm_source: "google",
      utm_medium: "cpc",
      utm_campaign: "Pesquisa",
    });
    expect(rowGoogleFbp.client_ip_address ?? null).toBeNull();
    expect(rowGoogleFbp.client_user_agent ?? null).toBeNull();

    // 6) Parâmetros Meta inválidos (macro não resolvida e cookie malformado) não contam como evidência
    const metaInvalido = make();
    await destinoDoLink(
      metaInvalido.admin,
      link,
      new URLSearchParams({ fbclid: "{fbclid}", fbc: "invalido", fbp: "fb.1.123.abc" }),
      cabecalhos,
    );
    const rowInv = metaInvalido.insert.mock.calls[0]![0];
    expect(rowInv.client_ip_address ?? null).toBeNull();
    expect(rowInv.client_user_agent ?? null).toBeNull();
  });

  it.each(["gclid", "gbraid", "wbraid"])(
    "no ramo do Google (%s) NÃO grava client_ip_address nem client_user_agent (K5)",
    async (idGoogle) => {
      const { admin, from, insert } = make();
      await destinoDoLink(
        admin,
        link,
        new URLSearchParams({ [idGoogle]: `clique-${idGoogle}` }),
        new Headers({
          "x-forwarded-for": "192.0.2.44",
          "user-agent": "NavegadorSintetico/1.0 (Teste)",
        }),
      );
      expect(from).toHaveBeenCalledWith("google_ads_click_refs");
      const row = insert.mock.calls[0]![0];
      expect(row).not.toHaveProperty("client_ip_address");
      expect(row).not.toHaveProperty("client_user_agent");
    },
  );

  it("U23: caminho feliz do link rastreável nunca loga IP, navegador, fbc ou fbp em nenhum nível de log (K9)", async () => {
    vi.mocked(logger.info).mockClear();
    vi.mocked(logger.warn).mockClear();
    vi.mocked(logger.error).mockClear();
    vi.mocked(logger.debug).mockClear();

    const ip = "192.0.2.24";
    const ua = "NavegadorSintetico/1.0 (U23Link)";
    const fbc = "fb.1.1700000000123.IwSinteticoU23Link";
    const fbp = "fb.1.1700000000123.2424242424";
    const { admin, insert } = make();

    const dest = await destinoDoLink(
      admin,
      link,
      new URLSearchParams({ fbclid: "IwSinteticoU23Link", fbc, fbp, utm_campaign: "U23" }),
      new Headers({ "x-forwarded-for": ip, "user-agent": ua }),
    );
    expect(dest).toContain("wa.me");
    expect(insert.mock.calls[0]![0].client_ip_address).toBe(ip);
    expect(insert.mock.calls[0]![0].client_user_agent).toBe(ua);

    const tudoLogado = JSON.stringify([
      ...vi.mocked(logger.info).mock.calls,
      ...vi.mocked(logger.warn).mock.calls,
      ...vi.mocked(logger.error).mock.calls,
      ...vi.mocked(logger.debug).mock.calls,
    ]);
    expect(tudoLogado).not.toContain(ip);
    expect(tudoLogado).not.toContain(ua);
    expect(tudoLogado).not.toContain(fbc);
    expect(tudoLogado).not.toContain(fbp);
  });
});
