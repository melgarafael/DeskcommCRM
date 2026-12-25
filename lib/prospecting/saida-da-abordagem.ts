/**
 * ONDE A SAÍDA ENTRA — e quando ela NÃO entra (#5819).
 *
 * A campanha decide duas coisas independentes, e antes desta fatia a primeira
 * não existia: SE a abordagem oferece a saída (`incluir_frase_de_saida`, ligada
 * por padrão) e QUANDO ela a oferece (`exit_offer`, na 1ª ou na 2ª mensagem).
 * A regra de cada combinação mora aqui, uma vez, para o envio
 * (`worker.ts`), a prévia (`estrategia-site.ts`) e o contexto do turno
 * (`context.ts`) não divergirem:
 *
 *   - ligada + 1ª mensagem  → o rodapé entra na primeira bolha (o de sempre);
 *   - ligada + 2ª mensagem  → a abertura SÓ CUMPRIMENTA, e a saída é reservada
 *                             e servida pelo `saida-configuravel.ts`;
 *   - DESLIGADA             → a abordagem sai inteira, sem rodapé e sem a
 *                             restrição de "só cumprimenta". É o pedido da
 *                             issue: desligar a frase não pode reintroduzir
 *                             exigência por outro caminho.
 *
 * A detecção de PARAR/SAIR não passa por aqui de propósito: ela mora em
 * `lib/channels/pos-entrada.ts` e vale com a frase ligada ou desligada.
 */
import { comSaida } from "./rodape-de-saida";
import { incluiFraseDeSaida } from "./schema";

export interface ConfigDaSaida {
  incluir_frase_de_saida?: boolean | null;
  exit_offer?: "first_message" | "second_message";
  texto_da_saida?: string | null;
}

/** A saída vai junto da PRIMEIRA mensagem? (Ligada e no modo `first_message`.) */
export function saidaVaiNaPrimeiraMensagem(config: ConfigDaSaida): boolean {
  return incluiFraseDeSaida(config) && (config.exit_offer ?? "first_message") === "first_message";
}

/**
 * A abertura é SÓ CUMPRIMENTO porque a saída foi atrasada para a 2ª mensagem?
 * Desligada, a resposta é `false`: a abordagem volta a ser uma mensagem normal.
 */
export function aberturaSoCumprimenta(config: ConfigDaSaida): boolean {
  return incluiFraseDeSaida(config) && (config.exit_offer ?? "first_message") === "second_message";
}

/**
 * O corpo da PRIMEIRA bolha: o texto do modelo + a saída, quando ela vai aí.
 * Desligada, devolve o texto intacto — nem o texto próprio da campanha entra.
 */
export function corpoDaPrimeiraMensagem(
  texto: string,
  config: ConfigDaSaida,
  locale?: string | null,
): string {
  if (!saidaVaiNaPrimeiraMensagem(config)) return texto;
  return comSaida(texto, locale, config.texto_da_saida);
}
