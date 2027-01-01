import { tagDeIdioma } from "@/lib/i18n/datas";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";

export function relogio(fuso: string | undefined, idioma: Idioma = IDIOMA_PADRAO) {
  const tag = tagDeIdioma(idioma);
  const opcoes = { dateStyle: "short", timeStyle: "short" } as const;
  try {
    return new Intl.DateTimeFormat(tag, { ...opcoes, timeZone: fuso ?? "UTC" });
  } catch (erro) {
    if (!(erro instanceof RangeError)) throw erro;
    return new Intl.DateTimeFormat(tag, { ...opcoes, timeZone: "UTC" });
  }
}
