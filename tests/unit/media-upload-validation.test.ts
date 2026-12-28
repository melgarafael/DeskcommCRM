import { describe, expect, it } from "vitest";

import { kindFromMime, mimeDoUpload, validateOutboundMedia } from "@/lib/messaging/media/upload-validation";

describe("validateOutboundMedia", () => {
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
  it("mimeDoUpload: tipo vazio + extensão de compactado infere o mime", () => {
    expect(mimeDoUpload("", "a.zip")).toBe("application/zip");
    expect(mimeDoUpload("", "A.RAR")).toBe("application/vnd.rar");
    expect(mimeDoUpload("", "dados.7z")).toBe("application/x-7z-compressed");
    expect(mimeDoUpload("", "x.tar")).toBe("application/x-tar");
    expect(mimeDoUpload("", "x.tar.gz")).toBe("application/gzip");
  });
  it("mimeDoUpload: tipo declarado vence o nome; extensão desconhecida segue octet-stream", () => {
    expect(mimeDoUpload("application/pdf", "a.zip")).toBe("application/pdf");
    expect(mimeDoUpload("", "virus.exe")).toBe("application/octet-stream");
    expect(mimeDoUpload("", "semextensao")).toBe("application/octet-stream");
    expect(validateOutboundMedia(mimeDoUpload("", "virus.exe"), 1000).ok).toBe(false);
  });
  it("rejeita mime não suportado", () => {
    const r = validateOutboundMedia("application/x-msdownload", 1000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("unsupported_media_type");
  });
  it("rejeita acima de 50MB", () => {
    const r = validateOutboundMedia("image/jpeg", 51 * 1024 * 1024);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("payload_too_large");
  });
  it("rejeita arquivo vazio", () => {
    const r = validateOutboundMedia("image/jpeg", 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("validation_failed");
  });
});
