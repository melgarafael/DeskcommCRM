/**
 * POST /api/v1/ai/followup-flows/midia — o arquivo do PASSO do follow-up
 * (#5277, item 1).
 *
 * O passo já mandava mídia com legenda desde a #2734/#2972; o que faltava era a
 * PORTA: o campo da tela era uma URL, e quem não tinha o arquivo publicado em
 * algum lugar não configurava o passo.
 *
 * O que estes casos fixam, e por quê:
 *
 *  (a) um PNG válido sobe para `{org}/followups/<uuid>.png` no bucket
 *      `whatsapp-media` e volta com o caminho que o grafo guarda — o mesmo
 *      caminho que o envio assina (`resolverMidiaDoPasso`);
 *  (b) imagem acima de 5 MB é recusada ANTES do upload, com 413 e o motivo da
 *      régua única — nada chega ao Storage;
 *  (c) `.webm` (ou qualquer arquivo que a régua do envio não identifica) é 415;
 *  (d) sem arquivo é 422, e `manager` é exigido: o upload não é mais permissivo
 *      que a tela que ele serve;
 *  (e) o GET de prévia assina o arquivo JÁ gravado e recusa caminho de outra
 *      organização — a posse é conferida na leitura, não só na escrita.
 *
 * O corpo multipart é montado À MÃO, como em
 * `app/api/v1/prospecting/arquivo/route.test.ts`: `FormData` do jsdom passado
 * como `body` de um `NextRequest` é serializado como a string "undefined" pelo
 * undici, e o teste mediria o ambiente em vez da rota.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const { POST, GET } = await import("@/app/api/v1/ai/followup-flows/midia/route");

const ORG = "0b110000-0000-4000-8000-000000000001";
const OUTRA_ORG = "0b110000-0000-4000-8000-0000000000ff";
const CAMINHO = "/api/v1/ai/followup-flows/midia";
const B = "----midiadopasso5277";
const MB = 1024 * 1024;

interface Upload {
  bucket: string;
  path: string;
  contentType: string;
}

let uploads: Upload[];
let assinaturas: string[];

function adminFalso() {
  return {
    storage: {
      from(bucket: string) {
        return {
          upload: async (path: string, _corpo: unknown, opcoes: { contentType: string }) => {
            uploads.push({ bucket, path, contentType: opcoes.contentType });
            return { data: { path }, error: null };
          },
          createSignedUrl: async (path: string) => {
            assinaturas.push(path);
            return { data: { signedUrl: `https://storage.exemplo/${path}?assinado=1` }, error: null };
          },
        };
      },
    },
  };
}

const TEXTO = new TextEncoder();

function concat(partes: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = partes.reduce((n, p) => n + p.length, 0);
  const bytes = new Uint8Array(total);
  let cursor = 0;
  for (const parte of partes) {
    bytes.set(parte, cursor);
    cursor += parte.length;
  }
  return bytes;
}

function corpoMultipart(
  arquivo: { nome: string; tipo: string; bytes: Uint8Array } | null,
): Uint8Array<ArrayBuffer> {
  const partes: Uint8Array[] = [];
  if (arquivo) {
    partes.push(
      TEXTO.encode(
        `--${B}\r\nContent-Disposition: form-data; name="file"; filename="${arquivo.nome}"\r\n` +
          `Content-Type: ${arquivo.tipo}\r\n\r\n`,
      ),
      arquivo.bytes,
      TEXTO.encode("\r\n"),
    );
  }
  partes.push(TEXTO.encode(`--${B}--\r\n`));
  return concat(partes);
}

async function requisicao(arquivo: Parameters<typeof corpoMultipart>[0]) {
  return pedidoComTamanho(`http://localhost${CAMINHO}`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${B}` },
    body: corpoMultipart(arquivo),
  });
}

/** Um PNG de `tamanho` bytes — o conteúdo não importa, MIME e tamanho sim. */
function png(tamanho: number): Uint8Array {
  const bytes = new Uint8Array(Math.max(tamanho, 8));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes;
}

async function corpo(response: Response): Promise<{ data?: Record<string, unknown>; error?: { code: string; message: string } }> {
  return (await response.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string } };
}

beforeEach(() => {
  uploads = [];
  assinaturas = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "user-1", idioma: "pt-BR" },
    org: { orgId: ORG },
  } as never);
  vi.mocked(createAdminClient).mockReturnValue(adminFalso() as never);
});

describe("POST /api/v1/ai/followup-flows/midia", () => {
  it("⭐ PNG válido: grava em {org}/followups/<uuid>.png e devolve o caminho do passo", async () => {
    const resposta = await POST(
      await requisicao({ nome: "oferta.png", tipo: "image/png", bytes: png(1024) }),
    );

    expect(resposta.status).toBe(201);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.bucket).toBe("whatsapp-media");
    expect(uploads[0]!.path).toMatch(new RegExp(`^${ORG}/followups/[0-9a-f-]{36}\\.png$`));
    expect(uploads[0]!.contentType).toBe("image/png");

    const json = await corpo(resposta);
    const midia = (json.data as { midia: { storage_path: string; media_mime: string; media_size_bytes: number } }).midia;
    expect(midia.storage_path).toBe(uploads[0]!.path);
    expect(midia.media_mime).toBe("image/png");
    expect(midia.media_size_bytes).toBe(1024);
    // A URL devolvida é só a prévia — assinada, curta, e nunca o que o passo guarda.
    expect((json.data as { url: string }).url).toContain("?assinado=1");
    expect((json.data as { nome: string }).nome).toBe("oferta.png");
  });

  it("PDF (documento) também entra: o passo aceita contrato, não só imagem", async () => {
    const resposta = await POST(
      await requisicao({ nome: "contrato.pdf", tipo: "application/pdf", bytes: TEXTO.encode("%PDF-1.7") }),
    );
    expect(resposta.status).toBe(201);
    expect(uploads[0]!.path).toMatch(/\.pdf$/);
    expect(uploads[0]!.contentType).toBe("application/pdf");
  });

  it("imagem acima de 5 MB: 413 ANTES do upload, com o motivo da régua", async () => {
    const resposta = await POST(
      await requisicao({ nome: "grande.png", tipo: "image/png", bytes: png(5 * MB + 1) }),
    );

    expect(resposta.status).toBe(413);
    const json = await corpo(resposta);
    expect(json.error?.message).toContain("5 MB");
    expect(uploads).toHaveLength(0);
  });

  it("tipo que o envio não identifica (.webm): 415 e nada no Storage", async () => {
    const resposta = await POST(
      await requisicao({ nome: "clipe.webm", tipo: "", bytes: new Uint8Array(64) }),
    );

    expect(resposta.status).toBe(415);
    expect(uploads).toHaveLength(0);
  });

  it.each([
    ["clipe.webm", "video/webm"],
    ["pagina.html", "text/html"],
    ["programa.exe", "application/x-msdownload"],
  ])("%s com o tipo que o navegador declara (%s): 415 — o envio não lê o tipo, lê a extensão", async (nome, tipo) => {
    const resposta = await POST(await requisicao({ nome, tipo, bytes: new Uint8Array(64) }));
    expect(resposta.status).toBe(415);
    expect(uploads).toHaveLength(0);
  });

  it("tipo declarado que contradiz a extensão: grava com o tipo que o ENVIO vai usar", async () => {
    const resposta = await POST(
      await requisicao({ nome: "foto.png", tipo: "application/pdf", bytes: png(1024) }),
    );
    expect(resposta.status).toBe(201);
    expect(uploads[0]!.contentType).toBe("image/png");
  });

  it("sem o campo `file`: 422", async () => {
    const resposta = await POST(await requisicao(null));
    expect(resposta.status).toBe(422);
    expect(uploads).toHaveLength(0);
  });

  it("abaixo de manager: a recusa do gate volta inteira e nada sobe", async () => {
    const negado = fail("forbidden_role", "Sem permissão.", 403);
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: negado } as never);

    const resposta = await POST(
      await requisicao({ nome: "oferta.png", tipo: "image/png", bytes: png(1024) }),
    );

    expect(resposta.status).toBe(403);
    expect(uploads).toHaveLength(0);
  });
});

describe("GET /api/v1/ai/followup-flows/midia — a prévia do anexo já gravado", () => {
  function pedido(caminho: string) {
    return new NextRequest(`http://localhost${CAMINHO}?caminho=${encodeURIComponent(caminho)}`);
  }

  it("assina o caminho desta organização", async () => {
    const caminho = `${ORG}/followups/33333333-3333-4333-8333-333333333333.png`;
    const resposta = await GET(pedido(caminho));

    expect(resposta.status).toBe(200);
    expect(assinaturas).toEqual([caminho]);
    expect((await corpo(resposta)).data).toEqual({ url: `https://storage.exemplo/${caminho}?assinado=1` });
  });

  it("caminho de outra organização: 404 e NADA é assinado", async () => {
    const resposta = await GET(
      pedido(`${OUTRA_ORG}/followups/33333333-3333-4333-8333-333333333333.png`),
    );
    expect(resposta.status).toBe(404);
    expect(assinaturas).toHaveLength(0);
  });
});
