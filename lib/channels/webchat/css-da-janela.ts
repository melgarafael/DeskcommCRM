/**
 * O CSS personalizado da janela do chat no site.
 *
 * Usa o MESMO validador do CSS de `/admin/marca` (`lib/branding/css-personalizado.ts`): só seletor
 * de classe e propriedade visual, sem URL, `@rule`, `!important`, escape nem `<`. É o que impede a
 * folha de uma organização de carregar recurso de fora ou de sair da tag `<style>`.
 *
 * A lista de propriedades é MENOR que a de `/admin/marca` (`PROPRIEDADES_DA_JANELA`). O aviso de
 * privacidade fica com estilo fixo e camada própria (`ESTILO_DO_AVISO`, em `janela-html.ts`); o CSS
 * da janela aceita só cores e cantos, que não mudam o tamanho de nada.
 *
 * O validador entra por import dinâmico porque traz o PostCSS, externo ao bundle: se ele faltar na
 * imagem, a janela perde o CSS personalizado, e não a conversa.
 */
import { logger } from "@/lib/logger";

/**
 * O que o CSS da janela aceita: só cores e cantos, que não mudam o tamanho de nada. A lista é
 * FECHADA: `css-da-janela.test.ts` a compara item a item e reprova qualquer adição.
 */
export const PROPRIEDADES_DA_JANELA: ReadonlySet<string> = new Set([
  "color",
  "background-color",
  "border-color",
  "border-radius",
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
