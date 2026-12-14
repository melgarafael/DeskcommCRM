/**
 * Módulo PURO, sem `env` nem nada de servidor: a tela de configuração (componente de cliente)
 * importa daqui, e não de `config.ts`, que lê o ambiente do servidor.
 *
 * Os ícones que um atalho da boas-vindas pode levar. Lista FECHADA: o desenho de cada um mora no
 * script da janela (`ICONES_DE_ATALHO` em `public/webchat-janela.js`), feito por nó de SVG, e o
 * que vem da configuração é só o NOME. Quem cobra que as duas listas batam é
 * `tests/unit/webchat-janela-tema.test.ts`.
 */
export const ICONES_DE_ATALHO = [
  "obra",
  "loja",
  "duvida",
  "local",
  "documento",
  "casa",
  "telefone",
  "chat",
  "carrinho",
  "ferramenta",
  "pessoa",
  "estrela",
] as const;

export type IconeDeAtalho = (typeof ICONES_DE_ATALHO)[number];
