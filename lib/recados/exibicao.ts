/**
 * O que o leitor deixa aparecer (desenho: C2 passo 13 e os limites de C3).
 *
 * Só lê atributos que não identificam a instalação: o tempo, as chaves, a marca
 * própria e as marcas de cada recado. Nada de domínio, organização ou usuário.
 */
import type { Recado } from "./conteudo";
import type { Marca } from "./estado";

/** Sem nenhuma confirmação válida há mais que isto, nada aparece. */
export const VALIDADE_DA_CONFIRMACAO_MS = 72 * 60 * 60 * 1000;
export const MAXIMO_DE_AVISOS = 10;
export const MAXIMO_DE_OPORTUNIDADES = 3;

export function confirmacaoValida(confirmadoEm: number | null, agora: number): boolean {
  return confirmadoEm !== null && agora - confirmadoEm <= VALIDADE_DA_CONFIRMACAO_MS;
}

export interface FiltroDeExibicao {
  readonly agora: number;
  /** Efetivo: geral e avisos ligados. */
  readonly aviso: boolean;
  /** Efetivo e já sem marca própria: geral e oportunidades ligados, marca do produto. */
  readonly oportunidade: boolean;
  readonly marcas: Readonly<Record<string, Marca>>;
}

/**
 * A marca de um recado, ou `undefined` quando ele não tem. O id vem do arquivo
 * publicado e o dicionário pode ser um objeto comum: sem conferir que a
 * propriedade é DELE, um id igual ao nome de algo que todo objeto herda
 * devolveria esse algo no lugar de "sem marca". Toda leitura por id passa aqui.
 */
export function marcaDe(marcas: Readonly<Record<string, Marca>>, id: string): Marca | undefined {
  return Object.hasOwn(marcas, id) ? marcas[id] : undefined;
}

const maisRecenteAntes = (a: Recado, b: Recado) => Date.parse(b.publicado_em) - Date.parse(a.publicado_em);

/**
 * Os recados visíveis, do mais recente para o mais antigo: já publicados, ainda
 * válidos, do tipo ligado, não dispensados — e no máximo 10 avisos e 3
 * oportunidades.
 */
export function recadosVisiveis(recados: readonly Recado[], filtro: FiltroDeExibicao): Recado[] {
  const candidatos = recados
    .filter(
      (r) =>
        Date.parse(r.publicado_em) <= filtro.agora &&
        filtro.agora < Date.parse(r.expira_em) &&
        (r.tipo === "aviso" ? filtro.aviso : filtro.oportunidade) &&
        marcaDe(filtro.marcas, r.id) !== "dispensado",
    )
    .sort(maisRecenteAntes);
  const avisos = candidatos.filter((r) => r.tipo === "aviso").slice(0, MAXIMO_DE_AVISOS);
  const oportunidades = candidatos.filter((r) => r.tipo === "oportunidade").slice(0, MAXIMO_DE_OPORTUNIDADES);
  return [...avisos, ...oportunidades].sort(maisRecenteAntes);
}
