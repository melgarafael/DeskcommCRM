/**
 * Ordem da severidade de incidentes no painel da plataforma.
 *
 * `incidents.severity` é `text`, então `.order("severity")` no PostgREST ordena
 * ALFABETICAMENTE: `critical < info < warning`. Ascendente mostraria crítico,
 * info, warning — e descendente deixaria o crítico por último, que é o oposto
 * do que quem tria incidente espera da coluna "Severidade". Aqui a gravidade é
 * um número, e a direção vale sobre ele.
 */

export const RANK_DA_SEVERIDADE: Record<string, number> = {
  info: 1,
  warning: 2,
  critical: 3,
};

export interface ChaveDeSeveridade {
  id: string;
  severity: string;
}

/**
 * `asc` = info → warning → critical; `desc` = critical → warning → info.
 * Desempata pelo id para a paginação não trocar linha de lugar entre páginas.
 * Severidade fora do vocabulário vai para o fim, nas duas direções.
 */
export function compararPorSeveridade(dir: "asc" | "desc") {
  const rank = (s: string) => RANK_DA_SEVERIDADE[s] ?? 0;
  return (a: ChaveDeSeveridade, b: ChaveDeSeveridade): number => {
    const ra = rank(a.severity);
    const rb = rank(b.severity);
    // Desconhecida (rank 0) por último: sem isso ela furaria a fila do crítico.
    if (ra === 0 && rb !== 0) return 1;
    if (rb === 0 && ra !== 0) return -1;
    const r = ra - rb;
    const comDirecao = dir === "desc" ? -r : r;
    if (comDirecao !== 0) return comDirecao;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
}
