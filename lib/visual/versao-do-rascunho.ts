import { z } from "zod";

export const HEADER_VERSAO_RASCUNHO = "X-Draft-Version";
export function proximaVersaoDoRascunho(anterior: string | null) {
  return new Date(Math.max(Date.now(), anterior ? Date.parse(anterior) + 1 : 0)).toISOString();
}
export function lerVersaoDoRascunho(headers: Headers) {
  return z.iso.datetime({ offset: true }).nullable().safeParse(headers.get(HEADER_VERSAO_RASCUNHO));
}
export const CONFLITO_DO_RASCUNHO =
  "O rascunho mudou em outra sessão. Abra outra aba para comparar antes de salvar.";
