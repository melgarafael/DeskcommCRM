import { describe, expect, it } from "vitest";

import { MAX_MEDIA_BYTES, MAX_MEDIA_MB } from "@/lib/messaging/media/types";
import { mimeParaUpload, validateOutboundMedia } from "@/lib/messaging/media/upload-validation";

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
    expect(mimeParaUpload("audio/ogg;codecs=opus", "nota.ogg")).toBe("audio/ogg;codecs=opus");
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
  it("rejeita mime não suportado", () => {
    const r = validateOutboundMedia("application/x-msdownload", 1000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("unsupported_media_type");
  });

  // #6439: o Documento aceita qualquer arquivo, como no WhatsApp. A allowlist
  // fechada de antes deixava .odt/.rar/.heic/.json de fora; o que sobra é uma
  // recusa curta de execução/conteúdo ativo, pelo MIME OU pela extensão.
  it("aceita como documento os tipos que a lista antiga deixava de fora", () => {
    expect(validateOutboundMedia("application/vnd.oasis.opendocument.text", 1000)).toEqual({
      ok: true,
      kind: "document",
    });
    expect(validateOutboundMedia("application/vnd.oasis.opendocument.spreadsheet", 1000)).toEqual({
      ok: true,
      kind: "document",
    });
    expect(validateOutboundMedia("application/vnd.rar", 1000)).toEqual({ ok: true, kind: "document" });
    expect(validateOutboundMedia("application/x-7z-compressed", 1000)).toEqual({
      ok: true,
      kind: "document",
    });
    expect(validateOutboundMedia("application/json", 1000)).toEqual({ ok: true, kind: "document" });
    // Navegador sem MIME para .heic manda octet-stream; aceito como documento.
    const heic = mimeParaUpload("", "foto.heic");
    expect(heic).toBe("application/octet-stream");
    expect(validateOutboundMedia(heic, 1000, "foto.heic")).toEqual({ ok: true, kind: "document" });
  });

  it("recusa executáveis pelo MIME ou pela extensão, mesmo com octet-stream", () => {
    for (const nome of ["setup.exe", "script.bat", "roda.sh", "atalho.lnk.exe"]) {
      const r = validateOutboundMedia("application/octet-stream", 1000, nome);
      expect(r.ok, nome).toBe(false);
      if (!r.ok) expect(r.code, nome).toBe("unsupported_media_type");
    }
    const porMime = validateOutboundMedia("application/x-msdownload", 1000, "arquivo.txt");
    expect(porMime.ok).toBe(false);
    if (!porMime.ok) expect(porMime.code).toBe("unsupported_media_type");
    const html = validateOutboundMedia("text/html", 1000);
    expect(html.ok).toBe(false);
    if (!html.ok) expect(html.code).toBe("unsupported_media_type");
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
