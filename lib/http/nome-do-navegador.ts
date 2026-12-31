const NAVEGADORES: ReadonlyArray<readonly [RegExp, string]> = [
  [/Edg(?:e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];

const SISTEMAS: ReadonlyArray<readonly [RegExp, string]> = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];

export function nomeDoNavegador(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const achar = (lista: ReadonlyArray<readonly [RegExp, string]>) =>
    lista.find(([regra]) => regra.test(userAgent))?.[1];
  const partes = [achar(NAVEGADORES), achar(SISTEMAS)].filter(Boolean);
  return partes.length > 0 ? partes.join(" · ") : null;
}
