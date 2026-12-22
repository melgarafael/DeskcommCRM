// @vitest-environment node
//
// Multipart real (File/FormData) precisa do realm do Node — jsdom (default do
// projeto) tem File/FormData próprios que o parser de multipart do NextRequest
// (undici) não sabe ler. Mesmo pragma da rota irmã.
/**
 * POST /api/v1/conversations/[id]/media — a marca `como_documento` (#6439).
 *
 * O recorte: a recusa curta (só executável/conteúdo ativo) vale QUANDO o
 * multipart traz `como_documento=1`, o que só o menu "+ › Documento" manda.
 * SEM a marca — token, MCP, arrastar, colar — continua a allowlist da `main`,
 * que recusa .odt/.rar/.heic/.json. Este teste é a porta HTTP: a regra em si
 * mora em `validateOutboundMedia`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NextRequest } from "next/server";

import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthDual } from "@/lib/api/auth-dual";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const CONV_ID = "33333333-3333-4333-8333-333333333333";
const CAMINHO = `http://localhost/api/v1/conversations/${CONV_ID}/media`;

let uploads = 0;

/** Client falso: a conversa existe e é da org ativa. */
function conversaExistente() {
  const maybeSingle = vi.fn(async () => ({ data: { id: CONV_ID }, error: null }));
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.maybeSingle = maybeSingle;
  return { from: vi.fn(() => chain) };
}

/** Bucket falso: conta os uploads que a rota mandou subir. */
function bucketQueAceita() {
  const upload = vi.fn(async () => {
    uploads += 1;
    return { error: null };
  });
  return { storage: { from: vi.fn(() => ({ upload })) } };
}

function requisicaoDeUpload(opcoes: {
  nome: string;
  mime: string;
  comoDocumento?: string;
}): Promise<NextRequest> {
  const form = new FormData();
  form.set("file", new File([new Uint8Array([1, 2, 3])], opcoes.nome, { type: opcoes.mime }));
  if (opcoes.comoDocumento !== undefined) form.set("como_documento", opcoes.comoDocumento);
  return pedidoComTamanho(CAMINHO, { method: "POST", body: form });
}

const ctx = { params: Promise.resolve({ id: CONV_ID }) };

beforeEach(() => {
  vi.clearAllMocks();
  uploads = 0;
  vi.mocked(createAdminClient).mockReturnValue(bucketQueAceita() as never);
  vi.mocked(resolveAuthDual).mockResolvedValue({
    ok: true,
    supabase: conversaExistente(),
    organizationId: ORG_ID,
    role: "agent",
    idioma: "pt-BR",
    actor: { type: "user", id: USER_ID, role: "agent" },
  } as never);
});

describe("POST /api/v1/conversations/[id]/media — como_documento (#6439)", () => {
  it("com a marca, .odt entra como documento e sobe", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      await requisicaoDeUpload({
        nome: "contrato.odt",
        mime: "application/vnd.oasis.opendocument.text",
        comoDocumento: "1",
      }),
      ctx,
    );

    expect(res.status, await res.clone().text()).toBe(200);
    const json = (await res.json()) as { data: { kind?: string; media_mime?: string } };
    expect(json.data).toMatchObject({ kind: "document", media_mime: "application/vnd.oasis.opendocument.text" });
    expect(uploads).toBe(1);
  });

  it("SEM a marca, .odt é recusado com 415 e nada sobe — allowlist da main", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      await requisicaoDeUpload({ nome: "contrato.odt", mime: "application/vnd.oasis.opendocument.text" }),
      ctx,
    );

    expect(res.status).toBe(415);
    const json = (await res.json()) as { error?: { code?: string } };
    expect(json.error?.code).toBe("unsupported_media_type");
    expect(uploads).toBe(0);
  });

  it("com a marca, executável continua recusado pela extensão mesmo com octet-stream", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      await requisicaoDeUpload({ nome: "setup.exe", mime: "application/octet-stream", comoDocumento: "1" }),
      ctx,
    );

    expect(res.status).toBe(415);
    const json = (await res.json()) as { error?: { code?: string } };
    expect(json.error?.code).toBe("unsupported_media_type");
    expect(uploads).toBe(0);
  });

  it("valor fora de 1 é 422 validation_failed — o molde é o nota_de_voz", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      await requisicaoDeUpload({
        nome: "contrato.pdf",
        mime: "application/pdf",
        comoDocumento: "sim",
      }),
      ctx,
    );

    expect(res.status).toBe(422);
    const json = (await res.json()) as { error?: { code?: string } };
    expect(json.error?.code).toBe("validation_failed");
    expect(uploads).toBe(0);
  });
});
