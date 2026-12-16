/**
 * MODO RÁPIDO por conexão (`channel_sessions.metadata.modo_rapido`).
 *
 * ## O problema
 *
 * Num canal em que o cliente está olhando a tela esperando a resposta (o chat
 * no site é o caso típico), o turno inteiro é sequencial e cada etapa que
 * "pensa" antes de responder soma segundos: o roteador de intenção, o turno do
 * agente (2 a 3 passos) e a conferência semântica de promessa. Nos modelos que
 * raciocinam, o padrão é pensar — medido em `edge/llm/providers.ts` (comentário
 * de `esforcoDeRaciocinioOpenAI`): padrão 4,9–5,5 s por chamada contra
 * 1,8–2,0 s com o esforço `none`.
 *
 * `OPENAI_REASONING_EFFORT` resolve isso para a INSTALAÇÃO inteira, e mudar o
 * comportamento de todos os canais de todas as organizações para acelerar um
 * só não é aceitável. Por isso a chave é por CONEXÃO.
 *
 * ## O que a chave muda (e só isto)
 *
 *  1. `reasoning: 'none'` no turno do agente (`agent_turn`, inclusive a
 *     correção do turno mudo), na classificação do roteador (`intent_router`)
 *     e na conferência semântica de promessa (`promise_semantic`). A conferência
 *     continua rodando: só deixa de pensar antes de responder. O filtro de
 *     provedores de `runModelCall` continua valendo — onde o `none` não foi
 *     medido, nada é enviado.
 *  2. Pausa entre bolhas do mesmo envio = 0 (em vez de `throttle_ms` +
 *     `jitter_max_ms` da conexão).
 *  3. Uma frase a mais na descrição do `send_message`, pedindo a chamada no
 *     MESMO passo das ferramentas que só registram no CRM (chamadas paralelas),
 *     para o turno não gastar um passo de modelo só para enviar — e nunca
 *     quando a mensagem depende do resultado de uma consulta.
 *
 * Não muda: fechamento (checkpoint), clima, guardrails, a cadeia `before_send`
 * (inclusive o espaçamento anti-ban entre envios do número), regra de público,
 * parada depois do envio final.
 *
 * ## Leitura
 *
 * Só o booleano `true` liga. `"true"`, `1`, objeto ou ausência = desligado: a
 * chave é escrita à mão no banco, e um valor de forma errada não pode mudar o
 * comportamento de um canal em silêncio. A leitura nunca lança: falhou, o turno
 * segue como sempre foi.
 */
import type { Queryable } from '../queue/queue';

/** Só o booleano `true` liga o modo rápido. */
export function valorLigaOModoRapido(valor: unknown): boolean {
  return valor === true;
}

/** Lê a chave a partir do `metadata` (jsonb) da conexão, já desserializado. */
export function modoRapidoNoMetadata(metadata: unknown): boolean {
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) return false;
  return valorLigaOModoRapido((metadata as Record<string, unknown>).modo_rapido);
}

/**
 * A chave da conexão do turno. Uma leitura por turno; nunca lança (falha =
 * desligado, o comportamento de sempre).
 */
export async function carregarModoRapidoDoCanal(
  db: Queryable,
  organizationId: string,
  channelSessionId: string,
): Promise<boolean> {
  try {
    const { rows } = await db.query<{ modo_rapido: unknown }>(
      `select metadata->'modo_rapido' as modo_rapido
         from channel_sessions
        where organization_id = $1 and id = $2`,
      [organizationId, channelSessionId],
    );
    return valorLigaOModoRapido(rows?.[0]?.modo_rapido);
  } catch {
    return false;
  }
}

/**
 * O pedaço da chamada de modelo que o modo rápido acrescenta. Desligado = objeto
 * vazio: a chamada sai exatamente como antes, sem a chave `reasoning`.
 */
export function raciocinioDoModoRapido(ligado: boolean): { reasoning?: 'none' } {
  return ligado ? { reasoning: 'none' } : {};
}

/**
 * Pausa entre duas bolhas do MESMO envio. Desligado = a fórmula de sempre
 * (`throttle_ms` + sorteio até `jitter_max_ms` da conexão, defaults 1200/800).
 * Ligado = 0.
 */
export function pausaEntreBolhasMs(
  knobs: { throttleMs?: number; jitterMaxMs?: number } | null | undefined,
  modoRapido: boolean,
  aleatorio: () => number = Math.random,
): number {
  if (modoRapido) return 0;
  return (knobs?.throttleMs ?? 1200) + Math.floor(aleatorio() * (knobs?.jitterMaxMs ?? 800));
}

/** A frase que o modo rápido acrescenta à descrição do `send_message`. */
export const FRASE_DO_ENVIO_NO_MODO_RAPIDO =
  ' Para responder mais rápido: se neste turno você também vai registrar algo no CRM (atualizar o negócio ou a ' +
  'etapa, propor um dado do contato) e a mensagem ao lead não depende do resultado desse registro, chame ' +
  'send_message no MESMO passo dessas ferramentas (chamadas em paralelo). Quando a mensagem depende de um ' +
  'resultado (consulta, agenda, disponibilidade), espere o resultado antes de enviar.';

/** Descrição do `send_message` no turno: igual à de sempre com o modo desligado. */
export function descricaoDoEnvioNoModoRapido(descricao: string, ligado: boolean): string {
  return ligado ? descricao + FRASE_DO_ENVIO_NO_MODO_RAPIDO : descricao;
}
