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
 * - Sem registro de "já vi" (primeiro acesso, navegador novo), SÓ a release cuja
 *   versão é igual à instalada, se existir no arquivo, sem limite de dias, e só
 *   quando a organização terminou o onboarding ANTES do dia da release. Quem
 *   acabou de chegar não precisa do que mudou antes; despejar 20 releases seria
 *   ruído, e numa instalação nova nada "mudou". Instalações próprias atualizam
 *   com semanas de atraso: uma janela de dias faria quase ninguém ver a primeira
 *   novidade. Se a versão instalada não tem novidades, não aparece nada.
 * - Sem registro e sem nada a mostrar, a versão instalada é gravada em silêncio
 *   (`linhaDeBaseAGravar`): sem essa linha de base, quem pula a versão com
 *   novidades continuaria "sem registro" e não as veria.
 * - Versão instalada MENOR OU IGUAL à vista (downgrade): nada. Mostrar o que
 *   "mudou" numa versão mais velha seria mentira.
 * - Versão que não é `X.Y.Z` (SHA, `dev`, `desconhecido`): nada, sem tentar
 *   adivinhar.
 * - O item só aparece se a tela estiver no menu DESTA pessoa (`destinos`, o mesmo
 *   filtro da Ajuda): link para tela que a empresa escondeu ou que o papel não
 *   alcança é um beco.
 * - No máximo 8 itens, as releases mais novas primeiro.
 *
 * Módulo PURO: o idioma entra por parâmetro.
 */
import { type ArquivoDeNovidades, compararVersoes, numerosDaVersaoCompleta } from "./tipos";

export const MAXIMO_DE_ITENS = 8;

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
  /** `organizations.onboarded_at` (ISO), ou `null`. Só pesa sem registro de "já vi". */
  empresaConfiguradaEm: string | null;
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

/**
 * A organização já estava configurada antes do dia da release? Compara dias UTC.
 * O MESMO dia vale como organização nova: a release só guarda o dia, então não há
 * como saber o que veio primeiro, e quem já usava antes tem a linha de base
 * gravada. `null` ou data ilegível, de qualquer dos lados, também vale como nova.
 */
function configuradaAntesDaRelease(
  empresaConfiguradaEm: string | null,
  dataDaRelease: string,
): boolean {
  if (!empresaConfiguradaEm || !/^\d{4}-\d{2}-\d{2}$/.test(dataDaRelease)) return false;
  const instante = new Date(empresaConfiguradaEm);
  if (Number.isNaN(instante.getTime())) return false;
  return instante.toISOString().slice(0, 10) < dataDaRelease;
}

/**
 * A versão a gravar EM SILÊNCIO, ou `null`. Só quando não há registro legível, não
 * há o que mostrar e a versão instalada é `X.Y.Z`. Registro legível nunca é
 * regravado por aqui: downgrade e versão sem novidades não mexem nele.
 */
export function linhaDeBaseAGravar({
  versaoInstalada,
  vistaAte,
  selecao,
}: {
  versaoInstalada: string | null | undefined;
  vistaAte: string | null;
  selecao: NovidadesParaMostrar | null;
}): string | null {
  if (selecao || versaoNormalizada(vistaAte)) return null;
  return versaoNormalizada(versaoInstalada);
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

  // Sem registro: das releases até a instalada (filtro acima), fica só a da versão
  // instalada, e só para organização que já existia antes dela.
  if (!vista) {
    candidatas = candidatas.filter(
      (r) =>
        compararVersoes(r.versao, instalada) === 0 &&
        configuradaAntesDaRelease(entrada.empresaConfiguradaEm, r.data),
    );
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
