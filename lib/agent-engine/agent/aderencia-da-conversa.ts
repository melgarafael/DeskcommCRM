/**
 * A ADERÊNCIA da conversa ao agente que atendeu o turno — o `sticky` do
 * roteador, gravado no fim do roteamento (`inbound-turn.ts`).
 *
 * Mora num módulo próprio por um motivo de MEDIÇÃO, não de estilo: é esta
 * escrita que decide se a passagem explícita entre agentes (#4318) sobrevive ao
 * classificador. Enquanto ela estava embutida no meio de `inbound-turn.ts`, o
 * único jeito de medir o efeito de um turno era repetir o SQL no teste — e um
 * teste que repete o SQL mede a cópia, não a produção. Aqui o teste chama a
 * MESMA função que o turno chama.
 *
 * ─── O que a escrita faz com a marca da passagem explícita ───────────────────
 *
 * `transferir-agente` (ação) e `transfer_to_agent` (ferramenta) gravam
 * `active_agent_set_at` e `active_agent_transfer_at` no MESMO `now()`: os dois
 * carimbos iguais são a marca de "esta conversa foi passada de propósito para o
 * agente ativo" (`passagemExplicitaPendente`, em `resolve-turn-agent.ts`).
 *
 * O turno NÃO pode consumir essa marca só por ter acontecido. Se ele reescrever
 * `active_agent_set_at` a cada turno, a passagem vale um turno só e a primeira
 * mensagem que o classificador entenda como outro assunto devolve a conversa —
 * que é exatamente o defeito da issue #4318.
 *
 * A regra passou a ser: o carimbo só é reescrito quando o agente EFETIVO muda.
 * Mesmo agente ⇒ `active_agent_set_at` fica onde está ⇒ os dois carimbos seguem
 * iguais ⇒ a passagem continua de pé no turno seguinte, e no outro, e no outro.
 * A passagem só cai quando alguém a desfaz DE PROPÓSITO:
 *
 *   - outra passagem explícita (ação/ferramenta) grava os dois carimbos de novo,
 *     agora apontando para o novo destino;
 *   - o humano assume a conversa (`human-handoff.ts` zera os dois);
 *   - o agente passado muda por outro motivo (saiu do roteador, foi pausado sem
 *     versão publicada) — aí o destino do classificador vale, o agente muda e o
 *     carimbo é reescrito, consumindo a marca.
 *
 * O que NÃO muda: conversa sem passagem explícita (`active_agent_transfer_at`
 * nulo) tem a mesma escrita de antes na primeira vez que troca de agente, e o
 * roteador segue reclassificando normalmente onde ninguém passou nada.
 */
import type pg from 'pg';

/**
 * O UPDATE da aderência do turno.
 *
 * `active_agent_set_at` é preservado quando o agente é o mesmo do turno
 * anterior: `active_ai_agent_id` no `set` é o valor ANTIGO da linha (o Postgres
 * avalia o lado direito antes de gravar), então a comparação é "o agente mudou
 * neste turno?".
 *
 * Exportado para o teste conseguir afirmar, pelo texto que a produção executa,
 * que o carimbo não é reescrito à toa — a marca da passagem explícita depende
 * disso.
 */
export const SQL_DA_ADERENCIA_DO_TURNO = `update conversations
           set active_ai_agent_id = $3, active_intent = $4,
               active_agent_set_at = case
                 when active_ai_agent_id is distinct from $3 then now()
                 else active_agent_set_at
               end
           where organization_id = $1 and id = $2`;

export interface AgenteDoTurno {
  organizationId: string;
  conversationId: string;
  agentId: string;
  intentName: string | null;
}

/**
 * Grava o agente que atendeu o turno e a intenção dele na conversa.
 *
 * Não engole erro: quem chama (`inbound-turn.ts`) já está dentro do `try` da
 * telemetria do turno, que degrada aberto — a resposta ao lead não depende
 * desta linha. Engolir aqui esconderia a falha de quem chamar de outro lugar.
 */
export async function gravarAgenteDoTurno(
  db: Pick<pg.Pool, 'query'>,
  entrada: AgenteDoTurno,
): Promise<void> {
  await db.query(SQL_DA_ADERENCIA_DO_TURNO, [
    entrada.organizationId,
    entrada.conversationId,
    entrada.agentId,
    entrada.intentName,
  ]);
}
