/**
 * Fixture da origem declarada SEM CHAMADOR (#6593).
 *
 * Imita uma ação que monta um resultado com motivo dinâmico (`recusa.reason`),
 * mas cuja função NUNCA é chamada por ninguém, nem exportada: função exportada
 * conta como chamada, porque o chamador pode morar em outro arquivo (ver a
 * fixture `externa/`). O `_` do nome cala o `no-unused-vars` do eslint. O objeto literal existe no
 * arquivo — é o que fazia a catraca aceitar a declaração como se o motivo
 * fosse emitido — e nada chega a rodar. A declaração deve reprovar como
 * quebrada: definição sozinha não é emissão.
 *
 * Nenhum import: o arquivo é lido por AST, não executado.
 */
function _montaRecusaOrfa(recusa: {
  reason: string;
}): { type: string; status: string; detail: unknown } {
  return { type: "fixture", status: "skipped", detail: { reason: recusa.reason } };
}
