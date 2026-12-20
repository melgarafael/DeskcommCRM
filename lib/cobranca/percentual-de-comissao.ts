/**
 * A comissão de indicação da INSTALAÇÃO (#6442, saída 1).
 *
 * O percentual que o programa de indicação aplica vive em `platform_config`,
 * na chave `COBRANCA_COMISSAO_INDICACAO_PERCENTUAL` — a mesma casa e o mesmo
 * caminho de `COBRANCA_TOLERANCIA_DIAS` (`lib/cobranca/configuracao.ts`): só
 * vale o que a tela de Cobrança gravou (`fonte === "banco"`), nunca o `.env`.
 * É um inteiro de 0 a 100 (em %), como a pessoa digita na aba Indicações de
 * `/admin/cobranca`; o valor vira `bps` (percentual × 100) na hora de passar
 * às leituras (`relatorioDoIndicador` e `relatorioDasIndicacoes`).
 *
 * Ausente, fora da faixa ou banco mudo: vale `PERCENTUAL_PADRAO_BPS` (20%), o
 * comportamento de antes. NUNCA LANÇA — `valorDaInstalacao` degrada sozinho, e
 * a tela e os dois relatórios leem isto no caminho de render.
 */
import { gravarPelaTela, valorDaInstalacao } from "@/lib/instalacao/config";
import { logger } from "@/lib/logger";

import { PERCENTUAL_PADRAO_BPS } from "./indicacao";

/** Padrão do produto: 20%, o mesmo de `PERCENTUAL_PADRAO_BPS`. */
export const PERCENTUAL_DE_INDICACAO_PADRAO = PERCENTUAL_PADRAO_BPS / 100;
export const PERCENTUAL_DE_INDICACAO_MINIMO = 0;
export const PERCENTUAL_DE_INDICACAO_MAXIMO = 100;

export interface PercentualDeIndicacaoEmVigor {
  /** O percentual inteiro (0..100) que a tela mostra. */
  readonly percentual: number;
  /** O mesmo percentual em pontos-base (percentual × 100). */
  readonly bps: number;
}

/** O valor gravado só vale se for inteiro de 0 a 100. `null` = inválido. */
export function percentualDeIndicacaoValido(bruto: unknown): number | null {
  if (typeof bruto !== "number" || !Number.isInteger(bruto)) return null;
  if (bruto < PERCENTUAL_DE_INDICACAO_MINIMO || bruto > PERCENTUAL_DE_INDICACAO_MAXIMO) return null;
  return bruto;
}

/** Percentual -> bps. Qualquer coisa fora da faixa cai no padrão de 20%. */
export function bpsDoPercentual(bruto: unknown): number {
  const percentual = percentualDeIndicacaoValido(bruto);
  return percentual === null ? PERCENTUAL_PADRAO_BPS : percentual * 100;
}

/** O percentual em vigor na instalação. */
export async function lerPercentualDeIndicacao(): Promise<PercentualDeIndicacaoEmVigor> {
  // O nome da chave por extenso, de propósito: a cerca
  // `painel-nao-promete-o-que-nao-cumpre` procura `valorDaInstalacao("<CHAVE>")`.
  const lido = await valorDaInstalacao("COBRANCA_COMISSAO_INDICACAO_PERCENTUAL");
  const bruto = lido.fonte === "banco" ? lido.valor : null;
  // Só dígitos: `Number("")` seria 0, e um valor vazio não pode virar 0%.
  const percentual =
    bruto !== null && /^\d{1,3}$/.test(bruto) ? percentualDeIndicacaoValido(Number(bruto)) : null;
  if (percentual === null) {
    return { percentual: PERCENTUAL_DE_INDICACAO_PADRAO, bps: PERCENTUAL_PADRAO_BPS };
  }
  return { percentual, bps: percentual * 100 };
}

/**
 * Grava o percentual (inteiro 0..100). Devolve `false` quando o valor é
 * inválido ou o banco recusou — quem chama transforma isso em mensagem na
 * tela, nunca em silêncio.
 */
export async function gravarPercentualDeIndicacao(
  percentual: number,
  atorUserId: string,
): Promise<boolean> {
  if (percentualDeIndicacaoValido(percentual) === null) return false;
  const gravado = await gravarPelaTela("COBRANCA_COMISSAO_INDICACAO_PERCENTUAL", String(percentual), {
    ehSegredo: false,
    ator: atorUserId,
  });
  if (!gravado.ok) {
    logger.error("comissão de indicação: não deu para gravar", {
      motivo: gravado.motivo,
      detalhe: gravado.detalhe,
    });
    return false;
  }
  return true;
}
