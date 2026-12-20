/**
 * A comissão de indicação da INSTALAÇÃO (#6442, saída 1).
 *
 * O percentual que o programa de indicação aplica vive em
 * `platform_settings.percentual_de_indicacao` — a linha única de configuração
 * da instalação, a mesma que guarda a política de cadastro e o comportamento.
 * É um inteiro de 0 a 100 (em %), como a pessoa digita na aba Indicações de
 * `/admin/cobranca`; o valor vira `bps` (percentual × 100) na hora de passar
 * às leituras (`relatorioDoIndicador` e `relatorioDasIndicacoes`).
 *
 * Ausente, nulo, fora da faixa ou banco mudo: vale `PERCENTUAL_PADRAO_BPS`
 * (20%), o comportamento de antes. NUNCA LANÇA — a tela e os dois relatórios
 * leem isto no caminho de render; uma exceção aqui viraria 500 no painel.
 *
 * A escrita chama `semearLinhaDaInstalacao()` antes do `upsert`, como todas as
 * vizinhas de `platform_settings` (#4244): sem a semente, a primeira gravação
 * criaria a linha com o default de `signup_mode` e reabriria um cadastro que
 * estava fechado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { semearLinhaDaInstalacao } from "@/lib/auth/politica-de-cadastro";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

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

function valorPadrao(): PercentualDeIndicacaoEmVigor {
  return { percentual: PERCENTUAL_DE_INDICACAO_PADRAO, bps: PERCENTUAL_PADRAO_BPS };
}

/**
 * O percentual em vigor na instalação. Recebe o cliente admin por parâmetro
 * (padrão: o de serviço) para o caminho de leitura ser testável sem rede.
 */
export async function lerPercentualDeIndicacao(
  admin: SupabaseClient = createAdminClient(),
): Promise<PercentualDeIndicacaoEmVigor> {
  try {
    const { data, error } = await admin
      .from("platform_settings")
      .select("percentual_de_indicacao")
      .eq("id", 1)
      // Fora da deduplicação de `fetch` do Next dentro de um render — mesmo
      // motivo documentado em `lib/auth/politica-de-cadastro.ts`.
      .abortSignal(new AbortController().signal)
      .maybeSingle();

    if (error) {
      logger.warn("comissão de indicação: não deu para ler do banco; vale o padrão de 20%", {
        codigo: error.code,
        detalhe: error.message,
      });
      return valorPadrao();
    }

    const bruto = (data as { percentual_de_indicacao?: unknown } | null)?.percentual_de_indicacao;
    const percentual = percentualDeIndicacaoValido(bruto);
    if (percentual === null) return valorPadrao();
    return { percentual, bps: percentual * 100 };
  } catch (erro) {
    logger.warn("comissão de indicação: leitura falhou; vale o padrão de 20%", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return valorPadrao();
  }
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
  try {
    if (!(await semearLinhaDaInstalacao())) return false;
    const { error } = await createAdminClient()
      .from("platform_settings")
      .upsert(
        { id: 1, percentual_de_indicacao: percentual, updated_by: atorUserId },
        { onConflict: "id" },
      );
    if (error) {
      logger.error("comissão de indicação: não deu para gravar", {
        codigo: error.code,
        detalhe: error.message,
      });
      return false;
    }
    return true;
  } catch (erro) {
    logger.error("comissão de indicação: gravação falhou", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return false;
  }
}
