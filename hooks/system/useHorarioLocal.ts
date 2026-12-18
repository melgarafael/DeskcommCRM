"use client";
import { useCallback, useSyncExternalStore } from "react";

import { tagDeIdioma } from "@/lib/i18n/datas";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";

const semAssinatura = () => () => {};

/**
 * Escreve um instante como data e hora no IDIOMA e no FUSO de quem lê, com o
 * fuso dito na frase ("18/12/2026 15:30 GMT-3").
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
      return new Intl.DateTimeFormat(tag, {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "short",
      }).format(quando);
    },
    [montado, tag],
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
