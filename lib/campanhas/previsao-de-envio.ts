/**
 * "Se eu iniciar agora, a campanha sai agora?" (#6145, saída 2).
 *
 * Duas janelas seguram o envio: a da CAMPANHA (no fuso do número principal) e a
 * do NÚMERO. A rodada confere as duas, e aqui valem as MESMAS funções dela:
 * `podeMandarAgora` para a primeira e o motor de pacing para a segunda. Uma
 * segunda conta na tela prometeria um horário e o despacho aplicaria outro.
 *
 * Só fala de HORÁRIO: aquecimento, teto do dia e número caído são outra
 * pergunta, respondida em `o-que-segura.ts` com a campanha em andamento.
 *
 * Puro e sem I/O, para a tela calcular no instante em que a confirmação abre.
 */
import { PACING_DEFAULTS, type PacingKnobs } from "@/lib/agent-engine/pacing/defaults";
import { janelaDeEnvioAberta, proximaAberturaDaJanela } from "@/lib/agent-engine/pacing/engine";

import { podeMandarAgora } from "./ritmo";

/** O recorte de `PacingKnobs` que decide o horário de disparo de um número. */
export type JanelaDoNumero = Pick<
  PacingKnobs,
  "windowStartHour" | "windowEndHour" | "allowSunday" | "horarioPorDia" | "timezone"
>;

export type PrevisaoDeEnvio =
  | { tipo: "agora" }
  | { tipo: "espera"; aPartirDe: Date; fuso: string }
  /** As janelas não se encontram em dia nenhum da semana: nada sairia. */
  | { tipo: "nunca" }
  /** Não se sabe a janela do número: a tela não pode prometer "agora". */
  | { tipo: "desconhecida" };

/** Uma semana cobre o horário por dia (#5716); um dia a mais cobre a virada. */
const HORIZONTE_MS = 8 * 86_400_000;

/** A abertura exata, sem o jitter anti-ban: a tela diz "7h", não "7h e 0,4 s". */
const semJitter = () => 0;

export function preverEnvio(entrada: {
  janelaInicioHora: number | null;
  janelaFimHora: number | null;
  /** O principal vem PRIMEIRO: é dele o fuso da janela da campanha. */
  numeros: readonly JanelaDoNumero[] | null | undefined;
  agora: Date;
}): PrevisaoDeEnvio {
  const { janelaInicioHora, janelaFimHora, agora } = entrada;
  const principal = entrada.numeros?.[0];
  if (!entrada.numeros || !principal) return { tipo: "desconhecida" };
  const fuso = principal.timezone;

  const campanhaAberta = (instante: Date) =>
    podeMandarAgora(
      { intervaloSegundos: null, janelaInicioHora, janelaFimHora, tetoDiario: null, tetoHorario: null },
      { ultimoEnvio: null, enviadasHoje: 0, enviadasNaUltimaHora: 0 },
      instante,
      fuso,
    ).pode;
  // A janela da campanha é um par de horas válido em todos os dias: é o que o
  // motor já sabe abrir. Só é usada quando `campanhaAberta` disse não.
  const daCampanha: PacingKnobs = {
    ...PACING_DEFAULTS,
    windowStartHour: janelaInicioHora ?? 0,
    windowEndHour: janelaFimHora ?? 24,
    timezone: fuso,
  };

  // No rodízio basta UM número livre: vale o que abre primeiro.
  let primeira: Date | null = null;
  for (const numero of entrada.numeros) {
    const doNumero: PacingKnobs = { ...PACING_DEFAULTS, ...numero };
    const limite = agora.getTime() + HORIZONTE_MS;
    let instante = agora;
    // Cada volta pula para uma abertura estritamente posterior, até as duas
    // concordarem ou o horizonte acabar.
    while (instante.getTime() <= limite) {
      if (!campanhaAberta(instante)) {
        instante = proximaAberturaDaJanela(instante, daCampanha, false, semJitter);
      } else if (!janelaDeEnvioAberta(instante, doNumero)) {
        instante = proximaAberturaDaJanela(instante, doNumero, false, semJitter);
      } else {
        if (primeira === null || instante < primeira) primeira = instante;
        break;
      }
    }
  }

  if (primeira === null) return { tipo: "nunca" };
  if (primeira.getTime() === agora.getTime()) return { tipo: "agora" };
  return { tipo: "espera", aPartirDe: primeira, fuso };
}
