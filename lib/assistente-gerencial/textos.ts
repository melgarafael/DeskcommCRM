import { DICIONARIO } from "@/lib/i18n/dicionario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";

/** Interpola somente placeholders de apresentação; nunca reinterpreta o conteúdo inserido. */
export function interpolarTexto(texto: string, valores: Record<string, string | number>): string {
  return texto.replace(/\{([a-z_]+)\}/g, (original, chave: string) =>
    Object.hasOwn(valores, chave) ? String(valores[chave]) : original,
  );
}
export function textoDoAssistente(
  texto: string,
  idioma?: string | null,
  valores: Record<string, string | number> = {},
): string {
  const idiomaNormalizado = normalizarIdioma(idioma);
  const traduzido = idiomaNormalizado === "pt-BR" ? texto : (DICIONARIO[texto]?.es ?? texto);
  return interpolarTexto(traduzido, valores);
}
export function instrucaoDeIdioma(idioma?: string | null): string {
  return normalizarIdioma(idioma) === "es"
    ? "Responda em espanhol, inclusive nos títulos e nas explicações das edições."
    : "Responda em português brasileiro, inclusive nos títulos e nas explicações das edições.";
}
