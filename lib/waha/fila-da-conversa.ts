/**
 * A FILA DA CONVERSA (#5219) — uma transação de cada vez, na ordem de chegada.
 *
 * ─── Por que ela existe ────────────────────────────────────────────────────
 *
 * O banco já serializa a conversa: `fn_service_lock(organização, contato)` é um
 * advisory por contato, e as escritas da mensagem (`fn_upsert_wa_contact`,
 * `fn_upsert_wa_conversation`, o INSERT que passa pelo `trg_message_service_lock`
 * e o `fn_mark_conversation_message`) disputam essa mesma linha.
 *
 * O problema é ONDE a espera acontece. Quando o WAHA entrega uma rajada do
 * mesmo chat, cada entrega vira uma transação concorrente, e quem chega atrás
 * fica parado no banco até o `lock_timeout` de 4 s do papel `authenticator`
 * (migration 0243) — `55P03`. Medido no relato da #5219: num único minuto, 8 ×
 * `55P03`, com cinco processos esperando a MESMA tupla de `contacts` e um
 * `57014` de 8 s dentro do `INSERT INTO messages` (transação da linha que
 * passou do `statement_timeout`). A rota devolve 503, o WAHA reentrega, e a
 * reentrega entra na MESMA fila — a rajada se realimenta.
 *
 * Aqui a espera passa a ser LOCAL e ORDENADA: a segunda entrega do mesmo chat
 * espera a primeira terminar dentro do processo, sem abrir transação nenhuma.
 * A fila do banco fica com um cliente só, que é o caso para o qual ela foi
 * desenhada. É o mesmo raciocínio do `fn_upsert_wa_conversation_importada`
 * (#999): não disputar a linha é melhor do que disputá-la com prazo.
 *
 * ─── O que ela NÃO é ──────────────────────────────────────────────────────
 *
 * Não é um lock distribuído, e não substitui o `fn_service_lock`: com mais de
 * um processo da aplicação, cada um tem a sua fila e o banco continua sendo o
 * árbitro. O que ela garante é que UM processo não concorre consigo mesmo — que
 * é de onde vinha a rajada (um único container `app-1`, um único `waha-1`).
 *
 * A fila é por conversa, não por contato: chats diferentes seguem em paralelo, e
 * uma conversa lenta não segura as outras.
 */

/** Cauda de cada conversa: a última promessa da fila daquela chave. */
const caudas = new Map<string, Promise<unknown>>();

/**
 * A chave é a conversa — organização + sessão do canal + chat do WhatsApp.
 *
 * `chatId` é o `from` da mensagem recebida e o `to` da enviada: os dois lados da
 * mesma conversa caem na mesma fila, que é o que interessa (o eco do envio e o
 * inbound disputam a mesma linha no banco).
 */
export function chaveDaConversa(
  session: { organization_id: string; id: string },
  chatId: string | null | undefined,
): string {
  return `${session.organization_id}:${session.id}:${chatId ?? ""}`;
}

/**
 * Roda `trabalho` quando a vez da conversa chegar. A promessa devolvida é a do
 * PRÓPRIO trabalho (quem chamou recebe o resultado ou o erro dele); a cauda só
 * guarda "acabou", para o próximo da fila não herdar erro alheio.
 */
export function naFilaDaConversa<T>(chave: string, trabalho: () => Promise<T>): Promise<T> {
  const anterior = caudas.get(chave) ?? Promise.resolve();
  // `then(trabalho, trabalho)`: o erro de quem estava na frente não cancela a
  // vez de quem chegou depois — a fila é de ordem, não de sucesso.
  const vez = anterior.then(trabalho, trabalho);
  const cauda = vez.then(
    () => undefined,
    () => undefined,
  );
  caudas.set(chave, cauda);

  // Fila vazia não fica no mapa: sem isto, cada conversa atendida deixaria uma
  // promessa resolvida presa na memória do processo até o restart.
  void cauda.then(() => {
    if (caudas.get(chave) === cauda) caudas.delete(chave);
  });

  return vez;
}

/** Só para teste: quantas conversas têm fila viva agora. */
export function filasVivas(): number {
  return caudas.size;
}
