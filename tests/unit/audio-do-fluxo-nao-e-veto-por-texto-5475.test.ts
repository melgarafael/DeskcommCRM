/**
 * O PASSO DE ÁUDIO DO FLUXO NÃO É VETADO POR UM TEXTO QUE NÃO É ENVIADO (#5475).
 *
 * ─── O que foi medido ──────────────────────────────────────────────────────
 *
 * Num fluxo com vários passos de áudio, cada passo exige um `body`
 * (`lib/followup/graph-schema.ts`), mas o transporte manda `sendVoice` SEM
 * legenda (`lib/waha/media-send.ts`): o cliente recebe a VOZ, não o texto. A
 * cadeia, porém, julgava esse mesmo texto no gate `spinning`
 * (`lib/agent-engine/guardrails/before-send.ts`) e o gravava em
 * `outbound_copies`. Três passos de áudio com o mesmo texto-placeholder — o
 * caso do relato — colidiam entre si e o terceiro era ADIADO com
 * `mass_identical` antes de chegar ao conector, por um texto que ninguém leu.
 *
 * ─── A régua que este arquivo trava ────────────────────────────────────────
 *
 * 1. áudios DIFERENTES com o mesmo texto PASSAM (a chave é o arquivo);
 * 2. o MESMO áudio reenviado continua VETADO (é a mesma mensagem em massa);
 * 3. TEXTO repetido continua VETADO (a trava não foi afrouxada);
 * 4. o CONTROLE prova que a diferença é a chave, e não o gate desligado: o
 *    mesmo contexto SEM a chave de áudio é vetado. Voltando a chave a ser o
 *    `body` do passo, os casos 1 e o controle trocam de lado e este arquivo
 *    reprova.
 *
 * `baseCtx` é próprio deste arquivo, como em `gate-registro-sem-efeito.test.ts`
 * (sem fixture compartilhada de `GateContext`).
 */
import { describe, expect, it } from "vitest";

import { BEFORE_SEND_GATES, type GateContext } from "@/lib/agent-engine/guardrails/before-send";
import { chaveDaCopia } from "@/lib/agent-engine/spinning/chave-da-copia";
import { hashNormalized, normalizeCopy } from "@/lib/agent-engine/spinning/engine";
import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";

/** O texto-placeholder do passo de áudio (mais de 15 caracteres: não é isento). */
const TEXTO_DO_PASSO = "segue o áudio explicando";
const AUDIO_1 = "https://cdn.exemplo.com/audios/passo-1.ogg";
const AUDIO_2 = "https://cdn.exemplo.com/audios/passo-2.ogg";
const AUDIO_3 = "https://cdn.exemplo.com/audios/passo-3.ogg";

const gateSpinning = BEFORE_SEND_GATES.find((gate) => gate.name === "spinning");
if (gateSpinning === undefined) throw new Error("o gate `spinning` sumiu da cadeia");

/** A janela como o store a entrega: chave normalizada + hash, mais recente primeiro. */
function janela(...chaves: string[]) {
  return chaves.map((chave) => {
    const normalizedText = normalizeCopy(chave);
    return { normalizedText, normalizedHash: hashNormalized(normalizedText) };
  });
}

function baseCtx(overrides: Partial<GateContext> = {}): GateContext {
  return {
    now: new Date("2026-11-30T12:00:00Z"),
    body: TEXTO_DO_PASSO,
    optedOut: false,
    provider: "waha",
    pacing: {
      knobs: PACING_DEFAULTS,
      state: { lastSentAt: null, sentToday: 0, numberActivatedAt: null },
      crmDailyLimit: null,
    },
    spinning: { knobs: SPINNING_DEFAULTS, window: [] },
    promise: { table: null },
    semanticPromise: null,
    disclosure: { template: null, isFirstOutbound: false, mode: "inject" },
    lgpd: null,
    casesEnabled: false,
    hasOpenCase: false,
    openedCaseThisTurn: false,
    ...overrides,
  };
}

describe("chaveDaCopia — a chave é o que sai", () => {
  it("áudio: a chave é o ARQUIVO, e o texto do passo fica de fora", () => {
    const chave = chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: "audio", url: AUDIO_1 } });
    expect(chave).toContain("cdn.exemplo.com/audios/passo-1.ogg");
    expect(chave).not.toContain(TEXTO_DO_PASSO);
  });

  it("áudios diferentes com o MESMO texto geram chaves diferentes", () => {
    const um = chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: "audio", url: AUDIO_1 } });
    const dois = chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: "audio", url: AUDIO_2 } });
    expect(um).not.toBe(dois);
  });

  it("imagem, vídeo e documento saem COM legenda: a chave continua sendo o texto", () => {
    for (const tipo of ["image", "video", "document"] as const) {
      expect(chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: tipo, url: AUDIO_1 } })).toBe(
        TEXTO_DO_PASSO,
      );
    }
  });

  it("sem mídia (texto puro) a chave é o próprio corpo", () => {
    expect(chaveDaCopia({ body: TEXTO_DO_PASSO })).toBe(TEXTO_DO_PASSO);
    expect(chaveDaCopia({ body: TEXTO_DO_PASSO, midia: null })).toBe(TEXTO_DO_PASSO);
  });
});

describe("o gate `spinning` no passo de áudio do fluxo", () => {
  it("⭐ áudios DIFERENTES com o mesmo texto PASSAM — e o texto, sozinho, ainda vetaria", () => {
    // A janela é a do DEFEITO: os dois passos de áudio anteriores gravaram o
    // TEXTO (era o que a cadeia gravava antes desta correção), mais o mesmo
    // texto do passo que está saindo agora.
    const spinning = {
      knobs: SPINNING_DEFAULTS,
      window: janela(TEXTO_DO_PASSO, TEXTO_DO_PASSO),
    };
    // A chave nova: o ARQUIVO do 3º áudio, que não está na janela → passa.
    const ctx = baseCtx({
      spinning,
      chaveDeRepeticao: chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: "audio", url: AUDIO_3 } }),
    });
    expect(gateSpinning.evaluate(ctx)).toEqual({ pass: true });

    // CONTROLE (o defeito da issue): sem a chave de áudio, o TEXTO do 3º passo
    // colide duas vezes na janela e o gate veta. É este vermelho que a correção
    // existe para virar — e ele volta se alguém voltar a chavear pelo texto.
    expect(gateSpinning.evaluate(baseCtx({ spinning }))).toMatchObject({
      pass: false,
      code: "mass_identical",
    });
  });

  it("áudios DIFERENTES gravados pela chave nova não colidem entre si na janela", () => {
    const ctx = baseCtx({
      spinning: {
        knobs: SPINNING_DEFAULTS,
        window: janela(
          chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: "audio", url: AUDIO_1 } }),
          chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: "audio", url: AUDIO_2 } }),
        ),
      },
      chaveDeRepeticao: chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: "audio", url: AUDIO_3 } }),
    });
    expect(gateSpinning.evaluate(ctx)).toEqual({ pass: true });
  });

  it("o MESMO áudio reenviado três vezes continua VETADO", () => {
    const mesmaChave = chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: "audio", url: AUDIO_1 } });
    const ctx = baseCtx({
      spinning: { knobs: SPINNING_DEFAULTS, window: janela(mesmaChave, mesmaChave) },
      chaveDeRepeticao: mesmaChave,
    });
    expect(gateSpinning.evaluate(ctx)).toMatchObject({ pass: false, code: "mass_identical" });
  });

  it("o MESMO áudio cujo endereço fala de pagamento continua VETADO (a isenção de link não alcança a chave)", () => {
    for (const url of ["https://cdn.exemplo.com/audios/como-pagar-pix.ogg", "http://cdn.exemplo.com/audios/boleto.ogg"]) {
      const mesmaChave = chaveDaCopia({ body: TEXTO_DO_PASSO, midia: { type: "audio", url } });
      const ctx = baseCtx({
        spinning: { knobs: SPINNING_DEFAULTS, window: janela(mesmaChave, mesmaChave) },
        chaveDeRepeticao: mesmaChave,
      });
      expect(gateSpinning.evaluate(ctx)).toMatchObject({ pass: false, code: "mass_identical" });
    }
  });

  it("TEXTO repetido continua vetado — a trava não foi afrouxada", () => {
    const ctx = baseCtx({
      spinning: { knobs: SPINNING_DEFAULTS, window: janela(TEXTO_DO_PASSO, TEXTO_DO_PASSO) },
    });
    expect(gateSpinning.evaluate(ctx)).toMatchObject({ pass: false, code: "mass_identical" });
  });

  it("texto curto isento continua isento (a allowlist da trava não mudou)", () => {
    const ctx = baseCtx({ body: "Áudio 1", spinning: { knobs: SPINNING_DEFAULTS, window: janela("Áudio 1", "Áudio 1") } });
    expect(gateSpinning.evaluate(ctx)).toEqual({ pass: true });
  });
});
