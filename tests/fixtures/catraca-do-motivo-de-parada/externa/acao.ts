/**
 * Fixture da função EXPORTADA chamada só de outro arquivo (#6593).
 *
 * Imita o executor de uma ação: monta um resultado com motivo dinâmico
 * (`recusa.reason`) e é chamado pelo registro em `registro.ts`, nunca neste
 * arquivo. A varredura lê um arquivo por vez, então a exportação é o que diz
 * que há chamador: o motivo dinâmico tem de continuar cobrado.
 */
export async function executarAcaoExterna(recusa: {
  reason: string;
}): Promise<{ type: string; status: string; detail: unknown }> {
  return { type: "fixture", status: "skipped", detail: { reason: recusa.reason } };
}
