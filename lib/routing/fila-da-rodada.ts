/**
 * QUEM ENTRA NA RODADA quando a fila de roteamento não cabe nela.
 *
 * Escolher só pelos pedidos mais antigos deixa de funcionar quando pedidos
 * voltam para a fila sem envelhecer: a conversa devolvida à IA é reavaliada a
 * cada cinco minutos (`INTERVALO_DA_RETOMADA_MS`) e conserva o `created_at`
 * original. Com um lote de 100 por minuto, cerca de 500 conversas assim já
 * ocupam todas as vagas, e a conversa que chegou agora nunca é lida.
 *
 * Por isso a rodada cheia intercala três ordens da MESMA fila, uma vaga de cada
 * vez: quem mexeu por último, quem foi criado primeiro e quem venceu primeiro.
 * Pedido que aparece em mais de uma ordem ocupa uma vaga só, e a ordem que
 * acabar cede as vagas às outras.
 *
 * `fase` diz qual ordem abre a rodada. Ela gira a cada minuto para que nenhuma
 * das três dependa de o tempo da rodada alcançar a segunda vaga.
 */
export function intercalarFilas<T extends { id: string }>(
  filas: ReadonlyArray<ReadonlyArray<T>>,
  limite: number,
  fase = 0,
): T[] {
  const escolhidos = new Map<string, T>();
  const cursores = filas.map((fila) => fila[Symbol.iterator]());
  const esgotadas = new Set<number>();

  for (let vez = fase; escolhidos.size < limite && esgotadas.size < filas.length; vez += 1) {
    const i = vez % filas.length;
    if (esgotadas.has(i)) continue;
    let proximo = cursores[i]!.next();
    while (!proximo.done && escolhidos.has(proximo.value.id)) proximo = cursores[i]!.next();
    if (proximo.done) esgotadas.add(i);
    else escolhidos.set(proximo.value.id, proximo.value);
  }
  return [...escolhidos.values()];
}
