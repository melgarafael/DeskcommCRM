/**
 * O nome que a TELA mostra para uma ferramenta remota: `buscar_produtos` →
 * "Buscar produtos". Só apresentação — o id gravado em `tool_ids` continua o
 * nome técnico, que a tela mostra pequeno logo abaixo.
 */
export function rotuloLegivel(nome: string): string {
  const palavras = nome
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_\-.]+/)
    .filter(Boolean)
    .map((p) => p.toLowerCase());
  if (palavras.length === 0) return nome;
  const frase = palavras.join(" ");
  return frase.charAt(0).toUpperCase() + frase.slice(1);
}
