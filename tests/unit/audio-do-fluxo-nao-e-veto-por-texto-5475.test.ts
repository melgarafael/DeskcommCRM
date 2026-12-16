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
 *
 * ─── Figurinha e nota de vídeo, PELO TURNO ─────────────────────────────────
 *
 * Os dois também saem sem legenda (`sendSticker` só leva o arquivo; o
 * `sendVideo` com `asNote` vai sem `caption`). O último bloco roda o turno de
 * follow-up de verdade (`createFollowupTurnHandler`) e julga, com o gate
 * `spinning` real, a chave que o turno entregou à cadeia — e não a função de
 * chave chamada à mão. Voltar `textoVaiAoCliente` a olhar só o áudio
 * (`followup-turn.ts`) deixa esses casos vermelhos: o turno deixa de mandar
 * `chaveDeRepeticao` e o gate volta a julgar o texto que não sai.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobRow } from "@/lib/agent-engine/queue/queue";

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

// ─── Dublês do turno (só o último bloco os usa) ────────────────────────────
// A cadeia é a REAL, exceto `runBeforeSend`: ele só anota o que o turno lhe
// entregou. Os gates (`BEFORE_SEND_GATES`) seguem os do produto.
const { chamadasDaCadeia } = vi.hoisted(() => ({
  chamadasDaCadeia: [] as Array<{ body: string; chaveDeRepeticao?: string }>,
}));
vi.mock("@/lib/agent-engine/guardrails/before-send", async (original) => ({
  ...(await original<typeof import("@/lib/agent-engine/guardrails/before-send")>()),
  runBeforeSend: vi.fn(async (args: { body: string; chaveDeRepeticao?: string }) => {
    chamadasDaCadeia.push({ body: args.body, ...(args.chaveDeRepeticao !== undefined ? { chaveDeRepeticao: args.chaveDeRepeticao } : {}) });
    return { status: "sent", outcome: { kind: "sent" }, trace: [] };
  }),
}));
vi.mock("@/lib/agent-engine/agent/human-handoff", () => ({ isLeadInHandoff: vi.fn(async () => false) }));
vi.mock("@/lib/agent-engine/edge/crm/get-lead-context", () => ({
  getLeadContext: vi.fn(async () => ({
    ok: true,
    context: { contact: { is_blocked: false } },
    lgpd: { isAnonymized: false, isProspecting: false, legalBasis: {} },
  })),
}));
vi.mock("@/lib/agent-engine/cron/scheduler", () => ({ scheduleCronJob: vi.fn(async () => undefined) }));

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

describe("figurinha e nota de vídeo PELO TURNO — a chave que o turno entrega é o arquivo", () => {
  const ORG = "org-1";
  const LEAD = "lead-1";
  const CONVERSA = "conversa-1";
  const boundary = {
    organization_id: ORG,
    contact_id: LEAD,
    conversation_id: CONVERSA,
    service_revision: 1,
    demanda_id: null,
    demanda_revision: null,
  };

  function job(payload: Record<string, unknown>): JobRow {
    const agora = new Date("2026-11-30T12:00:00Z");
    return {
      id: "job-1",
      organization_id: ORG,
      contact_id: LEAD,
      kind: "followup_turn",
      source_event_id: null,
      payload: {
        followup_enrollment_id: "11111111-1111-4111-8111-111111111111",
        node_id: "a1",
        purpose: "send_message",
        fixed_body: TEXTO_DO_PASSO,
        ...payload,
        service_boundary: boundary,
      },
      status: "running",
      priority: 0,
      run_after: agora,
      attempts: 1,
      max_attempts: 3,
      last_error: null,
      locked_by: "w1",
      locked_at: agora,
      created_at: agora,
    } as JobRow;
  }

  function fakePool() {
    const query = vi.fn(async (sql: string): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number }> => {
      if (sql.includes("d.fechada_em::text")) return { rows: [{ ...boundary, status: "open", demanda_fechada_em: null }] };
      // O número é o do QR Code (o canal que entrega figurinha e bolinha), com a
      // conversa recente: a janela não é o assunto aqui.
      if (/from channel_sessions s/.test(sql)) {
        return { rows: [{ provider: "waha", last_inbound_at: new Date("2026-11-30T11:00:00Z") }] };
      }
      if (/from conversations/.test(sql)) return { rows: [{ id: CONVERSA, channel_session_id: "canal-1", archived_at: null }] };
      if (sql.includes("select current_node_id, status from followup_enrollments")) {
        return { rows: [{ current_node_id: "a1", status: "active" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    return { query } as never;
  }

  function deps() {
    return {
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      clock: () => new Date("2026-11-30T12:00:00Z"),
      crmCfg: {},
      llmCfg: {},
      knobs: {},
      channel: () => ({ send: vi.fn(async () => ({ ok: true })) }),
      completeFollowupTurn: vi.fn(async () => undefined),
    } as never;
  }

  let criarHandler: typeof import("@/lib/agent-engine/agent/followup-turn").createFollowupTurnHandler;
  beforeAll(async () => {
    ({ createFollowupTurnHandler: criarHandler } = await import("@/lib/agent-engine/agent/followup-turn"));
  }, 60_000);
  beforeEach(() => {
    chamadasDaCadeia.length = 0;
  });

  /** Roda o turno de um passo e devolve o que ele entregou à cadeia. */
  async function oQueOTurnoEntrega(payload: Record<string, unknown>) {
    const antes = chamadasDaCadeia.length;
    await criarHandler(deps())(job(payload), fakePool(), { workerId: "w1" });
    expect(chamadasDaCadeia.length).toBe(antes + 1);
    return chamadasDaCadeia[chamadasDaCadeia.length - 1]!;
  }

  /** O que a janela grava de um envio: a chave, ou o corpo (before-send). */
  const gravado = (envio: { body: string; chaveDeRepeticao?: string }) => envio.chaveDeRepeticao ?? envio.body;

  /** O gate REAL julgando o envio que o turno montou, contra a janela dada. */
  function julgar(envio: { body: string; chaveDeRepeticao?: string }, ...anteriores: string[]) {
    return gateSpinning!.evaluate(
      baseCtx({
        body: envio.body,
        ...(envio.chaveDeRepeticao !== undefined ? { chaveDeRepeticao: envio.chaveDeRepeticao } : {}),
        spinning: { knobs: SPINNING_DEFAULTS, window: janela(...anteriores) },
      }),
    );
  }

  const casos = [
    {
      nome: "figurinha",
      escolha: "figurinha",
      arquivos: ["https://cdn.exemplo.com/f/um.webp", "https://cdn.exemplo.com/f/dois.webp", "https://cdn.exemplo.com/f/tres.webp"],
    },
    {
      nome: "nota de vídeo",
      escolha: "nota_de_video",
      arquivos: ["https://cdn.exemplo.com/v/um.mp4", "https://cdn.exemplo.com/v/dois.mp4", "https://cdn.exemplo.com/v/tres.mp4"],
    },
  ] as const;

  for (const caso of casos) {
    it(`⭐ ${caso.nome}: arquivos DIFERENTES com o mesmo texto PASSAM`, async () => {
      const envios = [];
      for (const url of caso.arquivos) {
        envios.push(await oQueOTurnoEntrega({ fixed_media_url: url, fixed_enviar_como: caso.escolha }));
      }
      // O texto do passo não sai: não pode ser ele a chave.
      for (const envio of envios) expect(envio.chaveDeRepeticao).toBeDefined();
      expect(julgar(envios[2]!, gravado(envios[0]!), gravado(envios[1]!))).toEqual({ pass: true });
    });

    it(`${caso.nome}: o MESMO arquivo repetido segue VETADO`, async () => {
      const payload = { fixed_media_url: caso.arquivos[0], fixed_enviar_como: caso.escolha };
      const um = await oQueOTurnoEntrega(payload);
      const dois = await oQueOTurnoEntrega(payload);
      const tres = await oQueOTurnoEntrega(payload);
      expect(julgar(tres, gravado(um), gravado(dois))).toMatchObject({ pass: false, code: "mass_identical" });
    });
  }

  it("controle: a mesma imagem sem a escolha sai COM legenda — a chave segue sendo o texto, e o texto repetido é vetado", async () => {
    const envios = [];
    for (const url of casos[0].arquivos) envios.push(await oQueOTurnoEntrega({ fixed_media_url: url }));
    for (const envio of envios) expect(envio.chaveDeRepeticao).toBeUndefined();
    expect(julgar(envios[2]!, gravado(envios[0]!), gravado(envios[1]!))).toMatchObject({
      pass: false,
      code: "mass_identical",
    });
  });
});
