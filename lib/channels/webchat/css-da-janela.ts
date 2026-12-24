/**
 * O CSS personalizado da janela do chat no site.
 *
 * Usa o MESMO validador do CSS de `/admin/marca` (`lib/branding/css-personalizado.ts`): só seletor
 * de classe e propriedade visual, sem URL, `@rule`, `!important`, escape nem `<`. É o que impede a
 * folha de uma organização de carregar recurso de fora ou de sair da tag `<style>`.
 *
 * A lista de propriedades é MENOR que a de `/admin/marca` (`PROPRIEDADES_DA_JANELA`): a janela
 * mostra o aviso de privacidade que o visitante aceita, e ele tem de continuar legível. O estilo
 * do próprio aviso é fixado depois da folha do cliente (`ESTILO_DO_AVISO`, em `janela-html.ts`),
 * com camada própria contra o vizinho que derrama letras por cima dele; por isso `position` e
 * `z-index` nunca entram nesta lista.
 *
 * O validador entra por import dinâmico porque traz o PostCSS, externo ao bundle: se ele faltar na
 * imagem, a janela perde o CSS personalizado, e não a conversa.
 */
import { logger } from "@/lib/logger";

/**
 * O que o CSS da janela aceita: cor, fundo, borda (cor, estilo, cantos) e letra. Sombra, contorno,
 * espessura de borda e decoração de texto ficam de fora. Ampliar esta lista reprova
 * `css-da-janela.test.ts` até alguém decidir se a propriedade nova é fixada pelo estilo do aviso
 * ou é inofensiva para ele, também quando aplicada a um vizinho.
 */
export const PROPRIEDADES_DA_JANELA: ReadonlySet<string> = new Set([
  "color",
  "background-color",
  "border-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-radius",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-left-radius",
  "border-bottom-right-radius",
  "border-style",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-transform",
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
