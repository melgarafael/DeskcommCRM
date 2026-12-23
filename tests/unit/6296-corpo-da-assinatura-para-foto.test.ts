/**
 * O CORPO REAL DA ASSINATURA QUANDO QUEM PEDE É A VISÃO (#6296).
 *
 * O `describeImage` do worker manda a foto pelo `chamarAssinaturaEmStream`, o
 * mesmo contrato do ramo da assinatura no turno. Este caso liga o SDK de
 * verdade (`streamText` + `createOpenAI`) num `fetch` que só anota o corpo e
 * recusa — a rede não é tocada. O que se prende é o FORMATO do pedido que sai
 * de `openai-assinatura`: Responses API em streaming, `store: false`, sem
 * `max_output_tokens` e com a imagem como `input_image`. Se alguém trocar o
 * caminho por `generateText`, este corpo volta sem `stream` e com o teto, e o
 * teste reprova.
 */
import { createOpenAI } from "@ai-sdk/openai";
import { describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "ai";

import { chamarAssinaturaEmStream } from "@/lib/agent-engine/edge/llm/assinatura-em-stream";

describe("o corpo real da assinatura para a foto", () => {
  it("sai com stream:true, store:false, sem max_output_tokens e com a imagem como input_image", async () => {
    let corpo: Record<string, unknown> | null = null;
    let urlVista = "";
    const fetchFalso = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      urlVista = String(url);
      corpo = JSON.parse(String(init?.body)) as Record<string, unknown>;
      // O que este caso prende é o CORPO que sai; a recusa imediata evita rede.
      return new Response(JSON.stringify({ error: { message: "parado pelo teste" } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    });
    const modelo = createOpenAI({
      apiKey: "token-de-assinatura-de-teste",
      baseURL: "https://api.openai.com/v1",
      fetch: fetchFalso as unknown as typeof fetch,
    })("gpt-5.6-sol");
    const mensagens: ModelMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "descreva a foto" },
          { type: "file", data: Buffer.from("jpeg"), mediaType: "image/jpeg" },
        ],
      },
    ];

    await expect(chamarAssinaturaEmStream({ model: modelo, messages: mensagens })).rejects.toThrow();

    expect(urlVista).toContain("/responses");
    expect(corpo).not.toBeNull();
    expect(corpo!.stream, "a assinatura exige Responses API em streaming").toBe(true);
    expect(corpo!.store, "a assinatura exige store:false").toBe(false);
    expect(corpo, "a assinatura recusa teto de saída").not.toHaveProperty("max_output_tokens");
    expect(JSON.stringify(corpo)).toContain("input_image");
  });
});
