/**
 * Fixture VERMELHA da catraca de motivo de parada (#1090).
 *
 * Imita uma ação que passou a emitir motivos NOVOS sem que ninguém escrevesse a
 * frase: um por `detail.reason`, outro só em `error` (o desenho do
 * `assign_owner`, que devolve `user_not_in_org` sem detalhe) e um terceiro que
 * só aparece como argumento de um construtor (`pular("…")`, o desenho do
 * `pulou(...)` de `request-satisfaction`, #6579). Os três têm de REPROVAR, com
 * arquivo e linha.
 *
 * Nenhum import: o arquivo é lido por AST, não executado.
 */
function pular(reason: string): { type: string; status: string; detail: unknown } {
  return { type: "fixture", status: "skipped", detail: { reason } };
}

export function acaoDaFixtureVermelha(): { type: string; status: string; detail: unknown } {
  const motivoNovoNoDetalhe = {
    type: "fixture",
    status: "skipped",
    detail: { reason: "motivo_novo_sem_frase" },
  };
  const motivoNovoSemDetalhe = { type: "fixture", status: "failed", error: "outro_motivo_sem_frase" };
  if (motivoNovoNoDetalhe.type !== motivoNovoSemDetalhe.type) return pular("motivo_inventado_sem_frase");
  return motivoNovoNoDetalhe;
}
