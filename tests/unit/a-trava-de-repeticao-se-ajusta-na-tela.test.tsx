/**
 * #4943 — a trava de repetição do número não se ajustava pela tela.
 *
 * O gate `spinning` segura a resposta com o aviso "Resposta segurada pela
 * proteção do número" quando o MESMO texto sai várias vezes do número (janela
 * das últimas N mensagens, Jaccard >= limiar, a partir da k-ésima cópia). Os
 * limites sempre existiram em `channel_knobs.spinning_knobs`, mas só o banco
 * sabia deles: quem recebia o aviso não tinha onde mexer e pedia a remoção da
 * proteção — que é a decisão de produto que este painel NÃO toma.
 *
 * O que este arquivo prova, em duas camadas:
 *   1. TELA — a ficha "Proteção de envio" (Conexões) mostra o limite que o motor
 *      aplica e grava o override, com aviso de risco de bloqueio;
 *   2. CONTRATO — o schema recusa o ajuste que desligaria a proteção (janela,
 *      limiar e cópias fora do intervalo; repetição maior que a janela) e o
 *      jsonb gravado preserva as isenções que a tela não edita.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PacingKnobsItem } from "@/hooks/channels/usePacingKnobs";
import type { PacingKnobs } from "@/lib/agent-engine/pacing/defaults";
import { SPINNING_DEFAULTS, SPINNING_KNOB_BOUNDS } from "@/lib/agent-engine/spinning/defaults";
import {
  effectiveSpinningKnobs,
  pacingKnobsUpdateSchema,
  spinningIsValid,
  spinningParaGravar,
} from "@/lib/ai/pacing-knobs";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const pacing = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("@/hooks/channels/usePacingKnobs", () => ({
  usePacingKnobs: () => ({ data: { items: [] } }),
  useUpdatePacingKnobs: () => ({ mutateAsync: pacing.update, isPending: false }),
}));

import { AntiBanSheet } from "@/components/connections/AntiBanSheet";

const KNOBS: PacingKnobs = {
  throttleMs: 1_200,
  jitterMaxMs: 800,
  atrasoNotarMs: 900,
  msPorCaractere: 22,
  atrasoMinimoMs: 1_200,
  atrasoMaximoMs: 7_500,
  windowStartHour: 7,
  windowEndHour: 22,
  respostaStartHour: 7,
  respostaEndHour: 22,
  allowSunday: true,
  prospeccaoDias: [0, 1, 2, 3, 4, 5, 6],
  timezone: "America/Sao_Paulo",
  tetoSoAbordagem: false,
  followupDailyCap: 200,
  warmupDailyCaps: [
    { minAgeDays: 0, cap: 20 },
    { minAgeDays: 7, cap: 60 },
    { minAgeDays: 30, cap: null },
  ],
};

function itemDePacing(over: Partial<PacingKnobsItem> = {}): PacingKnobsItem {
  return {
    channel_session: {
      id: "canal-1",
      waha_session_name: "org_1111_aaa",
      display_name: "Vendas",
      phone_number: "5511999999999",
      status: "WORKING",
      daily_message_limit: 250,
    },
    effective: KNOBS,
    warmup: { number_activated_at: null, age_days: 40, skipped: false, cap_today: null },
    spinning: {
      effective: { ...SPINNING_DEFAULTS },
      defaults: { ...SPINNING_DEFAULTS },
      bounds: SPINNING_KNOB_BOUNDS,
    },
    overrides: null,
    defaults: KNOBS,
    bounds: {
      intervalMaxMs: 600_000,
      msPorCaractereMax: 200,
      atrasoMaximoMsMax: 60_000,
      hourLastStart: 23,
      hourEnd: 24,
      daily_limit: { min: 1, max: 2_000 },
    },
    ...over,
  };
}

/** O payload que a ficha mandou ao salvar; falha com a causa se não houve nenhum. */
function payloadDoSalvar(): Record<string, unknown> {
  const chamada = pacing.update.mock.calls[0];
  if (!chamada) throw new Error("a ficha não chamou o salvar — nenhum payload foi enviado");
  return chamada[0] as Record<string, unknown>;
}

function abrir(item: PacingKnobsItem = itemDePacing()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AntiBanSheet item={item} canWrite onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  pacing.update.mockReset();
  pacing.update.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("#4943 — a trava de repetição se ajusta pela tela", () => {
  it("⭐ a ficha oferece janela, semelhança e cópias, com o limite que o motor aplica no campo", () => {
    abrir();

    const janela = screen.getByTestId("repeticao-janela");
    const semelhanca = screen.getByTestId("repeticao-semelhanca");
    const copias = screen.getByTestId("repeticao-copias");

    // Sem override gravado o campo nasce VAZIO e o placeholder diz o efetivo:
    // é a gramática da ficha ('' = padrão do motor), não um número inventado.
    expect(janela).toHaveAttribute("placeholder", String(SPINNING_DEFAULTS.windowSize));
    expect(semelhanca).toHaveAttribute(
      "placeholder",
      String(SPINNING_DEFAULTS.similarityThreshold),
    );
    expect(copias).toHaveAttribute("placeholder", String(SPINNING_DEFAULTS.repetitionThreshold));

    // Os limites da UI são os da fonte única — fora deles a tela não oferece.
    expect(janela).toHaveAttribute("max", String(SPINNING_KNOB_BOUNDS.windowSize.max));
    expect(copias).toHaveAttribute("max", String(SPINNING_KNOB_BOUNDS.repetitionThreshold.max));
  });

  it("⭐ o aviso de risco de bloqueio acompanha o ajuste", () => {
    abrir();
    expect(screen.getByTestId("repeticao-de-mensagens")).toHaveTextContent(/risco de bloqueio/);
    expect(screen.getByTestId("repeticao-de-mensagens")).toHaveTextContent(
      /Resposta segurada pela proteção do número/,
    );
  });

  it("⭐ salvar pela tela grava o override em channel_knobs.spinning_knobs", async () => {
    abrir();

    fireEvent.change(screen.getByTestId("repeticao-janela"), { target: { value: "30" } });
    fireEvent.change(screen.getByTestId("repeticao-semelhanca"), {
      target: { value: "0.9" },
    });
    fireEvent.change(screen.getByTestId("repeticao-copias"), { target: { value: "4" } });
    fireEvent.click(screen.getByTestId("anti-ban-save"));

    expect(pacing.update).toHaveBeenCalledTimes(1);
    expect(payloadDoSalvar()).toMatchObject({
      channel_session_id: "canal-1",
      spinning_knobs: { windowSize: 30, similarityThreshold: 0.9, repetitionThreshold: 4 },
    });
  });

  it("⭐ limpar os três campos devolve o default — o override não ressuscita", async () => {
    abrir(
      itemDePacing({
        overrides: {
          throttle_ms: null,
          jitter_max_ms: null,
          window_start_hour: null,
          window_end_hour: null,
          allow_sunday: null,
          timezone: null,
          warmup_daily_caps: null,
          spinning_knobs: { windowSize: 12, similarityThreshold: 0.95, repetitionThreshold: 5 },
        },
      }),
    );

    // O override gravado volta preenchido — a ficha mostra o que está valendo.
    expect(screen.getByTestId("repeticao-janela")).toHaveValue(12);
    expect(screen.getByTestId("repeticao-copias")).toHaveValue(5);

    fireEvent.change(screen.getByTestId("repeticao-janela"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("repeticao-semelhanca"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("repeticao-copias"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("anti-ban-save"));

    expect(payloadDoSalvar()).toMatchObject({ spinning_knobs: null });
  });
});

describe("#4943 — o contrato recusa o ajuste que desligaria a proteção", () => {
  it("recusa janela, semelhança e cópias fora do intervalo", () => {
    const base = { channel_session_id: "3f7c0c62-5f1f-4f0f-9b2e-0f8b1f7a9d10" };

    expect(
      pacingKnobsUpdateSchema.safeParse({
        ...base,
        spinning_knobs: { windowSize: 1_000 },
      }).success,
    ).toBe(false);
    expect(
      pacingKnobsUpdateSchema.safeParse({
        ...base,
        spinning_knobs: { similarityThreshold: 0.2 },
      }).success,
    ).toBe(false);
    // 11 cópias é AFROUXAR além do que a ficha oferece — a proteção sumiria na
    // prática, e desligá-la não é decisão desta tela.
    expect(
      pacingKnobsUpdateSchema.safeParse({
        ...base,
        spinning_knobs: { repetitionThreshold: SPINNING_KNOB_BOUNDS.repetitionThreshold.max + 1 },
      }).success,
    ).toBe(false);
    expect(
      pacingKnobsUpdateSchema.safeParse({
        ...base,
        spinning_knobs: { windowSize: 30, similarityThreshold: 0.9, repetitionThreshold: 4 },
      }).success,
    ).toBe(true);
  });

  it("o jsonb gravado preserva as isenções que a tela não edita", () => {
    expect(
      spinningParaGravar(
        { windowSize: 30 },
        { windowSize: 20, allowlistPatterns: ["pix"], allowlistMaxLength: 15 },
      ),
    ).toEqual({ allowlistPatterns: ["pix"], allowlistMaxLength: 15, windowSize: 30 });
  });

  it("recusa o par em que o limite de cópias é maior que a janela — a proteção nunca dispararia", () => {
    expect(spinningIsValid({ ...SPINNING_DEFAULTS, windowSize: 5, repetitionThreshold: 10 })).toBe(
      false,
    );
    expect(spinningIsValid({ ...SPINNING_DEFAULTS })).toBe(true);
  });

  it("a leitura efetiva é a mesma do motor: o que falta no jsonb cai no default", () => {
    expect(effectiveSpinningKnobs({ spinning_knobs: { windowSize: 5 } })).toEqual({
      ...SPINNING_DEFAULTS,
      windowSize: 5,
    });
    expect(effectiveSpinningKnobs(null)).toEqual(SPINNING_DEFAULTS);
  });
});
