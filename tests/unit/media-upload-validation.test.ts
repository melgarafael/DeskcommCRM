import { describe, expect, it } from "vitest";

import { MAX_MEDIA_BYTES, MAX_MEDIA_MB } from "@/lib/messaging/media/types";
import { kindFromMime, mimeParaUpload, validateOutboundMedia } from "@/lib/messaging/media/upload-validation";

describe("validateOutboundMedia", () => {
  it("recupera o MIME de imagens conhecidas quando o navegador omite o tipo", () => {
    expect(mimeParaUpload("", "foto.JPG")).toBe("image/jpeg");
    expect(mimeParaUpload("application/octet-stream", "print.png")).toBe("image/png");
    expect(mimeParaUpload("", "banner.webp")).toBe("image/webp");
    expect(mimeParaUpload("", "animacao.gif")).toBe("image/gif");
  });

  it("não adivinha MIME de extensão desconhecida nem troca um MIME específico", () => {
    expect(mimeParaUpload("", "foto.heic")).toBe("application/octet-stream");
    expect(mimeParaUpload("image/jpeg", "foto.png")).toBe("image/jpeg");
    expect(mimeParaUpload("audio/ogg;codecs=opus", "nota.ogg")).toBe("audio/ogg; codecs=opus");
  });

  it("tipo fora do formato tipo/subtipo não entra", () => {
    for (const mime of ["audio/ogg,image/png", "audio/ogg;codecs=opus,image/png", "image/png image/jpeg", "image"]) {
      expect(mimeParaUpload(mime, "nota"), mime).toBe("application/octet-stream");
      expect(validateOutboundMedia(mime, 1000), mime).toMatchObject({ ok: false, code: "unsupported_media_type" });
    }
    expect(mimeParaUpload("IMAGE/PNG", "x")).toBe("image/png");
  });

  it("classifica mimes suportados no kind certo", () => {
    expect(validateOutboundMedia("image/jpeg", 1000)).toEqual({ ok: true, kind: "image" });
    expect(validateOutboundMedia("image/webp", 1000)).toEqual({ ok: true, kind: "image" });
    expect(validateOutboundMedia("video/mp4", 1000)).toEqual({ ok: true, kind: "video" });
    expect(validateOutboundMedia("audio/ogg; codecs=opus", 1000)).toEqual({ ok: true, kind: "audio" });
    expect(validateOutboundMedia("audio/webm", 1000)).toEqual({ ok: true, kind: "audio" });
    expect(validateOutboundMedia("application/pdf", 1000)).toEqual({ ok: true, kind: "document" });
    expect(validateOutboundMedia("text/csv", 1000)).toEqual({ ok: true, kind: "document" });
    expect(validateOutboundMedia("application/xml", 1000)).toEqual({ ok: true, kind: "document" });
    expect(validateOutboundMedia("text/xml", 1000)).toEqual({ ok: true, kind: "document" });
  });
  it.each([
    "application/zip",
    "application/x-zip-compressed",
    "application/vnd.rar",
    "application/x-rar-compressed",
    "application/x-rar",
    "application/x-7z-compressed",
    "application/x-tar",
    "application/gzip",
    "application/x-gzip",
  ])("aceita o compactado %s como documento", (mime) => {
    expect(validateOutboundMedia(mime, 1000)).toEqual({ ok: true, kind: "document" });
    expect(kindFromMime(mime)).toBe("document");
  });
  it("mimeParaUpload: tipo genérico + extensão de compactado infere o mime", () => {
    // O multipart serializa o arquivo sem tipo como octet-stream: é ESTE o valor que a rota recebe.
    for (const generico of ["application/octet-stream", ""]) {
      expect(mimeParaUpload(generico, "a.zip"), generico).toBe("application/zip");
      expect(mimeParaUpload(generico, "A.RAR"), generico).toBe("application/vnd.rar");
      expect(mimeParaUpload(generico, "dados.7z"), generico).toBe("application/x-7z-compressed");
      expect(mimeParaUpload(generico, "x.tar"), generico).toBe("application/x-tar");
      expect(mimeParaUpload(generico, "x.tar.gz"), generico).toBe("application/gzip");
      expect(validateOutboundMedia(mimeParaUpload(generico, "dados.rar"), 1000), generico).toEqual({ ok: true, kind: "document" });
    }
  });
  it("mimeParaUpload: tipo declarado vence o nome; extensão desconhecida segue octet-stream", () => {
    expect(mimeParaUpload("application/pdf", "a.zip")).toBe("application/pdf");
    expect(mimeParaUpload("application/x-zip-compressed", "a.zip")).toBe("application/x-zip-compressed");
    for (const generico of ["application/octet-stream", ""]) {
      expect(mimeParaUpload(generico, "virus.exe"), generico).toBe("application/octet-stream");
      expect(mimeParaUpload(generico, "semextensao"), generico).toBe("application/octet-stream");
      expect(validateOutboundMedia(mimeParaUpload(generico, "virus.exe"), 1000).ok, generico).toBe(false);
    }
  });
  it("rejeita mime não suportado", () => {
    const r = validateOutboundMedia("application/x-msdownload", 1000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("unsupported_media_type");
  });
  // O teto vem da CONSTANTE, não de um literal: `51 * 1024 * 1024` escrito à mão
  // deixa de medir a recusa no dia em que o número mudar (o caso passa a ser
  // ACEITO e o teste inverte o contrato em silêncio).
  it(`rejeita acima do teto (${MAX_MEDIA_MB} MB)`, () => {
    const r = validateOutboundMedia("image/jpeg", MAX_MEDIA_BYTES + 1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("payload_too_large");
  });
  it("rejeita arquivo vazio", () => {
    const r = validateOutboundMedia("image/jpeg", 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("validation_failed");
  });
});
