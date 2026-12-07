/**
 * #5277 (item 1) — O ARQUIVO DO PASSO: as regras que a TELA, a ROTA de upload e
 * o ENVIO compartilham.
 *
 * O que este arquivo fixa, e por quê:
 *
 *  (a) tipo e teto são os do ENVIO (`classificarMidiaComLegenda` + as
 *      constantes da Resposta rápida) — nenhuma tabela de MIME paralela, para a
 *      tela não aceitar o que o canal recusa;
 *  (b) o caminho tem a forma `{org}/followups/<uuid>.<ext>` e a posse é
 *      conferida NA LEITURA: caminho de outra empresa é recusa, nunca arquivo
 *      alheio assinado;
 *  (c) o envio assina o caminho na hora e devolve a mídia no MESMO vocabulário
 *      do passo com URL (#2734) — o emissor não muda;
 *  (d) a URL colada continua valendo byte a byte (retrocompatibilidade), e o
 *      caminho vence quando os dois existem (quem subiu um arquivo trocou o anexo).
 *
 * Sabotagem prevista: apagar a conferência de posse deixa vermelho o caso do
 * caminho de outra organização; apagar a assinatura deixa vermelho o caso do
 * arquivo que chega ao envio.
 */
import { describe, expect, it, vi } from "vitest";

import {
  MOTIVO_ARQUIVO_DO_PASSO_FORA_DA_ORGANIZACAO,
  MOTIVO_ARQUIVO_DO_PASSO_SUMIU,
  caminhoDaMidiaDoPasso,
  extensaoDoNome,
  midiaDoPassoPertenceAOrganizacao,
  resolverMidiaDoPasso,
  tamanhoDaMidiaDoPassoAceito,
  tamanhoMaximoDaMidiaDoPasso,
  tipoDaMidiaDoPasso,
} from "./midia-do-passo";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const UUID = "33333333-3333-4333-8333-333333333333";
const MB = 1024 * 1024;

/** O assinador de mentira: só os caminhos "no Storage" voltam com URL. */
function assinador(noStorage: readonly string[] = []) {
  return vi.fn(async (caminho: string) =>
    noStorage.length === 0 || noStorage.includes(caminho)
      ? `https://storage.exemplo/${caminho}?assinado=1`
      : null,
  );
}

describe("tipoDaMidiaDoPasso — a régua do ENVIO (#2734/#2972/#5277)", () => {
  it.each([
    ["oferta.pdf", "application/pdf", "document", "application/pdf"],
    ["tabela.xlsx", "", "document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["foto.png", "", "image", "image/png"],
    ["foto.jpg", "image/jpeg", "image", "image/jpeg"],
    ["video.mp4", "video/mp4", "video", "video/mp4"],
    ["nota.ogg", "", "audio", "audio/ogg"],
    // O tipo DECLARADO não muda nada: o envio só vê a extensão do caminho.
    ["foto.png", "application/pdf", "image", "image/png"],
  ])("%s (%s) sai como %s", (nome, _mimeDeclarado, tipo, mimeEsperado) => {
    const r = tipoDaMidiaDoPasso(nome);
    expect(r.ok && r.type).toBe(tipo);
    expect(r.ok && r.mime).toBe(mimeEsperado);
  });

  it("sem extensão reconhecida e sem MIME declarado: RECUSA com o texto da régua", () => {
    const r = tipoDaMidiaDoPasso("arquivo");
    expect(r.ok).toBe(false);
    expect(!r.ok && r.motivo).toContain("tipo identificável");
  });

  it(".webm continua recusado — a mesma extensão serve a áudio e a vídeo", () => {
    expect(tipoDaMidiaDoPasso("clipe.webm").ok).toBe(false);
  });
});

describe("tamanhoDaMidiaDoPassoAceito — os tetos do WhatsApp, sem número novo", () => {
  it("imagem: 5 MB passa, 5 MB + 1 byte não", () => {
    expect(tamanhoMaximoDaMidiaDoPasso("image")).toBe(5 * MB);
    expect(tamanhoDaMidiaDoPassoAceito("image", 5 * MB).ok).toBe(true);
    const recusa = tamanhoDaMidiaDoPassoAceito("image", 5 * MB + 1);
    expect(recusa.ok).toBe(false);
    expect(!recusa.ok && recusa.motivo).toContain("5 MB");
  });

  it("vídeo e áudio: 16 MB; documento: 50 MB", () => {
    expect(tamanhoMaximoDaMidiaDoPasso("video")).toBe(16 * MB);
    expect(tamanhoMaximoDaMidiaDoPasso("audio")).toBe(16 * MB);
    expect(tamanhoMaximoDaMidiaDoPasso("document")).toBe(50 * MB);
    expect(tamanhoDaMidiaDoPassoAceito("video", 16 * MB).ok).toBe(true);
    expect(tamanhoDaMidiaDoPassoAceito("video", 16 * MB + 1).ok).toBe(false);
  });
});

describe("caminhoDaMidiaDoPasso — a forma que a leitura confere", () => {
  it("gera {org}/followups/<uuid>.<ext>", () => {
    expect(caminhoDaMidiaDoPasso(ORG, UUID, "pdf")).toBe(`${ORG}/followups/${UUID}.pdf`);
  });

  it("extensão com barra, em maiúsculas ou sem nada não vira caminho", () => {
    expect(caminhoDaMidiaDoPasso(ORG, UUID, "../x")).toBeNull();
    expect(caminhoDaMidiaDoPasso(ORG, UUID, "PDF")).toBeNull();
  });

  it("extensaoDoNome: minúsculas, sem ponto final e sem nome sem extensão", () => {
    expect(extensaoDoNome("Oferta.PDF")).toBe("pdf");
    expect(extensaoDoNome("sem-extensao")).toBeNull();
  });

  it("posse: só o caminho DESTA organização na forma gravada", () => {
    expect(midiaDoPassoPertenceAOrganizacao(`${ORG}/followups/${UUID}.png`, ORG)).toBe(true);
    expect(midiaDoPassoPertenceAOrganizacao(`${OUTRA_ORG}/followups/${UUID}.png`, ORG)).toBe(false);
    expect(midiaDoPassoPertenceAOrganizacao(`${ORG}/templates/${UUID}.png`, ORG)).toBe(false);
    expect(midiaDoPassoPertenceAOrganizacao(`${ORG}/followups/nao-e-uuid.png`, ORG)).toBe(false);
  });
});

describe("resolverMidiaDoPasso — o envio assina o caminho, a URL colada continua", () => {
  it("⭐ arquivo subido: vira mídia assinada, com o tipo lido do caminho", async () => {
    const caminho = `${ORG}/followups/${UUID}.mp4`;
    const assinar = assinador();
    const r = await resolverMidiaDoPasso(ORG, { media_storage_path: caminho }, assinar);

    expect(assinar).toHaveBeenCalledWith(caminho);
    expect(r).toEqual({
      ok: true,
      midia: { url: `https://storage.exemplo/${caminho}?assinado=1`, type: "video", mime: "video/mp4" },
    });
  });

  it("arquivo que sumiu do Storage: RECUSA com motivo — nunca texto solto", async () => {
    const caminho = `${ORG}/followups/${UUID}.png`;
    const r = await resolverMidiaDoPasso(ORG, { media_storage_path: caminho }, assinador(["outro"]));
    expect(r).toEqual({ ok: false, motivo: MOTIVO_ARQUIVO_DO_PASSO_SUMIU });
  });

  it("caminho de OUTRA organização: recusa ANTES de assinar", async () => {
    const assinar = assinador();
    const r = await resolverMidiaDoPasso(
      ORG,
      { media_storage_path: `${OUTRA_ORG}/followups/${UUID}.png` },
      assinar,
    );
    expect(r).toEqual({ ok: false, motivo: MOTIVO_ARQUIVO_DO_PASSO_FORA_DA_ORGANIZACAO });
    expect(assinar).not.toHaveBeenCalled();
  });

  it("URL colada: comportamento de antes, sem tocar no Storage", async () => {
    const assinar = assinador();
    const r = await resolverMidiaDoPasso(ORG, { media_url: "https://cdn.exemplo.com/oferta.png" }, assinar);
    expect(r).toEqual({
      ok: true,
      midia: { url: "https://cdn.exemplo.com/oferta.png", type: "image", mime: "image/png" },
    });
    expect(assinar).not.toHaveBeenCalled();
  });

  it("sem anexo: mídia nenhuma (o passo é de texto puro, como antes)", async () => {
    expect(await resolverMidiaDoPasso(ORG, {}, assinador())).toEqual({ ok: true, midia: null });
    expect(await resolverMidiaDoPasso(ORG, { media_url: "   " }, assinador())).toEqual({
      ok: true,
      midia: null,
    });
  });

  it("caminho e URL no mesmo passo: o CAMINHO vence (quem subiu trocou o anexo)", async () => {
    const caminho = `${ORG}/followups/${UUID}.pdf`;
    const r = await resolverMidiaDoPasso(
      ORG,
      { media_storage_path: caminho, media_url: "https://cdn.exemplo.com/antigo.pdf" },
      assinador(),
    );
    expect(r.ok && r.midia?.url).toBe(`https://storage.exemplo/${caminho}?assinado=1`);
  });
});
