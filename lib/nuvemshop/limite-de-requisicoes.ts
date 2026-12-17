/**
 * O limite de requisições da API da Nuvemshop, respeitado no processo.
 *
 * A plataforma aceita 2 requisições por segundo POR LOJA; acima disso responde
 * 429. O dreno do `event_log` processa os eventos em série, mas um lote de
 * `order_created` represado (o backlog do primeiro ciclo depois do merge)
 * dispara uma busca por pedido em sequência imediata — e a loja devolve 429
 * justamente quando há mais pedidos a recuperar.
 *
 * A regra aqui é uma fila POR LOJA com intervalo mínimo entre chamadas: a vez
 * de uma loja não espera a outra, e o intervalo é contado a partir do FIM da
 * chamada anterior. Não é rate limit adaptativo — é o piso que evita a rajada;
 * o 429 que ainda assim vier sobe como erro e o dreno reagenda com backoff.
 */

/** 2 requisições por segundo por loja ⇒ 500 ms entre elas. */
export const INTERVALO_MINIMO_ENTRE_REQUISICOES_MS = 500;

/** Quanto falta para a próxima requisição desta loja poder sair. */
export function esperaAteVez(ultima: number | null, agora: number): number {
  if (ultima === null) return 0;
  return Math.max(0, ultima + INTERVALO_MINIMO_ENTRE_REQUISICOES_MS - agora);
}

function dormir(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const cadeiaPorLoja = new Map<string, Promise<unknown>>();
const ultimaPorLoja = new Map<string, number>();

/**
 * Roda `tarefa` na vez da loja. Duas chamadas da MESMA loja nunca se
 * sobrepõem e saem com pelo menos `INTERVALO_MINIMO_ENTRE_REQUISICOES_MS` de
 * distância; lojas diferentes seguem em paralelo.
 *
 * `dormir` é injetável para o teste medir o intervalo sem esperar de verdade.
 */
export function comLimiteDaLoja<T>(
  loja: string,
  tarefa: () => Promise<T>,
  esperar: (ms: number) => Promise<void> = dormir,
): Promise<T> {
  const anterior = cadeiaPorLoja.get(loja) ?? Promise.resolve();
  const vez = anterior.then(async () => {
    const falta = esperaAteVez(ultimaPorLoja.get(loja) ?? null, Date.now());
    if (falta > 0) await esperar(falta);
    try {
      return await tarefa();
    } finally {
      // Conta do FIM da chamada: o intervalo é entre respostas, não entre
      // inícios — uma resposta lenta já espaçou a próxima.
      ultimaPorLoja.set(loja, Date.now());
    }
  });
  // A cadeia não pode carregar a rejeição: um erro da loja não pode travar a
  // próxima requisição dela (o dreno conta a tentativa e chama de novo).
  cadeiaPorLoja.set(
    loja,
    vez.then(
      () => undefined,
      () => undefined,
    ),
  );
  return vez;
}
