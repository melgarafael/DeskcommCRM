/**
 * Régua única dos dois leitores de agente de voz (#6776): `getActiveVoiceAgent`
 * (o ativo da organização) e `getVoiceAgentById` (o escolhido pela ligação).
 *
 * O agente de voz só atende quando é do canal `voice`, está ligado
 * (`is_active = true`), não foi pausado (`paused_at` nulo) e não foi arquivado
 * (`archived_at` nulo). A pausa pela API grava só `paused_at`; quem cala o
 * agente pausado é quem lê a coluna — a mesma semântica de `no-ar.ts`, que já
 * modela `archived_at` → "arquivado" e `paused_at` → "parado".
 *
 * `no-ar.ts` exclui `voice` de propósito (a voz é cadastrada/ativada fora da
 * conversa de mensagens); por isso a régua da voz mora aqui, e os dois leitores
 * a aplicam pelo mesmo helper.
 *
 * O `organization_id` NÃO entra aqui: cada leitor o escreve na própria cadeia,
 * onde `tests/unit/admin-client-exige-filtro-de-tenant.test.ts` o enxerga (a
 * cerca lê a cadeia que começa em `.from(...)`, não o corpo deste helper).
 */
export interface ConsultaQueFiltraAgente {
  eq(coluna: string, valor: unknown): ConsultaQueFiltraAgente;
  is(coluna: string, valor: null | boolean): ConsultaQueFiltraAgente;
}

export function aplicarReguaDoAgenteDeVoz<T>(consulta: T): T {
  const filtrada = consulta as unknown as ConsultaQueFiltraAgente;
  return filtrada
    .eq("channel", "voice")
    .eq("is_active", true)
    .is("paused_at", null)
    .is("archived_at", null) as unknown as T;
}

/** In-memory counterpart of the voice query for rows already loaded by the list. */
export function estadoDoAgenteDeVoz(agente: {
  is_active: boolean;
  paused_at: string | null;
  archived_at?: string | null;
}) {
  if (agente.archived_at != null) return "arquivado";
  if (agente.paused_at != null) return "pausado";
  return agente.is_active ? "no_ar" : "parado";
}
