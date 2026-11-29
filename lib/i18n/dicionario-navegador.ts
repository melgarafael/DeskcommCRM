/**
 * `@/lib/i18n/dicionario` NO NAVEGADOR (alias do `next.config.ts`).
 *
 * Mesma assinatura de `traduzir` do dicionário completo, sem a tabela: lê as
 * frases que o servidor entregou ao `IdiomaProvider` (ver
 * `traducoes-registradas.ts`). A regra de ouro do dicionário continua valendo —
 * sem a frase, DEGRADA para português, nunca para erro nem para chave crua.
 *
 * O servidor, os testes e os scripts continuam importando o arquivo completo.
 */
import { entradaDoCatalogo } from "./catalogos";
import type { Idioma } from "./idiomas";
import { tabelaRegistrada } from "./traducoes-registradas";

export function traduzir(texto: string, idioma: Idioma): string {
  if (idioma === "pt-BR") return texto;
  return tabelaRegistrada(idioma)?.[texto] ?? entradaDoCatalogo(idioma, texto) ?? texto;
}

/** O recorte só existe no servidor; no navegador a tabela chega pronta. */
export function tabelaDoIdioma(_idioma: Idioma): Readonly<Record<string, string>> | undefined {
  return undefined;
}
