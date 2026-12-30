/**
 * O que a pessoa digitou ou clicou vira o que vai para o PABX: dígitos, `*` e `#`.
 * Ramal interno (2 dígitos em diante) vale. `null` = não dá para discar isso.
 */
export function numeroParaDiscar(bruto: string): string | null {
  const limpo = bruto.replace(/[\s().-]/g, "").replace(/^\+/, "");
  return /^[0-9*#]{2,15}$/.test(limpo) ? limpo : null;
}
