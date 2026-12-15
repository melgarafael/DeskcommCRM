import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as Sessao from "@/lib/channels/meta/session";

/**
 * MODELO COM IMAGEM NO CABEÇALHO, PELO CANAL OFICIAL DIRETO (#6177, item 1).
 *
 * ─── O que estava quebrado ───────────────────────────────────────────────────
 *
 * A tela sobe a imagem para o NOSSO storage e recebe um link assinado. Esse link
 * ia, cru, em `example.header_handle` para `POST /{waba}/message_templates`. Na
 * Graph API direta esse campo pede o identificador do Resumable Upload
 * (`POST /{app_id}/uploads` + `POST /{upload_id}`), não um link — e a Meta
 * respondia `#100 Invalid parameter` para todo modelo com imagem.
 *
 * E o motivo útil se perdia: a Meta põe o porquê em `error_user_title` /
 * `error_user_msg`, e o cliente guardava só `error.message` ("Invalid
 * parameter").
 *
 * ─── O que este arquivo prova ────────────────────────────────────────────────
 *
 * 1. criar com imagem: o arquivo é lido do storage PELO CAMINHO (da própria
 *    organização), sobe pelo Resumable Upload com o token da sessão, e o
 *    payload leva o HANDLE — não o link;
 * 2. caminho de OUTRA organização no link não é lido nem enviado;
 * 3. a recusa da Meta chega ao `details.motivo` com o `error_user_msg`;
 * 4. CONTROLE: o canal Graph-compatível de parceiro continua mandando o link.
 *
 * Medir: `pnpm exec vitest run tests/unit/modelo-oficial-imagem-vai-como-handle.test.ts`
 */
const h = vi.hoisted(() => ({
  sessao: vi.fn(),
  creds: vi.fn(),
  credsParceiro: vi.fn(),
  sync: vi.fn(),
  baixados: [] as string[],
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "org-a" }, user: { id: "u-1", idioma: "pt-BR" } }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/channels/meta/template-sync", () => ({ syncTemplates: h.sync }));
vi.mock("@/lib/channels/meta/session", async (original) => ({
  ...(await original<typeof Sessao>()),
  metaSessionForOrg: h.sessao,
  metaWabaDoNumero: async () => "WABA-A",
}));
vi.mock("@/lib/channels/meta/credentials", () => ({ resolveMetaCreds: h.creds }));
vi.mock("@/lib/channels/graph-parceiro/credentials", () => ({
  resolveGraphPartnerCreds: h.credsParceiro,
  graphPartnerGraphBase: () => "https://cloud.do-parceiro.test/v1",
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: {
      from: (bucket: string) => ({
        download: async (caminho: string) => {
          h.baixados.push(`${bucket}/${caminho}`);
          return { data: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], { type: "image/png" }), error: null };
        },
      }),
    },
  }),
}));

import { POST } from "@/app/api/v1/channels/templates/route";
import { graphPartnerTemplateOps } from "@/lib/channels/graph-parceiro/templates";

const UUID = "0b4c1f9e-3c1a-4b8e-9d7a-2f1e5c6b7a80";
const linkAssinado = (org: string) =>
  `https://supabase.crm.test/storage/v1/object/sign/whatsapp-media/${org}/templates/${UUID}.png?token=abc.def`;

const componentes = (link: string) => [
  { type: "HEADER", format: "IMAGE", example: { header_handle: [link] } },
  { type: "BODY", text: "Chegou a nova coleção" },
];

const criar = (components: unknown[]) =>
  POST(
    new NextRequest("https://crm.test/api/v1/channels/templates", {
      method: "POST",
      body: JSON.stringify({
        acao: "criar",
        name: "teste_cabecalho_img",
        language: "pt_BR",
        category: "MARKETING",
        components,
      }),
    }),
  );

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A Graph de mentira: responde pelo caminho e registra o que saiu. */
function grafo(respostaDaCriacao: Response = json({ id: "tpl-1", status: "PENDING" })) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = String(entrada);
    if (url.endsWith("/app")) return json({ id: "APP-1", name: "app" });
    if (url.includes("/APP-1/uploads?")) return json({ id: "upload:MTphdHRh?sig=ARZ" });
    if (url.includes("/upload:MTphdHRh?sig=ARZ")) return json({ h: "4::aGFuZGxlLWRhLW1ldGE=" });
    if (url.includes("/message_templates") && init?.method === "POST") return respostaDaCriacao;
    return json({ error: { message: `rota inesperada ${url}` } }, 404);
  });
}

function chamadas(spy: ReturnType<typeof grafo>) {
  return spy.mock.calls.map(([u, init]) => ({
    url: String(u),
    init: (init ?? {}) as RequestInit,
    headers: ((init ?? {}) as RequestInit).headers as Record<string, string> | undefined,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.baixados = [];
  h.sessao.mockResolvedValue({ id: "sess-a", organizationId: "org-a", wabaId: "WABA-A", phoneNumberId: "PN-A" });
  h.creds.mockResolvedValue({ phoneNumberId: "PN-A", token: "token-da-sessao", graphVersion: "v22.0", source: "session" });
  h.sync.mockResolvedValue({ inserted: 1, updated: 0, unchanged: 0, disabled: 0 });
  h.credsParceiro.mockResolvedValue({
    channelSessionId: "sess-parceiro",
    phoneNumberId: "PN-P",
    wabaId: "WABA-P",
    token: "sk_live_do_parceiro",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("canal oficial direto — modelo com imagem no cabeçalho (#6177)", () => {
  it("⭐ o payload leva o HANDLE do Resumable Upload, não o link do storage", async () => {
    const spy = grafo();
    const res = await criar(componentes(linkAssinado("org-a")));
    expect(res.status).toBe(200);

    // O arquivo saiu do NOSSO storage pelo caminho — nenhuma URL vinda do
    // cliente foi buscada.
    expect(h.baixados).toEqual([`whatsapp-media/org-a/templates/${UUID}.png`]);
    const cs = chamadas(spy);
    expect(cs.some((c) => c.url.includes("supabase.crm.test"))).toBe(false);

    // A sessão de upload nasce no app DO TOKEN, com tamanho e tipo do arquivo.
    const sessao = cs.find((c) => c.url.includes("/APP-1/uploads?"))!;
    expect(sessao.url).toContain("graph.facebook.com");
    expect(sessao.url).toContain("file_length=7");
    expect(sessao.url).toContain("file_type=image%2Fpng");
    expect(sessao.headers?.Authorization).toBe("Bearer token-da-sessao");

    // Os bytes vão com `OAuth` e `file_offset: 0`, como o contrato pede.
    const envio = cs.find((c) => c.url.includes("/upload:MTphdHRh?sig=ARZ"))!;
    expect(envio.headers?.Authorization).toBe("OAuth token-da-sessao");
    expect(envio.headers?.file_offset).toBe("0");

    const criacao = cs.find((c) => c.url.includes("/WABA-A/message_templates"))!;
    const corpo = JSON.parse(String(criacao.init.body)) as { components: { type: string; example?: unknown }[] };
    expect(corpo.components[0]).toEqual({
      type: "HEADER",
      format: "IMAGE",
      example: { header_handle: ["4::aGFuZGxlLWRhLW1ldGE="] },
    });
    // O resto da definição não muda.
    expect(corpo.components[1]).toEqual({ type: "BODY", text: "Chegou a nova coleção" });
  });

  it("⭐ link com caminho de OUTRA organização não é lido nem enviado à Meta", async () => {
    const spy = grafo();
    const res = await criar(componentes(linkAssinado("org-b")));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(h.baixados).toEqual([]);
    expect(chamadas(spy).some((c) => c.url.includes("/message_templates"))).toBe(false);
  });

  it("⭐ a recusa da Meta chega com o `error_user_msg` em `details.motivo`", async () => {
    grafo(
      json(
        {
          error: {
            message: "Invalid parameter",
            type: "OAuthException",
            code: 100,
            error_subcode: 2388273,
            error_user_title: "Nome do modelo inválido",
            error_user_msg: "Use só letras minúsculas, números e sublinhado.",
          },
        },
        400,
      ),
    );
    const res = await criar(componentes(linkAssinado("org-a")));
    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { details: { codigo: string; motivo: string } } };
    expect(corpo.error.details.codigo).toBe("100");
    expect(corpo.error.details.motivo).toContain("Use só letras minúsculas, números e sublinhado.");
    expect(corpo.error.details.motivo).toContain("Nome do modelo inválido");
  });

  it("CONTROLE: o parceiro Graph-compatível continua mandando o link como veio", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ id: "tpl-p", status: "PENDING" }));
    const link = linkAssinado("org-a");
    await graphPartnerTemplateOps.create({
      organizationId: "org-a",
      sessionRef: "PN-P",
      draft: { name: "x", language: "pt_BR", category: "MARKETING", components: componentes(link) },
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(h.baixados).toEqual([]);
    const corpo = JSON.parse(String((spy.mock.calls[0]![1] as RequestInit).body)) as {
      components: { example?: { header_handle?: string[] } }[];
    };
    expect(corpo.components[0]!.example!.header_handle).toEqual([link]);
  });
});
