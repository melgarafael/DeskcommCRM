import { describe, expect, it } from "vitest";

import { capacidadesDeMidiaDoCanal, CHANNEL_PROVIDER_META, DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";
import { bolhasDoPasso } from "@/lib/followup/midia-da-resposta-rapida";
import { actionConfigSchema } from "@/lib/followup/graph-schema";

import { aplicarEnviarComo, midiaAceitaLegenda, tipoDoEnvioNoCanal } from "./enviar-como";

const comAmbas = { figurinha: true, notaDeVideo: true };
const semNenhuma = { figurinha: false, notaDeVideo: false };

describe("aplicarEnviarComo — a escolha do passo sobre o arquivo", () => {
  it("figurinha numa imagem WEBP vira sticker", () => {
    expect(aplicarEnviarComo("image", "image/webp", "figurinha")).toEqual({ type: "sticker" });
  });

  it("figurinha num PNG continua imagem: o envio de figurinha do transporte não converte", () => {
    expect(aplicarEnviarComo("image", "image/png", "figurinha")).toEqual({ type: "image" });
  });

  it("nota de vídeo num vídeo marca a bolinha e mantém o tipo video", () => {
    expect(aplicarEnviarComo("video", "video/mp4", "nota_de_video")).toEqual({
      type: "video",
      comoNotaDeVideo: true,
    });
  });

  it("escolha fora do tipo que descreve é ignorada, sem recusa", () => {
    expect(aplicarEnviarComo("document", "application/pdf", "figurinha")).toEqual({ type: "document" });
    expect(aplicarEnviarComo("image", "image/webp", "nota_de_video")).toEqual({ type: "image" });
    expect(aplicarEnviarComo("audio", "audio/ogg", "nota_de_video")).toEqual({ type: "audio" });
  });

  it("sem escolha, nada muda (passo e job antigos seguem byte a byte)", () => {
    expect(aplicarEnviarComo("image", "image/webp", undefined)).toEqual({ type: "image" });
    expect(aplicarEnviarComo("video", "video/mp4", null)).toEqual({ type: "video" });
  });
});

describe("tipoDoEnvioNoCanal — o canal decide no fim", () => {
  it("canal com as capacidades entrega figurinha e bolinha", () => {
    expect(tipoDoEnvioNoCanal("sticker", undefined, comAmbas, "image/webp")).toEqual({ type: "sticker", comoNotaDeVideo: false });
    expect(tipoDoEnvioNoCanal("video", true, comAmbas, "video/mp4")).toEqual({ type: "video", comoNotaDeVideo: true });
  });

  it("figurinha que não é WEBP vira imagem mesmo no canal que tem a capacidade (API e MCP mandam qualquer arquivo)", () => {
    expect(tipoDoEnvioNoCanal("sticker", undefined, comAmbas, "image/png")).toEqual({ type: "image", comoNotaDeVideo: false });
    expect(tipoDoEnvioNoCanal("sticker", undefined, comAmbas, undefined)).toEqual({ type: "image", comoNotaDeVideo: false });
    expect(tipoDoEnvioNoCanal("sticker", undefined, comAmbas, "IMAGE/WEBP; q=1")).toEqual({ type: "sticker", comoNotaDeVideo: false });
  });

  it("canal sem as capacidades recebe imagem e vídeo comuns, nunca recusa", () => {
    expect(tipoDoEnvioNoCanal("sticker", undefined, semNenhuma, "image/webp")).toEqual({ type: "image", comoNotaDeVideo: false });
    expect(tipoDoEnvioNoCanal("video", true, semNenhuma, "video/mp4")).toEqual({ type: "video", comoNotaDeVideo: false });
  });

  it("a marca de nota só vale em vídeo", () => {
    expect(tipoDoEnvioNoCanal("image", true, comAmbas, "image/png")).toEqual({ type: "image", comoNotaDeVideo: false });
    expect(tipoDoEnvioNoCanal("text", true, comAmbas, undefined)).toEqual({ type: "text", comoNotaDeVideo: false });
  });

  it("a matriz: o canal padrão entrega as duas; o oficial e o desconhecido, nenhuma", () => {
    expect(capacidadesDeMidiaDoCanal(DEFAULT_CHANNEL_PROVIDER)).toEqual(comAmbas);
    expect(capacidadesDeMidiaDoCanal(CHANNEL_PROVIDER_META)).toEqual(semNenhuma);
    expect(capacidadesDeMidiaDoCanal("canal-que-nao-existe")).toEqual(semNenhuma);
    expect(capacidadesDeMidiaDoCanal(null)).toEqual(semNenhuma);
  });
});

describe("as bolhas do passo — figurinha e bolinha não levam legenda", () => {
  it("midiaAceitaLegenda", () => {
    expect(midiaAceitaLegenda({ type: "image" })).toBe(true);
    expect(midiaAceitaLegenda({ type: "video" })).toBe(true);
    expect(midiaAceitaLegenda({ type: "sticker" })).toBe(false);
    expect(midiaAceitaLegenda({ type: "video", comoNotaDeVideo: true })).toBe(false);
    expect(midiaAceitaLegenda({ type: "audio" })).toBe(false);
  });

  it("Resposta rápida com figurinha + imagem: o texto vira legenda da imagem, não da figurinha", () => {
    const bolhas = bolhasDoPasso("Olha isso", [
      { url: "https://x/f.webp", type: "sticker", mime: "image/webp" },
      { url: "https://x/p.jpg", type: "image", mime: "image/jpeg" },
    ]);
    expect(bolhas.map((b) => b.body)).toEqual(["", "Olha isso"]);
  });
});

describe("o passo de texto aceita a escolha só como campo opcional", () => {
  it("passo com enviar_como é válido; sem a chave continua válido", () => {
    const base = { mode: "text", body: "oi", media_url: "https://x/f.webp" } as const;
    expect(actionConfigSchema.safeParse({ ...base, enviar_como: "figurinha" }).success).toBe(true);
    expect(actionConfigSchema.safeParse({ ...base, enviar_como: "nota_de_video" }).success).toBe(true);
    expect(actionConfigSchema.safeParse(base).success).toBe(true);
    expect(actionConfigSchema.safeParse({ ...base, enviar_como: "gif" }).success).toBe(false);
  });
});

describe("a trava de cópia repetida usa o ARQUIVO quando o texto não sai", () => {
  it("figurinha e nota de vídeo: a chave é o arquivo, como no áudio; imagem segue pelo texto", async () => {
    const { chaveDaCopia } = await import("@/lib/agent-engine/spinning/chave-da-copia");
    expect(chaveDaCopia({ body: "oi", midia: { type: "sticker", url: "https://x/f.webp" } })).toBe("[figurinha] x/f.webp");
    expect(
      chaveDaCopia({ body: "oi", midia: { type: "video", url: "https://x/r.mp4", comoNotaDeVideo: true } }),
    ).toBe("[nota_de_video] x/r.mp4");
    expect(chaveDaCopia({ body: "oi", midia: { type: "audio", url: "https://x/v.ogg" } })).toBe("[audio] x/v.ogg");
    expect(chaveDaCopia({ body: "oi", midia: { type: "image", url: "https://x/p.jpg" } })).toBe("oi");
    expect(chaveDaCopia({ body: "oi", midia: { type: "video", url: "https://x/r.mp4" } })).toBe("oi");
  });
});
