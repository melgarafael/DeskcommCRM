/**
 * A JANELA DE ENVIO DA AUTOMAÇÃO É A MESMA QUE O OPERADOR CONFIGUROU.
 *
 * ═══ As duas réguas que existiam ═══
 *
 * O produto tem um motor de pacing anti-ban completo — `lib/agent-engine/pacing`
 * — com janela horária no FUSO DO TENANT, domingo opcional, warm-up por idade do
 * número e throttle com jitter. Ele é editável por número na tela de Conexões
 * (`POST /api/v1/ai/pacing` → tabela `channel_knobs`) e é o que rege o agente.
 *
 * A automação tinha uma segunda régua, escrita à parte: `withinSendWindow()`,
 * 7h–22h fixas, avaliadas com `new Date().getHours()` — a hora do RELÓGIO DO
 * SERVIDOR. Duas consequências, e a segunda é pior:
 *
 *  1. Num contêiner Docker o relógio é UTC por padrão. "7h–22h" vira 4h–19h de
 *     Brasília: uma automação disparada às 19h30 do horário comercial ficava
 *     represada até as 4h da manhã, sem nada na tela dizendo isso.
 *  2. Quem abriu Conexões, mudou a janela do número e salvou, viu a mudança
 *     valer para o agente e NÃO valer para a automação. Controle que não
 *     controla é pior que controle nenhum: gasta a confiança de quem clicou.
 *
 * ═══ Por que este arquivo em vez de importar o store do pacing ═══
 *
 * `loadChannelKnobs` fala `pg.Pool`; a automação roda dentro do Next (drain do
 * `event_log`) e fala Supabase. A REGRA — que é a parte que não pode divergir —
 * é importada de lá, pura: `janelaDeEnvioAberta` e `proximaAberturaDaJanela`.
 * Só a leitura da linha é reescrita, contra a MESMA tabela e com os MESMOS
 * defaults. É a ponte mínima, no mesmo espírito de `lib/ai/gateway-binding.ts`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { PACING_DEFAULTS, type PacingKnobs } from "@/lib/agent-engine/pacing/defaults";
import {
  janelaDeEnvioAberta,
  proximaAberturaDaJanela,
} from "@/lib/agent-engine/pacing/engine";
import {
  fusoDaJanela,
  parseDiasDaProspeccao,
  parseHorarioPorDia,
  parseWarmupCaps,
} from "@/lib/agent-engine/pacing/store";
import { logger } from "@/lib/logger";

interface LinhaDeKnobs {
  throttle_ms: number | null;
  jitter_max_ms: number | null;
  window_start_hour: number | null;
  window_end_hour: number | null;
  allow_sunday: boolean | null;
  /** Dias da prospecção (0642). Automação não é prospecção: lido por fidelidade, nunca usado. */
  prospeccao_dias: unknown;
  /**
   * Horário próprio por dia (#5716). A automação/lembrete é DISPARO: a janela
   * por dia vale aqui como vale para a prospecção.
   */
  horario_por_dia: unknown;
  timezone: string | null;
  warmup_daily_caps: unknown;
}

/** Os knobs em vigor. Falha de leitura cai nos padrões: ver `lerKnobsDoCanal`. */
export async function knobsDoCanal(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
): Promise<PacingKnobs> {
  return (await lerKnobsDoCanal(admin, organizationId, channelSessionId)).knobs;
}

/**
 * Os knobs em vigor para este número. Sem linha em `channel_knobs` — o caso de
 * quem nunca abriu a tela — devolve os defaults do pacing (7h–22h) no fuso da
 * ORGANIZAÇÃO: a mesma escada de `fusoDaJanela` que o motor usa.
 *
 * `confirmado: false` = o horário ou o fuso saiu do padrão porque a LEITURA
 * falhou, e não porque ninguém configurou. Quem envia segue com os padrões; quem
 * vai AFIRMAR o horário numa tela (#6145) precisa saber a diferença.
 */
export async function lerKnobsDoCanal(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
): Promise<{ knobs: PacingKnobs; confirmado: boolean }> {
  const [{ data, error }, { data: org, error: erroDaOrg }] = await Promise.all([
    admin
      .from("channel_knobs")
      .select(
        "throttle_ms, jitter_max_ms, window_start_hour, window_end_hour, allow_sunday, prospeccao_dias, horario_por_dia, timezone, warmup_daily_caps",
      )
      .eq("organization_id", organizationId)
      .eq("channel_session_id", channelSessionId)
      .maybeSingle(),
    // Falha aqui vira `null`, e `fusoDaJanela` cai no padrão: o fuso é
    // refinamento, e não pode calar o envio.
    admin.from("organizations").select("timezone").eq("id", organizationId).maybeSingle(),
  ]);
  const fusoDaOrg = (org as { timezone?: string | null } | null)?.timezone;

  // Falha ABERTA na ação (a automação segue com os defaults) e nomeada no log:
  // uma leitura que falha não pode calar o envio, mas também não pode sumir.
  if (error) {
    logger.warn("[automation.janela] não foi possível ler os knobs do número — usando os padrões", {
      organizationId,
      channelSessionId,
      causa: error.message,
    });
    return { knobs: { ...PACING_DEFAULTS, timezone: fusoDaJanela(null, fusoDaOrg) }, confirmado: false };
  }
  const linha = data as LinhaDeKnobs | null;
  // O fuso da organização só decide quando o número não tem um próprio.
  const confirmado = !erroDaOrg || Boolean(linha?.timezone);
  if (!linha) return { knobs: { ...PACING_DEFAULTS, timezone: fusoDaJanela(null, fusoDaOrg) }, confirmado };

  const caps = linha.warmup_daily_caps === null ? null : parseWarmupCaps(linha.warmup_daily_caps);
  const knobs: PacingKnobs = {
    throttleMs: linha.throttle_ms ?? PACING_DEFAULTS.throttleMs,
    jitterMaxMs: linha.jitter_max_ms ?? PACING_DEFAULTS.jitterMaxMs,
    // Automação é disparo em massa — o atraso humano (0499) não se aplica, mas
    // o tipo PacingKnobs pede os quatro; herdam o default conservador.
    atrasoNotarMs: PACING_DEFAULTS.atrasoNotarMs,
    msPorCaractere: PACING_DEFAULTS.msPorCaractere,
    atrasoMinimoMs: PACING_DEFAULTS.atrasoMinimoMs,
    atrasoMaximoMs: PACING_DEFAULTS.atrasoMaximoMs,
    windowStartHour: linha.window_start_hour ?? PACING_DEFAULTS.windowStartHour,
    windowEndHour: linha.window_end_hour ?? PACING_DEFAULTS.windowEndHour,
    // Automação é disparo: nunca lê a janela de resposta (0495). O par espelha o
    // de disparo só para o tipo fechar, sem ir buscar `resposta_*` no banco.
    respostaStartHour: linha.window_start_hour ?? PACING_DEFAULTS.windowStartHour,
    respostaEndHour: linha.window_end_hour ?? PACING_DEFAULTS.windowEndHour,
    allowSunday: linha.allow_sunday ?? PACING_DEFAULTS.allowSunday,
    // Automação é disparo em massa, nunca prospecção: os dias são lidos por
    // fidelidade do objeto, mas nenhum caminho daqui passa `prospeccao: true`.
    prospeccaoDias: parseDiasDaProspeccao(linha.prospeccao_dias) ?? PACING_DEFAULTS.prospeccaoDias,
    // Horário próprio por dia (#5716). Ausente/inválido = par único, como antes.
    horarioPorDia: parseHorarioPorDia(linha.horario_por_dia),
    timezone: fusoDaJanela(linha.timezone, fusoDaOrg),
    warmupDailyCaps: caps ?? PACING_DEFAULTS.warmupDailyCaps,
    // A opção "teto só na abordagem" (#3851) fica DESLIGADA nesta régua de
    // propósito: a automação/aviso interno não classifica abordagem x follow-up
    // (não lê o `send_ledger` por contato), e todo envio dela declararia
    // `abordagem` omitido — que o motor já trata como "conta no teto". Ler o
    // knob aqui daria a impressão de que ele vale neste caminho sem valer.
    tetoSoAbordagem: PACING_DEFAULTS.tetoSoAbordagem,
    // O teto próprio do follow-up (#4063) NÃO vale neste caminho, pelo mesmo motivo
    // do knob acima: a automação não classifica abordagem x follow-up, então todo
    // envio dela declara `abordagem` omitido (= conta no teto de abordagem) e o teto
    // do follow-up — que é o ramo do `abordagem: false` — nunca é alcançado.
    followupDailyCap: PACING_DEFAULTS.followupDailyCap,
  };
  return { knobs, confirmado };
}

/**
 * `null` = pode enviar agora. Caso contrário, o ISO da próxima abertura — que é
 * o que o motor devolve como `retry_at` para adiar o EVENTO inteiro.
 */
export async function adiarAteAJanelaAbrir(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  agora: Date = new Date(),
): Promise<string | null> {
  const knobs = await knobsDoCanal(admin, organizationId, channelSessionId);
  if (janelaDeEnvioAberta(agora, knobs)) return null;
  return proximaAberturaDaJanela(agora, knobs).toISOString();
}
