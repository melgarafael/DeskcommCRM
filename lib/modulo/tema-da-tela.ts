/**
 * As cores que ESTÃO na tela, para o módulo conectado (Spec 33, F4).
 *
 * Lê os tokens do CRM pelo navegador, no ponto da árvore em que o quadro do módulo mora. Assim a
 * aparência da empresa, a marca, o tema de extensão, o CSS personalizado e o claro/escuro chegam já
 * resolvidos pela própria cascata, sem uma segunda lista de cores aqui.
 *
 * Só sai o que virou `#rrggbb` ou `<n>px`. Um token que falte ou não se resolva derruba o conjunto
 * inteiro (`null`): meia paleta sobre a reserva do módulo daria texto ilegível.
 */
import { compor, rgbParaHex } from "@/lib/branding/rampa";

import type { TemaParaOModulo } from "./ponte";

type NomeDoToken = keyof TemaParaOModulo["tokens"];

/**
 * De qual token do CRM sai cada nome prometido ao módulo. Os estados usam a tinta `-fg`, que é a
 * medida para TEXTO; a cor cheia de `success` e `error` não fecha 4,5:1 em todo fundo.
 */
export const ORIGEM_DOS_TOKENS: Readonly<Record<NomeDoToken, string>> = {
  background: "--color-bg",
  surface: "--color-surface",
  surface_elevated: "--color-surface-elevated",
  text: "--color-text",
  text_muted: "--color-text-muted",
  border: "--color-border",
  accent: "--color-accent",
  accent_text: "--color-accent-fg",
  success: "--color-success-fg",
  warning: "--color-warning-fg",
  error: "--color-error-fg",
  radius: "--radius-md",
};

const NUMERO = "(-?[\\d.]+(?:e-?\\d+)?)";
const ALFA = `(?:\\s*[,/]\\s*${NUMERO})?`;
const COR_SRGB = new RegExp(`^color\\(srgb\\s+${NUMERO}\\s+${NUMERO}\\s+${NUMERO}${ALFA}\\)$`);
const COR_RGB = new RegExp(`^rgba?\\(${NUMERO}[,\\s]+${NUMERO}[,\\s]+${NUMERO}${ALFA}\\)$`);
const RAIO = /^\d{1,4}(?:\.\d+)?px$/;

/**
 * A cor computada pelo navegador em `#rrggbb`. Cor translúcida é composta sobre `fundo`; sem fundo,
 * ou totalmente transparente (é o que sobra de um token ausente ou inválido), devolve `null`.
 */
export function corComputadaEmHex(valor: string, fundo: string | null): string | null {
  const srgb = COR_SRGB.exec(valor);
  const lido = srgb ?? COR_RGB.exec(valor);
  if (!lido) return null;
  const escala = srgb ? 255 : 1;
  const [r, g, b] = [lido[1], lido[2], lido[3]].map((n) =>
    Math.min(255, Math.max(0, Number(n) * escala)),
  ) as [number, number, number];
  const alfa = lido[4] === undefined ? 1 : Number(lido[4]);
  if (![r, g, b, alfa].every(Number.isFinite) || alfa <= 0) return null;
  const hex = rgbParaHex({ r, g, b });
  if (alfa >= 1) return hex;
  return fundo ? compor(hex, alfa, fundo) : null;
}

/** Lê o tema aplicado em `lugar`. Nunca lança; `null` quando a paleta não fecha. */
export function lerTemaDaTela(lugar: HTMLElement): TemaParaOModulo | null {
  const amostras = document.createElement("div");
  amostras.hidden = true;
  amostras.style.setProperty("forced-color-adjust", "none");
  try {
    const estilos = {} as Record<NomeDoToken, CSSStyleDeclaration>;
    for (const [nome, token] of Object.entries(ORIGEM_DOS_TOKENS) as [NomeDoToken, string][]) {
      const amostra = document.createElement("span");
      amostra.style.setProperty("transition", "none");
      if (nome === "radius") amostra.style.setProperty("border-top-left-radius", `var(${token})`);
      // A mistura da cor com ela mesma faz o navegador entregar qualquer formato (oklch, var,
      // color-mix) em sRGB. `background-color` e não `color`: token inválido vira transparente em
      // vez de herdar a cor do texto.
      else
        amostra.style.setProperty(
          "background-color",
          `color-mix(in srgb, var(${token}), var(${token}))`,
        );
      amostras.append(amostra);
      estilos[nome] = getComputedStyle(amostra);
    }
    lugar.append(amostras);

    const cor = (nome: NomeDoToken, fundo: string | null) =>
      corComputadaEmHex(estilos[nome].backgroundColor, fundo);
    const background = cor("background", null);
    const surface = cor("surface", background);
    const accent = cor("accent", surface);
    const radius = estilos.radius.borderTopLeftRadius;
    const tokens = {
      background,
      surface,
      surface_elevated: cor("surface_elevated", surface),
      text: cor("text", surface),
      text_muted: cor("text_muted", surface),
      border: cor("border", surface),
      accent,
      accent_text: cor("accent_text", accent),
      success: cor("success", surface),
      warning: cor("warning", surface),
      error: cor("error", surface),
      radius: RAIO.test(radius) ? radius : null,
    };
    if (Object.values(tokens).some((v) => v === null)) return null;
    return {
      theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
      tokens: tokens as TemaParaOModulo["tokens"],
    };
  } catch {
    return null;
  } finally {
    amostras.remove();
  }
}
