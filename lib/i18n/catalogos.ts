/**
 * O LEITOR DOS CATÁLOGOS — `lib/i18n/traducoes/<codigo>.json` na tela.
 *
 * ─── Cada navegador baixa só o idioma que usa ──────────────────────────────
 *
 * No servidor, no worker e nos testes os catálogos já nascem carregados
 * (`#catalogos-embutidos`). No navegador essa lista é vazia, e o catálogo do
 * idioma em vigor chega por `carregarCatalogo`, num arquivo próprio. Quem chama
 * é o `IdiomaProvider`, ANTES de a tela hidratar ou trocar de idioma.
 *
 * ─── A leitura continua síncrona ───────────────────────────────────────────
 *
 * `traduzir` consulta a coluna do dicionário e só depois o catálogo; os dois
 * caem no português. Só a CARGA é assíncrona. Consequência no navegador: pedir
 * a frase num idioma que não é o da tela devolve o português. Código que
 * precisa de vários idiomas ao mesmo tempo roda no servidor.
 */
import { CATALOGOS_EMBUTIDOS } from "#catalogos-embutidos";

import type { Idioma } from "./idiomas";

export type Catalogo = Readonly<Record<string, string>>;

/** Um `import()` por idioma: cada um vira um arquivo separado no navegador. */
const CARREGADORES: Partial<Record<Idioma, () => Promise<{ default: Catalogo }>>> = {
  en: () => import("./traducoes/en.json"),
  "pt-PT": () => import("./traducoes/pt-PT.json"),
};

const carregados: Partial<Record<Idioma, Catalogo>> = { ...CATALOGOS_EMBUTIDOS };
const pedidos = new Map<Idioma, Promise<void>>();

/**
 * "Não há o que esperar", já marcada como cumprida no formato que o `use()` do
 * React lê: com ela, `use()` devolve na hora em vez de suspender. É o que deixa
 * o `IdiomaProvider` chamar `use()` em TODO render, que é o que o React exige.
 */
const NADA_A_ESPERAR: Promise<void> = Object.assign(Promise.resolve(), {
  status: "fulfilled" as const,
  value: undefined,
});

/** Os idiomas cujo texto vem de um catálogo, e não de coluna do dicionário. */
export const IDIOMAS_COM_CATALOGO = Object.keys(CARREGADORES) as Idioma[];

/** `true` quando `traduzir` já pode responder neste idioma, sem esperar nada. */
export function catalogoPronto(idioma: Idioma): boolean {
  return !CARREGADORES[idioma] || carregados[idioma] !== undefined;
}

/**
 * Traz o catálogo do idioma. Nunca rejeita: se o arquivo não vier (rede, versão
 * nova no ar), a tela segue em português até a próxima recarga.
 *
 * A promessa é sempre a MESMA por idioma, inclusive depois de uma falha: `use()`
 * suspende a cada promessa nova, e uma por render prenderia a tela em laço.
 */
export function carregarCatalogo(idioma: Idioma): Promise<void> {
  const pedido = pedidos.get(idioma);
  if (pedido) return pedido;
  const carregar = CARREGADORES[idioma];
  if (!carregar || carregados[idioma]) return NADA_A_ESPERAR;
  const promessa = carregar()
    .then((modulo) => {
      carregados[idioma] = modulo.default;
    })
    .catch((erro: unknown) => {
      console.error(`[i18n] catálogo "${idioma}" não carregou; a tela segue em português`, erro);
    });
  pedidos.set(idioma, promessa);
  return promessa;
}

/** A frase no catálogo do idioma, ou `undefined` quando ele não a tem. */
export function entradaDoCatalogo(idioma: Idioma, texto: string): string | undefined {
  return carregados[idioma]?.[texto];
}
