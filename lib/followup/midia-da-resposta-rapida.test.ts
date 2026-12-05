/**
 * A MÍDIA DA RESPOSTA RÁPIDA NO PASSO DO FOLLOW-UP (#5277, ponto 2).
 *
 * O defeito: no modo Modelo o passo guardava só o `template_id`, o turno lia só
 * o `body` e a imagem/áudio da Resposta rápida ficavam de fora — sem aviso.
 *
 * O que este arquivo prende:
 *
 * - a mídia gravada é CONFERIDA antes de assinar (arquivo de outro modelo é
 *   recusa, não envio de arquivo alheio);
 * - a régua da Resposta rápida continua sendo a do Inbox (um áudio no máximo);
 * - o payload do envio: texto puro = uma bolha idêntica à de antes; imagem =
 *   texto como legenda; imagem + áudio = legenda na imagem; só áudio = texto em
 *   bolha própria ANTES da nota de voz, porque áudio não leva legenda (#3151).
 *
 * Sabotagem prevista: voltar a ler só o `body` em `followup-turn.ts` (ou parar
 * de usar `bolhasDoPasso`) deixa o caso da imagem sem `media` — e é o teste do
 * handler (`tests/unit/followup-resposta-rapida-com-midia-5277.test.ts`) que
 * fica vermelho, com o payload sem o arquivo.
 */
import { describe, expect, it, vi } from "vitest";

import type { MidiaDeTemplate } from "@/lib/templates/midias";

import {
  MOTIVO_ARQUIVO_DA_RESPOSTA_SUMIU,
  MOTIVO_MIDIA_DA_RESPOSTA_FORA_DO_MODELO,
  bolhasDoPasso,
  midiasDaRespostaRapida,
  prepararMidiasDaRespostaRapida,
  type MidiaDoPasso,
} from "./midia-da-resposta-rapida";

const ORG = "org-1";
const TEMPLATE = "22222222-2222-4222-8222-222222222222";

function imagem(nome = "aaaa1111-1111-4111-8111-111111111111.png"): MidiaDeTemplate {
  return { storage_path: `${ORG}/templates/${TEMPLATE}/${nome}`, media_mime: "image/png", media_size_bytes: 1234 };
}

function audio(nome = "bbbb2222-2222-4222-8222-222222222222.ogg"): MidiaDeTemplate {
  return { storage_path: `${ORG}/templates/${TEMPLATE}/${nome}`, media_mime: "audio/ogg", media_size_bytes: 4321 };
}

/** Assinador de mentira: devolve uma URL curta previsível por caminho. */
function assinadorFalso() {
  const chamadas: string[] = [];
  const assinar = vi.fn(async (caminho: string) => {
    chamadas.push(caminho);
    return `https://storage.exemplo/${caminho}?assinado=1`;
  });
  return { assinar, chamadas };
}

describe("midiasDaRespostaRapida — a coluna `midias` de message_templates", () => {
  it("linha sem `midias` é só texto: nenhuma mídia, nenhuma recusa", () => {
    expect(midiasDaRespostaRapida(undefined, ORG, TEMPLATE)).toEqual({ ok: true, midias: [] });
    expect(midiasDaRespostaRapida(null, ORG, TEMPLATE)).toEqual({ ok: true, midias: [] });
  });

  it("lê a entrada gravada pela rota de upload", () => {
    const lido = midiasDaRespostaRapida([imagem()], ORG, TEMPLATE);
    expect(lido.ok).toBe(true);
    expect(lido.ok && lido.midias).toHaveLength(1);
    expect(lido.ok && lido.midias[0]!.storage_path).toBe(imagem().storage_path);
  });

  it("arquivo de OUTRO modelo é recusa — não se assina caminho alheio", () => {
    const deOutro = { ...imagem(), storage_path: `${ORG}/templates/33333333-3333-4333-8333-333333333333/aaaa1111-1111-4111-8111-111111111111.png` };
    const lido = midiasDaRespostaRapida([deOutro], ORG, TEMPLATE);
    expect(lido).toEqual({ ok: false, motivo: MOTIVO_MIDIA_DA_RESPOSTA_FORA_DO_MODELO });
  });

  it("JSON que não é lista de entradas legíveis é recusa", () => {
    expect(midiasDaRespostaRapida([{ storage_path: 42 }], ORG, TEMPLATE).ok).toBe(false);
    expect(midiasDaRespostaRapida("oi", ORG, TEMPLATE).ok).toBe(false);
  });
});

describe("prepararMidiasDaRespostaRapida — assinatura e régua", () => {
  it("⭐ imagem: assina o caminho e devolve imagem com o mime do caminho", async () => {
    const { assinar, chamadas } = assinadorFalso();
    const preparo = await prepararMidiasDaRespostaRapida(assinar, { body: "Olha a oferta", midias: [imagem()] });

    expect(preparo.ok).toBe(true);
    expect(chamadas).toEqual([imagem().storage_path]);
    expect(preparo.ok && preparo.midias).toEqual([
      { url: `https://storage.exemplo/${imagem().storage_path}?assinado=1`, type: "image", mime: "image/png" },
    ]);
  });

  it("áudio: sai como áudio, pelo caminho e não pelo media_mime da linha", async () => {
    const { assinar } = assinadorFalso();
    const preparo = await prepararMidiasDaRespostaRapida(assinar, { body: "", midias: [audio()] });

    expect(preparo.ok && preparo.midias).toEqual([
      { url: `https://storage.exemplo/${audio().storage_path}?assinado=1`, type: "audio", mime: "audio/ogg" },
    ]);
  });

  it("arquivo que sumiu do Storage: RECUSA com motivo — o texto não sai sozinho", async () => {
    const assinar = vi.fn(async () => null);
    const preparo = await prepararMidiasDaRespostaRapida(assinar, { body: "Olha a oferta", midias: [imagem()] });
    expect(preparo).toEqual({ ok: false, motivo: MOTIVO_ARQUIVO_DA_RESPOSTA_SUMIU });
  });

  it("a régua da Resposta rápida continua valendo: dois áudios são recusa", async () => {
    const { assinar } = assinadorFalso();
    const preparo = await prepararMidiasDaRespostaRapida(assinar, {
      body: "",
      midias: [audio(), audio("cccc3333-3333-4333-8333-333333333333.ogg")],
    });
    expect(preparo.ok).toBe(false);
    expect(preparo.ok === false && preparo.motivo).toContain("no máximo um áudio");
  });

  it("controle: sem mídia nenhuma, nada é assinado", async () => {
    const { assinar } = assinadorFalso();
    const preparo = await prepararMidiasDaRespostaRapida(assinar, { body: "só texto", midias: [] });
    expect(preparo).toEqual({ ok: true, midias: [] });
    expect(assinar).not.toHaveBeenCalled();
  });
});

describe("bolhasDoPasso — o payload do envio", () => {
  const url = (tipo: "image" | "audio") => `https://storage.exemplo/${tipo}`;
  const soImagem: MidiaDoPasso = { url: url("image"), type: "image", mime: "image/png" };
  const soAudio: MidiaDoPasso = { url: url("audio"), type: "audio", mime: "audio/ogg" };

  it("texto puro: UMA bolha, byte a byte como antes", () => {
    expect(bolhasDoPasso("Oi, tudo bem?")).toEqual([{ body: "Oi, tudo bem?" }]);
  });

  it("⭐ imagem: o texto é a legenda do arquivo, na MESMA bolha", () => {
    expect(bolhasDoPasso("Olha a oferta", [soImagem])).toEqual([{ body: "Olha a oferta", media: soImagem }]);
  });

  it("imagem + áudio: legenda na imagem e o áudio em bolha própria, sem texto", () => {
    expect(bolhasDoPasso("Olha a oferta", [soImagem, soAudio])).toEqual([
      { body: "Olha a oferta", media: soImagem },
      { body: "", media: soAudio },
    ]);
  });

  it("só áudio: o texto sai ANTES, em bolha própria — áudio não leva legenda (#3151)", () => {
    expect(bolhasDoPasso("Segue o áudio", [soAudio], true)).toEqual([
      { body: "Segue o áudio" },
      { body: "", media: soAudio },
    ]);
  });

  it("só áudio e sem texto: uma bolha, a nota de voz", () => {
    expect(bolhasDoPasso("", [soAudio], true)).toEqual([{ body: "", media: soAudio }]);
  });

  it("controle: áudio do NÓ (sem `textoAntesDoAudio`) continua UMA bolha — o texto do editor não sai (#5475)", () => {
    expect(bolhasDoPasso("Texto que o editor exige", [soAudio])).toEqual([
      { body: "Texto que o editor exige", media: soAudio },
    ]);
  });
});
