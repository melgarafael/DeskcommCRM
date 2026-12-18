/**
 * Quais novidades esta pessoa vê agora — a decisão inteira do modal, numa
 * função pura. O componente só guarda o "já vi" e desenha o resultado.
 *
 * As regras, e o defeito que cada uma impede:
 *
 * - `vistaAte < versão da release <= versão instalada`. A ponta de cima impede
 *   mostrar o que a imagem em execução ainda não tem (arquivo à frente do
 *   código); a de baixo, repetir o que a pessoa já viu. As duas são
 *   ESTRITAS/INCLUSIVAS de propósito: versão igual à vista não mostra de novo.
 * - Sem registro de "já vi" (primeiro acesso, navegador novo), só a release mais
 *   nova, e só se tiver até 14 dias. Quem acabou de ser convidado não precisa
 *   do que mudou antes de ele chegar; despejar 20 releases seria ruído.
 * - Versão instalada MENOR OU IGUAL à vista (downgrade): nada. Mostrar o que
 *   "mudou" numa versão mais velha seria mentira.
 * - Versão que não é `X.Y.Z` (SHA, `dev`, `desconhecido`): nada, sem tentar
 *   adivinhar.
 * - O item só aparece se a tela está no menu DESTA pessoa (`destinos`, o mesmo
 *   filtro da Ajuda): link para tela que a empresa escondeu ou que o papel não
 *   alcança é um beco.
 * - No máximo 8 itens, as releases mais novas primeiro.
 *
 * Módulo PURO: o relógio e o idioma entram por parâmetro.
 */
import { type ArquivoDeNovidades, compararVersoes, numerosDaVersaoCompleta } from "./tipos";

export const MAXIMO_DE_ITENS = 8;
export const DIAS_DE_QUEM_NUNCA_VIU = 14;

const MS_POR_DIA = 24 * 60 * 60 * 1000;

export interface DestinoVisivel {
  href: string;
  /** O rótulo em pt-BR do catálogo; a tradução é de quem desenha. */
  label: string;
}

export interface ItemParaMostrar {
  /** A release de onde o item vem: junto da tela, identifica o item. */
  versao: string;
  texto: string;
  tela: string;
  /** Rótulo da tela em pt-BR, como está no catálogo. */
  rotulo: string;
}

export interface NovidadesParaMostrar {
  /** A versão instalada, normalizada para `X.Y.Z`: é o que se grava como "já vi". */
  versao: string;
  itens: ItemParaMostrar[];
}

export interface EntradaDaSelecao {
  arquivo: ArquivoDeNovidades;
  /** `process.env.APP_VERSION`. */
  versaoInstalada: string | null | undefined;
  /** O que o navegador guardou, ou `null` se nunca abriu o modal. */
  vistaAte: string | null;
  agora: Date;
  /** Código do idioma da interface (`es`, `en`, `pt-BR`…). */
  idioma: string;
  destinos: readonly DestinoVisivel[];
}

/** `v1.10.0` e `1.10.0-rc.1` viram `1.10.0`; o resto, `null`. */
export function versaoNormalizada(versao: string | null | undefined): string | null {
  const n = numerosDaVersaoCompleta(versao);
  return n ? n.join(".") : null;
}

function textoNoIdioma(
  item: { texto: string; es?: string | undefined; en?: string | undefined },
  idioma: string,
): string {
  // pt-BR e pt-PT leem o texto de referência. `es` lê o espanhol e cai no
  // português. Todos os demais (en, fr, tr, zh-CN) preferem o inglês, que é a
  // língua franca, depois o espanhol, e só então o português.
  if (idioma.startsWith("pt")) return item.texto;
  if (idioma === "es") return item.es || item.texto;
  return item.en || item.es || item.texto;
}

/**
 * Só as releases que a imagem em execução já tem (`versao <= instalada`). É o
 * que o servidor entrega ao modal: o navegador não recebe o texto de uma versão
 * que ainda não está instalada.
 */
export function releasesAteAVersao(
  arquivo: ArquivoDeNovidades,
  versaoInstalada: string | null | undefined,
): ArquivoDeNovidades {
  const instalada = versaoNormalizada(versaoInstalada);
  if (!instalada) return { ...arquivo, releases: [] };
  return {
    ...arquivo,
    releases: arquivo.releases.filter((r) => compararVersoes(r.versao, instalada) <= 0),
  };
}

export function selecionarNovidades(entrada: EntradaDaSelecao): NovidadesParaMostrar | null {
  const instalada = versaoNormalizada(entrada.versaoInstalada);
  if (!instalada) return null;

  // Registro ilegível (apagado à mão, de outra época) vale como "nunca viu".
  const vista = versaoNormalizada(entrada.vistaAte);
  if (vista && compararVersoes(vista, instalada) >= 0) return null;

  let candidatas = entrada.arquivo.releases
    .filter(
      (r) =>
        compararVersoes(r.versao, instalada) <= 0 &&
        (!vista || compararVersoes(r.versao, vista) > 0),
    )
    .sort((a, b) => compararVersoes(b.versao, a.versao));

  if (!vista) {
    const nova = candidatas[0];
    if (!nova) return null;
    // A data da release não tem hora: conta dias inteiros, para "14 dias" valer o dia todo.
    const idade = Math.floor(
      (entrada.agora.getTime() - Date.parse(`${nova.data}T00:00:00Z`)) / MS_POR_DIA,
    );
    if (!(idade <= DIAS_DE_QUEM_NUNCA_VIU)) return null;
    candidatas = [nova];
  }

  const rotulos = new Map(entrada.destinos.map((d) => [d.href, d.label]));
  const itens: ItemParaMostrar[] = [];
  for (const release of candidatas) {
    for (const item of release.itens) {
      const rotulo = rotulos.get(item.tela);
      if (rotulo === undefined) continue;
      itens.push({
        versao: release.versao,
        texto: textoNoIdioma(item, entrada.idioma),
        tela: item.tela,
        rotulo,
      });
      if (itens.length === MAXIMO_DE_ITENS) return { versao: instalada, itens };
    }
  }
  return itens.length > 0 ? { versao: instalada, itens } : null;
}
