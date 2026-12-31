import localFont from "next/font/local";

/**
 * As famílias que a tela Aparência oferece (`lib/aparencia/fontes.ts`), vindas
 * dos arquivos JÁ versionados em `app/fonts/` — nada é baixado no build.
 *
 * `preload: false` em todas: declarar a família só cria o `@font-face`, e o
 * navegador baixa o arquivo apenas quando alguma regra ativa a usa (uma
 * organização com template ou com fonte escolhida). Quem não mexe na aparência
 * não baixa um byte a mais.
 *
 * A Atkinson e a Plex Mono continuam em `app/layout.tsx`, de onde vêm desde
 * sempre — são as fontes de fábrica do produto.
 */

export const fonteManrope = localFont({
  src: "./fonts/manrope-200-800-latin.woff2",
  weight: "200 800",
  display: "swap",
  preload: false,
  variable: "--fonte-manrope",
});

export const fonteJakarta = localFont({
  src: "./fonts/plus-jakarta-sans-200-800-latin.woff2",
  weight: "200 800",
  display: "swap",
  preload: false,
  variable: "--fonte-jakarta",
});

export const fontePlex = localFont({
  src: "./fonts/ibm-plex-sans-300-700-latin.woff2",
  weight: "300 700",
  display: "swap",
  preload: false,
  variable: "--fonte-plex",
});

export const fonteBricolage = localFont({
  src: "./fonts/bricolage-grotesque-200-800-latin.woff2",
  weight: "200 800",
  display: "swap",
  preload: false,
  variable: "--fonte-bricolage",
});

export const fonteSourceSerif = localFont({
  src: "./fonts/source-serif-4-200-900-latin.woff2",
  weight: "200 900",
  display: "swap",
  preload: false,
  variable: "--fonte-source-serif",
  adjustFontFallback: "Times New Roman",
});

export const fonteFraunces = localFont({
  src: "./fonts/fraunces-100-900-latin.woff2",
  weight: "100 900",
  display: "swap",
  preload: false,
  variable: "--fonte-fraunces",
  adjustFontFallback: "Times New Roman",
});

export const fonteJetbrainsMono = localFont({
  src: "./fonts/jetbrains-mono-100-800-latin.woff2",
  weight: "100 800",
  display: "swap",
  preload: false,
  variable: "--fonte-jetbrains-mono",
});

export const fonteSora = localFont({
  src: "./fonts/sora-100-800-latin.woff2",
  weight: "100 800",
  display: "swap",
  preload: false,
  variable: "--fonte-sora",
});

export const fonteInter = localFont({
  src: "./fonts/inter-100-900-latin.woff2",
  weight: "100 900",
  display: "swap",
  preload: false,
  variable: "--fonte-inter",
});

/** Estática, em três pesos: o 700 usa o arquivo de 600. */
export const fontePoppins = localFont({
  src: [
    { path: "./fonts/poppins-400-latin.woff2", weight: "400", style: "normal" },
    { path: "./fonts/poppins-500-latin.woff2", weight: "500", style: "normal" },
    { path: "./fonts/poppins-600-latin.woff2", weight: "600", style: "normal" },
  ],
  display: "swap",
  preload: false,
  variable: "--fonte-poppins",
});

/** As classes que declaram as custom properties no `<html>`. */
export const VARIAVEIS_DAS_FONTES_DA_APARENCIA = [
  fonteManrope,
  fonteJakarta,
  fontePlex,
  fonteBricolage,
  fonteSourceSerif,
  fonteFraunces,
  fonteJetbrainsMono,
  fonteSora,
  fonteInter,
  fontePoppins,
]
  .map((f) => f.variable)
  .join(" ");
