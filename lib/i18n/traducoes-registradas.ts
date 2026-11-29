import type { Idioma } from "./idiomas";

/**
 * As frases de cada idioma que o NAVEGADOR já tem em mãos.
 *
 * O dicionário inteiro (`dicionario.ts`) tem milhares de linhas e, embutido no
 * pacote do navegador, era o maior arquivo de JavaScript da aplicação — baixado
 * até por quem usa português, que não precisa de linha nenhuma. No navegador,
 * `@/lib/i18n/dicionario` aponta para `dicionario-navegador.ts` (ver
 * `turbopack.resolveAlias` no `next.config.ts`), que lê daqui.
 *
 * Quem preenche: o `IdiomaProvider`, com a tabela que o layout do servidor
 * entrega já recortada para o idioma da pessoa; e, numa troca de idioma pelo
 * seletor, a carga sob demanda do dicionário completo.
 */
const tabelas: Partial<Record<Idioma, Readonly<Record<string, string>>>> = {};

export function registrarTraducoes(idioma: Idioma, tabela: Readonly<Record<string, string>> | undefined): void {
  if (tabela) tabelas[idioma] = tabela;
}

export function tabelaRegistrada(idioma: Idioma): Readonly<Record<string, string>> | undefined {
  return tabelas[idioma];
}
