import type { ServiceBoundary } from "@/lib/atendimento/fronteira";
import { ERRO_SEM_CANAL, ehSemCanalDeAtendimento, mensagemDoErro } from "@/lib/atendimento/erro-de-canal";
import { assertServiceBoundarySupabase } from "@/lib/atendimento/origem";
import { beginServiceAtOrigin } from "@/lib/atendimento/origem";
/**
 * Inscrição de um contato num fluxo publicado.
 *
 * Extraído do POST /api/v1/ai/followups/enrollments para o mesmo caminho
 * servir a ação de webhook (service-role + organization_id da regra).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { invalidarRetrato } from "@/lib/cron/piso-ocioso";
import {
  createSupabaseFollowupGateDb,
  resolveAgentForAutomaticTrigger,
} from "@/lib/followup/agent-followup-gate";
import { resolverNegocioDaFronteira } from "@/lib/followup/elegibilidade-do-negocio";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { logger } from "@/lib/logger";
import { recusaBarraOFluxo } from "@/lib/opt-out/recusa-no-fluxo";

/**
 * A frase da recusa por falta de canal — a mesma que a tela mostra (#3923).
 *
 * Ela diz o que FAZER, não só o que falhou: quem recebe é quem acabou de tentar
 * inscrever um cliente e não tem número pareado na instalação. A tela tem a
 * própria chave de i18n (`FollowupDoContato`, frase idêntica): o texto da tela
 * muda com o idioma da sessão lá, e este aqui é o que o consumidor da API lê.
 */
export const MENSAGEM_SEM_NUMERO_CONECTADO =
  "Conecte um número de WhatsApp antes de iniciar o follow-up.";

export const ENROLLMENT_LIST_COLUMNS =
  "id, pointer_id, version_id, contact_id, status, current_node_id, next_eval_at, outcome, started_at, completed_at, updated_at";

export type EnrollFollowupInput = {
  organizationId: string;
  resolveServiceBoundary?: () => Promise<ServiceBoundary>;
  pointerId: string;
  contactId: string;
  /** Ausente, resolve-se pelo fluxo. `null`: quem chamou já resolveu, e nenhum agente escreve. */
  agentId?: string | null;
  /**
   * O número por onde a sequência sai: a conversa e o agente são os dele. Ausente, vale a última conversa
   * do contato, em qualquer número.
   */
  channelSessionId?: string;
  actorUserId: string | null;
  requestId: string;
  /**
   * #5349 — início AGENDADO, só para a inscrição em lote (`inscricao-em-lote.ts`).
   * Ausente, a inscrição individual continua imediata: `default now()` da coluna
   * (migration 0147) resolve com o relógio do banco. Presente, precisa ser
   * FUTURO — é o ritmo por número que impede a rajada de primeiras mensagens.
   */
  nextEvalAt?: Date;
  /** A versão que uma pessoa leu e aprovou: publicada outra, a inscrição é recusada. Ausente, vale a publicada agora. */
  versaoEsperada?: string;
  /** A cobrança enviada que abriu o fluxo: paga ou encerrada, a inscrição para. */
  recebimentoId?: string;
};

export type EnrollFollowupOk = { ok: true; enrollment: Record<string, unknown> };
export type EnrollFollowupErr = {
  ok: false;
  code: string;
  message: string;
  status: number;
};
export type EnrollFollowupResult = EnrollFollowupOk | EnrollFollowupErr;

/**
 * O banco RECUSOU por regra, e não por instabilidade: violação de integridade
 * (classe 23 do SQLSTATE) ou `raise exception` de uma função nossa (classe P0).
 * Repetir o mesmo pedido dá a mesma recusa.
 */
const RECUSA_POR_REGRA_DO_BANCO = /^(23|P0)/;

/** Erro com NOME (`service_boundary_stale`): a recusa que quem chama reconhece pelo nome. */
const NOME_DE_RECUSA = /^[a-z][a-z0-9_]{0,60}$/;

/**
 * A inscrição que não concluiu por motivo interno. A causa fica no log, com o
 * `request_id` do pedido; quem chamou recebe o que fazer, igual em todas as
 * portas (API, automação, ferramenta do MCP): tentar de novo quando o banco não
 * respondeu, conferir o pedido quando o banco recusou por regra.
 */
function falhaDaInscricao(
  input: Pick<EnrollFollowupInput, "organizationId" | "requestId">,
  onde: string,
  causa: { message?: string; code?: string } | null,
): EnrollFollowupErr {
  logger.error("[followup/enroll] a inscrição não concluiu", {
    onde,
    organization_id: input.organizationId,
    request_id: input.requestId,
    error: (causa?.message ?? "sem detalhe").slice(0, 500),
    ...(causa?.code ? { code: causa.code } : {}),
  });
  const investigar = `informe o request_id ${input.requestId} a quem administra a instalação (o detalhe fica no log do servidor).`;
  return {
    ok: false,
    code: "internal_error",
    status: 500,
    message: RECUSA_POR_REGRA_DO_BANCO.test(causa?.code ?? "")
      ? "A inscrição foi recusada por uma regra de dados do banco, e repetir o mesmo pedido não muda o resultado. " +
        `Confira se o fluxo e o contato continuam existindo e ativos; se estiver tudo certo, ${investigar}`
      : "Não foi possível concluir a inscrição agora, e o motivo não está no seu pedido. Tente de novo em instantes; " +
        `se repetir, ${investigar}`,
  };
}

export async function enrollFollowupFlow(
  supabase: SupabaseClient,
  input: EnrollFollowupInput,
): Promise<EnrollFollowupResult> {
  const { organizationId, pointerId, contactId, requestId } = input;

  const { data: pointer, error: pointerErr } = await supabase
    .from("followup_flow_pointers")
    .select("id, status, active_version_id, surface, categoria")
    .eq("organization_id", organizationId)
    .eq("id", pointerId)
    .maybeSingle();
  if (pointerErr) return falhaDaInscricao(input, "followup_flow_pointers", pointerErr);
  if (!pointer) return { ok: false, code: "not_found", message: "Fluxo não encontrado.", status: 404 };
  // Roteiro de atendimento não se inscreve pelo relógio: ele começa no turno do
  // agente (palavra-gatilho ou roteador). O banco recusaria a linha
  // (`trg_enrollment_superficie_coerente`); aqui a recusa vira mensagem legível.
  if (pointer.surface === "atendimento") {
    return {
      ok: false,
      code: "flow_not_enrollable",
      message: "Roteiro de atendimento começa na conversa, não por inscrição.",
      status: 422,
    };
  }

  if (pointer.status !== "active" || !pointer.active_version_id) {
    return {
      ok: false,
      code: "flow_not_active",
      message: "Fluxo não está ativo (precisa estar publicado).",
      status: 422,
    };
  }

  if (input.versaoEsperada !== undefined && pointer.active_version_id !== input.versaoEsperada) {
    return { ok: false, code: "flow_version_changed", message: "O fluxo ganhou outra versão depois da aprovação.", status: 409 };
  }

  const { data: contact, error: contactErr } = await supabase
    .from("contacts")
    .select("id, is_blocked, consent")
    .eq("organization_id", organizationId)
    .eq("id", contactId)
    .maybeSingle();
  if (contactErr) return falhaDaInscricao(input, "contacts", contactErr);
  if (!contact) return { ok: false, code: "not_found", message: "Contato não encontrado.", status: 404 };
  // Antes de abrir o atendimento: a inscrição de quem bloqueou nunca entregaria
  // nada (o envio recusa), e ocuparia a vaga única do contato. Vale para todas as
  // portas que inscrevem — REST individual, lote, regra automática e MCP.
  if (contact.is_blocked) {
    return { ok: false, code: "contact_blocked", message: "Contato bloqueou o atendimento.", status: 422 };
  }

  // #6433 — a recusa de marketing registrada em `contacts.consent.marketing`
  // corta fluxos de Marketing (e os sem marcação) sem tocar nos de Serviço. A
  // mesma regra dos gatilhos automáticos (`recusa-no-fluxo.ts`).
  if (recusaBarraOFluxo(contact.consent, pointer.categoria)) {
    return {
      ok: false,
      code: "contact_opted_out_of_marketing",
      message: "O contato pediu para não receber ofertas; este fluxo é de Marketing.",
      status: 422,
    };
  }

  const { data: version, error: versionErr } = await supabase
    .from("followup_flow_versions")
    .select("graph")
    .eq("organization_id", organizationId)
    .eq("id", pointer.active_version_id)
    .maybeSingle();
  if (versionErr) return falhaDaInscricao(input, "followup_flow_versions", versionErr);
  if (!version) {
    return { ok: false, code: "internal_error", message: "Version ativa do fluxo não encontrada.", status: 500 };
  }

  const graph = flowGraphSchema.parse(version.graph);
  const triggerNode = graph.nodes.find((n) => n.type === "trigger");
  if (!triggerNode) {
    return { ok: false, code: "internal_error", message: "Grafo publicado sem nó trigger.", status: 500 };
  }

  // Task 8.6: fixa qual agente arma este enrollment. Se o caller passou agentId,
  // valida que é um agente DA ORG (nunca confia no body pra tenancy). Senão,
  // resolve do próprio pointer (agentes publicados que o habilitam) — mesmo
  // pick determinístico do silence-sweep. Sem nenhum resolvível → null (ok).
  let agentId: string | null = null;
  if (input.agentId) {
    const { data: agent, error: agentErr } = await supabase
      .from("ai_agents")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("id", input.agentId)
      .maybeSingle();
    if (agentErr) return falhaDaInscricao(input, "ai_agents", agentErr);
    if (!agent) return { ok: false, code: "not_found", message: "Agente não encontrado.", status: 404 };
    agentId = input.agentId;
  } else if (input.agentId === undefined) {
    try {
      agentId = await resolveAgentForAutomaticTrigger(
        createSupabaseFollowupGateDb(supabase),
        organizationId,
        pointerId,
        input.channelSessionId,
      );
    } catch (erro) {
      return falhaDaInscricao(input, "agente_do_fluxo", erro as { message?: string; code?: string } | null);
    }
  }

  // #3923 — SEM CANAL CONECTADO, ISSO NÃO É UM BUG: É UM ESTADO.
  //
  // `beginServiceAtOrigin` faz `throw error` com o erro do PostgREST, e sem
  // tratamento ele saía da rota como 500 SEM CORPO (o defeito medido na issue).
  // A recusa do banco está certa — sem sessão de canal não há conversa para
  // nascer —, então o que muda é só o reconhecimento: a mesma régua de
  // `lib/contacts/conversa-ao-criar.ts` (mensagem `service_channel_not_found`),
  // devolvida como erro tratado para a rota montar o envelope e a tela dizer o
  // que fazer. Outra recusa COM NOME (a fronteira que mudou, o contato que não
  // pode ser atendido) segue propagando: quem chama a reconhece pelo nome. O que
  // sobra é o banco que não respondeu, e sai como falha interna.
  let boundary: ServiceBoundary;
  try {
    boundary = input.resolveServiceBoundary
      ? await input.resolveServiceBoundary()
      : await beginServiceAtOrigin(supabase, organizationId, contactId, input.channelSessionId);
    if (input.resolveServiceBoundary) await assertServiceBoundarySupabase(supabase, boundary);
  } catch (erro) {
    if (ehSemCanalDeAtendimento(erro)) {
      return {
        ok: false,
        code: ERRO_SEM_CANAL,
        message: MENSAGEM_SEM_NUMERO_CONECTADO,
        status: 409,
      };
    }
    if (NOME_DE_RECUSA.test(mensagemDoErro(erro))) throw erro;
    return falhaDaInscricao(input, "atendimento", erro as { message?: string; code?: string } | null);
  }

  // #4191: a inscrição passa a carregar o NEGÓCIO (não só o contato). Sem isto a
  // guarda de cobrança não teria como distinguir o card marcado como não
  // comercial do outro negócio aberto da mesma pessoa, e a única saída seria
  // calar o contato — que é justamente o que a issue proíbe.
  let negocioId: string | null;
  try {
    negocioId = await resolverNegocioDaFronteira(supabase, boundary);
  } catch (erro) {
    return falhaDaInscricao(input, "demandas", erro as { message?: string; code?: string } | null);
  }

  const { data: created, error: insErr } = await supabase
    .from("followup_enrollments")
    .insert({
      organization_id: organizationId,
      pointer_id: pointerId,
      version_id: pointer.active_version_id,
      contact_id: contactId,
      lead_id: negocioId,
      current_node_id: triggerNode.id,
      status: "active",
      // Sem `nextEvalAt`, next_eval_at omite: default now() do banco (migration
      // 0147). new Date() do processo fica 17–34 ms à frente e o claim `<= now()`
      // pula o tick. Com `nextEvalAt` (lote), o instante é FUTURO por construção,
      // então o desvio do relógio do processo é irrelevante.
      ...(input.nextEvalAt ? { next_eval_at: input.nextEvalAt.toISOString() } : {}),
      agent_id: agentId,
      service_boundary: boundary,
      conversation_id: boundary.conversation_id,
      ...(input.recebimentoId ? { recebimento_id: input.recebimentoId } : {}),
    })
    .select(ENROLLMENT_LIST_COLUMNS)
    .single();

  if (insErr || !created) {
    if (insErr?.code === "23505") {
      return {
        ok: false,
        code: "conflict",
        message: "Este contato já está em um follow-up ativo (1 por lead na organização).",
        status: 409,
      };
    }
    return falhaDaInscricao(input, "followup_enrollments", insErr);
  }

  // #3694: o cron do follow-up pula o tick quando não há inscrição vencida, e o
  // retrato do piso ocioso vale 30 s. Quem acabou de inscrever espera o fluxo
  // COMEÇAR na batida seguinte, não uma janela depois.
  invalidarRetrato();

  if (input.actorUserId) {
    void audit({
      action: "followup_enrollment.created",
      actorUserId: input.actorUserId,
      organizationId,
      resourceType: "followup_enrollment",
      resourceId: created.id,
      requestId,
      metadata: {
        pointer_id: pointerId,
        contact_id: contactId,
        version_id: pointer.active_version_id,
        agent_id: agentId,
      },
    });
  }

  return { ok: true, enrollment: created as Record<string, unknown> };
}
