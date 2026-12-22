/**
 * A estreia do canal (desenho: C5). Puro: só fatos que o servidor gravou.
 *
 * Nada é buscado antes de a faixa de estreia ter sido DESENHADA em algum
 * aparelho (`RECADOS_AVISO_EXIBIDO_EM`) e de passarem 24 h dali — ou antes, se
 * quem administra pediu para ver. Fechar a faixa, abrir a apresentação ou
 * navegar não libera nada.
 */
import type { EstadoDosRecados } from "./estado";

const UM_DIA_MS = 24 * 60 * 60 * 1000;

type FatosDaEstreia = Pick<
  EstadoDosRecados,
  "avisoExibidoEm" | "estreiaFechadaEm" | "apresentacaoVistaEm" | "pediuParaVerEm"
>;

/** A busca pode sair? (Quem chama confere antes as chaves: geral e algum tipo ligados.) */
export function buscaLiberada(fatos: FatosDaEstreia, agora: number): boolean {
  if (fatos.pediuParaVerEm !== null) return true;
  return fatos.avisoExibidoEm !== null && agora >= fatos.avisoExibidoEm + UM_DIA_MS;
}

/**
 * A faixa de estreia ainda vale: não foi fechada, a apresentação não foi aberta,
 * ninguém pediu para ver e não passou 24 h. Ela diz "nada é buscado até amanhã":
 * por isso nunca vale junto com `buscaLiberada` (quem ligou uma chave em
 * Configurações já escolheu, e a busca dela já pode sair).
 */
export function estreiaEmCurso(fatos: FatosDaEstreia, agora: number): boolean {
  if (fatos.estreiaFechadaEm !== null || fatos.apresentacaoVistaEm !== null || fatos.pediuParaVerEm !== null) return false;
  return fatos.avisoExibidoEm === null || agora < fatos.avisoExibidoEm + UM_DIA_MS;
}

export const EVENTOS_DA_ESTREIA = ["aviso_exibido", "estreia_fechada", "apresentacao_aberta", "pediu_para_ver"] as const;
export type EventoDaEstreia = (typeof EVENTOS_DA_ESTREIA)[number];
