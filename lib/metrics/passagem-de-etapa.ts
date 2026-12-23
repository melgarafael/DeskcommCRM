/**
 * QUAIS ATIVIDADES MUDAM UM NEGÓCIO DE ETAPA: a leitura única de quem mede funil.
 *
 * O arrasto, o lote e a IA que move o card gravam `stage_changed`. O fecho
 * (`lib/leads/encerramento.ts`: botões Ganhar e Perder, agente de IA, aviso de
 * pagamento, resultado de ligação) também leva o negócio à etapa de ganho ou de
 * perda, mas grava `demand_closed`, com `from_stage_id` e `to_stage_id`. Quem lê
 * só o primeiro tipo não vê o fecho: o negócio ganho pelo botão parece aberto.
 *
 * `demand_closed` tem um segundo escritor, que NÃO é passagem: o encerramento do
 * ATENDIMENTO (função SQL, payload `{demanda_id, desfecho}`), sem etapa nenhuma.
 * Ele é filtrado no banco, e não depois da leitura, porque há um por atendimento
 * encerrado e ele gastaria o teto de linhas da janela.
 */

/** Para o `.in("type", …)`. O índice (organization_id, type, performed_at) serve aos dois. */
export const TIPOS_DE_PASSAGEM = ["stage_changed", "demand_closed"] as const;

/** Para o `.is(…, null)`, junto do `.in`: só o encerramento do atendimento tem esta chave. */
export const CHAVE_DO_ATENDIMENTO = "payload->>demanda_id";

/**
 * O fecho veio de levar o negócio para OUTRO funil?
 *
 * A troca encerra a origem como `lost` para o negócio seguir no destino. Não é
 * perda comercial (migration 0266, `lib/metrics/perdas.ts`), e o rastro dela no
 * payload é `to_pipeline_id`, que só a troca grava no fecho.
 */
export function ehIdaParaOutroFunil(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const p = payload as Record<string, unknown>;
  return p.desfecho === "lost" && typeof p.to_pipeline_id === "string" && p.to_pipeline_id !== "";
}
