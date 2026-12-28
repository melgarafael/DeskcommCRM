import type { DadosDoPlano } from "./plano";

export const TAMANHO_DA_JANELA = 12;
export const LIMITE_IMPLANTACAO = TAMANHO_DA_JANELA * 3;

export function guardaProgresso(d: DadosDoPlano) {
  return (
    !!d.jornada ||
    !!d.catalogo ||
    d.passos.length > 1 ||
    d.passos[0]?.tipo === "modelos_de_tarefas" ||
    d.passos[0]?.tipo === "operacao_empresa" ||
    d.passos[0]?.tipo === "etiqueta" ||
    d.passos[0]?.tipo === "aplicar_modelo" ||
    d.passos[0]?.tipo === "ajuste" ||
    d.passos[0]?.tipo === "implantacao"
  );
}

// Limita o número de leituras concorrentes, sem pular dependências de outra
// janela. Somente leitura. Cada efeito continua serial, após todos os grupos.
export async function relerEmJanelas<T>(
  itens: readonly T[],
  conferir: (item: T, indice: number) => Promise<void>,
) {
  for (let base = 0; base < itens.length; base += TAMANHO_DA_JANELA) {
    const janela = itens.slice(base, base + TAMANHO_DA_JANELA);
    for (let pos = 0; pos < janela.length; pos += 3) {
      await Promise.all(
        janela.slice(pos, pos + 3).map((item, i) => conferir(item, base + pos + i)),
      );
    }
  }
}
