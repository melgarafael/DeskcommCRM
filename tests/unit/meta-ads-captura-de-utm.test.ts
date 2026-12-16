/**
 * A rota pública que troca o `[dk1:<base64url>]` por `[ref:XXXXXX]`.
 *
 * Cada caso aqui é um modo de falha concreto do caminho de quem CLICOU: hit
 * sem UTM nenhuma, organização que não existe, captura desligada e falha ao
 * gravar o ref. Nenhum deles pode virar tela de erro nem exceção — perder a
 * atribuição é aceitável, perder o lead não.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const estado = vi.hoisted(() => ({
  organizacao: { id: "org-a" } as { id: string } | null,
  config: {
    whatsapp_e164: "+5511999999999",
    message_template: "Olá! Vim pelo site. [ref:{token}]",
    enabled: true,
  } as { whatsapp_e164: string; message_template: string; enabled: boolean } | null,
  erroDoInsert: null as { code: string; message: string } | null,
  inserts: [] as Record<string, unknown>[],
  permitido: true,
}));

vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: estado.permitido }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "meta_ads_click_refs") {
        return {
          insert: async (valores: Record<string, unknown>) => {
            estado.inserts.push(valores);
            return { error: estado.erroDoInsert };
          },
        };
      }
      const consulta: Record<string, unknown> = {};
      consulta.select = () => consulta;
      consulta.eq = () => consulta;
      consulta.maybeSingle = async () => ({
        data: tabela === "organizations" ? estado.organizacao : estado.config,
        error: null,
      });
      return consulta;
    },
  }),
}));

import { GET } from "@/app/api/v1/anuncios/meta/[org]/route";
import { logger } from "@/lib/logger";
import { casarClickRef } from "@/lib/plataformas-de-anuncio/meta/captura-de-clique";
import { textoSemRef } from "@/lib/plataformas-de-anuncio/pagina-de-captura";

const chamar = (
  query: string,
  headers: Record<string, string> = { "x-forwarded-for": "192.0.2.7" },
) =>
  GET(
    new NextRequest(`https://crm.example/api/v1/anuncios/meta/acme${query}`, {
      headers,
    }),
    { params: Promise.resolve({ org: "acme" }) },
  );

const UTM_COMPLETA =
  "?utm_source=meta&utm_campaign=black-friday&utm_adset=mulheres-25-34&utm_ad=video-depoimento-v3";

beforeEach(() => {
  estado.organizacao = { id: "org-a" };
  estado.config = {
    whatsapp_e164: "+5511999999999",
    message_template: "Olá! Vim pelo site. [ref:{token}]",
    enabled: true,
  };
  estado.erroDoInsert = null;
  estado.inserts = [];
  estado.permitido = true;
});

describe("GET /api/v1/anuncios/meta/[org]", () => {
  it("guarda as UTMs e manda para o WhatsApp com o ref no texto", async () => {
    const resposta = await chamar(UTM_COMPLETA);

    expect(resposta.status).toBe(302);
    const destino = decodeURIComponent(resposta.headers.get("location") ?? "");
    expect(destino).toContain("https://wa.me/5511999999999");
    expect(destino).toMatch(/\[ref:[2-9A-HJ-NP-Z]{6}\]/);

    expect(estado.inserts).toHaveLength(1);
    const linha = estado.inserts[0]!;
    expect(linha.organization_id).toBe("org-a");
    expect(linha.utm).toEqual({
      utm_source: "meta",
      utm_campaign: "black-friday",
      utm_adset: "mulheres-25-34",
      utm_ad: "video-depoimento-v3",
    });
  });

  it("o que não é chave de campanha não atravessa — nem para o ref, nem para a tabela", async () => {
    await chamar("?utm_campaign=black-friday&nome=Fulano&telefone=5511999999999");

    expect(estado.inserts[0]?.utm).toEqual({ utm_campaign: "black-friday" });
    // Nome e telefone que a landing repassa na query não chegam à tabela:
    // `query_raw` guarda só as UTMs normalizadas, como `rastreio/links.ts`.
    expect(estado.inserts[0]?.query_raw).toEqual({ utm_campaign: "black-friday" });
  });

  it("hit sem UTM nenhuma: vai para o WhatsApp sem ref, e não grava linha", async () => {
    const resposta = await chamar("");

    expect(resposta.status).toBe(302);
    const destino = decodeURIComponent(resposta.headers.get("location") ?? "");
    expect(destino).toContain("https://wa.me/5511999999999");
    expect(destino).not.toContain("[ref:");
    expect(estado.inserts).toHaveLength(0);
  });

  it("falha ao gravar o ref: a pessoa ainda chega no WhatsApp, só sem atribuição", async () => {
    estado.erroDoInsert = { code: "23503", message: "fk violation" };

    const resposta = await chamar(UTM_COMPLETA);

    expect(resposta.status).toBe(302);
    expect(decodeURIComponent(resposta.headers.get("location") ?? "")).not.toContain("[ref:");
  });

  it("organização inexistente: página neutra, nunca 500 nem 'esta organização não existe'", async () => {
    estado.organizacao = null;

    const resposta = await chamar(UTM_COMPLETA);

    // Sem organização não há número de WhatsApp para onde mandar — é o único
    // caminho em que a página neutra é o melhor desfecho possível.
    expect(resposta.status).toBe(404);
    expect(await resposta.text()).not.toContain("acme");
  });

  it("captura desligada: mesma régua da organização inexistente", async () => {
    estado.config = {
      whatsapp_e164: "+5511999999999",
      message_template: "Olá! Vim pelo site. [ref:{token}]",
      enabled: false,
    };

    const resposta = await chamar(UTM_COMPLETA);
    expect(resposta.status).toBe(404);
    expect(estado.inserts).toHaveLength(0);
  });

  it("rate limit estourado devolve 429 sem tocar no banco", async () => {
    estado.permitido = false;

    const resposta = await chamar(UTM_COMPLETA);

    expect(resposta.status).toBe(429);
    expect(resposta.headers.get("Retry-After")).toBe("60");
    expect(estado.inserts).toHaveLength(0);
  });

  it("guarda fbc e fbp válidos em query_raw, mantendo utm só com chaves de campanha (#5391)", async () => {
    const fbc = `fb.1.1700000000123.IwZXh0bgNhZW0_${"A".repeat(220)}`;
    const fbp = "fb.1.1700000000123.1098115397";
    const resposta = await chamar(
      `${UTM_COMPLETA}&fbc=${encodeURIComponent(fbc)}&fbp=${encodeURIComponent(fbp)}&nome=Privado`,
    );

    expect(resposta.status).toBe(302);
    expect(estado.inserts).toHaveLength(1);
    const linha = estado.inserts[0]!;
    expect(linha.utm).toEqual({
      utm_source: "meta",
      utm_campaign: "black-friday",
      utm_adset: "mulheres-25-34",
      utm_ad: "video-depoimento-v3",
    });
    expect(linha.query_raw).toEqual({
      utm_source: "meta",
      utm_campaign: "black-friday",
      utm_adset: "mulheres-25-34",
      utm_ad: "video-depoimento-v3",
      fbc,
      fbp,
    });
  });

  it("descarta fbc/fbp inválidos sem cortar e segue com o clique (#5391)", async () => {
    const fbcAcimaDoTeto = `fb.1.1700000000123.${"a".repeat(513)}`;
    const resposta = await chamar(
      `${UTM_COMPLETA}&fbc=${encodeURIComponent(fbcAcimaDoTeto)}&fbp=${encodeURIComponent("fb.1.1700000000123.abc")}`,
    );

    expect(resposta.status).toBe(302);
    expect(estado.inserts).toHaveLength(1);
    expect(estado.inserts[0]?.utm).not.toHaveProperty("fbc");
    expect(estado.inserts[0]?.utm).not.toHaveProperty("fbp");
    expect(estado.inserts[0]?.query_raw).not.toHaveProperty("fbc");
    expect(estado.inserts[0]?.query_raw).not.toHaveProperty("fbp");
  });

  it("hit só com fbc/fbp e sem UTM continua sem ref e não grava linha vazia", async () => {
    const resposta = await chamar(
      "?fbc=fb.1.1700000000123.IwSintetico&fbp=fb.1.1700000000123.1098115397",
    );

    expect(resposta.status).toBe(302);
    expect(decodeURIComponent(resposta.headers.get("location") ?? "")).not.toContain("[ref:");
    expect(estado.inserts).toHaveLength(0);
  });

  it("grava IPv4, IPv6 e navegador válidos no INSERT do clique (K5)", async () => {
    const ua = "NavegadorSintetico/1.0 (Linux; Teste)";

    const rV4 = await chamar(UTM_COMPLETA, {
      "x-forwarded-for": "192.0.2.15, 198.51.100.1",
      "user-agent": `  ${ua}  `,
    });
    expect(rV4.status).toBe(302);
    expect(estado.inserts[0]?.client_ip_address).toBe("192.0.2.15");
    expect(estado.inserts[0]?.client_user_agent).toBe(ua);

    const rV6 = await chamar(UTM_COMPLETA, {
      "x-forwarded-for": "2001:db8::42",
      "user-agent": ua,
    });
    expect(rV6.status).toBe(302);
    expect(estado.inserts[1]?.client_ip_address).toBe("2001:db8::42");
    expect(estado.inserts[1]?.client_user_agent).toBe(ua);

    const rV4Mapeado = await chamar(UTM_COMPLETA, {
      "x-forwarded-for": "::ffff:192.0.2.5",
      "user-agent": ua,
    });
    expect(rV4Mapeado.status).toBe(302);
    expect(estado.inserts[2]?.client_ip_address).toBe("::ffff:192.0.2.5");
  });

  it("erro no INSERT do clique loga só codigo, nunca detalhe/error.message com o valor do inet (K9)", async () => {
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    estado.erroDoInsert = {
      code: "22P02",
      message: 'invalid input syntax for type inet: "192.0.2.77"',
    };

    const resposta = await chamar(UTM_COMPLETA, {
      "x-forwarded-for": "192.0.2.77",
      "user-agent": "NavegadorSintetico/1.0 (K9)",
    });

    expect(resposta.status).toBe(302);
    expect(errorSpy).toHaveBeenCalledWith(
      "[plataformas-de-anuncio.captura-de-clique] insert falhou",
      {
        tabela: "meta_ads_click_refs",
        organizationId: "org-a",
        codigo: "22P02",
      },
    );
    const tudoLogado = JSON.stringify(errorSpy.mock.calls);
    expect(tudoLogado).not.toContain("192.0.2.77");
    expect(tudoLogado).not.toContain("invalid input syntax");
    expect(tudoLogado).not.toContain("NavegadorSintetico");
    errorSpy.mockRestore();
  });

  it("descarta IP com zona (%), CIDR (/), lixo e navegador inválido para null sem quebrar o clique (K5)", async () => {
    const casosIp = ["fe80::1%eth0", "192.0.2.0/24", "2001:db8::/32", "nao-e-ip"];
    for (const ipRuim of casosIp) {
      const resposta = await chamar(UTM_COMPLETA, {
        "x-forwarded-for": ipRuim,
        "user-agent": "a".repeat(513),
      });
      expect(resposta.status).toBe(302);
      const linha = estado.inserts.at(-1)!;
      expect(linha.client_ip_address).toBeNull();
      expect(linha.client_user_agent).toBeNull();
    }

    const rUaInvalido = await chamar(UTM_COMPLETA, {
      "x-forwarded-for": "192.0.2.19",
      "user-agent": "Nav/1.0\x7F",
    });
    expect(rUaInvalido.status).toBe(302);
    expect(estado.inserts.at(-1)?.client_ip_address).toBe("192.0.2.19");
    expect(estado.inserts.at(-1)?.client_user_agent).toBeNull();
  });

  it("U23: caminho feliz da captura nunca loga IP, navegador, fbc ou fbp em nenhum nível de log (K9)", async () => {
    const infoSpy = vi.spyOn(logger, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    const debugSpy = vi.spyOn(logger, "debug").mockImplementation(() => {});
    try {
      const ip = "192.0.2.23";
      const ua = "NavegadorSintetico/1.0 (U23Meta)";
      const fbc = "fb.1.1700000000123.IwSinteticoU23";
      const fbp = "fb.1.1700000000123.2323232323";

      const resposta = await chamar(`${UTM_COMPLETA}&fbc=${fbc}&fbp=${fbp}`, {
        "x-forwarded-for": ip,
        "user-agent": ua,
      });

      expect(resposta.status).toBe(302);
      expect(estado.inserts).toHaveLength(1);
      expect(estado.inserts[0]?.client_ip_address).toBe(ip);
      expect(estado.inserts[0]?.client_user_agent).toBe(ua);

      const tudoLogado = JSON.stringify([
        ...infoSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
        ...debugSpy.mock.calls,
      ]);
      expect(tudoLogado).not.toContain(ip);
      expect(tudoLogado).not.toContain(ua);
      expect(tudoLogado).not.toContain(fbc);
      expect(tudoLogado).not.toContain(fbp);
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      debugSpy.mockRestore();
    }
  });
});

describe("textoSemRef", () => {
  it("tira o marcador INTEIRO, não só o placeholder", () => {
    // `[ref:]` na mensagem do lead não casa com padrão nenhum na ingestão e
    // lê como link quebrado para quem recebe.
    expect(textoSemRef("Olá! Vim pelo site. [ref:{token}]")).toBe("Olá! Vim pelo site.");
  });

  it("template que escreve o placeholder fora de colchetes também sai limpo", () => {
    expect(textoSemRef("Vim pelo site {token}")).toBe("Vim pelo site");
  });
});

const ORG = "11111111-1111-1111-1111-111111111111";
const CONTATO = "33333333-3333-3333-3333-333333333333";

describe("casarClickRef (Meta)", () => {
  /** O construtor do PostgREST, com os filtros anotados para o caso conferir. */
  function adminQueDevolve(data: unknown, filtros: Record<string, unknown> = {}) {
    const construtor = {
      update: () => construtor,
      eq: (campo: string, valor: unknown) => {
        filtros[campo] = valor;
        return construtor;
      },
      is: (campo: string, valor: unknown) => {
        filtros[campo] = valor;
        return construtor;
      },
      select: () => construtor,
      maybeSingle: async () => ({ data, error: null }),
    };
    return { from: () => construtor };
  }

  it("consome o ref e devolve as UTMs guardadas no clique", async () => {
    const filtros: Record<string, unknown> = {};
    const admin = adminQueDevolve(
      { utm: { utm_campaign: "black-friday" }, created_at: "2026-11-20T12:00:00.000Z" },
      filtros,
    );

    const casado = await casarClickRef(admin as never, ORG, "K7M2P9", CONTATO);

    // `criadoEm` é a hora do CLIQUE: é ela que entra no `fbc` (#5190).
    expect(casado).toEqual({
      utm: { utm_campaign: "black-friday" },
      criadoEm: "2026-11-20T12:00:00.000Z",
    });
    // Organização no filtro é a lição da #236; `matched_at is null` é a trava
    // de consumo único.
    expect(filtros.organization_id).toBe(ORG);
    expect(filtros.token).toBe("K7M2P9");
    expect(filtros.matched_at).toBeNull();
  });

  it("clique sem `created_at` na resposta casa do mesmo jeito, sem hora do clique", async () => {
    const admin = adminQueDevolve({ utm: { utm_campaign: "black-friday" } });
    const casado = await casarClickRef(admin as never, ORG, "K7M2P9", CONTATO);
    expect(casado).toEqual({ utm: { utm_campaign: "black-friday" }, criadoEm: null });
  });

  it("ref já consumido não casa (o UPDATE não acha linha)", async () => {
    const casado = await casarClickRef(adminQueDevolve(null) as never, ORG, "K7M2P9", CONTATO);
    expect(casado).toBeNull();
  });

  it("linha sem UTM não vira atribuição", async () => {
    const casado = await casarClickRef(adminQueDevolve({ utm: {} }) as never, ORG, "K7M2P9", CONTATO);
    expect(casado).toBeNull();
  });

  it("lê query_raw e devolve só fbc/fbp válidos em cookiesDoPixel, sem espalhar o resto (#5391)", async () => {
    const fbc = "fb.1.1700000000123.IwSinteticoCasado";
    const fbp = "fb.1.1700000000123.1098115397";
    let colunasSelecionadas = "";
    const construtor = {
      update: () => construtor,
      eq: () => construtor,
      is: () => construtor,
      select: (colunas: string) => {
        colunasSelecionadas = colunas;
        return construtor;
      },
      maybeSingle: async () => ({
        data: {
          utm: { utm_campaign: "black-friday" },
          created_at: "2026-11-20T12:00:00.000Z",
          query_raw: {
            fbc,
            fbp,
            nome: "NaoPodeVazar",
            email: "privado@exemplo.invalid",
          },
        },
        error: null,
      }),
    };
    const casado = await casarClickRef({ from: () => construtor } as never, ORG, "K7M2P9", CONTATO);

    expect(colunasSelecionadas).toContain("query_raw");
    expect(casado).toEqual({
      utm: { utm_campaign: "black-friday" },
      criadoEm: "2026-11-20T12:00:00.000Z",
      cookiesDoPixel: { fbc, fbp },
    });
  });

  it("ignora fbc/fbp inválidos presentes em query_raw antigo ou corrompido", async () => {
    const admin = adminQueDevolve({
      utm: { utm_campaign: "black-friday" },
      created_at: "2026-11-20T12:00:00.000Z",
      query_raw: { fbc: "invalido", fbp: "fb.1.1700000000123.abc", segredo: "nao-passa" },
    });
    const casado = await casarClickRef(admin as never, ORG, "K7M2P9", CONTATO);
    expect(casado).toEqual({
      utm: { utm_campaign: "black-friday" },
      criadoEm: "2026-11-20T12:00:00.000Z",
    });
  });

  it("não pede nem devolve IP ou navegador do clique (K6)", async () => {
    let colunasSelecionadas = "";
    const construtor = {
      update: () => construtor,
      eq: () => construtor,
      is: () => construtor,
      select: (colunas: string) => {
        colunasSelecionadas = colunas;
        return construtor;
      },
      maybeSingle: async () => ({
        data: {
          utm: { utm_campaign: "black-friday" },
          created_at: "2026-11-20T12:00:00.000Z",
          client_ip_address: "192.0.2.55",
          client_user_agent: "NavegadorSintetico/1.0",
          query_raw: {
            client_ip_address: "192.0.2.55",
            client_user_agent: "NavegadorSintetico/1.0",
          },
        },
        error: null,
      }),
    };
    const casado = await casarClickRef({ from: () => construtor } as never, ORG, "K7M2P9", CONTATO);

    expect(colunasSelecionadas).not.toContain("client_ip_address");
    expect(colunasSelecionadas).not.toContain("client_user_agent");
    expect(casado).toEqual({
      utm: { utm_campaign: "black-friday" },
      criadoEm: "2026-11-20T12:00:00.000Z",
    });
    expect(JSON.stringify(casado)).not.toContain("192.0.2.55");
    expect(JSON.stringify(casado)).not.toContain("NavegadorSintetico/1.0");
  });
});

describe("a rota de captura é alcançável por quem clicou", () => {
  it("o proxy não exige sessão de quem chega do botão da landing", async () => {
    const { isPublicPath } = await import("@/lib/auth/public-paths");
    expect(isPublicPath("/api/v1/anuncios/meta/loja")).toBe(true);
    // Âncora num segmento só: nenhum sub-path nasce público de carona.
    expect(isPublicPath("/api/v1/anuncios/meta/loja/admin")).toBe(false);
    expect(isPublicPath("/api/v1/anuncios/meta")).toBe(false);
  });
});
