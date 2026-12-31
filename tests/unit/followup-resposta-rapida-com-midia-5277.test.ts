/**
 * #5277 (ponto 2) — A RESPOSTA RÁPIDA DO PASSO LEVA A MÍDIA DELA.
 *
 * ## O defeito
 *
 * No modo Modelo o passo guarda o `template_id` de uma Resposta rápida. O turno
 * lia `select body from message_templates` e devolvia `{ tipo: 'texto', body }`:
 * a imagem e o áudio gravados em `message_templates.midias` (0643) ficavam de
 * fora, SEM aviso. Quem montava a sequência achava que tinha escolhido texto +
 * foto e o contato recebia só o texto.
 *
 * ## O que este arquivo prende (pelo HANDLER, com o payload do canal)
 *
 * - Resposta rápida com IMAGEM: uma bolha, com o texto de legenda e o arquivo
 *   assinado no emissor de sempre (`channel.send` → `sendMessageHandler`);
 * - resposta rápida SÓ DE TEXTO: uma bolha idêntica à de antes, sem `media`;
 * - resposta rápida com ÁUDIO: o áudio sai como nota de voz (sem legenda,
 *   #3151) e o texto vai numa bolha própria antes dele — o texto não some;
 * - arquivo que sumiu do Storage: o passo é RECUSADO com motivo, nunca um
 *   texto solto no lugar do arquivo.
 *
 * ## Sabotagem prevista
 *
 * Voltar o `select` a ler só `body` (ou devolver o passo sem `midias`) deixa os
 * casos da imagem e do áudio vermelhos: `send` recebe uma bolha só, sem
 * `media`. Devolver o código e rodar de novo volta ao verde.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobRow } from "@/lib/agent-engine/queue/queue";

const runBeforeSend = vi.fn(async (args: Record<string, unknown>) => {
  await (args.send as (b: string) => Promise<unknown>)(args.body as string);
  return { status: "sent", outcome: { kind: "sent" }, trace: [] };
});
vi.mock("@/lib/agent-engine/guardrails/before-send", () => ({ runBeforeSend }));

vi.mock("@/lib/agent-engine/agent/human-handoff", () => ({ isLeadInHandoff: vi.fn(async () => false) }));

vi.mock("@/lib/agent-engine/edge/crm/get-lead-context", () => ({
  getLeadContext: vi.fn(async () => ({
    ok: true,
    context: { contact: { is_blocked: false } },
    lgpd: { isAnonymized: false, isProspecting: false, legalBasis: {} },
  })),
}));

const runAgentTurn = vi.fn(async () => undefined);
vi.mock("@/lib/agent-engine/agent/inbound-turn", async (original) => ({
  ...(await original<typeof import("@/lib/agent-engine/agent/inbound-turn")>()),
  runAgentTurn,
}));
vi.mock("@/lib/agent-engine/edge/crm/send-ledger", () => ({
  resultadoDoEnvioDoFollowup: vi.fn(async () => ({ kind: "sent" })),
}));

const ORG = "org-1";
const LEAD = "lead-1";
const CONVERSA = "conversa-1";
const CANAL = "canal-1";
const TEMPLATE = "22222222-2222-4222-8222-222222222222";
const ARQUIVO_IMAGEM = "aaaa1111-1111-4111-8111-111111111111.png";
const ARQUIVO_AUDIO = "bbbb2222-2222-4222-8222-222222222222.ogg";
const HORA = 3_600_000;

const boundary = { organization_id: ORG, contact_id: LEAD, conversation_id: CONVERSA, service_revision: 1, demanda_id: null, demanda_revision: null };

const TEXTO = "Oi! A oferta ainda está de pé. Quer que eu reserve?";
const CAMINHO_IMAGEM = `${ORG}/templates/${TEMPLATE}/${ARQUIVO_IMAGEM}`;
const CAMINHO_AUDIO = `${ORG}/templates/${TEMPLATE}/${ARQUIVO_AUDIO}`;

function job(payload: Record<string, unknown>): JobRow {
  return {
    id: "job-1",
    organization_id: ORG,
    contact_id: LEAD,
    kind: "followup_turn",
    source_event_id: null,
    payload: {
      followup_enrollment_id: "11111111-1111-4111-8111-111111111111",
      node_id: "passo",
      purpose: "send_message",
      ...payload,
      service_boundary: boundary,
    },
    status: "running",
    priority: 0,
    run_after: new Date(),
    attempts: 1,
    max_attempts: 3,
    last_error: null,
    locked_by: "w1",
    locked_at: new Date(),
    created_at: new Date(),
  } as JobRow;
}

interface Cenario {
  /** corpo e `midias` da linha de `message_templates` */
  resposta: { texto?: string; midias?: unknown[] } | null;
  ultimoInboundHa?: number | null;
}

function fakePool(c: Cenario) {
  const query = vi.fn(async (sql: string): Promise<{ rows: Array<Record<string, unknown>> }> => {
    if (sql.includes("d.fechada_em::text")) return { rows: [{ ...boundary, status: "open", demanda_fechada_em: null }] };
    if (/from message_templates/.test(sql)) {
      return c.resposta
        ? { rows: [{ body: c.resposta.texto ?? "", midias: c.resposta.midias ?? null }] }
        : { rows: [] };
    }
    if (/select s\.provider, c\.last_inbound_at, c\.last_outbound_at/.test(sql)) {
      const ha = c.ultimoInboundHa;
      return {
        rows: [
          {
            provider: "zernio",
            last_inbound_at: ha === null || ha === undefined ? null : new Date(Date.now() - ha * HORA),
            last_outbound_at: new Date(Date.now() - 2 * HORA),
          },
        ],
      };
    }
    if (/from channel_sessions s/.test(sql)) {
      const ha = c.ultimoInboundHa;
      return { rows: [{ provider: "zernio", last_inbound_at: ha === null || ha === undefined ? null : new Date(Date.now() - ha * HORA) }] };
    }
    if (/update job_queue/.test(sql)) return { rows: [{ id: "job-1" }] };
    if (/from conversations/.test(sql)) return { rows: [{ id: CONVERSA, channel_session_id: CANAL, archived_at: null }] };
    if (/select name, display_name from contacts/.test(sql)) return { rows: [{ name: "Ana", display_name: null }] };
    if (sql.includes("select current_node_id, status from followup_enrollments")) {
      return { rows: [{ current_node_id: "passo", status: "active" }] };
    }
    return { rows: [] };
  });
  return { query } as never;
}

/**
 * `deps` com o assinador de mentira: o arquivo do Storage vira uma URL curta
 * previsível. Produção usa o default (`assinadorDoStorage`), que assina com a
 * service role — a assinatura em si é provada em
 * `lib/followup/midia-da-resposta-rapida.test.ts`.
 */
function deps(arquivosNoStorage: readonly string[] = [CAMINHO_IMAGEM, CAMINHO_AUDIO]) {
  const send = vi.fn(async (_input: Record<string, unknown>) => ({ kind: "sent" as const, idempotencyKey: "k", messageId: "m" }));
  const completeFollowupTurn = vi.fn(async () => undefined);
  const assinador = vi.fn(async (caminho: string) =>
    arquivosNoStorage.includes(caminho) ? `https://storage.exemplo/${caminho}?assinado=1` : null,
  );
  // A pausa anti-ban entre bolhas passa por `deps.sleep`: sem ela o teste
  // dormiria de verdade o throttle + jitter do número.
  const sleep = vi.fn(async (_ms: number) => undefined);
  const d = {
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    crmCfg: {},
    llmCfg: {},
    knobs: {},
    channel: () => ({ send }),
    completeFollowupTurn,
    assinadorDeMidiaDaResposta: assinador,
    sleep,
  } as never;
  return { d, send, completeFollowupTurn, assinador, sleep };
}

function resultado(completeFollowupTurn: ReturnType<typeof vi.fn>): { kind: string; reason?: string } {
  const entrada = (completeFollowupTurn.mock.calls[0] as unknown[] | undefined)?.[1] as
    | { result: { kind: string; reason?: string } }
    | undefined;
  return entrada?.result ?? { kind: "(não chamou)" };
}

let criarHandler: typeof import("@/lib/agent-engine/agent/followup-turn").createFollowupTurnHandler;

beforeAll(async () => {
  ({ createFollowupTurnHandler: criarHandler } = await import("@/lib/agent-engine/agent/followup-turn"));
}, 60_000);

// Relógio fixo DENTRO da janela anti-ban (o passo de IA a lê antes do turno) e
// longe da janela de 24 h fechada, que é caso à parte abaixo.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-20T15:00:00.000Z"));
});
afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  runBeforeSend.mockClear();
  runAgentTurn.mockClear();
});

describe("#5277 — Resposta rápida escolhida no passo (modo Modelo)", () => {
  it("⭐ com IMAGEM: o envio leva o TEXTO como legenda e a imagem da Resposta rápida", async () => {
    const { d, send, assinador } = deps();
    await criarHandler(d)(
      job({ template_id: TEMPLATE }),
      fakePool({
        resposta: {
          texto: TEXTO,
          midias: [{ storage_path: CAMINHO_IMAGEM, media_mime: "image/png", media_size_bytes: 1234 }],
        },
        ultimoInboundHa: 2,
      }),
      { workerId: "w1" },
    );

    expect(assinador).toHaveBeenCalledWith(CAMINHO_IMAGEM);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({
      seq: 1,
      body: TEXTO,
      media: {
        url: `https://storage.exemplo/${CAMINHO_IMAGEM}?assinado=1`,
        mime: "image/png",
        type: "image",
      },
    });
  });

  it("controle: SÓ TEXTO continua idêntico — uma bolha, sem `media`", async () => {
    const { d, send } = deps();
    await criarHandler(d)(
      job({ template_id: TEMPLATE }),
      fakePool({ resposta: { texto: TEXTO }, ultimoInboundHa: 2 }),
      { workerId: "w1" },
    );

    expect(send).toHaveBeenCalledTimes(1);
    const enviado = send.mock.calls[0]![0] as Record<string, unknown>;
    expect(enviado.body).toBe(TEXTO);
    expect(enviado.seq).toBe(1);
    expect(enviado.media).toBeUndefined();
  });

  it("com ÁUDIO: a nota de voz sai sem legenda e o TEXTO vai numa bolha antes dela", async () => {
    const { d, send, completeFollowupTurn } = deps();
    await criarHandler(d)(
      job({ template_id: TEMPLATE }),
      fakePool({
        resposta: {
          texto: TEXTO,
          midias: [{ storage_path: CAMINHO_AUDIO, media_mime: "audio/ogg", media_size_bytes: 4321 }],
        },
        ultimoInboundHa: 2,
      }),
      { workerId: "w1" },
    );

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0]).toMatchObject({ seq: 1, body: TEXTO });
    expect((send.mock.calls[0]![0] as Record<string, unknown>).media).toBeUndefined();
    expect(send.mock.calls[1]![0]).toMatchObject({
      seq: 2,
      body: "",
      media: { url: `https://storage.exemplo/${CAMINHO_AUDIO}?assinado=1`, mime: "audio/ogg", type: "audio" },
    });
    expect(resultado(completeFollowupTurn).kind).toBe("sent");
  });

  it("imagem + áudio: legenda na imagem, áudio na bolha seguinte, cada uma com o seu `seq`", async () => {
    const { d, send } = deps();
    await criarHandler(d)(
      job({ template_id: TEMPLATE }),
      fakePool({
        resposta: {
          texto: TEXTO,
          midias: [
            { storage_path: CAMINHO_IMAGEM, media_mime: "image/png", media_size_bytes: 1234 },
            { storage_path: CAMINHO_AUDIO, media_mime: "audio/ogg", media_size_bytes: 4321 },
          ],
        },
        ultimoInboundHa: 2,
      }),
      { workerId: "w1" },
    );

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0]).toMatchObject({ seq: 1, body: TEXTO, media: { type: "image" } });
    expect(send.mock.calls[1]![0]).toMatchObject({ seq: 2, body: "", media: { type: "audio" } });
  });

  it("entre as bolhas: a pausa anti-ban da conexão (throttle + jitter), e todas levam `envioSeq: 1` (#4370)", async () => {
    const { d, send, sleep } = deps();
    await criarHandler(d)(
      job({ template_id: TEMPLATE }),
      fakePool({
        resposta: {
          texto: TEXTO,
          midias: [
            { storage_path: CAMINHO_IMAGEM, media_mime: "image/png", media_size_bytes: 1234 },
            { storage_path: CAMINHO_AUDIO, media_mime: "audio/ogg", media_size_bytes: 4321 },
          ],
        },
        ultimoInboundHa: 2,
      }),
      { workerId: "w1" },
    );

    expect(send).toHaveBeenCalledTimes(2);
    // Sem `channel_knobs` gravado vale o padrão do número: 1200 ms + até 800 de jitter.
    expect(sleep).toHaveBeenCalledTimes(1);
    const pausa = sleep.mock.calls[0]![0];
    expect(pausa).toBeGreaterThanOrEqual(1200);
    expect(pausa).toBeLessThan(2000);
    expect(send.mock.calls.map((c) => (c[0] as Record<string, unknown>).envioSeq)).toEqual([1, 1]);
  });

  it("controle (#5475): o passo de ÁUDIO do nó, sem Resposta rápida, continua UMA bolha — o texto do editor não sai", async () => {
    const { d, send, sleep } = deps();
    await criarHandler(d)(
      job({ fixed_body: "Texto que o editor exige", fixed_media_url: "https://cdn.exemplo.com/voz.ogg" }),
      fakePool({ resposta: null, ultimoInboundHa: 2 }),
      { workerId: "w1" },
    );

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({
      seq: 1,
      envioSeq: 1,
      media: { url: "https://cdn.exemplo.com/voz.ogg", type: "audio" },
    });
    expect(sleep).not.toHaveBeenCalled();
  });

  it("figurinha: o passo com WEBP e `fixed_enviar_como` sai como `sticker`, numa bolha só", async () => {
    const { d, send } = deps();
    await criarHandler(d)(
      job({
        fixed_body: "Texto que o editor exige",
        fixed_media_url: "https://cdn.exemplo.com/oi.webp",
        fixed_enviar_como: "figurinha",
      }),
      fakePool({ resposta: null, ultimoInboundHa: 2 }),
      { workerId: "w1" },
    );

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({
      media: { url: "https://cdn.exemplo.com/oi.webp", type: "sticker", mime: "image/webp" },
    });
  });

  it("vídeo bolinha: o passo de vídeo com `nota_de_video` leva a marca até o envio", async () => {
    const { d, send } = deps();
    await criarHandler(d)(
      job({
        fixed_body: "Texto que o editor exige",
        fixed_media_url: "https://cdn.exemplo.com/recado.mp4",
        fixed_enviar_como: "nota_de_video",
      }),
      fakePool({ resposta: null, ultimoInboundHa: 2 }),
      { workerId: "w1" },
    );

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({
      media: { url: "https://cdn.exemplo.com/recado.mp4", type: "video", comoNotaDeVideo: true },
    });
  });

  it("controle: a mesma imagem PNG com `figurinha` continua imagem (o WhatsApp só aceita figurinha WEBP)", async () => {
    const { d, send } = deps();
    await criarHandler(d)(
      job({
        fixed_body: "Olha",
        fixed_media_url: "https://cdn.exemplo.com/oi.png",
        fixed_enviar_como: "figurinha",
      }),
      fakePool({ resposta: null, ultimoInboundHa: 2 }),
      { workerId: "w1" },
    );

    expect(send.mock.calls[0]![0]).toMatchObject({ media: { type: "image" } });
  });

  it("o arquivo sumiu do Storage: passo RECUSADO com motivo, sem envio — o texto não sai sozinho", async () => {
    const { d, send, completeFollowupTurn } = deps([]);
    await criarHandler(d)(
      job({ template_id: TEMPLATE }),
      fakePool({
        resposta: {
          texto: TEXTO,
          midias: [{ storage_path: CAMINHO_IMAGEM, media_mime: "image/png", media_size_bytes: 1234 }],
        },
        ultimoInboundHa: 2,
      }),
      { workerId: "w1" },
    );

    expect(send).not.toHaveBeenCalled();
    expect(runBeforeSend).not.toHaveBeenCalled();
    const r = resultado(completeFollowupTurn);
    expect(r.kind).toBe("skipped");
    expect(r.reason).toContain("não está mais no Storage");
  });

  it("janela de 24 h FECHADA com mídia: pula com o motivo, nem o texto nem a imagem", async () => {
    const { d, send, completeFollowupTurn } = deps();
    await criarHandler(d)(
      job({ template_id: TEMPLATE }),
      fakePool({
        resposta: {
          texto: TEXTO,
          midias: [{ storage_path: CAMINHO_IMAGEM, media_mime: "image/png", media_size_bytes: 1234 }],
        },
        ultimoInboundHa: 30,
      }),
      { workerId: "w1" },
    );

    expect(send).not.toHaveBeenCalled();
    const r = resultado(completeFollowupTurn);
    expect(r.kind).toBe("skipped");
    expect(r.reason).toContain("janela de 24 horas");
  });
});
