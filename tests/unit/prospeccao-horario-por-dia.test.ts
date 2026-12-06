/**
 * Horário diferente por dia da semana na JANELA DO NÚMERO (#5716).
 *
 * O pedido real: seg–sex 8h–20h e sábado 8h–14h. Hoje `window_start_hour` /
 * `window_end_hour` são UM par para todos os dias, então abrir o sábado abre a
 * semana inteira até o mesmo horário — e a janela do número também governa os
 * lembretes (`followup_turn`, via `knobsDoCanal`).
 *
 * O que este arquivo trava:
 * - o horário DAQUELE dia vale no portão da prospecção (`worker.ts:130`) e no
 *   adiamento (`proximaAberturaDaProspeccao`);
 * - o mesmo vale para a janela de disparo/retomada/lembrete
 *   (`janelaDeEnvioAberta` / `proximaAberturaDaJanela`);
 * - dia SEM entrada própria continua usando o par de sempre — o formato antigo
 *   (sem `horario_por_dia`) não muda de comportamento;
 * - a janela de RESPOSTA não é afetada (decisão separada, #0495);
 * - `nextDayOpen` (teto diário) acorda no horário do dia candidato;
 * - o parse do jsonb é fechado: shape inválido vira `null` (regra antiga), nunca
 *   exceção no caminho de envio.
 *
 * 2026-10-10 é sábado, 11 domingo e 12 segunda, em America/Sao_Paulo.
 */
import { describe, expect, it } from "vitest";

import { PACING_DEFAULTS, type PacingKnobs } from "@/lib/agent-engine/pacing/defaults";
import {
  decidePacing,
  janelaDeEnvioAberta,
  janelaDeProspeccaoAberta,
  proximaAberturaDaJanela,
  proximaAberturaDaProspeccao,
} from "@/lib/agent-engine/pacing/engine";
import { parseHorarioPorDia } from "@/lib/agent-engine/pacing/store";
import { knobsDoCanal } from "@/lib/automation/janela-do-canal";
import {
  janelaDaCampanhaAberta,
  janelaDaCampanhaSchema,
  proximaAberturaDaJanelaDaCampanha,
} from "@/lib/prospecting/janela-da-campanha";

const TZ = PACING_DEFAULTS.timezone;
const SAB_09H = new Date("2026-10-10T09:00:00-03:00");
const SAB_15H = new Date("2026-10-10T15:00:00-03:00");
const SEX_15H = new Date("2026-10-09T15:00:00-03:00");

const horaNoFuso = (d: Date): number =>
  Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }).format(d),
  );
const diaNoFuso = (d: Date): string =>
  new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(d);

/** O caso do pedido: seg–sex 8h–20h, sábado 8h–14h. */
const SEMANA_E_SABADO_CURTO = {
  6: { inicio: 8, fim: 14 },
} as const;

const knobs = (over: Partial<PacingKnobs> = {}): PacingKnobs => ({
  ...PACING_DEFAULTS,
  windowStartHour: 8,
  windowEndHour: 20,
  prospeccaoDias: [1, 2, 3, 4, 5, 6],
  ...over,
});

const estado = { lastSentAt: null, sentToday: 0, numberActivatedAt: null };

describe("janela do número com horário por dia (#5716)", () => {
  it("sábado 15h fica FORA quando o sábado termina às 14h", () => {
    const k = knobs({ horarioPorDia: { ...SEMANA_E_SABADO_CURTO } });
    expect(
      janelaDeProspeccaoAberta(SAB_15H, k),
      "sábado 15h deveria estar fechado: o horário do sábado é 8h-14h, não o par 8h-20h da semana",
    ).toBe(false);
    expect(
      janelaDeProspeccaoAberta(SAB_09H, k),
      "sábado 9h está dentro do horário do sábado (8h-14h)",
    ).toBe(true);
  });

  it("sexta 15h continua aberta: o horário por dia não encolhe os outros dias", () => {
    const k = knobs({ horarioPorDia: { ...SEMANA_E_SABADO_CURTO } });
    expect(
      janelaDeProspeccaoAberta(SEX_15H, k),
      "sexta 15h deveria seguir aberta: só o sábado ganhou horário próprio",
    ).toBe(true);
  });

  it("adiamento usa o início do horário DO DIA candidato (segunda 9h)", () => {
    // A segunda tem horário PRÓPRIO diferente do par (9h, não 8h): assim a
    // asserção distingue "abriu no horário do dia" de "abriu no par de sempre".
    const k = knobs({
      horarioPorDia: { ...SEMANA_E_SABADO_CURTO, 1: { inicio: 9, fim: 18 } },
    });
    const proxima = proximaAberturaDaProspeccao(SAB_15H, k, () => 0);
    expect(diaNoFuso(proxima), "sábado fechado deve adiar para segunda, não para domingo").toBe(
      "Mon",
    );
    expect(horaNoFuso(proxima), "segunda abre às 9h: o início do dia, não o par 8h").toBe(9);
    expect(proxima.getTime()).toBe(new Date("2026-10-12T09:00:00-03:00").getTime());
  });

  it("dia sem entrada própria herda o par de sempre (formato antigo intacto)", () => {
    const semHorarioPorDia = knobs();
    expect(
      janelaDeProspeccaoAberta(SAB_15H, semHorarioPorDia),
      "sem horario_por_dia, sábado 15h segue aberto como antes (#5716 é retrocompatível)",
    ).toBe(true);
    expect(
      janelaDeProspeccaoAberta(SEX_15H, semHorarioPorDia),
      "sem horario_por_dia, sexta 15h segue aberta como antes",
    ).toBe(true);
  });

  it("a janela de disparo/lembrete também respeita o horário do dia", () => {
    const k = knobs({ horarioPorDia: { ...SEMANA_E_SABADO_CURTO } });
    expect(
      janelaDeEnvioAberta(SAB_15H, k),
      "o lembrete (followup_turn) usa a janela do número: sábado 15h tem de estar fechado",
    ).toBe(false);
    // O domingo também ganha horário próprio, DIFERENTE do par (10h): a
    // asserção prova que o disparo/lembrete acorda no horário do dia candidato.
    const comDomingo = knobs({
      horarioPorDia: { ...SEMANA_E_SABADO_CURTO, 0: { inicio: 10, fim: 12 } },
    });
    expect(horaNoFuso(proximaAberturaDaJanela(SAB_15H, comDomingo, false, () => 0))).toBe(10);
    // Disparo/lembrete segue o `allowSunday`, não os dias da prospecção: com o
    // domingo liberado, a próxima abertura é domingo às 10h (o par do dia).
    expect(diaNoFuso(proximaAberturaDaJanela(SAB_15H, comDomingo, false, () => 0))).toBe("Sun");
  });

  it("a janela de RESPOSTA não é afetada pelo horário por dia", () => {
    const k = knobs({ horarioPorDia: { ...SEMANA_E_SABADO_CURTO } });
    expect(
      janelaDeEnvioAberta(SAB_15H, k, true),
      "resposta é decisão separada (#0495): sábado 15h segue dentro da janela de resposta 7h-22h",
    ).toBe(true);
  });

  it("teto diário estourado acorda no horário do dia seguinte, não no par fixo", () => {
    const k = knobs({
      horarioPorDia: { 0: { inicio: 10, fim: 12 } },
      allowSunday: true,
      prospeccaoDias: [0, 1, 2, 3, 4, 5, 6],
    });
    const decisao = decidePacing({
      now: SAB_09H,
      knobs: k,
      state: { ...estado, sentToday: 50 },
      crmDailyLimit: 50,
      prospeccao: true,
    });
    expect(decisao.allow, "cap diário atingido não pode liberar envio").toBe(false);
    if (decisao.allow) return;
    expect(diaNoFuso(decisao.nextAllowedAt), "domingo é o dia permitido seguinte").toBe("Sun");
    expect(
      horaNoFuso(decisao.nextAllowedAt),
      "domingo tem horário próprio (10h-12h): acordar às 8h seria acordar fechado",
    ).toBe(10);
  });

  it("parse do jsonb: normaliza chaves e recusa shape inválido", () => {
    expect(
      parseHorarioPorDia({ 6: { inicio: 8, fim: 14 }, 0: { inicio: 10, fim: 12 } }),
      "chaves numéricas do JSON devem virar o mesmo mapa, com inteiros validados",
    ).toEqual({ 0: { inicio: 10, fim: 12 }, 6: { inicio: 8, fim: 14 } });
    expect(parseHorarioPorDia({ 6: { inicio: 14, fim: 8 } }), "início >= fim é inválido").toBeNull();
    expect(parseHorarioPorDia({ 7: { inicio: 8, fim: 14 } }), "dia fora de 0..6 é inválido").toBeNull();
    expect(parseHorarioPorDia({ 6: { inicio: 8 } }), "fim ausente é inválido").toBeNull();
    expect(parseHorarioPorDia({}), "objeto vazio é o formato antigo").toBeNull();
    expect(parseHorarioPorDia(null), "null é o formato antigo").toBeNull();
  });

  it("knobsDoCanal entrega o horário por dia lido de channel_knobs", async () => {
    const linha = {
      throttle_ms: null,
      jitter_max_ms: null,
      window_start_hour: 8,
      window_end_hour: 20,
      allow_sunday: null,
      prospeccao_dias: [1, 2, 3, 4, 5, 6],
      horario_por_dia: { 6: { inicio: 8, fim: 14 } },
      timezone: "America/Sao_Paulo",
      warmup_daily_caps: null,
    };
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: linha, error: null }),
    };
    const admin = { from: () => chain } as never;
    const k = await knobsDoCanal(
      admin,
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    );
    expect(
      k.horarioPorDia,
      "a ponte da automação/lembrete tem de carregar o horário por dia da MESMA linha",
    ).toEqual({ 6: { inicio: 8, fim: 14 } });
  });
});
describe("janela da CAMPANHA com horário por dia (#5716)", () => {
  const JANELA = {
    dias: [1, 2, 3, 4, 5, 6],
    inicio: 8,
    fim: 20,
    // A segunda tem início PRÓPRIO (9h), diferente do par: a próxima abertura
    // prova que o cálculo usa o início do dia, não `janela.inicio`.
    horario_por_dia: { "6": { inicio: 8, fim: 14 }, "1": { inicio: 9, fim: 18 } },
  };

  it("sábado 15h fica fora da campanha que termina às 14h no sábado", () => {
    const janela = janelaDaCampanhaSchema.parse(JANELA);
    expect(
      janelaDaCampanhaAberta(SAB_15H, janela, TZ),
      "a janela da campanha também aceita horário por dia: sábado 8h-14h, não 8h-20h",
    ).toBe(false);
    expect(janelaDaCampanhaAberta(SAB_09H, janela, TZ)).toBe(true);
    expect(janelaDaCampanhaAberta(SEX_15H, janela, TZ)).toBe(true);
  });

  it("campanha sem horario_por_dia continua com o par único (formato antigo)", () => {
    const janela = janelaDaCampanhaSchema.parse({ dias: [1, 2, 3, 4, 5, 6], inicio: 8, fim: 20 });
    expect(janelaDaCampanhaAberta(SAB_15H, janela, TZ)).toBe(true);
  });

  it("próxima abertura da campanha usa o início DO DIA (segunda 9h)", () => {
    const janela = janelaDaCampanhaSchema.parse(JANELA);
    const proxima = proximaAberturaDaJanelaDaCampanha(SAB_15H, janela, TZ);
    expect(diaNoFuso(proxima)).toBe("Mon");
    expect(horaNoFuso(proxima), "segunda abre às 9h: o início do dia, não o par 8h").toBe(9);
  });

  it("schema recusa horário de dia invertido e dia fora de 0..6", () => {
    expect(
      janelaDaCampanhaSchema.safeParse({ ...JANELA, horario_por_dia: { "6": { inicio: 14, fim: 8 } } })
        .success,
      "início >= fim no horário do dia é recusado já na porta de entrada",
    ).toBe(false);
    expect(
      janelaDaCampanhaSchema.safeParse({ ...JANELA, horario_por_dia: { "7": { inicio: 8, fim: 14 } } })
        .success,
      "dia 7 não existe",
    ).toBe(false);
  });
});
