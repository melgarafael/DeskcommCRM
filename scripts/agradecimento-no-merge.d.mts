// Tipos da parte pura de agradecimento-no-merge.mjs — o script é JS para o
// workflow rodá-lo com o `node` do runner, sem instalar dependência nenhuma.
export interface PrMesclado {
  numero: number;
  login: string;
  tipo: string;
  mergedAt: string;
  titulo: string;
}
export type Grupo = "estrela" | "controle";

export const ANCORA: string;
export function grupoDoSorteio(login: string, sorteioLigado?: boolean): Grupo;
export function escolherCandidatos(
  prs: PrMesclado[],
  dono: string,
): { candidatos: PrMesclado[]; pulados: { pr: PrMesclado; motivo: string }[] };
export function mergeAnterior(pr: PrMesclado, mergesDaPessoa: PrMesclado[]): PrMesclado | null;
export function jaAgradecido(corpos: string[]): boolean;
export function textoDoAgradecimento(args: { login: string; titulo: string; grupo: Grupo }): string;
