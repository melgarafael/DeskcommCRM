import { describe, expect, it } from "vitest";

import type { OutboundEnvelope } from "@/lib/channels/types";

import { textPayload } from "./meta-cloud";

const envelope = (body: string | null) => ({ body }) as unknown as OutboundEnvelope;

describe("textPayload — prévia de link na Cloud API", () => {
  it("pede a prévia quando o texto tem link http(s)", () => {
    expect(
      textPayload(envelope("Este vídeo mostra os produtos:\nhttps://www.youtube.com/watch?v=abc")),
    ).toEqual({
      type: "text",
      text: {
        body: "Este vídeo mostra os produtos:\nhttps://www.youtube.com/watch?v=abc",
        preview_url: true,
      },
    });
  });

  it("não pede prévia em texto sem link", () => {
    expect(textPayload(envelope("Bom dia! Tudo bem?"))).toEqual({
      type: "text",
      text: { body: "Bom dia! Tudo bem?" },
    });
  });

  it("endereço sem esquema (www.beyond.dm) não liga a prévia", () => {
    expect(textPayload(envelope("O site é www.beyond.dm"))).toEqual({
      type: "text",
      text: { body: "O site é www.beyond.dm" },
    });
  });

  it("corpo ausente vira texto vazio, como antes", () => {
    expect(textPayload(envelope(null))).toEqual({ type: "text", text: { body: "" } });
  });
});
