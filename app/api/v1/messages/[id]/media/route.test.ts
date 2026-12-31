/**
 * GET /api/v1/messages/{id}/media?baixar=1 — o nome original ao BAIXAR (#2613).
 *
 * O relato da issue fecha com um critério que o PR anterior deixou declarado
 * como "não verificado": *"Avaliar o fluxo de nomeação do arquivo ao baixar,
 * preservando o nome original quando disponível"*. Até aqui o cartão mostrava
 * `Relatorio_Vendas_Outubro.xlsx` mas o arquivo salvo pelo navegador chegava
 * como `{uuid}.xlsx` — o nome existia no banco e morria na última etapa.
 *
 * O que este arquivo mede, e por quê:
 *
 *  (A) `?baixar=1` + nome guardado → a URL assinada sai com `download`, que é
 *      o que faz o Storage responder `Content-Disposition: attachment` com o
 *      nome. Sem o terceiro argumento, o Storage devolve o basename canônico.
 *  (B) `?baixar=1` SEM nome guardado → a rota dá um nome com tipo, data, hora
 *      e o começo do id (`nomeParaBaixar`), e o arquivo é BAIXADO. Até
 *      09/11/2026 este item dizia o contrário ("nenhum nome é inventado"), e era
 *      por isso que a foto não tinha download: a API oficial só manda nome em
 *      documento, e sem nome o navegador abria a foto em vez de salvá-la.
 *      O que continua valendo: o rótulo da TELA não ganha nome inventado —
 *      isto é só o nome do arquivo salvo.
 *  (C) sem `?baixar=1` → a rota segue 302 como sempre: o cartão abre o PDF em
 *      aba nova, e o preview não é sequestrado pelo download.
 *  (D) janela do worker (bytes ainda não persistidos) → o proxy devolve
 *      `Content-Disposition` com `filename` (fallback ASCII) e `filename*`
 *      (RFC 5987), que é o único par que nomeia acento corretamente.
 *
 * O caminho de produção é o da rota: `createClient` → RLS → `maybeSingle`, e
 * `createAdminClient` → `storage.from(bucket).createSignedUrl`. Só o adapter
 * do canal é dublado em (D) — ele é quem busca os bytes.
 */
import { NextRequest } from "next/server";
import { createClient as criarClienteDoSdk } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Channels from "@/lib/channels";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ orgAtivaDaApi: vi.fn() }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/messaging/media/voice-transcode", () => ({
  ConversorOcupado: class extends Error {},
  TETO_REPRODUCAO_BYTES: 1024,
  paraReproducaoAac: vi.fn(),
}));
vi.mock("@/lib/channels", async () => {
  const actual = await vi.importActual<typeof Channels>("@/lib/channels");
  return {
    ...actual,
    getAdapter: vi.fn(),
    // O ref da sessão é só o endereço do canal; o adapter é quem busca os bytes.
    resolveSessionRef: vi.fn(() => ({ provider: actual.DEFAULT_CHANNEL_PROVIDER, sessionName: "sessao-de-teste" })),
  };
});

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { orgAtivaDaApi } from "@/lib/auth/require-role";
import { loadAuthUser } from "@/lib/auth/server";
import { DEFAULT_CHANNEL_PROVIDER, getAdapter } from "@/lib/channels";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { GET } from "./route";

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const MENSAGEM = "55555555-5555-4555-8555-555555555555";
const SESSAO = "66666666-6666-4666-8666-666666666666";
const NOME = "Relatorio_Vendas_Outubro.xlsx";

type Linha = {
  id: string;
  organization_id: string;
  conversation_id?: string;
  media_url: string | null;
  media_mime: string | null;
  media_size_bytes: number | null;
  media_storage_path: string | null;
  metadata: Record<string, unknown> | null;
  channel_session_id: string | null;
  direction: string;
  sent_via: string;
  sent_at?: string | null;
};

/** O que foi pedido ao Storage — o único lugar onde o nome pode virar download. */
const ASSINATURAS: Array<{ bucket: string; path: string; ttl: number; opcoes?: unknown }> = [];

let MENSAGENS: Linha[] = [];
/** Tipo guardado no objeto do Storage; `null` = o mesmo da linha. */
let TIPO_DO_OBJETO: string | null = null;

function linha(over: Partial<Linha> = {}): Linha {
  return {
    id: MENSAGEM,
    organization_id: ORG_ID,
    conversation_id: CONVERSA,
    media_url: null,
    media_mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    media_size_bytes: 2048,
    media_storage_path: `${ORG_ID}/conv/${MENSAGEM}.xlsx`,
    metadata: null,
    channel_session_id: SESSAO,
    direction: "inbound",
    sent_via: "external_device",
    ...over,
  };
}

/** A conversa da mensagem, ao alcance de quem pede. */
const CONVERSA = "88888888-8888-4888-8888-888888888888";

function consultaDeMensagens(tabela: string) {
  const filtros: Array<[string, unknown]> = [];
  const q = {
    select: () => q,
    eq: (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return q;
    },
    maybeSingle: async () => ({
      data:
        [...(tabela === "conversations" ? [{ id: CONVERSA, organization_id: ORG_ID }] : MENSAGENS)].find((m) =>
          filtros.every(
            ([c, v]) => (m as unknown as Record<string, unknown>)[c] === v,
          ),
        ) ?? null,
      error: null,
    }),
  };
  return q;
}

function adminFake() {
  const sessao = {
    select: () => sessao,
    eq: () => sessao,
    maybeSingle: async () => ({ data: { provider: DEFAULT_CHANNEL_PROVIDER }, error: null }),
  };
  return {
    from: () => sessao,
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string, ttl: number, opcoes?: unknown) => {
          ASSINATURAS.push({ bucket, path, ttl, opcoes });
          return {
            data: { signedUrl: `https://storage.test/signed/${path}?token=t` },
            error: null,
          };
        },
        // O objeto guardado tem o tipo da linha, salvo quando o teste diz outro.
        info: async () => ({
          data: { contentType: TIPO_DO_OBJETO ?? MENSAGENS[0]?.media_mime ?? undefined },
          error: null,
        }),
      }),
    },
  };
}

function url(consulta = ""): string {
  return `http://localhost/api/v1/messages/${MENSAGEM}/media${consulta}`;
}

const PARAMS = { params: Promise.resolve({ id: MENSAGEM }) };

beforeEach(() => {
  ASSINATURAS.length = 0;
  MENSAGENS = [];
  TIPO_DO_OBJETO = null;
  vi.mocked(createAdminClient).mockReturnValue(adminFake() as never);
  vi.mocked(createClient).mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }) },
    from: (tabela: string) => consultaDeMensagens(tabela),
  } as never);
  vi.mocked(loadAuthUser).mockResolvedValue({ id: USER_ID, idioma: "pt-BR" } as never);
  vi.mocked(orgAtivaDaApi).mockResolvedValue({
    ok: true,
    org: { orgId: ORG_ID, name: "Org", role: "agent" },
  } as never);
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, limit: 30, count: 1 } as never);
});

describe("?baixar=1 com nome original guardado", () => {
  it("assina com `download` = nome original, para o arquivo chegar nomeado", async () => {
    MENSAGENS = [linha({ metadata: { media_filename: NOME } })];

    const res = await GET(new NextRequest(url("?baixar=1")), PARAMS);

    expect(res.status).toBe(302);
    expect(ASSINATURAS).toHaveLength(1);
    expect(ASSINATURAS[0]).toMatchObject({ bucket: "whatsapp-media", ttl: 3600 });
    expect(ASSINATURAS[0]?.opcoes).toEqual({ download: NOME });
  });

  it("nome com acento e espaço chega inteiro ao Storage", async () => {
    MENSAGENS = [
      linha({
        media_mime: "application/pdf",
        media_storage_path: `${ORG_ID}/conv/${MENSAGEM}.pdf`,
        metadata: { media_filename: "Orçamento Ação 2026.pdf" },
      }),
    ];

    await GET(new NextRequest(url("?baixar=1")), PARAMS);

    expect(ASSINATURAS[0]?.opcoes).toEqual({ download: "Orçamento Ação 2026.pdf" });
  });
});

describe("?baixar=1 sem nome original", () => {
  it("[DISCRIMINA] a FOTO (a API oficial não manda nome) é baixada com nome de tipo, data e hora", async () => {
    MENSAGENS = [
      linha({
        metadata: null,
        media_mime: "image/jpeg",
        media_storage_path: `${ORG_ID}/conv/${MENSAGEM}.jpg`,
        sent_at: "2026-11-09T17:14:30.000Z",
      }),
    ];

    const res = await GET(new NextRequest(url("?baixar=1")), PARAMS);

    expect(res.status).toBe(302);
    // O dublê não tem `organizations.timezone`: vale o fuso padrão do produto
    // (America/Sao_Paulo), que é 14h14 para 17h14 UTC.
    expect(ASSINATURAS[0]?.opcoes).toEqual({ download: "foto-2026-11-09-14h14-555555.jpg" });
  });

  it("documento antigo sem nome guardado também é baixado, como `arquivo-…`", async () => {
    MENSAGENS = [linha({ metadata: { raw_type: "document" } })];

    await GET(new NextRequest(url("?baixar=1")), PARAMS);

    expect(ASSINATURAS[0]?.opcoes).toEqual({ download: "arquivo-555555.xlsx" });
  });
});

describe("sem ?baixar=1", () => {
  it("segue 302 sem `download`: o cartão abre o PDF em vez de baixá-lo", async () => {
    MENSAGENS = [
      linha({
        media_mime: "application/pdf",
        media_storage_path: `${ORG_ID}/conv/${MENSAGEM}.pdf`,
        metadata: { media_filename: "Orcamento.pdf" },
      }),
    ];

    const res = await GET(new NextRequest(url()), PARAMS);

    expect(res.status).toBe(302);
    expect(ASSINATURAS[0]?.opcoes).toBeUndefined();
  });

  it("a foto PNG também abre na aba", async () => {
    MENSAGENS = [linha({ media_mime: "image/png", media_storage_path: `${ORG_ID}/conv/${MENSAGEM}.png` })];

    await GET(new NextRequest(url()), PARAMS);

    expect(ASSINATURAS[0]?.opcoes).toBeUndefined();
  });

  it("[DISCRIMINA] linha diz png, objeto guardado é de outro tipo: baixado mesmo sem ?baixar=1", async () => {
    MENSAGENS = [linha({ media_mime: "image/png", metadata: { media_filename: "anexo.png" } })];
    TIPO_DO_OBJETO = "text/html";

    const res = await GET(new NextRequest(url()), PARAMS);

    // A divergência só aparece na consulta ao objeto, depois de a rota decidir
    // o nome: o Storage nomeia o download pelo caminho.
    expect(res.status).toBe(302);
    expect(ASSINATURAS[0]?.opcoes).toEqual({ download: true });
  });

  it.each(["image/svg+xml", "application/xml", "text/xml", null])(
    "[DISCRIMINA] tipo %j fora da lista é baixado mesmo sem ?baixar=1, com o nome do botão",
    async (mime) => {
      MENSAGENS = [linha({ media_mime: mime, metadata: { media_filename: "anexo.svg" } })];

      const res = await GET(new NextRequest(url()), PARAMS);

      expect(res.status).toBe(302);
      expect(ASSINATURAS[0]?.opcoes).toEqual({ download: "anexo.svg" });
    },
  );
});

describe("janela do worker (bytes ainda no canal)", () => {
  function semBytes(
    metadata: Record<string, unknown>,
    mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    mimeDoCanal = mime,
  ) {
    MENSAGENS = [
      linha({
        media_storage_path: null,
        media_url: "https://canal.test/media/abc",
        media_mime: mime,
        metadata,
      }),
    ];
    vi.mocked(getAdapter).mockReturnValue({
      fetchInboundMedia: async () => ({ buffer: Buffer.from("bytes-de-teste"), mime: mimeDoCanal }),
    } as never);
  }

  it("devolve Content-Disposition com filename e filename* (RFC 5987)", async () => {
    semBytes({ media_filename: "Relatório Ção.xlsx" });

    const res = await GET(new NextRequest(url("?baixar=1")), PARAMS);

    expect(res.status).toBe(200);
    const cd = res.headers.get("content-disposition") ?? "";
    expect(cd.startsWith("attachment;")).toBe(true);
    expect(cd).toContain('filename="Relatorio Cao.xlsx"');
    expect(cd).toContain(`filename*=UTF-8''${encodeURIComponent("Relatório Ção.xlsx")}`);
  });

  it("sem nome original, o proxy também manda baixar, com o nome montado", async () => {
    semBytes({ raw_type: "document" });

    const res = await GET(new NextRequest(url("?baixar=1")), PARAMS);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain('filename="arquivo-555555.xlsx"');
  });

  it("sem ?baixar=1, o proxy segue sem Content-Disposition (o preview não vira download)", async () => {
    semBytes({ media_filename: "Orçamento.pdf" }, "application/pdf");

    const res = await GET(new NextRequest(url()), PARAMS);

    expect(res.headers.get("content-disposition")).toBeNull();
  });

  it("[DISCRIMINA] sem ?baixar=1, tipo fora da lista sai do proxy como anexo", async () => {
    semBytes({ media_filename: "anexo.svg" }, "image/svg+xml");

    const res = await GET(new NextRequest(url()), PARAMS);

    expect(res.headers.get("content-disposition")).toContain('attachment; filename="anexo.svg"');
  });

  it("[DISCRIMINA] o tipo que o CANAL devolve também conta: linha diz png, canal entrega svg", async () => {
    semBytes({}, "image/png", "image/svg+xml");

    const res = await GET(new NextRequest(url()), PARAMS);

    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });
});

describe("o nome atravessa o SDK instalado sem codificação duplicada", () => {
  const caminho = `${ORG_ID}/conv/${MENSAGEM}.xlsx`;
  const token = "token_ficticio.A-B_C.123";

  // Transporte sintético, SDK real do lockfile: nenhuma rede ou Storage real.
  // O E2E continua responsável pelos bytes e cabeçalhos do servidor real.
  const sdk = criarClienteDoSdk("https://storage.test", "chave-ficticia", {
    auth: { persistSession: false, autoRefreshToken: false, storageKey: "sdk-rota-media-teste" },
    global: {
      // `object/info` devolve o tipo guardado do objeto; o resto é a assinatura.
      fetch: async (alvo: string | URL | Request) =>
        String(alvo instanceof Request ? alvo.url : alvo).includes("/object/info/")
          ? Response.json({ name: caminho, content_type: "application/pdf" })
          : Response.json({ signedURL: `/object/sign/whatsapp-media/${caminho}?token=${token}` }),
    },
  });

  function usarSdkReal(metadata: Record<string, unknown> | null, mime?: string) {
    vi.mocked(createAdminClient).mockReturnValue({ storage: sdk.storage } as never);
    MENSAGENS = [linha({ media_storage_path: caminho, metadata, ...(mime ? { media_mime: mime } : {}) })];
  }

  it.each(["arquivo.xlsx", "Relatório sintético.xlsx", "Planilha [100%] + final.xlsx"])(
    "o parâmetro download decodifica para o nome original %s",
    async (nome) => {
      usarSdkReal({ media_filename: nome });
      const res = await GET(new NextRequest(url("?baixar=1")), PARAMS);
      expect(res.status).toBe(302);
      const destino = new URL(res.headers.get("location")!);
      expect(destino.searchParams.get("download")).toBe(nome);
      expect(destino.searchParams.get("token")).toBe(token);
      expect(destino.pathname).toBe(`/storage/v1/object/sign/whatsapp-media/${caminho}`);
    },
  );

  it("preview com nome conhecido continua sem parâmetro download", async () => {
    usarSdkReal({ media_filename: "Relatório sintético.pdf" }, "application/pdf");
    const res = await GET(new NextRequest(url()), PARAMS);
    const destino = new URL(res.headers.get("location")!);
    expect(destino.searchParams.has("download")).toBe(false);
    expect(destino.searchParams.get("token")).toBe(token);
  });

  it("download sem nome sai com o nome montado, pelo SDK de verdade", async () => {
    usarSdkReal(null);
    const res = await GET(new NextRequest(url("?baixar=1")), PARAMS);
    expect(new URL(res.headers.get("location")!).searchParams.get("download")).toBe("arquivo-555555.xlsx");
  });
});

describe("mídia compartilhada do próprio Storage (campanha, prospecção, follow-up, template, proposta)", () => {
  const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
  const base = env.NEXT_PUBLIC_SUPABASE_URL;

  it.each([
    [
      "campanha",
      "whatsapp-media",
      `${ORG_ID}/campaigns/11111111-1111-4111-8111-111111111111.png`,
      "image/png",
    ],
    [
      "prospecção",
      "whatsapp-media",
      `${ORG_ID}/prospecting/11111111-1111-4111-8111-111111111111.jpg`,
      "image/jpeg",
    ],
    [
      "resposta rápida",
      "whatsapp-media",
      `${ORG_ID}/templates/tpl-1/11111111-1111-4111-8111-111111111111.pdf`,
      "application/pdf",
    ],
  ])("reassina %s expirada direto no Storage e devolve 302", async (_nome, bucket, path, mime) => {
    MENSAGENS = [
      linha({
        direction: "outbound",
        sent_via: "automation",
        media_storage_path: null,
        media_url: `${base}/storage/v1/object/sign/${bucket}/${path}?token=expirado`,
        media_mime: mime,
      }),
    ];

    const res = await GET(new NextRequest(url()), PARAMS);

    expect(res.status).toBe(302);
    expect(ASSINATURAS).toHaveLength(1);
    expect(ASSINATURAS[0]).toMatchObject({ bucket, path });
  });

  /** O Storage de verdade não acha em `whatsapp-media` o PDF que mora em `propostas`. */
  function storageSemOPdfNaMidia() {
    const admin = adminFake();
    vi.mocked(createAdminClient).mockReturnValue({
      ...admin,
      storage: {
        from: (bucket: string) =>
          bucket === "propostas"
            ? admin.storage.from(bucket)
            : { createSignedUrl: async () => ({ data: null, error: { message: "Object not found" } }) },
      },
    } as never);
  }

  function linhaDaProposta(media_storage_path: string | null): Linha {
    return linha({
      direction: "outbound",
      sent_via: "user",
      media_storage_path,
      media_url: `${base}/storage/v1/object/sign/propostas/${ORG_ID}/prop-1.pdf?token=expirado`,
      media_mime: "application/pdf",
    });
  }

  it("reassina a proposta expirada quando a mensagem guarda o mesmo arquivo", async () => {
    storageSemOPdfNaMidia();
    MENSAGENS = [linhaDaProposta(`${ORG_ID}/prop-1.pdf`)];

    const res = await GET(new NextRequest(url()), PARAMS);

    expect(res.status).toBe(302);
    expect(ASSINATURAS).toHaveLength(1);
    expect(ASSINATURAS[0]).toMatchObject({ bucket: "propostas", path: `${ORG_ID}/prop-1.pdf` });
  });

  it.each(["", "?baixar=1"])("abrir a proposta não grava erro de assinatura no log (%s)", async (consulta) => {
    const erroNoLog = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      storageSemOPdfNaMidia();
      MENSAGENS = [linhaDaProposta(`${ORG_ID}/prop-1.pdf`)];

      const res = await GET(new NextRequest(url(consulta)), PARAMS);

      expect(res.status).toBe(302);
      expect(ASSINATURAS.map((a) => a.bucket)).toEqual(["propostas"]);
      expect(erroNoLog).not.toHaveBeenCalled();
    } finally {
      erroNoLog.mockRestore();
    }
  });

  it.each([
    ["mídia da conversa", () => linha()],
    ["proposta que sumiu do próprio bucket", () => linhaDaProposta(`${ORG_ID}/prop-1.pdf`)],
  ] as Array<[string, () => Linha]>)("falha de verdade ao assinar vai para o log, uma vez: %s", async (_nome, montar) => {
    const erroNoLog = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      vi.mocked(createAdminClient).mockReturnValue({
        ...adminFake(),
        storage: {
          from: () => ({
            createSignedUrl: async () => ({ data: null, error: { message: "Object not found" } }),
          }),
        },
      } as never);
      MENSAGENS = [montar()];

      const res = await GET(new NextRequest(url()), PARAMS);

      expect(res.status).toBe(404);
      expect(erroNoLog).toHaveBeenCalledExactlyOnceWith(
        "messages.media.sign_failed",
        expect.objectContaining({ message_id: MENSAGEM }),
      );
    } finally {
      erroNoLog.mockRestore();
    }
  });

  it.each([
    ["proposta sem arquivo gravado na mensagem", () => linhaDaProposta(null)],
    ["proposta com outro arquivo gravado na mensagem", () => linhaDaProposta(`${ORG_ID}/prop-2.pdf`)],
    ...(["campaigns/a.png", "prospecting/a.png", "followups/a.png", "templates/tpl-1/a.png"] as const).flatMap(
      (arquivo) =>
        (["user", "system"] as const).map(
          (sent_via) =>
            [
              `${arquivo} em mensagem de origem ${sent_via}`,
              () =>
                linha({
                  direction: "outbound",
                  sent_via,
                  media_storage_path: null,
                  media_url: `${base}/storage/v1/object/sign/whatsapp-media/${ORG_ID}/${arquivo}?token=expirado`,
                  media_mime: "image/png",
                }),
            ] as [string, () => Linha],
        ),
    ),
  ] as Array<[string, () => Linha]>)("assina só o arquivo gravado na mensagem: %s", async (_nome, montar) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("sem rede"));
    try {
      storageSemOPdfNaMidia();
      MENSAGENS = [montar()];

      const res = await GET(new NextRequest(url()), PARAMS);

      expect(res.status).toBe(502);
      expect(ASSINATURAS).toHaveLength(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("reassina campanha com ?baixar=1 preservando a extensão do caminho", async () => {
    const path = `${ORG_ID}/campaigns/11111111-1111-4111-8111-111111111111.png`;
    MENSAGENS = [
      linha({
        direction: "outbound",
        sent_via: "automation",
        media_storage_path: null,
        media_url: `${base}/storage/v1/object/sign/whatsapp-media/${path}?token=expirado`,
        media_mime: "image/png",
      }),
    ];

    const res = await GET(new NextRequest(url("?baixar=1")), PARAMS);

    expect(res.status).toBe(302);
    expect(ASSINATURAS[0]).toMatchObject({
      bucket: "whatsapp-media",
      path,
      opcoes: { download: "foto-555555.png" },
    });
  });

  it("não reassina URL apontando para outra org ou para pasta de conversa", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("sem rede"));
    try {
      for (const ruim of [
        `${base}/storage/v1/object/sign/whatsapp-media/${OUTRA_ORG}/campaigns/x.png?token=t`,
        `${base}/storage/v1/object/sign/whatsapp-media/${ORG_ID}/${CONVERSA}/x.png?token=t`,
      ]) {
        ASSINATURAS.length = 0;
        MENSAGENS = [
          linha({
            direction: "outbound",
            sent_via: "automation",
            media_storage_path: null,
            media_url: ruim,
            media_mime: "image/png",
          }),
        ];

        const res = await GET(new NextRequest(url()), PARAMS);

        expect(res.status).toBe(502);
        expect(ASSINATURAS).toHaveLength(0);
      }
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("devolve 404 sem baixar a URL expirada quando o objeto compartilhado não está mais no Storage", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      vi.mocked(createAdminClient).mockReturnValue({
        storage: {
          from: () => ({
            createSignedUrl: async () => ({ data: null, error: { message: "Object not found" } }),
          }),
        },
      } as never);
      MENSAGENS = [
        linha({
          direction: "outbound",
          sent_via: "automation",
          media_storage_path: null,
          media_url: `${base}/storage/v1/object/sign/whatsapp-media/${ORG_ID}/campaigns/sumiu.png?token=expirado`,
          media_mime: "image/png",
        }),
      ];

      const res = await GET(new NextRequest(url()), PARAMS);

      expect(res.status).toBe(404);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
