/**
 * O RÓTULO QUE A CASCATA DE LGPD GRAVA — uma string, uma fonte.
 *
 * Ele aparece em dois lugares que não podem divergir: o NOME do contato
 * anonimizado (`lib/escalacao/texto-do-aviso.ts`, que o carimba ao montar o
 * aviso) e o `body` da passagem, que a cascata reescreve com o mesmo rótulo — e
 * é esse `body` que o cartão lê para saber que o contexto foi apagado.
 *
 * Mora sozinho porque o cartão (`cartao-da-passagem.ts`) precisa da string e
 * NÃO precisa do texto do aviso de caso: importar o módulo inteiro puxava a
 * copy de caso e o client da tela, e a decisão do cartão — pura — deixava de
 * caber na suíte rápida (`vitest.cercas.ts`). Dependência de uma constante não
 * deve custar um grafo de tela.
 */
export const ROTULO_DE_ANONIMIZADO = "Cliente Anonimizado";
