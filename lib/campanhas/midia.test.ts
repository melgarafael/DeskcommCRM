/**
 * A mídia da campanha por QR (#5310): a referência pertence à organização, a
 * régua de tipo/tamanho é a da Prospecção, e o despacho com mídia NÃO vira
 * texto vazio. Nada aqui toca o banco: o Storage é um dublê.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import {
  colunasDaMidia,
  conferirMidiaDaCampanha,
  conteudoDeEnvioDaCampanha,
  lerMidiaDaCampanha,
  midiaPertenceACampanha,
  prepararMidiaDaCampanha,
  TETO_DE_LEGENDA_DA_CAMPANHA,
} from "./midia";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const CAMINHO = `${ORG}/campaigns/33333333-3333-4333-8333-333333333333.jpg`;

const imagem = { storage_path: CAMINHO, media_mime: "image/jpeg", media_size_bytes: 1024 * 1024 };

function storageFalso(resultado: { url?: string; erro?: string }) {
  const criar = vi.fn(async () => ({
    data: resultado.url ? { signedUrl: resultado.url } : null,
    error: resultado.erro ? { message: resultado.erro } : null,
  }));
  const from = vi.fn(() => ({ createSignedUrl: criar }));
  return { admin: { storage: { from } } as unknown as SupabaseClient, from, criar };
}

describe("midiaPertenceACampanha", () => {
  it("aceita o arquivo que a própria tela da campanha gravou nesta organização", () => {
    expect(midiaPertenceACampanha(ORG, CAMINHO)).toBe(true);
    expect(midiaPertenceACampanha(ORG, `${ORG}/campaigns/33333333-3333-4333-8333-333333333333.mp4`)).toBe(true);
  });

  it("recusa outra organização, a pasta de conversa, caminho absoluto e `..`", () => {
    expect(midiaPertenceACampanha(ORG, `${OUTRA_ORG}/campaigns/33333333-3333-4333-8333-333333333333.jpg`)).toBe(false);
    // Mídia de conversa: assiná-la entregaria o arquivo de um atendimento a toda a lista.
    expect(midiaPertenceACampanha(ORG, `${ORG}/5511999999999/foto.jpg`)).toBe(false);
    expect(midiaPertenceACampanha(ORG, `/${ORG}/campaigns/33333333-3333-4333-8333-333333333333.jpg`)).toBe(false);
    expect(midiaPertenceACampanha(ORG, `${ORG}/campaigns/../${ORG}/5511999999999/foto.jpg`)).toBe(false);
    // Sem o uuid que a rota gera, o caminho não é de um arquivo da fatia.
    expect(midiaPertenceACampanha(ORG, `${ORG}/campaigns/foto.jpg`)).toBe(false);
  });
});

describe("conferirMidiaDaCampanha", () => {
  it("imagem de 1 MB da pasta da campanha passa", () => {
    expect(conferirMidiaDaCampanha(ORG, imagem)).toMatchObject({ ok: true, tipo: "image", mime: "image/jpeg" });
  });

  it("áudio e vídeo acima do teto são recusados pela régua da Prospecção", () => {
    const audio = conferirMidiaDaCampanha(ORG, { ...imagem, media_mime: "audio/ogg" });
    expect(audio.ok).toBe(false);
    const videoGrande = conferirMidiaDaCampanha(ORG, {
      storage_path: CAMINHO.replace(".jpg", ".mp4"),
      media_mime: "video/mp4",
      media_size_bytes: 17 * 1024 * 1024,
    });
    expect(videoGrande.ok).toBe(false);
  });

  it("caminho de outra organização é recusado ANTES do tipo: o defeito é de acesso", () => {
    const r = conferirMidiaDaCampanha(ORG, { ...imagem, storage_path: `${OUTRA_ORG}/campaigns/33333333-3333-4333-8333-333333333333.jpg` });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.motivo).toMatch(/esta organização/);
  });
});

describe("despacho com mídia", () => {
  it("com mídia, a mensagem é do tipo dela e o texto vira legenda — nunca `text` vazio", () => {
    const conteudo = conteudoDeEnvioDaCampanha({
      corpo: "",
      midia: { tipo: "image", mime: "image/jpeg", url: "https://storage/x.jpg" },
    });
    expect(conteudo).toEqual({
      type: "image",
      body: "",
      media_url: "https://storage/x.jpg",
      media_mime: "image/jpeg",
    });
    // A mensagem tem conteúdo mesmo sem legenda: `media_url` é o que o envio exige.
    expect(conteudo.type).not.toBe("text");
  });

  it("sem mídia, segue texto livre como sempre", () => {
    expect(conteudoDeEnvioDaCampanha({ corpo: "Oi", midia: null })).toEqual({ type: "text", body: "Oi" });
  });

  it("a legenda cabe no teto do WhatsApp", () => {
    expect(TETO_DE_LEGENDA_DA_CAMPANHA).toBe(1024);
  });
});

describe("prepararMidiaDaCampanha", () => {
  it("assina a URL do arquivo da organização", async () => {
    const { admin, from } = storageFalso({ url: "https://storage/assinada.jpg" });
    const r = await prepararMidiaDaCampanha(admin, ORG, imagem);
    expect(r).toMatchObject({ ok: true, tipo: "image", url: "https://storage/assinada.jpg" });
    expect(from).toHaveBeenCalledWith("whatsapp-media");
  });

  it("caminho de outra organização NÃO chega ao Storage", async () => {
    const { admin, criar } = storageFalso({ url: "https://storage/assinada.jpg" });
    const r = await prepararMidiaDaCampanha(admin, ORG, {
      ...imagem,
      storage_path: `${OUTRA_ORG}/campaigns/33333333-3333-4333-8333-333333333333.jpg`,
    });
    expect(r).toMatchObject({ ok: false });
    expect(criar).not.toHaveBeenCalled();
  });

  it("arquivo sumido do Storage é recusa, e não `manda só o texto`", async () => {
    const { admin } = storageFalso({ erro: "not found" });
    await expect(prepararMidiaDaCampanha(admin, ORG, imagem)).resolves.toMatchObject({ ok: false });
  });

  it("campanha sem mídia não chama o Storage", async () => {
    const { admin, from } = storageFalso({ url: "https://storage/x.jpg" });
    await expect(prepararMidiaDaCampanha(admin, ORG, null)).resolves.toBeNull();
    expect(from).not.toHaveBeenCalled();
  });
});

describe("colunas e leitura", () => {
  it("`null` limpa a referência nas três colunas", () => {
    expect(colunasDaMidia(null)).toEqual({
      midia_storage_path: null,
      midia_media_mime: null,
      midia_media_size_bytes: null,
    });
  });

  it("a linha da campanha volta a virar o descritor", () => {
    expect(lerMidiaDaCampanha(colunasDaMidia(imagem))).toEqual(imagem);
    expect(lerMidiaDaCampanha({ midia_storage_path: null })).toBeNull();
  });
});
