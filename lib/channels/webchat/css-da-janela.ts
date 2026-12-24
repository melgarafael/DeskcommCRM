/**
 * O CSS personalizado da janela do chat no site.
 *
 * Usa o MESMO validador do CSS de `/admin/marca` (`lib/branding/css-personalizado.ts`): só seletor
 * de classe e propriedade visual, sem URL, `@rule`, `!important` nem layout. É o que impede a folha
 * de uma organização de carregar recurso de fora ou de esconder o formulário do visitante.
 *
 * O validador entra por import dinâmico porque traz o PostCSS, externo ao bundle: se ele faltar na
 * imagem, a janela perde o CSS personalizado, e não a conversa.
 */
import { logger } from "@/lib/logger";

/** A frase do que está errado, para quem salva; `null` = folha aceita (ou vazia, que remove). */
export async function erroDoCssDaJanela(css: string): Promise<string | null> {
  const { validarCssPersonalizado } = await import("@/lib/branding/css-personalizado");
  return validarCssPersonalizado(css).erro;
}

/** A folha pronta para o `<style>` da janela, ou `null`. Nunca lança. */
export async function folhaDaJanela(css: string | undefined): Promise<string | null> {
  if (!css?.trim()) return null;
  try {
    const { validarCssPersonalizado } = await import("@/lib/branding/css-personalizado");
    const { css: folha, erro } = validarCssPersonalizado(css);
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
