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
  it("rejeita mime não suportado", () => {
    const r = validateOutboundMedia("application/x-msdownload", 1000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("unsupported_media_type");
  });

  // #6439: o Documento aceita qualquer arquivo, como no WhatsApp. A allowlist
  // fechada de antes deixava .odt/.rar/.heic/.json de fora QUANDO o upload vem
  // marcado como `como_documento`; sem a marca vale a lista da `main`.
  it("com a marca do Documento, aceita como documento os tipos fora da lista antiga", () => {
    const comoDocumento = { comoDocumento: true };
    expect(validateOutboundMedia("application/vnd.oasis.opendocument.text", 1000, null, comoDocumento)).toEqual({
      ok: true,
      kind: "document",
    });
    expect(
      validateOutboundMedia("application/vnd.oasis.opendocument.spreadsheet", 1000, null, comoDocumento),
    ).toEqual({
      ok: true,
      kind: "document",
    });
    expect(validateOutboundMedia("application/vnd.rar", 1000, null, comoDocumento)).toEqual({
      ok: true,
      kind: "document",
    });
    expect(validateOutboundMedia("application/x-7z-compressed", 1000, null, comoDocumento)).toEqual({
      ok: true,
      kind: "document",
    });
    expect(validateOutboundMedia("application/json", 1000, null, comoDocumento)).toEqual({
      ok: true,
      kind: "document",
    });
    // Navegador sem MIME para .heic manda octet-stream; aceito como documento.
    const heic = mimeParaUpload("", "foto.heic");
    expect(heic).toBe("application/octet-stream");
    expect(validateOutboundMedia(heic, 1000, "foto.heic", comoDocumento)).toEqual({ ok: true, kind: "document" });
  });

  it("SEM a marca do Documento, vale a allowlist da main: .odt/.rar/.heic seguem recusados", () => {
    for (const [mime, nome] of [
      ["application/vnd.oasis.opendocument.text", "contrato.odt"],
      ["application/vnd.rar", "pacote.rar"],
      ["application/octet-stream", "foto.heic"],
      ["application/json", "dados.json"],
    ] as const) {
      const r = validateOutboundMedia(mime, 1000, nome);
      expect(r.ok, `${nome} sem a marca`).toBe(false);
      if (!r.ok) expect(r.code, nome).toBe("unsupported_media_type");
    }
    // O que a main já aceitava continua aceito sem a marca.
    expect(validateOutboundMedia("image/jpeg", 1000, "foto.jpg")).toEqual({ ok: true, kind: "image" });
    expect(validateOutboundMedia("application/pdf", 1000, "contrato.pdf")).toEqual({
      ok: true,
      kind: "document",
    });
  });

  it("com a marca do Documento, recusa executáveis pelo MIME ou pela extensão, mesmo com octet-stream", () => {
    const comoDocumento = { comoDocumento: true };
    for (const nome of ["setup.exe", "script.bat", "roda.sh", "atalho.lnk.exe"]) {
      const r = validateOutboundMedia("application/octet-stream", 1000, nome, comoDocumento);
      expect(r.ok, nome).toBe(false);
      if (!r.ok) expect(r.code, nome).toBe("unsupported_media_type");
    }
    const porMime = validateOutboundMedia("application/x-msdownload", 1000, "arquivo.txt", comoDocumento);
    expect(porMime.ok).toBe(false);
    if (!porMime.ok) expect(porMime.code).toBe("unsupported_media_type");
    const html = validateOutboundMedia("text/html", 1000, "pagina.html", comoDocumento);
    expect(html.ok).toBe(false);
    if (!html.ok) expect(html.code).toBe("unsupported_media_type");
  });

  // Reforço da recusa: conteúdo ativo por extensão e por MIME, mesmo quando o
  // navegador declara um tipo de imagem válido (o MIME sozinho deixaria passar
  // um `.html` renomeado, e a extensão sozinha deixaria passar o SVG sem nome).
  it("com a marca do Documento, recusa páginas, scripts e atalhos pela extensão, mesmo com MIME de imagem", () => {
    const comoDocumento = { comoDocumento: true };
    for (const nome of [
      "pagina.html",
      "pagina.htm",
      "pagina.xhtml",
      "desenho.svg",
      "script.js",
      "modulo.mjs",
      "atalho.lnk",
      "site.url",
      "chave.reg",
      "macro.wsf",
      "payload.psm1",
      "pacote.msu",
      "app.apk",
      "imagem.dmg",
      "rota.php",
      "atalho.scf",
      "ajuda.chm",
      "pagina.mht",
      "pagina.mhtml",
      "pagina.xht",
      "desenho.svgz",
      "pacote.appx",
      "pacote.msix",
    ]) {
      const r = validateOutboundMedia("image/png", 1000, nome, comoDocumento);
      expect(r.ok, nome).toBe(false);
      if (!r.ok) expect(r.code, nome).toBe("unsupported_media_type");
    }
    // Maiúsculas, extensão dupla, ponto e espaço no fim não escapam da regra.
    for (const nome of ["SETUP.EXE", "foto.png.EXE", "contrato.pdf.exe", "pagina.HTML", "pagina.svg ", "x.exe."]) {
      const r = validateOutboundMedia("application/octet-stream", 1000, nome, comoDocumento);
      expect(r.ok, nome).toBe(false);
    }
    // A extensão é conferida no nome já limpo, o mesmo que segue para o cliente.
    for (const nome of [
      "x.exe\u200E",
      "x.exe\u202C",
      "x.exe\u0000",
      "x.ex\u200Ee",
      "x.html\u2069",
      "x.exe\u200B",
      "x.exe\u061C",
    ]) {
      const r = validateOutboundMedia("application/octet-stream", 1000, nome, comoDocumento);
      expect(r.ok, JSON.stringify(nome)).toBe(false);
      if (!r.ok) expect(r.code, JSON.stringify(nome)).toBe("unsupported_media_type");
    }
    // Conteúdo ativo também é recusado pelo MIME, mesmo sem extensão no nome.
    for (const mime of ["image/svg+xml", "application/x-httpd-php", "application/x-shockwave-flash"]) {
      const r = validateOutboundMedia(mime, 1000, "arquivo", comoDocumento);
      expect(r.ok, mime).toBe(false);
    }
    // Os arquivos comuns continuam entrando como documento.
    for (const [mime, nome] of [
      ["application/pdf", "contrato.pdf"],
      ["application/vnd.oasis.opendocument.text", "carta.odt"],
      ["application/octet-stream", "foto.heic"],
      ["application/json", "dados.json"],
    ] as const) {
      expect(validateOutboundMedia(mime, 1000, nome, comoDocumento), nome).toEqual({
        ok: true,
        kind: "document",
      });
    }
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
