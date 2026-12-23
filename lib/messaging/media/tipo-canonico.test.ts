import { describe, expect, it } from "vitest";

import { lerTipoDeArquivo, tipoCanonico } from "./tipo-canonico";

describe("tipoCanonico", () => {
  it.each([
    ["image/jpeg", "image/jpeg"],
    [" IMAGE/PNG ", "image/png"],
    ["image/svg+xml", "image/svg+xml"],
    ["application/pdf;charset=binary", "application/pdf"],
    ['application/pdf; name="orçamento final.pdf"', "application/pdf"],
    ["text/plain; charset=utf-8;", "text/plain"],
    ["text/plain; codecs=opus", "text/plain"],
    ["audio/ogg; codecs=opus", "audio/ogg; codecs=opus"],
    ["audio/ogg;codecs=opus", "audio/ogg; codecs=opus"],
    ['Audio/WebM ; Codecs="opus"', "audio/webm; codecs=opus"],
    ["audio/ogg; rate=48000; codecs=opus", "audio/ogg; codecs=opus"],
    ["video/mp4; codecs=avc1.42E01E", "video/mp4; codecs=avc1.42E01E"],
    [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
  ])("%j → %j", (mime, tipo) => {
    expect(tipoCanonico(mime)).toBe(tipo);
    expect(tipoCanonico(tipo)).toBe(tipo);
  });

  it.each([
    "audio/ogg,image/png",
    "audio/ogg, image/png",
    "audio/ogg;codecs=opus,image/png",
    'audio/ogg;x="a,image/png"',
    "audio/ogg image/png",
    "audio/ogg\nimage/png",
    "audio/ogg\r\n",
    "audio/ogg\u0000",
    "audio/ogg; codecs=opus\n",
    "audio/ogg\u00a0",
    "audio/",
    "/ogg",
    "image/*",
    "jpg",
    "",
    " ",
    null,
    undefined,
  ])("%j não descreve um tipo", (mime) => {
    expect(lerTipoDeArquivo(mime)).toBeNull();
    expect(tipoCanonico(mime)).toBe("application/octet-stream");
  });

  it("texto longo é lido em tempo linear", () => {
    const inicio = performance.now();
    expect(lerTipoDeArquivo(`audio/ogg${"; ".repeat(50_000)}!`)).toBeNull();
    expect(performance.now() - inicio).toBeLessThan(1_000);
  });
});
