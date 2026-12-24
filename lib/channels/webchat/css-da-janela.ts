/**
 * O CSS personalizado da janela do chat no site.
 *
 * Usa o MESMO validador do CSS de `/admin/marca` (`lib/branding/css-personalizado.ts`): só seletor
 * de classe e propriedade visual, sem URL, `@rule`, `!important`, escape nem `<`. É o que impede a
 * folha de uma organização de carregar recurso de fora ou de sair da tag `<style>`.
 *
 * A lista de propriedades é MENOR que a de `/admin/marca` (`PROPRIEDADES_DA_JANELA`): a janela
 * mostra o aviso de privacidade que o visitante aceita, e ele tem de continuar visível e legível.
 * Por isso a lista só tem propriedade que não muda tamanho nem posição de nada: com letra ou
 * espaçamento livres, um botão ou o campo de texto podia ficar maior que a janela, e o foco que o
 * script dá a ele no aceite rolaria o aviso para fora da tela. O estilo do próprio aviso é fixado
 * depois da folha do cliente (`ESTILO_DO_AVISO`, em `janela-html.ts`), com camada própria; por
 * isso `position` e `z-index` também nunca entram nesta lista.
 *
 * O validador entra por import dinâmico porque traz o PostCSS, externo ao bundle: se ele faltar na
 * imagem, a janela perde o CSS personalizado, e não a conversa.
 */
import { logger } from "@/lib/logger";

/**
 * O que o CSS da janela aceita: cores, bordas (cor, estilo e cantos) e fonte (família, peso e
 * estilo). Nenhuma delas faz um elemento crescer mais que alguns pixels: `border-style` não mexe
 * na espessura (os botões têm `border: 0`, os campos 1px, e o resto ganha no máximo os 3px da
 * espessura padrão); peso e família só alargam a letra, e sem `@font-face` a família é só fonte
 * do sistema. Tamanho de letra, altura de linha e espaçamento ficam de fora. A lista é FECHADA: `css-da-janela.test.ts` a compara item a item e
 * reprova qualquer adição.
 */
export const PROPRIEDADES_DA_JANELA: ReadonlySet<string> = new Set([
  "color",
  "background-color",
  "border-color",
  "border-style",
  "border-radius",
  "font-family",
  "font-weight",
  "font-style",
]);

/** A frase do que está errado, para quem salva; `null` = folha aceita (ou vazia, que remove). */
export async function erroDoCssDaJanela(css: string): Promise<string | null> {
  const { validarCssPersonalizado } = await import("@/lib/branding/css-personalizado");
  return validarCssPersonalizado(css, "claro", PROPRIEDADES_DA_JANELA).erro;
}

/** A folha pronta para o `<style>` da janela, ou `null`. Nunca lança. */
export async function folhaDaJanela(css: string | undefined): Promise<string | null> {
  if (!css?.trim()) return null;
  try {
    const { validarCssPersonalizado } = await import("@/lib/branding/css-personalizado");
    const { css: folha, erro } = validarCssPersonalizado(css, "claro", PROPRIEDADES_DA_JANELA);
    if (erro) logger.warn("webchat: CSS da janela recusado; folha não aplicada", { codigo: "webchat_css_invalid" });
    return folha;
  } catch (erro) {
    logger.warn("webchat: CSS da janela indisponível; folha não aplicada", {
      codigo: "webchat_css_unavailable",
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return null;
  }
}
