// Tipos da parte pura de agradecimento-no-merge.mjs — o script é JS para o
// workflow rodá-lo com o `node` do runner, sem instalar dependência nenhuma.
export interface PrMesclado {
  numero: number;
  login: string;
  tipo: string;
  mergedAt: string;
  titulo: string;
  /** `author_association` da API; ausente nas leituras que não a trazem. */
  associacao?: string;
}
export interface IssueFechada {
  numero: number;
  login: string;
  tipo: string;
  closedAt: string;
  titulo: string;
  /** `state_reason` da API: "completed", "not_planned", "duplicate"... */
  estado: string | null;
  /** `author_association` da API: "NONE", "CONTRIBUTOR", "COLLABORATOR"... */
  associacao: string;
  rotulos: string[];
}
export type Grupo = "estrela" | "controle";

export const ANCORA: string;
export function grupoDoSorteio(login: string, sorteioLigado?: boolean): Grupo;
export function escolherCandidatos<T extends PrMesclado | IssueFechada>(
  prs: T[],
  dono: string,
): { candidatos: T[]; pulados: { pr: T; motivo: string }[] };
export function mergeAnterior<T extends PrMesclado | IssueFechada>(pr: T, mergesDaPessoa: T[]): T | null;
export function relatoAtendido(issue: IssueFechada): boolean;
export function jaAgradecido(corpos: string[]): boolean;
export function textoDoAgradecimento(args: { login: string; titulo: string; grupo: Grupo }): string;
export function textoDoAgradecimentoDeIssue(args: { login: string; titulo: string; grupo: Grupo }): string;

export interface LeituraDoGitHub {
  corpos(numero: number): string[];
  relatosDaPessoa(): IssueFechada[];
}
export type Decisao = { motivo: string; grupo?: undefined } | { grupo: Grupo; motivo?: undefined };
export function decidirPr(
  pr: PrMesclado,
  ler: LeituraDoGitHub & { mergesDaPessoa(): PrMesclado[] },
  sorteioLigado?: boolean,
): Decisao;
export function decidirIssue(
  issue: IssueFechada,
  ler: LeituraDoGitHub & { temPrMesclado(): boolean },
  sorteioLigado?: boolean,
): Decisao;
export function janelaDaRodada(args: { agora: number; lancamento: string; horas?: number }): { desde: number; ate: number } | null;
