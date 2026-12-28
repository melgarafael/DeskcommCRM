import type { MapaParaIa } from "./projecao";
// O envio continua manual. Não copiar anotações privadas, indicadores, IDs, conteúdo
// de blocos ou ligações. O operador pode revisar todos os títulos antes do envio.
export function titulosDoPlano(
  mapa: Pick<MapaParaIa, "nodes">,
  instrucao: string,
  parcial: string,
) {
  const titulos: string[] = [];
  for (const no of mapa.nodes) {
    const label = no.data.label.trim();
    if (!label) continue;
    const proximo = JSON.stringify([...titulos, label]);
    if (instrucao.length + parcial.length + proximo.length + 4 > 1500)
      return [instrucao, parcial, JSON.stringify(titulos)].join("\n");
    titulos.push(label);
  }
  return titulos.length ? [instrucao, JSON.stringify(titulos)].join("\n") : "";
}
