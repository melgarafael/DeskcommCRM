/**
 * O MATERIAL DA EMPRESA ACEITA VÍDEO — e recusa o que não processa (#5326).
 *
 * A régua mora em `lib/materiais/materiais.ts` e é lida pela LISTA que o modelo
 * vê e pelo PREPARO que copia o arquivo. O defeito que esta prova fecha é o
 * "aceitar o MIME e fingir que funcionou": um `.mp4` dentro do bucket (50 MB)
 * mas acima dos 16 MB do WhatsApp morre no provider DEPOIS da cópia, e o
 * cliente fica com a promessa sem o vídeo. Por isso o caso do teto é medido nas
 * duas bordas (16 MB passa, 16 MB + 1 byte recusa) e o PDF de 20 MB é o
 * CONTROLE: se o teto do vídeo vazasse para todo material, ele reprovaria.
 *
 * Antes desta entrega, `tipoDeMaterial("m.mp4", "video/mp4")` devolvia
 * `{ ok: false }` e `tamanhoDoMaterialAceito` não existia — os casos abaixo
 * falham no código antigo por asserção e por import.
 */
import { describe, expect, it } from "vitest";

import {
  materialCompativelComCanal,
  tamanhoDoMaterialAceito,
  tamanhoMaximoDoMaterial,
  tipoDeMaterial,
  TAMANHO_MAXIMO_DO_MATERIAL,
  TAMANHO_MAXIMO_DO_VIDEO_DO_MATERIAL,
} from "./materiais";

const MB = 1024 * 1024;

describe("tipoDeMaterial — vídeo MP4/3GP/MOV entram, áudio continua fora", () => {
  it("MP4 declarado sai como VÍDEO, com o MIME declarado", () => {
    expect(tipoDeMaterial("org/1.mp4", "video/mp4")).toEqual({
      ok: true,
      type: "video",
      mime: "video/mp4",
    });
  });

  it("sem MIME, a extensão decide — é o que o caminho de upload grava", () => {
    expect(tipoDeMaterial("org/1.mp4", null)).toMatchObject({ ok: true, type: "video" });
    expect(tipoDeMaterial("org/1.3gp", null)).toMatchObject({ ok: true, type: "video" });
    expect(tipoDeMaterial("org/1.mov", null)).toMatchObject({ ok: true, type: "video" });
  });

  it("`video/quicktime` declarado também passa (o .mov do iPhone)", () => {
    expect(tipoDeMaterial("org/1.mov", "video/quicktime")).toMatchObject({
      ok: true,
      type: "video",
    });
  });

  it("áudio é RECUSADO com código e motivo — nota de voz não é material", () => {
    const r = tipoDeMaterial("org/1.ogg", "audio/ogg");
    expect(r).toMatchObject({ ok: false, code: "material_tipo_recusado" });
    if (!r.ok) expect(r.motivo).toContain("nota de voz");
  });

  it("`.webm` continua recusado: a mesma extensão serve a áudio e a vídeo", () => {
    const r = tipoDeMaterial("org/1.webm", null);
    expect(r).toMatchObject({ ok: false, code: "material_tipo_recusado" });
    if (!r.ok) expect(r.motivo).toContain("não tem tipo identificável");
  });
});

describe("tamanhoDoMaterialAceito — o teto do vídeo é o do WhatsApp (16 MB)", () => {
  it("o teto por tipo: 16 MB no vídeo, 50 MB no documento e na imagem", () => {
    expect(TAMANHO_MAXIMO_DO_VIDEO_DO_MATERIAL).toBe(16 * MB);
    expect(tamanhoMaximoDoMaterial("video")).toBe(TAMANHO_MAXIMO_DO_VIDEO_DO_MATERIAL);
    expect(tamanhoMaximoDoMaterial("document")).toBe(TAMANHO_MAXIMO_DO_MATERIAL);
    expect(tamanhoMaximoDoMaterial("image")).toBe(TAMANHO_MAXIMO_DO_MATERIAL);
  });

  it("vídeo de exatamente 16 MB passa (a borda de baixo)", () => {
    expect(tamanhoDoMaterialAceito("video", TAMANHO_MAXIMO_DO_VIDEO_DO_MATERIAL)).toEqual({
      ok: true,
    });
  });

  it("vídeo de 16 MB + 1 byte é RECUSADO com código e o número no texto", () => {
    const r = tamanhoDoMaterialAceito("video", TAMANHO_MAXIMO_DO_VIDEO_DO_MATERIAL + 1);
    expect(r).toMatchObject({ ok: false, code: "material_grande_demais" });
    if (!r.ok) {
      expect(r.motivo).toContain("16 MB");
      expect(r.motivo).toContain("vídeo");
    }
  });

  it("CONTROLE: PDF de 20 MB passa — o teto de 16 MB não vazou para o documento", () => {
    expect(tamanhoDoMaterialAceito("document", 20 * MB)).toEqual({ ok: true });
  });

  it("documento acima dos 50 MB do bucket continua recusado", () => {
    expect(tamanhoDoMaterialAceito("document", TAMANHO_MAXIMO_DO_MATERIAL + 1)).toMatchObject({
      ok: false,
      code: "material_grande_demais",
    });
  });

  it("tamanho ausente ou zero é `material_tamanho_invalido`, não `grande_demais`", () => {
    for (const tamanho of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(tamanhoDoMaterialAceito("video", tamanho)).toMatchObject({
        ok: false,
        code: "material_tamanho_invalido",
      });
    }
  });
});

describe("materialCompativelComCanal — Instagram continua só PDF e imagem", () => {
  it("WhatsApp leva vídeo; Instagram não", () => {
    expect(materialCompativelComCanal("video", "video/mp4", "whatsapp")).toBe(true);
    expect(materialCompativelComCanal("video", "video/mp4", "instagram")).toBe(false);
    expect(materialCompativelComCanal("image", "image/png", "instagram")).toBe(true);
    expect(materialCompativelComCanal("document", "application/pdf", "instagram")).toBe(true);
  });
});
