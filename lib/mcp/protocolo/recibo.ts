/**
 * O recibo do Protocolo DeskLabs: o que aconteceu com UMA operação, dito para
 * outro sistema, sem corpo e sem dado pessoal.
 *
 * A fonte é a linha que `lib/api/idempotency.ts` já grava. O recibo afirma três
 * coisas, e só três:
 *
 *   completed / applied     o efeito está gravado;
 *   rejected  / not_applied a ferramenta recusou, a recusa está GRAVADA na chave e
 *                           a encerrou: nenhuma tentativa com ela marca depois;
 *   working   / unknown     pode ter sido feito. Nunca é estado final: quem
 *                           resolve é a consulta, a repetição com a mesma chave
 *                           ou uma pessoa.
 *
 * Por isso a recusa é RELIDA da tabela antes de virar recibo. Quem ainda não chegou
 * à chave (contexto, papel, teto, argumento) recusa sem recibo, só com o erro do
 * protocolo, e a chave não é gasta. O conflito de chave também: o recibo dela é o
 * da outra operação.
 */
import {
  ENDPOINT_IDEMPOTENCIA_AGENDA,
  ENDPOINT_IDEMPOTENCIA_ALTERACAO,
} from "@/app/api/v1/agenda/agendamentos/_handler";
import { estadoDaChave, type EstadoDaChave } from "@/lib/api/idempotency";
import { ApiError } from "@/lib/api/types";
import { uuidV5 } from "@/lib/automation/actions/call-webhook";

import { PARECE_CODIGO, recusaDaChamada } from "../desfecho-da-chamada";
import { problema, VERSAO_DO_PROTOCOLO, type CodigoDoProtocolo, type ContextoDoProtocolo } from "./contexto";

export const CHAVE_DO_RECIBO = "desklabs.protocol/receipt";
export const CHAVE_EM_OUTRA_ACAO = "Esta chave já foi usada em outra ação. Use uma chave por operação.";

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

/**
 * A rota da OUTRA ação que honra a chave. A chave é gravada por rota, e o protocolo a
 * quer uma por operação: usada numa, é conflito na outra, porque a consulta do recibo
 * recebe só a chave.
 */
export const outraRota = (rota: string): string =>
  rota === ENDPOINT_IDEMPOTENCIA_AGENDA ? ENDPOINT_IDEMPOTENCIA_ALTERACAO : ENDPOINT_IDEMPOTENCIA_AGENDA;

/** O que se sabe da chave. `ilegivel`: a leitura falhou, e isso não prova nada. */
export type Estado = EstadoDaChave<unknown> | { situacao: "ilegivel" };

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
    // Marcado não é confirmado: tipo que exige aprovação nasce `pending`, e remarcar não aprova.
    ...(c.status === "pending"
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

function recusado(quem: Identidade, guardada: unknown, deduplicated: boolean, em: Date) {
  const codigo = (guardada as { codigo?: unknown } | null)?.codigo;
  const motivo = typeof codigo === "string" && PARECE_CODIGO.test(codigo) ? codigo : undefined;
  return {
    ...base(quem),
    state: "rejected" as const,
    outcome: "not_applied" as const,
    deduplicated,
    occurred_at: em.toISOString(),
    error: problema("invalid_request", "not_applied", motivo),
  };
}

/** O recibo do que está gravado, ou `null` quando a linha não diz o que houve. */
function reciboGravado(quem: Identidade, estado: Estado, deduplicated: boolean) {
  switch (estado?.situacao) {
    case "concluida":
      return feito(quem, estado.resposta, deduplicated, estado.em);
    case "recusada":
      return recusado(quem, estado.resposta, deduplicated, estado.em);
    case "em_curso":
      return incerto(quem, "idempotency_in_progress", estado.em);
    default:
      return null;
  }
}

/** A ferramenta devolveu recusa, e o motivo dela. */
export function motivoDaRecusa(resultado: unknown): { motivo?: string } | null {
  const r = (typeof resultado === "object" && resultado !== null ? resultado : {}) as Record<string, unknown>;
  if (r.marcado !== false && r.remarcado !== false && recusaDaChamada(r) === null) return null;
  return typeof r.motivo === "string" && PARECE_CODIGO.test(r.motivo) ? { motivo: r.motivo } : {};
}

/**
 * O recibo da chamada em que a ferramenta rodou. `antes` é o que se sabia da chave;
 * `reler` diz o que ficou gravado, e só é chamado quando a ferramenta não disse que fez.
 */
export async function reciboDaChamada(
  quem: { organizationId: string; rota: string; contexto: ContextoDoProtocolo },
  antes: Estado,
  resultado: unknown,
  reler: () => Promise<Estado>,
) {
  const id = {
    organizationId: quem.organizationId,
    rota: quem.rota,
    chave: quem.contexto.idempotency_key,
    correlationId: quem.contexto.correlation_id,
  };
  const recusa = resultado === undefined ? {} : motivoDaRecusa(resultado);
  if (recusa === null) {
    const c = (resultado as { compromisso?: { deduplicated?: unknown } }).compromisso;
    const repetido = antes?.situacao === "concluida" || antes?.situacao === "em_curso" || c?.deduplicated === true;
    return feito(id, c, repetido, antes?.situacao === "concluida" ? antes.em : new Date());
  }
  return (
    reciboGravado(id, await reler(), antes !== null && antes.situacao !== "ilegivel") ??
    incerto(id, "outcome_unknown", new Date(), recusa.motivo)
  );
}

/**
 * O recibo de uma chave, para quem perdeu a resposta. `null` = não há recibo, e
 * isso NÃO prova que nada foi feito: a reserva é liberada quando o efeito lança,
 * e a gravação do recibo pode falhar depois do efeito.
 */
export async function consultarRecibo(quem: { organizationId: string; chave: string; correlationId: string; requestId: string }) {
  const achados = [];
  for (const rota of [ENDPOINT_IDEMPOTENCIA_AGENDA, ENDPOINT_IDEMPOTENCIA_ALTERACAO]) {
    const estado = await estadoDaChave<unknown>({ organizationId: quem.organizationId, endpoint: rota, chave: quem.chave });
    const recibo = reciboGravado({ ...quem, rota }, estado, true);
    if (recibo !== null) achados.push(recibo);
  }
  // Uma ação recusada e a outra feita, com a mesma chave: quem pergunta precisa saber da que aconteceu.
  const feitos = achados.filter((r) => r.outcome === "applied");
  if (feitos.length === 1) return feitos[0]!;
  if (achados.length > 1) {
    throw new ApiError(409, "idempotency_conflict", undefined, quem.requestId, CHAVE_EM_OUTRA_ACAO);
  }
  return achados[0] ?? null;
}
