/**
 * As frases que a tela precisa RECONHECER em todo idioma ao mesmo tempo.
 *
 * O navegador só tem o catálogo do idioma em vigor (`./catalogos`), então
 * `IDIOMAS.map((i) => traduzir(frase, i))` devolve português para os outros.
 * Isso basta para ESCREVER na tela, e não basta para reconhecer um texto já
 * gravado no banco: a organização pode ter mudado de idioma depois.
 *
 * São poucas e curtas, e por isso vão para todos. A cópia não diverge do
 * dicionário: `tests/unit/i18n-carga-por-idioma` compara as duas.
 */
import { IDIOMAS, type Idioma } from "./idiomas";

const FRASES: Readonly<Record<string, Partial<Record<Idioma, string>>>> = {
  "Roteiro principal": {
    tr: "Ana senaryo",
    es: "Guion principal",
    en: "Main script",
    fr: "Scénario principal",
    uk: "Основний сценарій",
  },
  "Negócio entrou em": {
    tr: "Fırsat şuraya girdi:",
    es: "Negocio entró en",
    en: "Deal entered",
    fr: "L'affaire est entrée à l'étape",
    uk: "Угода перейшла на етап",
  },
  "O cliente demonstrou irritação na conversa": {
    tr: "Müşteri konuşmada rahatsızlık gösterdi",
    es: "El cliente mostró molestia en la conversación",
    en: "The client showed irritation in the conversation",
    fr: "Le client s'est montré agacé pendant la conversation",
    uk: "Клієнт виявив роздратування в розмові",
  },
  "(percebido pelo Jev)": {
    tr: "(Jev tarafından algılandı)",
    es: "(detectado por Jev)",
    en: "(detected by Jev)",
    fr: "(perçu par Jev)",
    uk: "(помітив Jev)",
  },
};

export const FRASES_DE_TODO_IDIOMA = Object.keys(FRASES);

/** A frase no idioma pedido, qualquer que seja o idioma da tela. */
export function fraseNoIdioma(frase: string, idioma: Idioma): string {
  return FRASES[frase]?.[idioma] ?? frase;
}

/** A frase em cada idioma servido, inclusive o português. */
export function emTodoIdioma(frase: string): string[] {
  return IDIOMAS.map((idioma) => fraseNoIdioma(frase, idioma));
}
