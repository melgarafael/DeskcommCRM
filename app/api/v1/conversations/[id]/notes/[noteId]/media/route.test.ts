/**
 * GET da mídia anexada à nota: a regra do link de mídia (`midia-no-navegador`)
 * vale aqui também — foto abre na aba, tipo fora da lista sai como download.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "22222222-2222-4222-8222-222222222222";
const NOTA = "33333333-3333-4333-8333-333333333333";
const CAMINHO = `${ORG}/${CONVERSA}/nota.bin`;

const h = vi.hoisted(() => ({
  nota: {} as Record<string, unknown>,
  assinar: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => {
    const consulta = (linha: () => unknown) => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: linha(), error: null }) };
      return q;
    };
    return {
      ok: true,
      organizationId: ORG,
      idioma: "pt-BR",
      supabase: {
        from: (tabela: string) => consulta(() => (tabela === "conversations" ? { id: CONVERSA } : h.nota)),
      },
    };
  },
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: h.assinar, info: h.info }) } }),
}));

import { GET } from "./route";

const pedir = () =>
  GET(new NextRequest(`http://localhost/api/v1/conversations/${CONVERSA}/notes/${NOTA}/media`), {
    params: Promise.resolve({ id: CONVERSA, noteId: NOTA }),
  });

beforeEach(() => {
  h.assinar.mockReset().mockResolvedValue({ data: { signedUrl: "https://storage.test/assinado" }, error: null });
  // O objeto guardado tem, por padrão, o tipo gravado na nota.
  h.info.mockReset().mockImplementation(async () => ({ data: { contentType: h.nota.media_mime }, error: null }));
});

describe("mídia da nota", () => {
  it("foto PNG: o link abre na aba (sem `download`)", async () => {
    h.nota = { id: NOTA, conversation_id: CONVERSA, media_storage_path: CAMINHO, media_mime: "image/png" };
    const res = await pedir();
    expect(res.status).toBe(302);
    expect(h.assinar).toHaveBeenCalledExactlyOnceWith(CAMINHO, 60, undefined);
  });

  it("[DISCRIMINA] nota diz png, objeto guardado é de outro tipo: o link sai como download", async () => {
    h.nota = { id: NOTA, conversation_id: CONVERSA, media_storage_path: CAMINHO, media_mime: "image/png" };
    h.info.mockResolvedValueOnce({ data: { contentType: "text/html" }, error: null });
    const res = await pedir();
    expect(res.status).toBe(302);
    expect(h.info).toHaveBeenCalledExactlyOnceWith(CAMINHO);
    expect(h.assinar).toHaveBeenCalledExactlyOnceWith(CAMINHO, 60, { download: true });
  });

  it.each(["image/svg+xml", "application/xml", null])("tipo %j: o link sai como download", async (mime) => {
    h.nota = { id: NOTA, conversation_id: CONVERSA, media_storage_path: CAMINHO, media_mime: mime };
    const res = await pedir();
    expect(res.status).toBe(302);
    expect(h.assinar).toHaveBeenCalledExactlyOnceWith(CAMINHO, 60, { download: true });
  });
});
