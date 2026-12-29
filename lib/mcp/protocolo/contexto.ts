/**
 * O contexto do Protocolo DeskLabs na entrada de `tools/call`.
 *
 * Vem em `params._meta["desklabs.protocol/context"]`, e não em `arguments`:
 * servidor que não o conhece ignora `_meta`, e argumento a mais é recusado. Sem
 * contexto a chamada segue como sempre seguiu. Documento de quem integra:
 * `docs/integracao/protocolo-desklabs.md`.
 */
import { z } from "zod";

export const CHAVE_DO_CONTEXTO = "desklabs.protocol/context";
export const CHAVE_DO_ERRO = "desklabs.protocol/error";
export const VERSAO_DO_PROTOCOLO = "0.1.0";
export const VERSOES_COMPATIVEIS = [VERSAO_DO_PROTOCOLO];
export const MAX_HOP = 8;

/** Em 0.y, o que quebra sobe o y: 0.1 e qualquer 0.1.z são a mesma conversa. */
const FAMILIA_ACEITA = /^0\.1(\.\d+)?$/;

/**
 * O que a auditoria guarda de `actor.agent`: identificador, nunca nome de gente.
 * Espaço, `@` e número de telefone não passam; o que não passa é omitido, sem
 * derrubar a chamada por causa de um rótulo.
 */
const IDENTIFICADOR_DE_AGENTE = /^(?:[a-z][a-z0-9._:-]{0,63}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

/** UUID em minúsculas: a chave é gravada como texto e comparada byte a byte. */
export const uuid = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "UUID em minúsculas");

/** Campo desconhecido é descartado, não recusado: acrescentar campo opcional é compatível. */
const contextoSchema = z.object({
  protocol_version: z.string(),
  idempotency_key: uuid,
  correlation_id: uuid,
  causation_id: uuid.optional(),
  hop: z.number().int().min(0),
  expires_at: z.string().datetime({ offset: true }).optional(),
  actor: z.object({
    product: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
    installation_id: uuid,
    agent: z.string().max(120).optional(),
    execution_id: uuid.optional(),
  }),
  budget: z.object({ unit: z.string().max(64), limit: z.number().int().min(0) }).optional(),
});

export type ContextoDoProtocolo = z.infer<typeof contextoSchema>;

/** Os códigos do protocolo que esta porta devolve: status HTTP equivalente, título e o que fazer. */
const ERROS = {
  invalid_request: [400, "Pedido inválido", "after_fix"],
  unsupported_version: [400, "Versão do protocolo não aceita", "after_fix"],
  forbidden: [403, "A credencial não alcança esta ação", "after_fix"],
  idempotency_conflict: [409, "Chave já usada com outro pedido", "never"],
  idempotency_in_progress: [409, "O mesmo pedido ainda está em curso", "same_key"],
  outcome_unknown: [504, "Não se sabe se o efeito aconteceu", "same_key"],
  expired: [410, "O prazo do pedido venceu", "never"],
  hop_limit_exceeded: [409, "Saltos demais entre produtos", "never"],
  rate_limited: [429, "Limite de chamadas atingido", "same_key"],
  internal: [500, "Falha interna", "same_key"],
} as const satisfies Record<string, readonly [number, string, "never" | "same_key" | "after_fix"]>;

export type CodigoDoProtocolo = keyof typeof ERROS;
export type Desfecho = "applied" | "not_applied" | "unknown";

/** O erro do protocolo, na forma da RFC 9457. */
export function problema(code: CodigoDoProtocolo, outcome: Desfecho, detail?: string) {
  const [status, title, retry] = ERROS[code];
  return {
    type: `urn:desklabs:protocol:0.1:error:${code}`,
    title,
    status,
    ...(detail === undefined ? {} : { detail }),
    code,
    retry,
    outcome,
  };
}

export type RecusaDoContexto = { code: CodigoDoProtocolo; detail: string };

/**
 * `contexto` só vem preenchido quando o formato é válido, inclusive quando a
 * chamada será recusada por salto ou prazo: a auditoria da recusa também leva a
 * correlação. A versão é conferida antes do formato, porque o formato de uma
 * versão que não conhecemos pode ser outro.
 */
export function lerContexto(
  meta: Record<string, unknown> | undefined,
  chaveDoCabecalho: string | undefined,
): { contexto?: ContextoDoProtocolo; recusa?: RecusaDoContexto } {
  const bruto = meta?.[CHAVE_DO_CONTEXTO];
  if (bruto === undefined) return {};

  const versao = z.object({ protocol_version: z.string() }).safeParse(bruto);
  if (versao.success && !FAMILIA_ACEITA.test(versao.data.protocol_version)) {
    return { recusa: { code: "unsupported_version", detail: `Versões aceitas: ${VERSOES_COMPATIVEIS.join(", ")}.` } };
  }
  const lido = contextoSchema.safeParse(bruto);
  if (!lido.success) {
    // Só os campos do esquema: o valor recebido não volta.
    const campos = [...new Set(lido.error.issues.map((i) => i.path.join(".") || "(raiz)"))].join(", ");
    return { recusa: { code: "invalid_request", detail: `Contexto malformado em: ${campos}.` } };
  }
  const contexto = lido.data;
  if (chaveDoCabecalho !== undefined && chaveDoCabecalho !== contexto.idempotency_key) {
    return {
      contexto,
      recusa: { code: "invalid_request", detail: "idempotency_key do contexto difere do cabeçalho Idempotency-Key." },
    };
  }
  if (contexto.hop > MAX_HOP) {
    return { contexto, recusa: { code: "hop_limit_exceeded", detail: `O teto é ${MAX_HOP} saltos.` } };
  }
  if (contexto.expires_at !== undefined && Date.parse(contexto.expires_at) <= Date.now()) {
    return { contexto, recusa: { code: "expired", detail: "expires_at já passou." } };
  }
  return { contexto };
}

/** O que a trilha guarda do contexto: identificadores, sem o orçamento ou texto livre. A chave é de `auditMcpToolCall`. */
export function contextoParaAuditoria(c: ContextoDoProtocolo): Record<string, unknown> {
  const { product, installation_id, agent, execution_id } = c.actor;
  return {
    correlation_id: c.correlation_id,
    ...(c.causation_id === undefined ? {} : { causation_id: c.causation_id }),
    hop: c.hop,
    actor: {
      product,
      installation_id,
      ...(agent !== undefined && IDENTIFICADOR_DE_AGENTE.test(agent) ? { agent } : {}),
      ...(execution_id === undefined ? {} : { execution_id }),
    },
  };
}
