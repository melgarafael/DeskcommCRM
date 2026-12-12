/**
 * Datas de reserva na tela. A chegada e a saída são DATAS (`YYYY-MM-DD`, sem
 * fuso): passar por `new Date()` as deslocaria um dia para quem está a oeste de
 * UTC. Por isso o recorte é de texto.
 */

/** `2026-12-20` → `20/12`. Entrada fora do formato volta como veio. */
export function diaEMes(data: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(data);
  return m ? `${m[2]}/${m[1]}` : data;
}
