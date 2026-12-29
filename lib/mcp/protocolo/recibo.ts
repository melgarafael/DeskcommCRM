/**
 * O recibo do Protocolo DeskLabs: o que aconteceu com UMA operação, dito para
 * outro sistema, sem corpo e sem dado pessoal.
 *
 * A fonte é a linha que `lib/api/idempotency.ts` já grava. O recibo afirma três
 * coisas, e só três:
 *
 *   completed / applied     o efeito está gravado;
 *   rejected  / not_applied esta chamada foi recusada E não há sinal de tentativa
 *                           anterior com a mesma chave;
 *   working   / unknown     pode ter sido feito. Nunca é estado final: quem
 *                           resolve é a consulta, a repetição com a mesma chave
 *                           ou uma pessoa.
 *
 * A segunda metade da regra do `not_applied` é o que evita o compromisso em
 * dobro: a resposta da primeira tentativa se perde, a repetição acha o horário
 * ocupado por ela mesma, e "recusado" faria quem chamou marcar outro.
 */
import {
  ENDPOINT_IDEMPOTENCIA_AGENDA,
  ENDPOINT_IDEMPOTENCIA_ALTERACAO,
} from "@/app/api/v1/agenda/agendamentos/_handler";
import { estadoDaChave, type EstadoDaChave } from "@/lib/api/idempotency";
import { uuidV5 } from "@/lib/automation/actions/call-webhook";

import { PARECE_CODIGO, recusaDaChamada } from "../desfecho-da-chamada";
import { problema, VERSAO_DO_PROTOCOLO, type CodigoDoProtocolo, type ContextoDoProtocolo } from "./contexto";

export const CHAVE_DO_RECIBO = "desklabs.protocol/receipt";

/** Namespace do `receipt_id`. NUNCA TROCAR: o mesmo recibo passaria a ter outro id. */
const NAMESPACE_DO_RECIBO = "5b0c5e0e-2f43-4d0b-9f0e-6a1f0c6f7d21";

/**
 * Onde a chave de cada ferramenta é gravada, ou `null` para a que não honra a do
 * contexto. Ferramenta que passe a honrar entra aqui; a consulta e o manifesto
 * leem daqui. É função porque o módulo da agenda é lido só quando há o que ler.
 */
export function rotaDaChave(ferramenta: string): string | null {
  switch (ferramenta) {
    case "crm_book_appointment":
    case "crm_find_and_book_appointment":
      return ENDPOINT_IDEMPOTENCIA_AGENDA;
    case "crm_reschedule_appointment":
      return ENDPOINT_IDEMPOTENCIA_ALTERACAO;
    default:
      return null;
  }
}

/** O que se sabia da chave ANTES desta chamada. `ilegivel`: a leitura falhou, e isso não prova nada. */
export type Anterior = EstadoDaChave<unknown> | { situacao: "ilegivel" };

export type Acontecimento =
  | { tipo: "resultado"; resultado: unknown }
  /** Recusa antes de a ferramenta rodar. */
  | { tipo: "recusa"; code: CodigoDoProtocolo; detail?: string }
  /** A ferramenta lançou: daqui não dá para saber se gravou. */
  | { tipo: "excecao" };

type Identidade = { organizationId: string; rota: string; chave: string; correlationId: string };

function base(quem: Identidade) {
  return {
    protocol_version: VERSAO_DO_PROTOCOLO,
    receipt_id: uuidV5(`${quem.organizationId}:${quem.rota}:${quem.chave}`, NAMESPACE_DO_RECIBO),
    idempotency_key: quem.chave,
    correlation_id: quem.correlationId,
  };
}

function feito(quem: Identidade, compromisso: unknown, deduplicated: boolean, em: Date) {
  const c = (typeof compromisso === "object" && compromisso !== null ? compromisso : {}) as Record<string, unknown>;
  return {
    ...base(quem),
    state: "completed" as const,
    outcome: "applied" as const,
    deduplicated,
    occurred_at: em.toISOString(),
    ...(typeof c.id === "string" ? { resource: { type: "appointment", id: c.id } } : {}),
    // Marcado não é confirmado: tipo que exige aprovação nasce `pending`.
    ...(quem.rota === ENDPOINT_IDEMPOTENCIA_AGENDA && c.status === "pending"
      ? { approval: { required: true, state: "pending" as const } }
      : {}),
  };
}

function incerto(quem: Identidade, code: CodigoDoProtocolo, em: Date, detail?: string) {
  return {
    ...base(quem),
    state: "working" as const,
    outcome: "unknown" as const,
    deduplicated: false,
    occurred_at: em.toISOString(),
    error: problema(code, "unknown", detail),
  };
}

/** O recibo da chamada que acabou de acontecer. */
export function reciboDaChamada(
  quem: { organizationId: string; rota: string; contexto: ContextoDoProtocolo },
  anterior: Anterior,
  fato: Acontecimento,
) {
  const agora = new Date();
  const id = {
    organizationId: quem.organizationId,
    rota: quem.rota,
    chave: quem.contexto.idempotency_key,
    correlationId: quem.contexto.correlation_id,
  };
  if (fato.tipo === "excecao") return incerto(id, "outcome_unknown", agora);

  let code: CodigoDoProtocolo = "invalid_request";
  let detail: string | undefined;
  if (fato.tipo === "recusa") {
    ({ code, detail } = fato);
  } else {
    const r = (typeof fato.resultado === "object" && fato.resultado !== null ? fato.resultado : {}) as Record<string, unknown>;
    const recusou = r.marcado === false || r.remarcado === false || recusaDaChamada(r) !== null;
    if (!recusou) {
      const c = r.compromisso as { deduplicated?: unknown } | undefined;
      const repetido = anterior?.situacao === "concluida" || anterior?.situacao === "em_curso" || c?.deduplicated === true;
      return feito(id, c, repetido, anterior?.situacao === "concluida" ? anterior.em : agora);
    }
    const motivo = typeof r.motivo === "string" && PARECE_CODIGO.test(r.motivo) ? r.motivo : undefined;
    if (motivo === "idempotency_in_progress") return incerto(id, motivo, agora);
    // `internal_error` é o código de TODA falha 5xx da agenda, inclusive a que vem depois de gravar.
    if (r.resultado_incerto === true || motivo === "internal_error") return incerto(id, "outcome_unknown", agora, motivo);
    if (motivo === "idempotency_conflict") code = motivo;
    detail = motivo;
  }

  // Conflito é sobre ESTE pedido, que de fato não rodou; as demais recusas não
  // apagam uma tentativa anterior com a mesma chave.
  if (anterior !== null && code !== "idempotency_conflict") {
    return anterior.situacao === "em_curso"
      ? incerto(id, "idempotency_in_progress", agora, detail)
      : incerto(id, "outcome_unknown", agora, detail);
  }
  return {
    ...base(id),
    state: "rejected" as const,
    outcome: "not_applied" as const,
    deduplicated: false,
    occurred_at: agora.toISOString(),
    error: problema(code, "not_applied", detail),
  };
}

/**
 * O recibo de uma chave, para quem perdeu a resposta. `null` = não há recibo, e
 * isso NÃO prova que nada foi feito: a reserva é liberada quando o efeito lança,
 * e a gravação do recibo pode falhar depois do efeito.
 */
export async function consultarRecibo(quem: { organizationId: string; chave: string; correlationId: string }) {
  const achados = [];
  for (const rota of [ENDPOINT_IDEMPOTENCIA_AGENDA, ENDPOINT_IDEMPOTENCIA_ALTERACAO]) {
    const estado = await estadoDaChave<unknown>({ organizationId: quem.organizationId, endpoint: rota, chave: quem.chave });
    if (estado === null || estado.situacao === "sem_desfecho") continue;
    achados.push(
      estado.situacao === "concluida"
        ? feito({ ...quem, rota }, estado.resposta, true, estado.em)
        : incerto({ ...quem, rota }, "idempotency_in_progress", estado.em),
    );
  }
  if (achados.length > 1) {
    throw new Error("idempotency_conflict: esta chave foi usada em duas operações diferentes. Use uma chave por operação.");
  }
  return achados[0] ?? null;
}
