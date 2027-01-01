import { describe, expect, it } from "vitest";

import { env } from "@/lib/env";
import {
  assertUrlDeMidiaSegura,
  extrairObjetoCompartilhadoDoProprioStorage,
} from "@/lib/messaging/media/url-de-midia-externa";

describe("assertUrlDeMidiaSegura", () => {
  it("aceita a URL assinada pelo Storage desta instalação, sem consultar DNS", async () => {
    await expect(
      assertUrlDeMidiaSegura(`${env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/sign/propostas/o/p.pdf?token=t`),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["metadata da nuvem", "http://169.254.169.254/latest/meta-data/", "unsafe_url:private_host"],
    ["IP privado do compose", "http://10.0.0.7:8080/x", "unsafe_url:private_host"],
    ["CGNAT (só a guarda por IP pega)", "https://100.64.0.1/x", "unsafe_url:private_ip"],
    ["esquema que não é http", "file:///etc/passwd", "unsafe_url:scheme"],
    ["lixo", "não é url", "unsafe_url:invalid"],
    // Parece Storage, mas não é a origem DESTA instalação: não herda a exceção.
    ["Storage de outra origem", "http://127.0.0.1:54321/storage/v1/object/sign/x?token=t", "unsafe_url:private_host"],
  ])("recusa %s", async (_nome, url, motivo) => {
    await expect(assertUrlDeMidiaSegura(url)).rejects.toThrow(motivo);
  });
});

describe("extrairObjetoCompartilhadoDoProprioStorage", () => {
  const ORG_A = "11111111-1111-4111-8111-111111111111";
  const ORG_B = "22222222-2222-4222-8222-222222222222";
  const base = env.NEXT_PUBLIC_SUPABASE_URL;

  it.each([
    [
      "campanha",
      `${base}/storage/v1/object/sign/whatsapp-media/${ORG_A}/campaigns/abc.png?token=expirado`,
      { bucket: "whatsapp-media", path: `${ORG_A}/campaigns/abc.png` },
    ],
    [
      "prospecção fria",
      `${base}/storage/v1/object/sign/whatsapp-media/${ORG_A}/prospecting/abc.mp4?token=expirado`,
      { bucket: "whatsapp-media", path: `${ORG_A}/prospecting/abc.mp4` },
    ],
    [
      "passo de follow-up",
      `${base}/storage/v1/object/sign/whatsapp-media/${ORG_A}/followups/abc.pdf?token=expirado`,
      { bucket: "whatsapp-media", path: `${ORG_A}/followups/abc.pdf` },
    ],
    [
      "resposta rápida",
      `${base}/storage/v1/object/sign/whatsapp-media/${ORG_A}/templates/tpl-1/abc.ogg?token=expirado`,
      { bucket: "whatsapp-media", path: `${ORG_A}/templates/tpl-1/abc.ogg` },
    ],
    [
      "PDF de proposta",
      `${base}/storage/v1/object/sign/propostas/${ORG_A}/prop-1.pdf?token=expirado`,
      { bucket: "propostas", path: `${ORG_A}/prop-1.pdf` },
    ],
  ])("extrai %s da própria organização", (_nome, url, esperado) => {
    expect(extrairObjetoCompartilhadoDoProprioStorage(url, ORG_A)).toEqual(esperado);
  });

  it.each([
    ["outra organização", `${base}/storage/v1/object/sign/whatsapp-media/${ORG_B}/campaigns/abc.png?token=t`],
    ["outra origem", `https://outro.exemplo.com/storage/v1/object/sign/whatsapp-media/${ORG_A}/campaigns/abc.png?token=t`],
    ["pasta de conversa", `${base}/storage/v1/object/sign/whatsapp-media/${ORG_A}/conv-123/abc.png?token=t`],
    ["escape com %2e%2e", `${base}/storage/v1/object/sign/whatsapp-media/${ORG_A}/campaigns/%2e%2e/conv-123/abc.png?token=t`],
    ["escape com ..", `${base}/storage/v1/object/sign/whatsapp-media/${ORG_A}/campaigns/../conv-123/abc.png?token=t`],
    ["bucket internal-media", `${base}/storage/v1/object/sign/internal-media/${ORG_A}/campaigns/abc.png?token=t`],
    ["bucket lgpd-exports", `${base}/storage/v1/object/sign/lgpd-exports/${ORG_A}/export.zip?token=t`],
    ["proposta com subpasta", `${base}/storage/v1/object/sign/propostas/${ORG_A}/sub/prop-1.pdf?token=t`],
    ["proposta sem extensão .pdf", `${base}/storage/v1/object/sign/propostas/${ORG_A}/prop-1.png?token=t`],
  ])("recusa %s", (_nome, url) => {
    expect(extrairObjetoCompartilhadoDoProprioStorage(url, ORG_A)).toBeNull();
  });
});
