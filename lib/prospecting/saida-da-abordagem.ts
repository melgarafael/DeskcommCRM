/**
 * ONDE A SAÍDA ENTRA — e quando ela NÃO entra (#5819).
 *
 * A campanha decide duas coisas independentes: SE a abordagem oferece a saída
 * (`sem_rodape`, desligada por padrão) e QUANDO (`exit_offer`, na 1ª ou na 2ª
 * mensagem). A regra de cada combinação mora aqui, uma vez, para o envio
 * (`worker.ts`), a prévia (`estrategia-site.ts`) e o contexto do turno
 * (`context.ts`) não divergirem:
 *
 *   - sem_rodape=false + 1ª mensagem → o rodapé entra na primeira bolha (o de sempre);
 *   - sem_rodape=false + 2ª mensagem → a abertura SÓ CUMPRIMENTA, e a saída é
 *                                      reservada e servida pelo `saida-configuravel.ts`;
 *   - sem_rodape=true                → a abordagem sai inteira, sem rodapé e sem
 *                                      a restrição de "só cumprimenta". Desligar
 *                                      a frase não pode reintroduzir exigência
 *                                      por outro caminho.
 *
 * A detecção de PARAR/SAIR não passa por aqui de propósito: ela mora em
 * `lib/opt-out/deteccao.ts` e vale com a frase ligada ou desligada.
 */
import { comSaida } from "./rodape-de-saida";
import { semRodape } from "./schema";

export interface ConfigDaSaida {
  sem_rodape?: boolean | null;
  exit_offer?: "first_message" | "second_message";
  texto_da_saida?: string | null;
}

/** A saída vai junto da PRIMEIRA mensagem? (Sem a opção e no modo `first_message`.) */
export function saidaVaiNaPrimeiraMensagem(config: ConfigDaSaida): boolean {
  return !semRodape(config) && (config.exit_offer ?? "first_message") === "first_message";
}

/**
 * A abertura é SÓ CUMPRIMENTO porque a saída foi atrasada para a 2ª mensagem?
 * Com `sem_rodape` ligado, a resposta é `false`: a abordagem volta a ser normal.
 */
export function aberturaSoCumprimenta(config: ConfigDaSaida): boolean {
  return !semRodape(config) && (config.exit_offer ?? "first_message") === "second_message";
}

/**
 * O corpo da PRIMEIRA bolha: o texto do modelo + a saída, quando ela vai aí.
 * Com `sem_rodape` ligado, devolve o texto intacto — nem o texto próprio da
 * campanha entra.
 */
export function corpoDaPrimeiraMensagem(
  texto: string,
  config: ConfigDaSaida,
  locale?: string | null,
): string {
  if (!saidaVaiNaPrimeiraMensagem(config)) return texto;
  return comSaida(texto, locale, config.texto_da_saida);
}
