"use client";
import { useCallback, useSyncExternalStore } from "react";

import { useT } from "@/hooks/i18n/useT";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";

const semAssinatura = () => () => {};

/**
 * Escreve um instante como data, hora e fuso no IDIOMA e no FUSO de quem lê, em
 * três partes montadas por um modelo traduzível: "18/12/2026 às 12:18 (BRT)".
 *
 * A data e a hora seguem o `Intl` do idioma; o fuso é o nome curto que o `Intl`
 * dá para ele (`timeZoneName: "short"`). O modelo `{data} às {hora} ({fuso})`
 * existe no dicionário para cada idioma, porque a palavra entre data e hora muda.
 *
 * Só formata DEPOIS da montagem: o servidor não conhece o fuso do navegador, e a
 * mesma data escrita lá e aqui seria uma diferença de hidratação. Antes disso
 * devolve vazio (as telas que usam isto só desenham depois que a consulta
 * chega, mas a garantia fica aqui e não na boa vontade de quem chama).
 *
 * Data inválida também devolve vazio — a frase sai sem horário em vez de dizer
 * "Invalid Date".
 */
export function useHorarioLocal(): (iso: string | null | undefined) => string {
  const tag = tagDeIdioma(useIdioma());
  const t = useT();
  const montado = useSyncExternalStore(
    semAssinatura,
    () => true,
    () => false,
  );
  return useCallback(
    (iso) => {
      if (!montado || !iso) return "";
      const quando = new Date(iso);
      if (Number.isNaN(quando.getTime())) return "";
      const data = new Intl.DateTimeFormat(tag, {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }).format(quando);
      const hora = new Intl.DateTimeFormat(tag, {
        hour: "2-digit",
        minute: "2-digit",
      }).format(quando);
      const fuso =
        new Intl.DateTimeFormat(tag, { hour: "2-digit", timeZoneName: "short" })
          .formatToParts(quando)
          .find((parte) => parte.type === "timeZoneName")?.value ?? "";
      return t("{data} às {hora} ({fuso})")
        .replace("{data}", () => data)
        .replace("{hora}", () => hora)
        .replace("{fuso}", () => fuso)
        .replace(/\s\(\)$/, "");
    },
    [montado, tag, t],
  );
}

/**
 * O fuso do navegador de quem lê, em palavras: `America/Sao_Paulo (GMT-3)`.
 * Vazio antes da montagem ou se o navegador não disser.
 */
export function useFusoLocal(): string {
  const tag = tagDeIdioma(useIdioma());
  const montado = useSyncExternalStore(
    semAssinatura,
    () => true,
    () => false,
  );
  if (!montado) return "";
  try {
    const nome = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    const curto = new Intl.DateTimeFormat(tag, { timeZoneName: "short" })
      .formatToParts(new Date())
      .find((parte) => parte.type === "timeZoneName")?.value;
    return [nome, curto ? `(${curto})` : ""].filter(Boolean).join(" ");
  } catch {
    return "";
  }
}
