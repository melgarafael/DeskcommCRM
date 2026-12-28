import { expect, it } from "vitest";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { relogio } from "./horario";

it.each(["en", "es", "pt-PT", "pt-BR"] as const)(
  "usa o idioma %s de quem lê mesmo quando precisa recorrer ao UTC",
  (idioma) => {
    const instante = new Date("2026-12-23T01:30:00Z");
    for (const [fuso, esperado] of [
      ["America/Sao_Paulo", "America/Sao_Paulo"],
      ["invalido", "UTC"],
      [undefined, "UTC"],
    ] as const) {
      const formato = relogio(fuso, idioma);
      expect(formato.resolvedOptions().timeZone).toBe(esperado);
      expect(formato.format(instante)).toBe(
        new Intl.DateTimeFormat(tagDeIdioma(idioma), {
          dateStyle: "short",
          timeStyle: "short",
          timeZone: esperado,
        }).format(instante),
      );
    }
  },
);
