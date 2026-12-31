// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * A LEITURA SAME-ORIGIN DO AVATAR (issue #6002).
 *
 * O bucket é privado: a tela não alcança o objeto pela URL do Storage. Esta
 * rota é o que faz a foto aparecer, same-origin, então o que ela NÃO pode fazer é virar porta aberta: sem sessão, 401;
 * id fora do formato `<uuid>.<uuid>`, 404 sem tocar no Storage.
 */

vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { loadAuthUser } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { AuthUser } from "@/lib/auth/types";
import { GET } from "./route";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ARQUIVO_ID = "22222222-2222-4222-8222-222222222222";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

function pedido(id: string): NextRequest {
  return new NextRequest(`http://localhost:3000/api/v1/profile/avatar/${id}`);
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

let caminhosPedidos: string[];

beforeEach(() => {
  caminhosPedidos = [];
  vi.mocked(loadAuthUser).mockResolvedValue({ id: USER_ID, idioma: "pt-BR" } as unknown as AuthUser);
  vi.mocked(createAdminClient).mockReturnValue({
    storage: {
      from: () => ({
        download: async (caminho: string) => {
          caminhosPedidos.push(caminho);
          return { data: new Blob([PNG], { type: "image/png" }), error: null };
        },
      }),
    },
  } as never);
});

describe("GET /api/v1/profile/avatar/{id}", () => {
  it("devolve os BYTES com o content-type e cache privado curto", async () => {
    const resposta = await GET(pedido(`${USER_ID}.${ARQUIVO_ID}`), ctx(`${USER_ID}.${ARQUIVO_ID}`));

    expect(resposta.status).toBe(200);
    expect(resposta.headers.get("Content-Type")).toBe("image/png");
    expect(resposta.headers.get("Cache-Control")).toBe("private, max-age=300");
    // O caminho é reconstruído do id — nunca vem do cliente como caminho.
    expect(caminhosPedidos).toEqual([`perfil/${USER_ID}/${ARQUIVO_ID}`]);
    expect(new Uint8Array(await resposta.arrayBuffer())).toEqual(PNG);
  });

  it("tipo que a tela não mostra sai como anexo", async () => {
    vi.mocked(createAdminClient).mockReturnValue({
      storage: { from: () => ({ download: async () => ({ data: new Blob([PNG], { type: "image/tiff" }), error: null }) }) },
    } as never);

    const resposta = await GET(pedido(`${USER_ID}.${ARQUIVO_ID}`), ctx(`${USER_ID}.${ARQUIVO_ID}`));

    expect(resposta.headers.get("Content-Disposition")).toBe("attachment");
  });

  it("id fora do formato é 404 e NÃO alcança o Storage (nada de `../`)", async () => {
    const resposta = await GET(pedido("../../etc/passwd"), ctx("../../etc/passwd"));

    expect(resposta.status).toBe(404);
    expect(caminhosPedidos).toEqual([]);
  });

  it("sem sessão, 401", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(null);

    const resposta = await GET(pedido(`${USER_ID}.${ARQUIVO_ID}`), ctx(`${USER_ID}.${ARQUIVO_ID}`));

    expect(resposta.status).toBe(401);
    expect(caminhosPedidos).toEqual([]);
  });

  it("objeto ausente é 404 (o fallback das iniciais assume)", async () => {
    vi.mocked(createAdminClient).mockReturnValue({
      storage: {
        from: () => ({
          download: async () => ({ data: null, error: { message: "Object not found" } }),
        }),
      },
    } as never);

    const resposta = await GET(pedido(`${USER_ID}.${ARQUIVO_ID}`), ctx(`${USER_ID}.${ARQUIVO_ID}`));

    expect(resposta.status).toBe(404);
  });
});
