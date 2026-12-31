/**
 * Os dois documentos da Ucrânia com dígito de controle público.
 *
 *  - ЄДРПОУ: pessoa jurídica, 8 dígitos;
 *  - РНОКПП: pessoa física, inclusive o empresário individual (ФОП), 10 dígitos.
 *
 * Algoritmos conferidos com o `python-stdnum` (`stdnum/ua/edrpou.py` e
 * `stdnum/ua/rntrc.py`). O dígito confere a FORMA do número; não diz que a
 * empresa ou a pessoa existe no registro.
 */

/** Só a máscara de digitação sai; letra ou texto em volta reprovam. */
export function normalizaNumeroUa(valor: string): string {
  return valor.replace(/[\s-]/g, "");
}

const somaPonderada = (digitos: string, pesos: readonly number[]): number =>
  pesos.reduce((soma, peso, i) => soma + peso * Number(digitos[i]), 0);

export function isValidEdrpou(valor: string): boolean {
  const n = normalizaNumeroUa(valor);
  if (!/^\d{8}$/.test(n) || n === "00000000") return false;
  // O jogo de pesos depende da faixa: códigos 30000000–59999999 usam outro.
  const pesos = /^[345]/.test(n) ? [7, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 7];
  let resto = somaPonderada(n, pesos) % 11;
  if (resto === 10)
    resto =
      somaPonderada(
        n,
        pesos.map((p) => p + 2),
      ) % 11;
  return resto % 10 === Number(n[7]);
}

export function isValidRnokpp(valor: string): boolean {
  const n = normalizaNumeroUa(valor);
  if (!/^\d{10}$/.test(n) || n === "0000000000") return false;
  const soma = somaPonderada(n, [-1, 5, 7, 9, 4, 6, 10, 5, 7]);
  // `soma` pode ser negativa só em teoria (primeiro dígito alto e o resto zero).
  return (((soma % 11) + 11) % 11) % 10 === Number(n[9]);
}
