/**
 * O envelope HTTP da leitura de etiquetas do WhatsApp Business (#5296, saída 3).
 *
 * O teste do plano prova a regra de negócio; este prova o que o CLIENTE manda e
 * como tolera o formato do provedor — caminho, chave e os dois formatos de id
 * que o WAHA já devolveu em outros endpoints (`id` string e `id._serialized`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { WahaClient } from "./client";

afterEach(() => vi.unstubAllGlobals());

function provedorQueResponde(corpo: unknown, status = 200) {
  const chamadas: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init: RequestInit) => {
      chamadas.push({ url: String(url), init });
      return new Response(JSON.stringify(corpo), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return chamadas;
}

describe("WahaClient — etiquetas do WhatsApp Business", () => {
  it("GET /api/{sessão}/labels com a chave, devolvendo id/nome/tipo/ativa", async () => {
    const chamadas = provedorQueResponde([
      { id: "1", name: "Interessados", color: 1, colorHex: "#64c4ff", type: 5, isActive: true },
      { id: "2", name: "Unread", type: 1, isActive: true },
    ]);
    const cliente = new WahaClient("http://waha.local", "chave");

    const etiquetas = await cliente.listarEtiquetasDoWhatsapp("loja");

    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe("http://waha.local/api/loja/labels");
    expect((chamadas[0]!.init.headers as Record<string, string>)["X-Api-Key"]).toBe("chave");
    expect(etiquetas).toEqual([
      { id: "1", nome: "Interessados", tipo: 5, ativa: true },
      { id: "2", nome: "Unread", tipo: 1, ativa: true },
    ]);
  });

  it("200 que não é lista LANÇA — lista vazia fingiria 'não há etiqueta'", async () => {
    provedorQueResponde({ erro: "formato inesperado" });
    const cliente = new WahaClient("http://waha.local", "chave");
    await expect(cliente.listarEtiquetasDoWhatsapp("loja")).rejects.toThrow("waha_labels_invalido");
  });

  it("GET /api/{sessão}/labels/{id}/chats aceita `id` e `id._serialized` e corta grupo/status", async () => {
    const chamadas = provedorQueResponde([
      { id: "5511998887777@c.us" },
      { id: { _serialized: "5511997776666@c.us" } },
      { id: "120363000000000000@g.us" },
      { id: "status@broadcast" },
      { sem: "id" },
    ]);
    const cliente = new WahaClient("http://waha.local", "chave");

    const conversas = await cliente.conversasDaEtiqueta("loja", "6");

    expect(chamadas[0]!.url).toBe("http://waha.local/api/loja/labels/6/chats");
    expect(conversas).toEqual(["5511998887777@c.us", "5511997776666@c.us"]);
  });

  it("erro do provedor sobe com o status no nome — a rota traduz em frase", async () => {
    provedorQueResponde({ message: "Session status is not as expected" }, 422);
    const cliente = new WahaClient("http://waha.local", "chave");
    await expect(cliente.conversasDaEtiqueta("loja", "6")).rejects.toThrow("waha_etiqueta_422");
  });
});
