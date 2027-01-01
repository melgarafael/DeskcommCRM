import { describe, expect, it } from "vitest";

import {
  extFromMime,
  storagePathFor,
  MAX_MEDIA_BYTES,
} from "@/lib/messaging/media/types";

describe("extFromMime", () => {
  it("mapeia mimes comuns do WhatsApp", () => {
    expect(extFromMime("image/jpeg")).toBe("jpg");
    expect(extFromMime("image/png")).toBe("png");
    expect(extFromMime("image/webp")).toBe("webp"); // figurinhas
    expect(extFromMime("video/mp4")).toBe("mp4");
    expect(extFromMime("application/mp4")).toBe("mp4"); // mime real observado no WAHA 2026.7.1
    expect(extFromMime("audio/ogg; codecs=opus")).toBe("ogg"); // PTT
    expect(extFromMime("audio/mpeg")).toBe("mp3");
    expect(extFromMime("application/pdf")).toBe("pdf");
    expect(extFromMime("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("docx");
    expect(extFromMime("text/csv")).toBe("csv");
    expect(extFromMime("application/zip")).toBe("zip");
    expect(extFromMime("application/xml")).toBe("xml");
    expect(extFromMime("text/xml")).toBe("xml");
    expect(extFromMime("audio/webm")).toBe("webm");
  });
  it("mapeia os compactados (mimes oficiais e legados) para a extensão certa", () => {
    expect(extFromMime("application/x-zip-compressed")).toBe("zip");
    expect(extFromMime("application/vnd.rar")).toBe("rar");
    expect(extFromMime("application/x-rar-compressed")).toBe("rar");
    expect(extFromMime("application/x-rar")).toBe("rar");
    expect(extFromMime("application/x-7z-compressed")).toBe("7z");
    expect(extFromMime("application/x-tar")).toBe("tar");
    expect(extFromMime("application/gzip")).toBe("gz");
    expect(extFromMime("application/x-gzip")).toBe("gz");
  });
  it("cai em bin para mime desconhecido", () => {
    expect(extFromMime("application/x-unknown")).toBe("bin");
    expect(extFromMime("")).toBe("bin");
  });
});

describe("storagePathFor", () => {
  it("monta o path canônico org/conversa/mensagem.ext", () => {
    expect(storagePathFor("org1", "conv2", "msg3", "image/jpeg")).toBe("org1/conv2/msg3.jpg");
  });
});

describe("MAX_MEDIA_BYTES", () => {
  it("é 50MB", () => {
    expect(MAX_MEDIA_BYTES).toBe(52_428_800);
  });
});
