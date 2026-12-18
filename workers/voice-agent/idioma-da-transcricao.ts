/**
 * O IDIOMA EM QUE O WHISPER TRANSCREVE A LIGAÇÃO (#6030).
 *
 * A sessão realtime sempre fixou `language: "pt"` — e fixar é certo: sem
 * `language`, o Whisper detecta o idioma a cada trecho e troca no meio da
 * ligação (ruído de linha, palavra ambígua). O que estava errado era o VALOR:
 * numa organização em espanhol ou inglês a fala do cliente era transcrita
 * como se fosse português.
 *
 * A régua é a mesma do resto do produto — `organizations.locale`, passada por
 * `normalizarIdioma` (`lib/i18n/idiomas.ts`), que é quem fecha o desconhecido
 * no padrão. O Whisper não recebe a tag regional (`es-AR`), e sim o código
 * ISO-639-1 (`es`): a variante é da TELA (data, número), não do modelo. Por
 * isso a decisão é pela subtag primária, e o registro continua sendo o
 * porteiro — `de-DE` cai em `pt` como qualquer outra leitura de locale.
 *
 * Pura de propósito: quem lê o banco é o worker (`index.ts`). Aqui entra
 * string (ou nada) e sai um dos códigos que o agente de voz atende hoje.
 */
import { normalizarIdioma } from "@/lib/i18n/idiomas";

/** Os idiomas que o produto serve na voz — e que o Whisper recebe por extenso. */
const CODIGOS_DO_WHISPER: ReadonlySet<string> = new Set(["pt", "es", "en", "fr"]);

/** Reserva: o padrão do produto, o mesmo de `normalizarIdioma(null)`. */
const IDIOMA_DE_RESERVA = "pt";

/**
 * `organizations.locale` → o código que o Whisper espera (`language`).
 *
 * `pt-BR`/`pt-PT`/`pt` → `"pt"`; `es-AR`/`es-419`/`es` → `"es"`;
 * `en-US`/`en` → `"en"`; `fr-CA`/`fr` → `"fr"`; nulo, vazio ou desconhecido
 * (`de-DE`) → `"pt"`.
 */
export function idiomaDaTranscricao(locale: string | null | undefined): string {
  // `-` e `_` são as duas formas de escrever a mesma tag (`es_AR` aparece em
  // integração que monta a string à mão); a primária é o que o modelo entende.
  const primaria = (locale ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
  // O registro decide o que é servido: `es` continua `es`, `pt` vira `pt-BR`
  // (o código do produto) e o que ele não conhece já sai daqui como `pt-BR`.
  const servido = normalizarIdioma(primaria).toLowerCase().split("-")[0] ?? "";
  return CODIGOS_DO_WHISPER.has(servido) ? servido : IDIOMA_DE_RESERVA;
}
