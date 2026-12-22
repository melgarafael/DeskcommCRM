/**
 * «NÃO QUER OFERTAS» — o estado de consentimento que corta só o Marketing (#6433).
 *
 * ═══ Por que existe ═══
 *
 * Hoje SAIR/PARAR grava `contacts.is_blocked` e derruba o contato inteiro:
 * confirmação de agendamento, lembrete de revisão e aviso de peça — mensagens de
 * Serviço, categoria Utilidade na Meta — também param. O cliente que só não
 * queria ofertas fica sem os avisos do próprio atendimento.
 *
 * Aqui a decisão separa os dois estados:
 *
 *   * «não quer ofertas» — a RECUSA DE MARKETING em `contacts.consent.marketing`
 *     (`{ granted: false, declined_at, motivo: "sem_interesse", origem:
 *     "conversa_de_marketing" }`, gravada pelo escritor que já existe,
 *     `registrarSemInteresse`): o contato continua recebendo fluxos de Serviço
 *     (e as demais mensagens de serviço), e para de receber fluxos de Marketing
 *     (categoria `marketing`, que é também o padrão seguro de fluxo sem
 *     marcação) e modelos de Marketing;
 *   * «não quer nada» — o bloqueio total de hoje (`is_blocked`): continua
 *     valendo para o pedido explícito de não receber mais nada ("não me mande
 *     mais nada", "pare de me mandar mensagem"…) e para a palavra isolada
 *     respondida a uma mensagem de Serviço.
 *
 * A palavra ISOLADA (STOP/PARAR/SAIR, `ehPalavraDeOptOutIsolada`) numa mensagem
 * de Marketing é o que vira «não quer ofertas» e recebe a confirmação. Qualquer
 * outra frase que `ehPedidoDeOptOut` reconhece é pedido explícito e mantém o
 * bloqueio total.
 *
 * ═══ A PROVA (#6433, desenho do mantenedor) ═══
 *
 * A palavra isolada vira «não quer ofertas» SÓ com a prova de que a mensagem
 * respondida veio de um fluxo de follow-up de Marketing: a última mensagem
 * outbound leva `metadata.followup_enrollment_id` → inscrição → fluxo cuja
 * categoria é `marketing`, e a conversa NÃO é de prospecção
 * (`metadata.prospecting_campaign_id`). Sem essa prova, PARAR continua
 * bloqueando tudo, como antes (`decidirSaida` recebe `null`).
 *
 * O botão de opt-out da Meta e a classificação herdada da categoria do modelo
 * aprovado ficam declarados para as próximas fatias: nesta, a categoria é a
 * coluna `followup_flow_pointers.categoria` e o padrão de fluxo sem marcação é
 * `marketing`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { STATUS_QUE_A_RECUSA_ALCANCA } from "@/lib/followup/encerrar-pela-recusa";
import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { campanhaDeProspeccaoDaConversa } from "@/lib/lgpd/sem-interesse";
import { registrarSemInteresse } from "@/lib/lgpd/registrar-sem-interesse";
import { ehPalavraDeOptOutIsolada, ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";

/** Vocabulário da coluna `followup_flow_pointers.categoria` (migration 9751). */
export type CategoriaDoFluxo = "marketing" | "servico";

/** Sem marcação, o fluxo é tratado como Marketing — o padrão seguro. */
export const CATEGORIA_PADRAO_DO_FLUXO: CategoriaDoFluxo = "marketing";

/** A frase da confirmação, no dicionário (`lib/i18n/dicionario.ts`). */
export const TEXTO_DA_CONFIRMACAO_DE_OFERTAS =
  "Pronto: você não vai mais receber ofertas e promoções por aqui. Os lembretes de agenda e os avisos de serviço continuam chegando. Se preferir não receber mais nada, responda: não me mande mais nada.";

/** O `cancel_reason` curto que a fila mostra. */
export const MOTIVO_DO_CANCELAMENTO = "nao_quer_ofertas";

/** O evento da timeline: o mesmo `cancelled_sem_interesse` que a recusa da prospecção usa. */
export const EVENTO_DO_CANCELAMENTO = "cancelled_sem_interesse";

export type AcaoDaSaida = "nenhum" | "ja_bloqueado" | "nao_quer_ofertas" | "bloqueio_total";

export interface ResultadoDaSaida {
  acao: AcaoDaSaida;
  /** Quantas inscrições de Marketing foram encerradas neste pedido. */
  encerradas: number;
  /** Texto que confirma a saída, quando o estado é «não quer ofertas». */
  confirmacao: string | null;
}

export interface ContatoDoConsentimento {
  is_blocked: boolean;
  /** O `contacts.consent` cru: a régua é `recusaRegistrada(consent, "marketing")`. */
  consent: unknown;
  is_personal?: boolean;
}

export interface InscricaoVivaDaSaida {
  id: string;
  status: string;
  current_node_id: string | null;
  pointer_id: string;
}

/**
 * O banco que a decisão precisa — uma porta pequena para a produção (Supabase)
 * e o teste de banco real (pg) exercitarem a MESMA decisão e as MESMAS escritas.
 */
export interface BancoDaSaidaDeMarketing {
  lerContato(organizationId: string, contactId: string): Promise<ContatoDoConsentimento | null>;
  /**
   * A categoria PROVADA da mensagem respondida, ou `null` quando não há prova
   * (sem inscrição, sem fluxo, conversa de prospecção). `null` = bloqueio total.
   */
  categoriaDaConversaRespondida(
    organizationId: string,
    conversationId: string | null,
  ): Promise<CategoriaDoFluxo | null>;
  /**
   * Grava a recusa de marketing no `contacts.consent` pelo escritor que já
   * existe (`registrarSemInteresse`, origem `conversa_de_marketing`).
   * `false` = a recusa não ficou registrada.
   */
  registrarRecusaDeMarketing(
    organizationId: string,
    contactId: string,
    conversationId: string | null,
    requestId: string | null,
  ): Promise<boolean>;
  bloquearTotal(organizationId: string, contactId: string, agora: string): Promise<boolean>;
  listarInscricoesVivas(organizationId: string, contactId: string): Promise<InscricaoVivaDaSaida[]>;
  categoriaDoFluxo(organizationId: string, pointerId: string): Promise<CategoriaDoFluxo>;
  encerrarInscricao(
    organizationId: string,
    enrollmentId: string,
    statusAnterior: string,
    nodeId: string | null,
    agora: string,
  ): Promise<boolean>;
  registrarEventoDaInscricao(
    organizationId: string,
    enrollmentId: string,
    nodeId: string | null,
  ): Promise<void>;
}

export interface PedidoDeSaidaDeMarketing {
  organizationId: string;
  contactId: string;
  conversationId: string | null;
  texto: string | null | undefined;
  idioma?: string | null;
  /** Para a linha de auditoria de `lgpd.consent_changed` que o escritor emite. */
  requestId?: string | null;
}

/** Categoria segura: só `servico` escapa do Marketing; qualquer outro valor é Marketing. */
export function categoriaEfetiva(categoria: string | null | undefined): CategoriaDoFluxo {
  return categoria === "servico" ? "servico" : CATEGORIA_PADRAO_DO_FLUXO;
}

/**
 * A PROVA de que a mensagem respondida veio de um fluxo de Marketing: a
 * inscrição da última mensagem outbound → fluxo de categoria `marketing`, e a
 * conversa NÃO é de prospecção. Sem a prova, `null`: o chamador bloqueia tudo,
 * como antes da #6433.
 */
export function provaDeMarketingRespondido(input: {
  metadataDaConversa: unknown;
  enrollmentIdDaMensagem: unknown;
  /** A categoria do fluxo da inscrição; `null`/`undefined` = inscrição ou fluxo não achados. */
  categoriaDoFluxoDaInscricao: string | null | undefined;
}): CategoriaDoFluxo | null {
  if (campanhaDeProspeccaoDaConversa(input.metadataDaConversa)) return null;
  if (typeof input.enrollmentIdDaMensagem !== "string" || input.enrollmentIdDaMensagem === "") {
    return null;
  }
  if (input.categoriaDoFluxoDaInscricao === null || input.categoriaDoFluxoDaInscricao === undefined) {
    return null;
  }
  return categoriaEfetiva(input.categoriaDoFluxoDaInscricao);
}

export function textoDaConfirmacaoDeOfertas(idioma?: string | null): string {
  const normalizado = normalizarIdioma(idioma ?? null);
  const alvo: Idioma = normalizado.toLowerCase().startsWith("es") ? "es" : normalizado;
  return traduzir(TEXTO_DA_CONFIRMACAO_DE_OFERTAS, alvo);
}

/**
 * A régua pura: palavra isolada em mensagem de Marketing PROVADA → «não quer
 * ofertas»; pedido explícito (frase com objeto), palavra respondida a Serviço
 * ou sem prova de Marketing → bloqueio total; o resto não é saída.
 */
export function decidirSaida(input: {
  texto: string | null | undefined;
  categoria: string | null | undefined;
}): "seguir" | "nao_quer_ofertas" | "bloqueio_total" {
  if (!ehPedidoDeOptOut(input.texto)) return "seguir";
  if (input.categoria === "marketing" && ehPalavraDeOptOutIsolada(input.texto)) {
    return "nao_quer_ofertas";
  }
  return "bloqueio_total";
}

function resultado(acao: AcaoDaSaida, extra?: Partial<ResultadoDaSaida>): ResultadoDaSaida {
  return { acao, encerradas: 0, confirmacao: null, ...extra };
}

/**
 * Aplica a saída pedida pelo contato. Não lança por falha de limpeza (a recusa
 * já está gravada e o log fica); lança quando a PRÓPRIA gravação do estado falha,
 * para o chamador não dar a entrada por encerrada.
 */
export async function aplicarSaidaDeMarketing(
  banco: BancoDaSaidaDeMarketing,
  pedido: PedidoDeSaidaDeMarketing,
): Promise<ResultadoDaSaida> {
  if (!ehPedidoDeOptOut(pedido.texto)) return resultado("nenhum");
  const contato = await banco.lerContato(pedido.organizationId, pedido.contactId);
  if (!contato) return resultado("nenhum");
  if (contato.is_blocked) return resultado("ja_bloqueado");

  // Contato pessoal não recebe marketing: a palavra isolada mantém o bloqueio
  // total de sempre, como se a mensagem fosse de Serviço.
  const categoria = contato.is_personal
    ? "servico"
    : await banco.categoriaDaConversaRespondida(pedido.organizationId, pedido.conversationId);

  const decisao = decidirSaida({ texto: pedido.texto, categoria });
  if (decisao === "seguir") return resultado("nenhum");

  const agora = new Date().toISOString();

  if (decisao === "bloqueio_total") {
    const gravou = await banco.bloquearTotal(pedido.organizationId, pedido.contactId, agora);
    if (!gravou) throw new Error("opt_out_nao_gravado");
    return resultado("bloqueio_total");
  }

  // A recusa vai para `contacts.consent.marketing` pelo escritor que já existe
  // (auditoria `lgpd.consent_changed`, desfazer na aba LGPD). `registrarSemInteresse`
  // só encerra follow-up de prospecção; os de Marketing são encerrados aqui.
  const registrou = await banco.registrarRecusaDeMarketing(
    pedido.organizationId,
    pedido.contactId,
    pedido.conversationId,
    pedido.requestId ?? null,
  );
  if (!registrou) throw new Error("recusa_de_marketing_nao_gravada");

  let encerradas = 0;
  try {
    const vivas = await banco.listarInscricoesVivas(pedido.organizationId, pedido.contactId);
    for (const inscricao of vivas) {
      const categoriaDoFluxo = await banco.categoriaDoFluxo(pedido.organizationId, inscricao.pointer_id);
      if (categoriaDoFluxo === "servico") continue;
      const encerrada = await banco.encerrarInscricao(
        pedido.organizationId,
        inscricao.id,
        inscricao.status,
        inscricao.current_node_id,
        agora,
      );
      if (!encerrada) continue;
      encerradas += 1;
      try {
        await banco.registrarEventoDaInscricao(
          pedido.organizationId,
          inscricao.id,
          inscricao.current_node_id,
        );
      } catch (err) {
        logger.warn("nao_quer_ofertas: inscrição encerrada sem a linha da timeline", {
          organization_id: pedido.organizationId,
          enrollment_id: inscricao.id,
          detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
        });
      }
    }
  } catch (err) {
    logger.error("nao_quer_ofertas: fluxos de Marketing NAO encerrados — a oferta pode continuar", {
      organization_id: pedido.organizationId,
      contact_id: pedido.contactId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }

  return resultado("nao_quer_ofertas", {
    encerradas,
    confirmacao: textoDaConfirmacaoDeOfertas(pedido.idioma),
  });
}

/** Quem age na saída disparada pelo inbound do canal (a mesma origem do `pos-entrada`). */
const ATOR_DO_CANAL: Actor = { type: "webhook_source", id: "canal-inbound" };

/** O adaptador de produção: o admin Supabase que a ingestão já recebe. */
export function bancoDaSaidaDoSupabase(admin: SupabaseClient): BancoDaSaidaDeMarketing {
  return {
    async lerContato(organizationId, contactId) {
      const { data, error } = await admin
        .from("contacts")
        .select("is_blocked, consent, is_personal")
        .eq("organization_id", organizationId)
        .eq("id", contactId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      const linha = data as unknown as {
        is_blocked: boolean;
        consent: unknown;
        is_personal: boolean | null;
      };
      return {
        is_blocked: linha.is_blocked === true,
        consent: linha.consent,
        is_personal: linha.is_personal === true,
      };
    },

    async categoriaDaConversaRespondida(organizationId, conversationId) {
      if (!conversationId) return null;
      try {
        const { data: conversa, error: errConversa } = await admin
          .from("conversations")
          .select("metadata")
          .eq("organization_id", organizationId)
          .eq("id", conversationId)
          .maybeSingle();
        if (errConversa) throw new Error(errConversa.message);
        const metadataDaConversa = (conversa as unknown as { metadata?: unknown } | null)?.metadata;
        // Conversa de prospecção não é prova de fluxo de Marketing: bloqueio total.
        if (campanhaDeProspeccaoDaConversa(metadataDaConversa)) return null;

        const { data: mensagem, error: errMensagem } = await admin
          .from("messages")
          .select("metadata")
          .eq("organization_id", organizationId)
          .eq("conversation_id", conversationId)
          .eq("direction", "outbound")
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (errMensagem) throw new Error(errMensagem.message);
        const metadata = (mensagem as unknown as { metadata?: unknown } | null)?.metadata;
        const enrollmentId =
          metadata && typeof metadata === "object"
            ? (metadata as Record<string, unknown>).followup_enrollment_id
            : null;
        if (typeof enrollmentId !== "string" || enrollmentId === "") return null;

        const { data: inscricao, error: errInscricao } = await admin
          .from("followup_enrollments")
          .select("pointer_id")
          .eq("organization_id", organizationId)
          .eq("id", enrollmentId)
          .maybeSingle();
        if (errInscricao) throw new Error(errInscricao.message);
        const pointerId = (inscricao as unknown as { pointer_id?: string | null } | null)?.pointer_id;
        if (!pointerId) return null;

        const { data: pointer, error: errPointer } = await admin
          .from("followup_flow_pointers")
          .select("categoria")
          .eq("organization_id", organizationId)
          .eq("id", pointerId)
          .maybeSingle();
        if (errPointer) throw new Error(errPointer.message);
        const categoriaDoFluxoDaInscricao = (
          pointer as unknown as { categoria?: string | null } | null
        )?.categoria;
        return provaDeMarketingRespondido({
          metadataDaConversa,
          enrollmentIdDaMensagem: enrollmentId,
          categoriaDoFluxoDaInscricao,
        });
      } catch (err) {
        // Sem a prova legível, o caminho é o de sempre: bloqueio total.
        logger.warn("nao_quer_ofertas: prova de Marketing não lida; mantendo o bloqueio total", {
          organization_id: organizationId,
          conversation_id: conversationId,
          detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
        });
        return null;
      }
    },

    async registrarRecusaDeMarketing(organizationId, contactId, conversationId, requestId) {
      const r = await registrarSemInteresse(admin, {
        organizationId,
        contactId,
        origem: "conversa_de_marketing",
        actor: ATOR_DO_CANAL,
        requestId: requestId ?? `marketing-opt-out:${contactId}`,
        ...(conversationId ? { conversationId } : {}),
      });
      // `ja_recusado`: a recusa de marketing já estava registrada por outra
      // origem — o estado que a saída pediu já vale.
      return r.gravado ? true : r.motivo === "ja_recusado";
    },

    async bloquearTotal(organizationId, contactId, agora) {
      const { error } = await admin
        .from("contacts")
        .update({ is_blocked: true, blocked_reason: "stop_keyword", blocked_at: agora })
        .eq("organization_id", organizationId)
        .eq("id", contactId);
      if (error) throw new Error(error.message);
      return true;
    },

    async listarInscricoesVivas(organizationId, contactId) {
      const { data, error } = await admin
        .from("followup_enrollments")
        .select("id, status, current_node_id, pointer_id")
        .eq("organization_id", organizationId)
        .eq("contact_id", contactId)
        .in("status", [...STATUS_QUE_A_RECUSA_ALCANCA]);
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as InscricaoVivaDaSaida[];
    },

    async categoriaDoFluxo(organizationId, pointerId) {
      try {
        const { data, error } = await admin
          .from("followup_flow_pointers")
          .select("categoria")
          .eq("organization_id", organizationId)
          .eq("id", pointerId)
          .maybeSingle();
        if (error) throw new Error(error.message);
        return categoriaEfetiva((data as unknown as { categoria?: string | null } | null)?.categoria);
      } catch (err) {
        logger.warn("nao_quer_ofertas: categoria do fluxo não lida; tratando como Marketing", {
          organization_id: organizationId,
          pointer_id: pointerId,
          detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
        });
        return CATEGORIA_PADRAO_DO_FLUXO;
      }
    },

    async encerrarInscricao(organizationId, enrollmentId, _statusAnterior, _nodeId, agora) {
      const { data, error } = await admin
        .from("followup_enrollments")
        .update({
          status: "cancelled",
          outcome: "opted_out",
          cancel_reason: MOTIVO_DO_CANCELAMENTO,
          next_eval_at: null,
          claimed_until: null,
          completed_at: agora,
          updated_at: agora,
        })
        .eq("organization_id", organizationId)
        .eq("id", enrollmentId)
        .in("status", [...STATUS_QUE_A_RECUSA_ALCANCA])
        .select("id");
      if (error) throw new Error(error.message);
      return (data ?? []).length > 0;
    },

    async registrarEventoDaInscricao(organizationId, enrollmentId, nodeId) {
      const { error } = await admin.from("followup_enrollment_events").insert({
        organization_id: organizationId,
        enrollment_id: enrollmentId,
        node_id: nodeId,
        event_type: EVENTO_DO_CANCELAMENTO,
        payload: { reason: MOTIVO_DO_CANCELAMENTO },
        idempotency_key: `nao-quer-ofertas:${enrollmentId}`,
      });
      if (error && error.code !== "23505") throw new Error(error.message);
    },
  };
}
