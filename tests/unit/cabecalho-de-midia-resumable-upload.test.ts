import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as Sessao from "@/lib/channels/meta/session";

/**
 * CABEÇALHO DE MÍDIA NO CANAL OFICIAL — link do nosso storage → handle da Meta.
 *
 * Medido em 17/12: criar modelo com cabeçalho IMAGE pelo canal oficial voltava
 * `400 code 100 Invalid parameter`, porque `header_handle` levava o link
 * assinado do NOSSO storage e a Graph exige o identificador do Resumable Upload.
 * E a rota de mídia só aceitava JPG/PNG, então cabeçalho DOCUMENT (PDF) não
 * tinha como nascer.
 *
 * O que este arquivo prova:
 *
 * 1. IMAGE: o link vira `GET /app` → `POST /{app}/uploads` → `POST /upload:…`
 *    (OAuth + file_offset 0) e o `h` devolvido vai em `header_handle`;
 * 2. DOCUMENT: o mesmo fluxo com `application/pdf`;
 * 3. modelo SÓ DE TEXTO não faz chamada nenhuma a mais (sem regressão);
 * 4. handle que já é da Meta, ou link de fora, passa como veio;
 * 5. arquivo de OUTRA organização é recusado sem tocar o storage nem a Meta;
 * 6. formato trocado (PDF em IMAGE) é recusado antes da Meta;
 * 7. `/app` mudo → app da instalação; sem nenhum → erro nomeando o que falta;
 * 8. pela ROTA: criar com imagem manda o handle à Meta; falha do cabeçalho é 422;
 * 9. upload: a rota OFICIAL aceita PDF; a do PARCEIRO continua só imagem.
 *
 * Nenhuma chamada real: `fetch` é dublê em todos os casos.
 */
const h = vi.hoisted(() => ({
  role: vi.fn(),
  audit: vi.fn(),
  sync: vi.fn(),
  sessao: vi.fn(),
  wabaDoNumero: vi.fn(),
  creds: vi.fn(),
  arquivos: {} as Record<string, Uint8Array>,
  baixados: [] as string[],
  subidos: [] as { caminho: string; tipo: string }[],
  appIdDaInstalacao: null as string | null,
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/channels/meta/template-sync", () => ({ syncTemplates: h.sync }));
vi.mock("@/lib/channels/meta/session", async (original) => ({
  ...(await original<typeof Sessao>()),
  metaSessionForOrg: h.sessao,
  metaWabaDoNumero: h.wabaDoNumero,
}));
vi.mock("@/lib/channels/meta/credentials", () => ({ resolveMetaCreds: h.creds }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        abortSignal: () => q,
        maybeSingle: async () =>
          tabela === "platform_meta_app"
            ? { data: { app_id: h.appIdDaInstalacao }, error: null }
            : { data: null, error: null },
        then: (ok: (r: unknown) => unknown) => ok({ data: [], error: null }),
      };
      return q;
    },
    storage: {
      from: () => ({
        download: async (caminho: string) => {
          h.baixados.push(caminho);
          const b = h.arquivos[caminho];
          return b ? { data: new Blob([new Uint8Array(b)]), error: null } : { data: null, error: { message: "not found" } };
        },
        upload: async (caminho: string, _b: unknown, o: { contentType: string }) => {
          h.subidos.push({ caminho, tipo: o.contentType });
          return { error: null };
        },
        createSignedUrl: async (caminho: string) => ({
          data: { signedUrl: `https://sb.test/storage/v1/object/sign/whatsapp-media/${caminho}?token=x` },
          error: null,
        }),
      }),
    },
  }),
}));

import {
  ErroDoCabecalhoDeMidia,
  caminhoDoNossoStorage,
  prepararCabecalhosDeMidia,
} from "@/lib/channels/meta/cabecalho-de-midia";
import { POST } from "@/app/api/v1/channels/templates/route";
import { POST as POST_MIDIA_OFICIAL } from "@/app/api/v1/channels/templates/media/route";
import { POST as POST_MIDIA_PARCEIRO } from "@/app/api/v1/channels/partner/templates/media/route";

const ORG = "org-da-sessao";
const OUTRA_ORG = "org-vizinha";
const BASE = "https://graph.facebook.com/v22.0";
const CTX = { organizationId: ORG, token: "token-da-sessao", base: BASE };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 9, 9]);

const linkAssinado = (caminho: string) =>
  `https://sb.test/storage/v1/object/sign/whatsapp-media/${caminho}?token=abc.def`;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A Graph de mentira: responde cada passo do Resumable Upload e a criação. */
function graphDeMentira(opcoes: { appMudo?: boolean } = {}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = String(entrada);
    if (url.includes("/app?")) return opcoes.appMudo ? json({ error: { message: "x" } }, 400) : json({ id: "111222333" });
    if (/\/\d+\/uploads\?/.test(url)) return json({ id: "upload:SESSAO123?sig=ASSINATURA" });
    if (url.includes("/upload:SESSAO123")) {
      const tipo = new URLSearchParams(url.split("?")[1] ?? "").get("sig");
      return json({ h: `4::HANDLE-${tipo}-${(init?.body as Uint8Array).byteLength}` });
    }
    if (url.includes("/message_templates")) return json({ id: "998877", status: "PENDING", category: "MARKETING" });
    return json({ error: { message: `inesperado ${url}` } }, 500);
  });
}

function chamadas(spy: ReturnType<typeof graphDeMentira>) {
  return spy.mock.calls.map(([u, i]) => ({
    url: String(u),
    init: (i ?? {}) as RequestInit,
    headers: ((i ?? {}) as RequestInit).headers as Record<string, string>,
  }));
}

const portas = (extra: Partial<{ appIdConfigurado: () => Promise<string | null> }> = {}) => ({
  baixar: async (caminho: string) => {
    h.baixados.push(caminho);
    return h.arquivos[caminho] ?? null;
  },
  appIdConfigurado: extra.appIdConfigurado ?? (async () => null),
});

beforeEach(() => {
  vi.clearAllMocks();
  h.arquivos = {
    [`${ORG}/templates/foto.png`]: PNG,
    [`${ORG}/templates/tabela.pdf`]: PDF,
    [`${OUTRA_ORG}/templates/segredo.png`]: PNG,
  };
  h.baixados = [];
  h.subidos = [];
  h.appIdDaInstalacao = null;
  h.role.mockResolvedValue({ ok: true, org: { orgId: ORG }, user: { id: "u-1", idioma: "pt-BR" } });
  h.sessao.mockResolvedValue({ id: "sess-1", organizationId: ORG, wabaId: "WABA-1", phoneNumberId: "PN-1" });
  h.wabaDoNumero.mockResolvedValue("WABA-1");
  h.creds.mockResolvedValue({ phoneNumberId: "PN-1", token: "token-da-sessao", graphVersion: "v22.0", source: "session" });
  h.sync.mockResolvedValue({ inserted: 1, updated: 0, unchanged: 0, disabled: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("caminhoDoNossoStorage", () => {
  it("acha o caminho nos três formatos do endpoint e só no nosso bucket", () => {
    expect(caminhoDoNossoStorage(linkAssinado("o/templates/a.png"))).toBe("o/templates/a.png");
    expect(caminhoDoNossoStorage("https://sb.test/storage/v1/object/public/whatsapp-media/o/templates/a.pdf")).toBe(
      "o/templates/a.pdf",
    );
    expect(caminhoDoNossoStorage("https://sb.test/storage/v1/object/sign/brand-logos/o/a.png?token=1")).toBeNull();
    expect(caminhoDoNossoStorage("https://scontent.whatsapp.net/v/t61/abc.jpg")).toBeNull();
    expect(caminhoDoNossoStorage("4::aW1hZ2UvanBlZw==:ARZ")).toBeNull();
    // `..` é normalizado pelo próprio URL: o caminho que sobra é o de OUTRA org,
    // e quem barra é o prefixo da organização (caso "OUTRA organização" abaixo).
    expect(caminhoDoNossoStorage(linkAssinado("o/templates/../../x/templates/a.png"))).toBe("x/templates/a.png");
    expect(caminhoDoNossoStorage(linkAssinado("o/templates/%2E%2E/a.png"))).toBe("o/a.png");
  });
});

describe("prepararCabecalhosDeMidia — Resumable Upload", () => {
  it("⭐ IMAGE: o link vira o handle da Meta, pelos três passos documentados", async () => {
    const spy = graphDeMentira();
    const entrada = [
      { type: "HEADER", format: "IMAGE", example: { header_handle: [linkAssinado(`${ORG}/templates/foto.png`)] } },
      { type: "BODY", text: "Oi" },
    ];
    const saida = await prepararCabecalhosDeMidia(entrada, CTX, portas());

    expect(saida[0]).toEqual({
      type: "HEADER",
      format: "IMAGE",
      example: { header_handle: [`4::HANDLE-ASSINATURA-${PNG.byteLength}`] },
    });
    expect(saida[1]).toBe(entrada[1]);
    // A entrada não foi alterada (cópia).
    expect((entrada[0] as { example: { header_handle: string[] } }).example.header_handle[0]).toContain("sb.test");

    const c = chamadas(spy);
    expect(c).toHaveLength(3);
    expect(c[0]!.url).toBe(`${BASE}/app?fields=id`);
    expect(c[0]!.headers.Authorization).toBe("Bearer token-da-sessao");
    const abre = new URL(c[1]!.url);
    expect(abre.pathname).toBe("/v22.0/111222333/uploads");
    expect(abre.searchParams.get("file_type")).toBe("image/png");
    expect(abre.searchParams.get("file_length")).toBe(String(PNG.byteLength));
    expect(c[1]!.init.method).toBe("POST");
    expect(c[2]!.url).toBe(`${BASE}/upload:SESSAO123?sig=ASSINATURA`);
    expect(c[2]!.headers.Authorization).toBe("OAuth token-da-sessao");
    expect(c[2]!.headers.file_offset).toBe("0");
    expect(h.baixados).toEqual([`${ORG}/templates/foto.png`]);
  });

  it("⭐ DOCUMENT: PDF sobe como application/pdf e o handle entra no cabeçalho", async () => {
    const spy = graphDeMentira();
    const saida = await prepararCabecalhosDeMidia(
      [{ type: "HEADER", format: "DOCUMENT", example: { header_handle: [linkAssinado(`${ORG}/templates/tabela.pdf`)] } }],
      CTX,
      portas(),
    );
    expect((saida[0] as { example: { header_handle: string[] } }).example.header_handle).toEqual([
      `4::HANDLE-ASSINATURA-${PDF.byteLength}`,
    ]);
    expect(new URL(chamadas(spy)[1]!.url).searchParams.get("file_type")).toBe("application/pdf");
  });

  it("⭐ modelo SÓ DE TEXTO não chama nada — nem storage, nem Meta", async () => {
    const spy = graphDeMentira();
    const entrada = [
      { type: "HEADER", format: "TEXT", text: "Oferta" },
      { type: "BODY", text: "Olá {{1}}", example: { body_text: [["Ana"]] } },
      { type: "FOOTER", text: "Responda SAIR" },
    ];
    expect(await prepararCabecalhosDeMidia(entrada, CTX, portas())).toEqual(entrada);
    expect(spy).not.toHaveBeenCalled();
    expect(h.baixados).toEqual([]);
  });

  it("handle que já é da Meta, ou link de fora, passa como veio", async () => {
    const spy = graphDeMentira();
    const entrada = [
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["4::aW1hZ2U=:ARZ"] } },
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["https://scontent.whatsapp.net/v/a.jpg"] } },
    ];
    expect(await prepararCabecalhosDeMidia(entrada, CTX, portas())).toEqual(entrada);
    expect(spy).not.toHaveBeenCalled();
  });

  it("⭐ arquivo de OUTRA organização é recusado sem tocar storage nem Meta", async () => {
    const spy = graphDeMentira();
    await expect(
      prepararCabecalhosDeMidia(
        [{ type: "HEADER", format: "IMAGE", example: { header_handle: [linkAssinado(`${OUTRA_ORG}/templates/segredo.png`)] } }],
        CTX,
        portas(),
      ),
    ).rejects.toBeInstanceOf(ErroDoCabecalhoDeMidia);
    expect(h.baixados).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("formato trocado (PDF num cabeçalho IMAGE) é recusado antes da Meta", async () => {
    const spy = graphDeMentira();
    await expect(
      prepararCabecalhosDeMidia(
        [{ type: "HEADER", format: "IMAGE", example: { header_handle: [linkAssinado(`${ORG}/templates/tabela.pdf`)] } }],
        CTX,
        portas(),
      ),
    ).rejects.toThrow(/não aceita arquivo application\/pdf/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("varre os cards do carrossel", async () => {
    graphDeMentira();
    const saida = await prepararCabecalhosDeMidia(
      [
        {
          type: "CAROUSEL",
          cards: [
            {
              components: [
                { type: "HEADER", format: "IMAGE", example: { header_handle: [linkAssinado(`${ORG}/templates/foto.png`)] } },
              ],
            },
          ],
        },
      ],
      CTX,
      portas(),
    );
    const card = (saida[0] as { cards: { components: { example: { header_handle: string[] } }[] }[] }).cards[0]!;
    expect(card.components[0]!.example.header_handle[0]).toMatch(/^4::HANDLE/);
  });

  it("`/app` mudo → usa o app da instalação; sem nenhum → erro nomeando o que falta", async () => {
    const spy = graphDeMentira({ appMudo: true });
    const comp = [
      { type: "HEADER", format: "IMAGE", example: { header_handle: [linkAssinado(`${ORG}/templates/foto.png`)] } },
    ];
    await prepararCabecalhosDeMidia(comp, CTX, portas({ appIdConfigurado: async () => "444555" }));
    expect(new URL(chamadas(spy)[1]!.url).pathname).toBe("/v22.0/444555/uploads");

    spy.mockClear();
    await expect(prepararCabecalhosDeMidia(comp, CTX, portas())).rejects.toThrow(/App ID da Meta/);
    // Só o `/app` foi tentado; nenhum upload sem app.
    expect(chamadas(spy).map((c) => c.url)).toEqual([`${BASE}/app?fields=id`]);
  });

  it("Meta recusando a sessão de upload vira erro do cabeçalho (sem criar o modelo)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) =>
      String(u).includes("/app?") ? json({ id: "111" }) : json({ error: { message: "Invalid", code: 100 } }, 400),
    );
    await expect(
      prepararCabecalhosDeMidia(
        [{ type: "HEADER", format: "IMAGE", example: { header_handle: [linkAssinado(`${ORG}/templates/foto.png`)] } }],
        CTX,
        portas(),
      ),
    ).rejects.toThrow(/sessão de upload \(400\) Invalid \(code 100\)/);
  });
});

const URL_ROTA = "https://crm.test/api/v1/channels/templates";
const post = (body: unknown) => POST(new NextRequest(URL_ROTA, { method: "POST", body: JSON.stringify(body) }));

describe("rota POST /channels/templates — criar com cabeçalho de mídia", () => {
  it("⭐ criar com IMAGE manda à Meta o HANDLE, não o link do storage", async () => {
    const spy = graphDeMentira();
    const res = await post({
      acao: "criar",
      name: "macro_tab_reativ_d0",
      language: "pt_BR",
      category: "MARKETING",
      components: [
        { type: "HEADER", format: "IMAGE", example: { header_handle: [linkAssinado(`${ORG}/templates/foto.png`)] } },
        { type: "BODY", text: "Olá {{1}}", example: { body_text: [["Ana"]] } },
      ],
    });
    expect(res.status).toBe(200);
    const criar = chamadas(spy).find((c) => c.url.includes("/message_templates"))!;
    expect(criar.url).toContain("/WABA-1/message_templates");
    const corpo = JSON.parse(String(criar.init.body));
    expect(corpo.components[0].example.header_handle).toEqual([`4::HANDLE-ASSINATURA-${PNG.byteLength}`]);
    expect(JSON.stringify(corpo)).not.toContain("sb.test");
  });

  it("⭐ criar SÓ TEXTO continua com UMA chamada à Meta (sem regressão)", async () => {
    const spy = graphDeMentira();
    const res = await post({
      acao: "criar",
      name: "so_texto",
      language: "pt_BR",
      category: "UTILITY",
      components: [{ type: "BODY", text: "Olá {{1}}", example: { body_text: [["Ana"]] } }],
    });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]![0])).toContain("/WABA-1/message_templates");
  });

  it("arquivo de outra organização: 422 com o motivo, e o modelo NÃO é criado", async () => {
    const spy = graphDeMentira();
    const res = await post({
      acao: "criar",
      name: "x_tpl",
      language: "pt_BR",
      category: "MARKETING",
      components: [
        { type: "HEADER", format: "IMAGE", example: { header_handle: [linkAssinado(`${OUTRA_ORG}/templates/segredo.png`)] } },
        { type: "BODY", text: "Oi" },
      ],
    });
    expect(res.status).toBe(422);
    const j = await res.json();
    expect(j.error.details.campo).toBe("cabecalho");
    expect(spy).not.toHaveBeenCalled();
    expect(h.sync).not.toHaveBeenCalled();
  });
});

function requisicaoDeArquivo(url: string, bytes: Uint8Array, nome: string, tipo: string) {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], nome, { type: tipo }));
  const req = new NextRequest(url, { method: "POST" });
  req.formData = async () => form;
  return req;
}

describe("upload do arquivo do cabeçalho", () => {
  it("⭐ a rota OFICIAL aceita PDF e grava em {org}/templates/*.pdf", async () => {
    const res = await POST_MIDIA_OFICIAL(
      requisicaoDeArquivo("http://localhost/api/v1/channels/templates/media", PDF, "tabela.pdf", "application/pdf"),
    );
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.data.path).toMatch(new RegExp(`^${ORG}/templates/[0-9a-f-]+\\.pdf$`));
    expect(h.subidos).toEqual([{ caminho: j.data.path, tipo: "application/pdf" }]);
  });

  it("PDF falso (rótulo mente) é 415 na rota oficial", async () => {
    const res = await POST_MIDIA_OFICIAL(
      requisicaoDeArquivo("http://localhost/api/v1/channels/templates/media", PNG, "x.pdf", "application/pdf"),
    );
    expect(res.status).toBe(415);
    expect(h.subidos).toEqual([]);
  });

  it("⭐ a rota do PARCEIRO continua só imagem (PDF é 415)", async () => {
    const res = await POST_MIDIA_PARCEIRO(
      requisicaoDeArquivo("http://localhost/api/v1/channels/partner/templates/media", PDF, "t.pdf", "application/pdf"),
    );
    expect(res.status).toBe(415);
    expect(h.subidos).toEqual([]);
  });

  it("imagem PNG continua subindo nas duas rotas", async () => {
    for (const [rota, url] of [
      [POST_MIDIA_OFICIAL, "http://localhost/api/v1/channels/templates/media"],
      [POST_MIDIA_PARCEIRO, "http://localhost/api/v1/channels/partner/templates/media"],
    ] as const) {
      const res = await rota(requisicaoDeArquivo(url, PNG, "f.png", "image/png"));
      expect(res.status).toBe(200);
    }
    expect(h.subidos.map((s) => s.tipo)).toEqual(["image/png", "image/png"]);
  });
});

describe("montarComponents — o formato segue o arquivo", () => {
  it("link de PDF vira DOCUMENT; imagem segue IMAGE", async () => {
    const { montarComponents } = await import("@/lib/channels/template-conteudo");
    const pdf = montarComponents({ body: "Oi", exemplos: [], cabecalho: { midiaUrl: linkAssinado(`${ORG}/templates/t.pdf`) } });
    const img = montarComponents({ body: "Oi", exemplos: [], cabecalho: { midiaUrl: linkAssinado(`${ORG}/templates/f.png`) } });
    expect((pdf[0] as { format: string }).format).toBe("DOCUMENT");
    expect((img[0] as { format: string }).format).toBe("IMAGE");
  });
});
