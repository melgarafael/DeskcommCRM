import { escritaComMarca, marcaDoAssistido } from "@/lib/automation/parada-no-assistido";
import { guardServiceEffect } from "@/lib/atendimento/fronteira-server";
import { observeServiceOrigin } from "@/lib/atendimento/origem";
import { createAdminClient } from "@/lib/supabase/admin";
import { armarProximaRevisaoNoCard } from "@/lib/revisao-por-km/no-card";
import { logger } from "@/lib/logger";
/**
 * Core handlers para /api/v1/leads.
 *
 * REST cobre: createLeadHandler (POST), updateLeadHandler (PATCH).
 * MCP usa: listLeadsHandler, getLeadHandler além dos acima (S-13.04).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import type { Actor, HandlerCtx } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { metadataDoModulo } from "@/lib/audit/ator-modulo";
import { contatoEhPessoal } from "@/lib/inbox/contato-e-pessoal";
import { traduzir } from "@/lib/i18n/dicionario";
import { resolveOwnerPatch, type OwnerPatch, type OwnerPatchInput } from "@/lib/leads/owner-patch";
import { emitLeadActivity, stageChangeReason } from "@/lib/leads/activity-emitter";
import { listaLegivel } from "@/lib/leads/activity-vocabulary";
import { camposAlterados } from "@/lib/leads/campos-alterados";
import { etiquetasParaGravar } from "@/lib/leads/etiquetas-do-patch";
import { chaveDeComparacaoDeEtiqueta } from "@/lib/contacts/etiquetas";
import { valoresAntesDepois } from "@/lib/leads/valores-audit";
import {
  mencionaRecorrencia,
  recorrenciaParaGravar,
  type RecorrenciaNoPatch,
} from "@/lib/leads/valor-recorrente";
import { RECUSA_DE_TROCA_DE_FUNIL } from "@/lib/leads/clonar-para-funil";
import {
  camposQueMudaram,
  defsDoPadraoDoFunil,
  erroDePadrao,
  recusasDePadrao,
} from "@/lib/leads/padrao-do-campo";
import { testaComPrazo } from "@/lib/leads/padrao-do-campo-no-servidor";
import { canonizaOpcoesDoFunil } from "@/lib/leads/opcao-do-campo-no-servidor";
import {
  RECUSA_RETOMADA_ETAPA_INDISPONIVEL,
  RECUSA_RETOMADA_LEAD_ABERTO,
  RECUSA_RETOMADA_SEM_ETAPA,
  camposCopiadosNaRetomada,
  modoDeReabertura,
  recusaReabertura,
} from "@/lib/leads/reabertura";
import {
  camposComAnexo,
  recusaDeCamposObrigatorios,
  recusaDeMotivoDoGanho,
  settingsDoFunil,
  validaCamposExigidos,
} from "@/lib/leads/campos-exigidos";
import { ORIGEM_DA_PLANILHA } from "@/lib/leads/planilha";
import { registraFalhaDeAtividade } from "@/lib/leads/activity-write-failure";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import { faturacaoDoNegocioLigada } from "@/lib/faturacao-do-negocio/modulo";
import {
  mencionaFaturacao,
  validarFaturacaoDoNegocio,
  type FaturacaoDoNegocio,
} from "@/lib/leads/faturacao";
import { moveARecorrenciaNoFecho } from "@/lib/financeiro/recorrencia-do-fecho";
import {
  decideMotivoDaPerda,
  MOTIVO_DA_TRANSFERENCIA,
  recusaDeMotivoDaPerdaPeloBanco,
} from "@/lib/leads/motivo-da-perda";
import { recusaDeCopiaAbertaPeloBanco } from "@/lib/leads/copia-aberta-no-funil";
import { motivosDaCategoria } from "@/lib/leads/motivos-de-perda-do-funil";
import type { CreateLeadInput, UpdateLeadInput } from "@/lib/schemas";
import { ehCorrecaoDeMovimentoDaIa } from "@/lib/leads/correcao-humana";
import {
  ocultarProvaMetaNaResposta,
  removerProvaMetaLeadSubmitted,
} from "@/lib/leads/prova-meta-lead-submitted";
import { ehRecusaDaVisibilidadeDoFunil } from "@/lib/leads/recusa-da-visibilidade";
import { posicaoDeEntradaNaEtapa } from "@/lib/kanban/entrada-na-etapa";

type SB = SupabaseClient;

const LEAD_COLS = "*";

/**
 * Aplica a regra de posse (0070) e valida a tenancy do agente.
 *
 * A FK garante que o agente EXISTE, não que é da MESMA org — sem este check um
 * id vazado atribuiria o negócio a um agente de outro tenant. `null` de retorno
 * = o chamador não mencionou dono.
 */
async function ownerPatchOrThrow(
  supabase: SB,
  ctx: HandlerCtx,
  input: OwnerPatchInput,
  /** Na edição, o responsável que o lead JÁ tem: reenviá-lo não é atribuir. */
  responsavelAtual: string | null = null,
): Promise<OwnerPatch | null> {
  const result = resolveOwnerPatch(input);
  if (!result.ok) {
    throw new ApiError(
      422,
      "validation_failed",
      undefined,
      ctx.requestId,
      traduzir(
        "Um lead tem um dono: informe owner_user_id OU owner_agent_id.",
        ctx.idioma ?? "pt-BR",
      ),
    );
  }
  if (!result.patch) return null;

  if (result.patch.owner_agent_id !== null) {
    const { data: agent, error: agentErr } = await supabase
      .from("ai_agents")
      .select("id")
      .eq("id", result.patch.owner_agent_id)
      .eq("organization_id", ctx.organization_id)
      .is("archived_at", null)
      .maybeSingle();

    if (agentErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, agentErr.message);
    }
    if (!agent) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        traduzir("Agente não encontrado nesta organização.", ctx.idioma ?? "pt-BR"),
      );
    }
  }

  // O responsável humano passa pela mesma pergunta que o agente acima: é desta
  // organização? A FK de `owner_user_id` só garante que a pessoa EXISTE — sem
  // isto, um id de outra empresa (ou de quem foi desligado) virava dono do
  // negócio. Régua G3-04, a mesma do bulk-assign e da automação `assign_owner`:
  // vínculo não revogado e papel acima de viewer.
  //
  // Cliente ADMIN, filtrado pela org do contexto: a RLS de `user_organizations`
  // só mostra a um `agent` a própria linha, e o cliente de sessão recusaria
  // todo colega legítimo.
  //
  // Reenviar o responsável que o lead já tem não é atribuir: sem esta exceção,
  // um lead cujo dono foi desligado não poderia mais ser editado por quem manda
  // o formulário inteiro.
  const responsavel = result.patch.owner_user_id;
  if (responsavel !== null && responsavel !== responsavelAtual) {
    const { data: membro, error: membroErr } = await createAdminClient()
      .from("user_organizations")
      .select("role")
      .eq("organization_id", ctx.organization_id)
      .eq("user_id", responsavel)
      .is("revoked_at", null)
      .maybeSingle();

    if (membroErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, membroErr.message);
    }
    if (!membro || membro.role === "viewer") {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        traduzir("Responsável não é um atendente ativo desta organização.", ctx.idioma ?? "pt-BR"),
      );
    }
  }

  return result.patch;
}

/**
 * O contato do lead tem de ser DESTA organização.
 *
 * A FK `crm_leads_contact_id_fkey` referencia só `contacts(id)`: ela aceita o
 * contato de qualquer empresa. Todo escritor de lead — tela, MCP, token de
 * servidor, automação, importação, webhook de entrada, prospecção, clone —
 * passa por `createLeadHandler`/`updateLeadHandler`, então a pergunta mora aqui.
 *
 * 404 igual para "não existe" e "é de outra organização" (molde de
 * `app/api/v1/agenda/agendamentos/_handler.ts`): a resposta não pode confirmar
 * que o id existe noutro lugar. E responde ANTES do INSERT, para que um uuid
 * inexistente não vire 500 com a mensagem da FK.
 */
async function contatoDaOrgOrThrow(
  supabase: SB,
  ctx: HandlerCtx,
  contactId: string,
): Promise<void> {
  const { data: contato, error: contatoErr } = await supabase
    .from("contacts")
    .select("id, is_personal")
    .eq("id", contactId)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();

  if (contatoErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, contatoErr.message);
  }
  if (!contato) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Contato não encontrado.", ctx.idioma ?? "pt-BR"),
    );
  }
  // Contato pessoal está fora da operação (spec 21, decisão 3): nenhum negócio
  // nasce nem muda de dono/etapa para ele — 403 sem vazar dado do contato.
  if ((contato as { is_personal?: boolean }).is_personal === true) {
    throw new ApiError(
      403,
      "forbidden",
      undefined,
      ctx.requestId,
      traduzir("Contato marcado como pessoal.", ctx.idioma ?? "pt-BR"),
    );
  }
}

/**
 * O contato EFETIVO do negócio é pessoal? (spec 21, decisão 3).
 *
 * `contatoDaOrgOrThrow` cobre o contato NOVO que o corpo pede; aqui fica o que
 * ela não vê: o contato que o negócio JÁ tem (update sem trocar contato, mover,
 * retomar) e a leitura (get lista/ficha). Sem esta pergunta, marcar depois de
 * abrir o negócio deixaria a escrita passar pela porta que já estava aberta.
 * Ausente = não é pessoal (o 404 de quem não existe é de outra guarda).
 */
async function contatoEfetivoEhPessoal(
  supabase: SB,
  ctx: HandlerCtx,
  contactId: string | null | undefined,
): Promise<boolean> {
  if (!contactId) return false;
  try {
    return await contatoEhPessoal(supabase, ctx.organization_id, contactId);
  } catch (err) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, (err as Error).message);
  }
}

/** Recusa 403 padrão de escrita para pessoal (mesma mensagem do veto de envio). */
async function recusaPessoalNaEscrita(
  supabase: SB,
  ctx: HandlerCtx,
  contactId: string | null | undefined,
): Promise<void> {
  if (await contatoEfetivoEhPessoal(supabase, ctx, contactId)) {
    throw new ApiError(
      403,
      "forbidden",
      undefined,
      ctx.requestId,
      traduzir("Contato marcado como pessoal.", ctx.idioma ?? "pt-BR"),
    );
  }
}

/**
 * O gatilho `trg_lead_so_liga_a_propria_empresa` (migration 0403) recusa com
 * SQLSTATE `PT404`/`PT422` o contato ou responsável de fora da organização. As
 * guardas acima respondem antes; isto cobre a janela entre conferir e gravar
 * (um vínculo revogado nesse meio) com a MESMA resposta, e não um 500.
 *
 * `42501` é a policy de `crm_leads` (`fn_can_view_lead`) recusando a linha:
 * quem grava não enxergaria o negócio depois de gravado — no modo "own" um
 * Atendente nasce sem dono, e no "own_and_unassigned" um dono colega. É falta
 * de permissão, não falha do sistema: 403, e não 500 "tente de novo", que
 * tentar de novo nunca resolve.
 */
function recusaDaGuardaDoBanco(
  ctx: HandlerCtx,
  erro: { code?: string; message?: string } | null,
): ApiError | null {
  if (erro?.code === "PT404") {
    return new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Contato não encontrado.", ctx.idioma ?? "pt-BR"),
    );
  }
  if (erro?.code === "PT422") {
    return new ApiError(
      422,
      "validation_failed",
      undefined,
      ctx.requestId,
      traduzir("Responsável não é um atendente ativo desta organização.", ctx.idioma ?? "pt-BR"),
    );
  }
  // Uma cópia aberta por negócio de origem e funil (#5281): criar ou editar o
  // card que viraria a segunda é recusa de negócio, não 500.
  const copiaAberta = recusaDeCopiaAbertaPeloBanco(erro, ctx.idioma);
  if (copiaAberta) {
    return new ApiError(409, copiaAberta.codigo, undefined, ctx.requestId, copiaAberta.mensagem);
  }
  // Só a policy de `crm_leads` (a régua mora no predicado); o 42501 de GRANT
  // faltando continua 500 com a mensagem do banco.
  if (ehRecusaDaVisibilidadeDoFunil(erro)) {
    return new ApiError(
      403,
      "forbidden",
      undefined,
      ctx.requestId,
      traduzir(
        "Sem permissão para salvar este negócio: pela visibilidade definida na organização, ele ficaria fora do que você pode ver.",
        ctx.idioma ?? "pt-BR",
      ),
    );
  }
  return null;
}

function actorAuditPayload(actor: Actor): {
  actorUserId: string | null;
  metadataActor: Record<string, unknown>;
} {
  if (actor.type === "user") {
    return { actorUserId: actor.id, metadataActor: { actor_type: "user" } };
  }
  if (actor.type === "webhook_source") {
    return {
      actorUserId: null,
      // A marca HERDADA (doc 301 = B): a regra rodou por causa da IA no assistido.
      metadataActor: {
        actor_type: "webhook_source",
        actor_id: actor.id,
        ...marcaDoAssistido(actor),
      },
    };
  }
  // TOKEN DE SERVIDOR é caso próprio, e não o `else` de `ai_agent`: sem esta
  // linha ele seria auditado como agente de IA, e o audit passaria a afirmar que
  // uma integração é um agente — a única coisa que o audit não pode fazer é
  // mentir sobre quem agiu.
  if (actor.type === "api_token") {
    return {
      actorUserId: null,
      metadataActor: { actor_type: "api_token", actor_api_token_id: actor.id },
    };
  }
  if (actor.type === "module") {
    return {
      actorUserId: null,
      metadataActor: { actor_type: "module", actor_id: actor.id, ...metadataDoModulo(actor) },
    };
  }
  return {
    actorUserId: null,
    metadataActor: {
      actor_type: "ai_agent",
      actor_id: actor.id,
      ...(actor.api_token_id ? { actor_api_token_id: actor.api_token_id } : {}),
      // Doc 301 = B: a ação da IA no assistido segura a automação que fala com o cliente.
      ...marcaDoAssistido(actor),
    },
  };
}

// ---------------------------------------------------------------------------
// list (MCP-only por enquanto; sem GET REST nesta wave)
// ---------------------------------------------------------------------------

export interface ListLeadsQuery {
  pipeline_id?: string;
  stage_id?: string;
  status?: "open" | "won" | "lost";
  owner_user_id?: string;
  /** `lost_reason` exato (issue #1537) — o filtro de perda por motivo. */
  lost_reason?: string;
  /** Categoria do motivo de perda (issue #1537), resolvida no funil. */
  lost_reason_category?: string;
  /** Só os negócios deste contato — o escopo do turno do agente, no WHERE, antes do limite. */
  contact_id?: string;
  limit?: number;
  cursor?: string | null;
}

export interface ListLeadsResult {
  leads: Array<Record<string, unknown>>;
  cursor: string | null;
  has_more: boolean;
}

interface LeadCursor {
  created_at: string;
  id: string;
}
function encLeadCursor(p: LeadCursor): string {
  return Buffer.from(JSON.stringify(p), "utf8").toString("base64url");
}
function decLeadCursor(raw: string): LeadCursor | null {
  try {
    const p = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as LeadCursor;
    if (typeof p.id !== "string" || typeof p.created_at !== "string") return null;
    return p;
  } catch {
    return null;
  }
}

export async function listLeadsHandler(
  supabase: SB,
  ctx: HandlerCtx,
  q: ListLeadsQuery,
): Promise<ListLeadsResult> {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 100);
  // ⚠️ O filtro de organização é a PRIMEIRA cláusula, e não uma opcional entre
  // as de baixo. Pelo MCP o client é service-role e a RLS não vale: sem ele, a
  // listagem entregava ao modelo os negócios de TODAS as organizações do banco.
  //
  // Foi o terceiro furo da mesma família neste arquivo, e o mais silencioso —
  // ler não devolve erro, então nada quebrava; o agente só passava a "saber"
  // coisas que não são da casa dele. Escopo de funil montado por cima de um
  // caminho que vaza ORG seria porta trancada em casa sem parede.
  let query = supabase
    .from("crm_leads")
    .select(LEAD_COLS)
    .eq("organization_id", ctx.organization_id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (q.pipeline_id) query = query.eq("pipeline_id", q.pipeline_id);
  if (q.stage_id) query = query.eq("stage_id", q.stage_id);
  if (q.status) query = query.eq("status", q.status);
  if (q.owner_user_id) query = query.eq("owner_user_id", q.owner_user_id);
  if (q.contact_id) query = query.eq("contact_id", q.contact_id);
  // Negócio de pessoal não é listado (spec 21, etapa 12 — leitura exclui). O
  // corte é o campo calculado `contato_pessoal` (migration 9765), antes do
  // limite, para cursor/has_more descreverem o conjunto visível; o `coalesce`
  // preserva o negócio sem contato vinculado (`contact_id IS NULL`, #6008/#6013).
  query = query.eq("contato_pessoal", false);
  // #1537 — perda por motivo e por categoria. A categoria NÃO é coluna: ela
  // sai do `settings.lost_reasons` do funil, então o caminho é achar os rótulos
  // da categoria e filtrar por eles. Só os PERDIDOS têm motivo que valha; um
  // filtro de categoria sozinho não força status (quem quer "Cliente" pode
  // querer em qualquer aba), mas `lost_reason` em lead aberto não existe.
  if (q.lost_reason) query = query.eq("lost_reason", q.lost_reason);
  if (q.lost_reason_category) {
    const { data: funis, error: funisErr } = await supabase
      .from("crm_pipelines")
      .select("id, settings")
      .eq("organization_id", ctx.organization_id);
    if (funisErr)
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, funisErr.message);
    const escopados = q.pipeline_id
      ? (funis ?? []).filter((f) => f.id === q.pipeline_id)
      : (funis ?? []);
    const permitidos = motivosDaCategoria(
      escopados.map((f) => ({ settings: f.settings })),
      q.lost_reason_category,
    );
    if (permitidos.length === 0) return { leads: [], cursor: null, has_more: false };
    query = query.in("lost_reason", permitidos);
  }

  if (q.cursor) {
    const c = decLeadCursor(q.cursor);
    if (!c) {
      throw new ApiError(
        400,
        "invalid_cursor",
        undefined,
        ctx.requestId,
        traduzir("Cursor inválido.", ctx.idioma ?? "pt-BR"),
      );
    }
    query = query.or(
      `created_at.lt.${c.created_at},and(created_at.eq.${c.created_at},id.lt.${c.id})`,
    );
  }

  const { data, error } = await query;
  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  const rows = (data ?? []) as Array<Record<string, unknown>>;
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  const cursor =
    hasMore && last
      ? encLeadCursor({ created_at: String(last.created_at), id: String(last.id) })
      : null;
  return { leads: page.map(ocultarProvaMetaNaResposta), cursor, has_more: hasMore };
}

// ---------------------------------------------------------------------------
// get
// ---------------------------------------------------------------------------

export interface CountLeadsQuery {
  pipeline_id?: string;
  stage_id?: string;
  status?: "open" | "won" | "lost";
  owner_user_id?: string;
  /** Só os negócios deste contato — o escopo do turno do agente, igual à listagem. */
  contact_id?: string;
  /**
   * Devolve também a contagem de CADA etapa do funil (`pipeline_id` obrigatório,
   * `stage_id` não combina): uma chamada no lugar de uma por etapa.
   */
  por_etapa?: boolean;
}

export interface CountLeadsResult {
  total: number;
  /** Só quando a consulta não filtra por status: a troca de funil não entra em lost. */
  by_status?: { open: number; won: number; lost: number };
  /** Só com `por_etapa`: uma linha por etapa do funil, na ordem do quadro. Só ids e números. */
  por_etapa?: Array<{ stage_id: string; total: number }>;
}

/**
 * Conta negócios SEM listá-los: devolve só números.
 *
 * Existe porque `listLeadsHandler` só pagina por cursor e não informa o total —
 * quem precisa responder "quantos negócios?" acabava paginando a lista inteira
 * (um agente de IA gastou dezenas de chamadas e levou todos os negócios ao
 * modelo só para contar). Contar no banco (`head: true`, `count: exact`) não traz
 * nenhuma linha.
 *
 * Mesma régua de visibilidade da listagem, para os números fecharem com a lista:
 *  - `organization_id` é a PRIMEIRA cláusula (client service-role no MCP, RLS não vale);
 *  - negócio de contato pessoal não conta (spec 21, a leitura exclui);
 *  - os mesmos filtros de funil, etapa, status, responsável e contato do turno.
 */
export async function countLeadsHandler(
  supabase: SB,
  ctx: HandlerCtx,
  q: CountLeadsQuery,
): Promise<CountLeadsResult> {
  if (q.por_etapa && (!q.pipeline_id || q.stage_id)) {
    throw new ApiError(
      400,
      "validation_error",
      undefined,
      ctx.requestId,
      traduzir("por_etapa exige pipeline_id e não combina com stage_id.", ctx.idioma ?? "pt-BR"),
    );
  }

  const contar = async (
    status?: "open" | "won" | "lost",
    etapa: string | undefined = q.stage_id,
  ): Promise<number> => {
    let query = supabase
      .from("crm_leads")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", ctx.organization_id)
      .eq("contato_pessoal", false);
    if (q.pipeline_id) query = query.eq("pipeline_id", q.pipeline_id);
    if (etapa) query = query.eq("stage_id", etapa);
    if (status) query = query.eq("status", status);
    // Só by_status.lost mede perdas. O filtro explícito continua contando os
    // registros da lista. Um neq sozinho descartaria também as perdas sem motivo.
    if (status === "lost" && !q.status) {
      query = query.or(`lost_reason.is.null,lost_reason.neq.${MOTIVO_DA_TRANSFERENCIA}`);
    }
    if (q.owner_user_id) query = query.eq("owner_user_id", q.owner_user_id);
    if (q.contact_id) query = query.eq("contact_id", q.contact_id);
    const { count, error } = await query;
    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    return count ?? 0;
  };

  // As etapas vêm do funil DA ORGANIZAÇÃO (`organization_id` na consulta): funil
  // de outra empresa devolve lista vazia, nunca contagem alheia.
  const etapas: string[] = [];
  if (q.por_etapa) {
    const { data, error } = await supabase
      .from("crm_stages")
      .select("id")
      .eq("organization_id", ctx.organization_id)
      .eq("pipeline_id", q.pipeline_id as string)
      // `id` desempata: etapas podem repetir `position` (medido num funil real, duas
      // etapas com 5000), e sem desempate a ordem mudaria de uma chamada para outra.
      .order("position", { ascending: true })
      .order("id", { ascending: true });
    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    for (const e of (data ?? []) as Array<{ id: string }>) etapas.push(e.id);
  }
  const porEtapa = (status?: "open" | "won" | "lost") =>
    Promise.all(
      etapas.map(async (stage_id) => ({ stage_id, total: await contar(status, stage_id) })),
    );

  if (q.status) {
    const [total, linhas] = await Promise.all([
      contar(q.status),
      q.por_etapa ? porEtapa(q.status) : Promise.resolve(undefined),
    ]);
    return linhas ? { total, por_etapa: linhas } : { total };
  }

  const [total, open, won, lost, linhas] = await Promise.all([
    contar(),
    contar("open"),
    contar("won"),
    contar("lost"),
    q.por_etapa ? porEtapa() : Promise.resolve(undefined),
  ]);
  return linhas
    ? { total, by_status: { open, won, lost }, por_etapa: linhas }
    : { total, by_status: { open, won, lost } };
}

export async function getLeadHandler(
  supabase: SB,
  ctx: HandlerCtx,
  leadId: string,
): Promise<Record<string, unknown>> {
  // ⚠️ `.eq("organization_id")` NÃO é redundante com a RLS — é o que segura o
  // caminho do AGENTE. Esta função é chamada por dois lados com garantias
  // opostas: pela rota HTTP com client de sessão (a RLS protege sozinha) e pelas
  // ferramentas MCP com `createAdminClient()` (lib/mcp/server.ts:39), que
  // **bypassa RLS**. Sem esta linha, o agente de uma organização LIA o negócio
  // de outra — medido, não suposto: `tests/invariants/mcp-nao-alcanca-outro-tenant.test.ts`
  // reprovava aqui antes deste filtro. É o anti-pattern 10 do CLAUDE.md.
  const { data, error } = await supabase
    .from("crm_leads")
    .select(LEAD_COLS)
    .eq("organization_id", ctx.organization_id)
    .eq("id", leadId)
    .maybeSingle();
  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  if (!data) {
    // 404, e não 403: dizer "existe, mas não é seu" confirmaria a existência de
    // um recurso alheio a quem tentou adivinhar o id.
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Lead não encontrado.", ctx.idioma ?? "pt-BR"),
    );
  }
  // Negócio de pessoal some até por link direto (spec 21, etapa 12): o mesmo
  // 404 de "não existe", para não revelar que ele está lá — espelha o 404 da
  // conversa de pessoal em `conversations/_handler.ts`.
  if (
    await contatoEfetivoEhPessoal(
      supabase,
      ctx,
      (data as { contact_id?: string | null }).contact_id,
    )
  ) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Lead não encontrado.", ctx.idioma ?? "pt-BR"),
    );
  }
  return ocultarProvaMetaNaResposta(data as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------

export type PersistirCriacaoDeLead = (linha: Record<string, unknown>) => Promise<{
  data: Record<string, unknown> | null;
  error: { code?: string; message: string } | null;
}>;

export async function createLeadHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: CreateLeadInput & {
    custom_fields?: Record<string, unknown>;
    source_metadata?: Record<string, unknown>;
    /** Interno (webhook inbound) — idempotência via uniq_crm_leads_org_source_external. */
    external_id?: string;
    /**
     * Interno (webhook inbound) — a FONTE que criou este card (issue #2316,
     * migration 0683).
     *
     * É o carimbo que responde "de quem é este card" para a atualização por
     * integração alcançar só o card da própria fonte, e ele é durável por
     * desenho: a linha de `webhook_lead_captures` é podada em 365 dias. Não vem
     * do corpo da requisição — quem passa é a rota de captação, que resolve a
     * fonte pelo `path_token`.
     */
    webhook_source_id?: string | null;
    /**
     * Interno (importação de planilha). Marca o `lead.created` com
     * `metadata.via`, e o gatilho de follow-up "Lead criado" não inscreve em
     * lote quem entrou por planilha. Não vem do corpo da requisição.
     */
    via_planilha?: boolean;
    /**
     * Interno (clone para outro funil, pela tela ou pela automação). O dono veio
     * do negócio de ORIGEM, não de quem pediu: se ele não pode mais ser dono
     * (desligado, virou viewer, agente arquivado), o clone nasce sem dono e a
     * linha do tempo diz por quê — mover o negócio de funil não pode falhar
     * porque alguém saiu da empresa. Não vem do corpo da requisição.
     */
    dono_herdado?: boolean;
    /**
     * Interno (retomada de negócio perdido, issue #1538). O NOVO negócio aponta
     * para o encerrado que ele tenta de novo: é a coluna `retomado_de_lead_id`
     * (migration 0425) por onde "tentativas até ganhar" é derivado. Não vem do
     * corpo da requisição — quem cria a retomada é a rota `/retomar` (ou a tool
     * MCP `crm_retomar_lead`), nunca o POST genérico.
     */
    retomado_de_lead_id?: string | null;
    /**
     * Interno (clone, transferência entre funis, retomada): o `custom_fields`
     * do negócio de ORIGEM. A régua do padrão (#2730) julga só o que difere
     * dele — o valor herdado já estava gravado, e trocar de funil não pode ser
     * barrado por um dado antigo que ninguém tocou, a mesma regra da edição.
     * Não vem do corpo da requisição.
     */
    custom_fields_da_origem?: Record<string, unknown> | null;
    /**
     * Interno (clone e transferência entre funis): a faturação do negócio de
     * ORIGEM (#6420). Vai para a linha sem passar pelo portão do módulo nem pela
     * régua do país, porque já estava gravada: com o módulo desligado, a troca
     * de funil continua funcionando e o dado guardado não se perde. Não vem do
     * corpo da requisição.
     */
    faturacao_da_origem?: FaturacaoDoNegocio | null;
  },
  opcoes: {
    /**
     * `false` SÓ no webhook de captação (`app/api/v1/webhooks/in/[token]`): o
     * lead de formulário entra no funil mesmo que a etapa padrão da fonte exija
     * um campo que o formulário não mandou. Decisão de produto (#2295), não
     * consequência da régua — reverter é tirar o argumento daquela rota.
     *
     * É opção e não `ctx.actor.type`: `webhook_source` também é o ator da
     * automação `create_or_move_lead` e da prospecção, que continuam na régua.
     * E não vem do corpo da requisição, como os demais internos.
     */
    exigirCamposDaEtapa?: boolean;
    /**
     * `false` SÓ no webhook de captação, pelo mesmo motivo do anterior: o lead
     * de formulário nasce com o valor como veio, mesmo fora do `padrao` do
     * campo (#2730). Recusar perderia o lead; o formato passa a ser cobrado
     * quando alguém editar o campo na ficha.
     */
    exigirPadraoDoCampo?: boolean;
    /**
     * `true` SÓ no webhook de captação (#3508): o valor que não casa com
     * nenhuma opção do campo de seleção entra COMO VEIO, em vez de recusar a
     * criação. O que casa é gravado pelo `value` da opção em qualquer caminho —
     * esta opção só decide o destino do que não casa, e recusar perderia o lead
     * do formulário (a mesma decisão do #2295 e do #2730).
     */
    manterForaDaLista?: boolean;
    /** O clone usa a mesma linha preparada aqui, na transação da transferência. */
    persistir?: PersistirCriacaoDeLead;
  } = {},
): Promise<Record<string, unknown>> {
  // Validate stage belongs to pipeline within active org.
  const { data: stage, error: stageErr } = await supabase
    .from("crm_stages")
    .select("id, pipeline_id, organization_id")
    .eq("id", input.stage_id)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();

  if (stageErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, stageErr.message);
  }
  if (!stage || stage.organization_id !== ctx.organization_id) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Stage não encontrado.", ctx.idioma ?? "pt-BR"),
    );
  }
  if (stage.pipeline_id !== input.pipeline_id) {
    throw new ApiError(
      422,
      "stage_pipeline_mismatch",
      undefined,
      ctx.requestId,
      traduzir("Stage não pertence ao pipeline informado.", ctx.idioma ?? "pt-BR"),
    );
  }

  // As DUAS réguas desta criação leem o MESMO `settings` de funil — os campos
  // exigidos (#2295, logo abaixo) e o PADRÃO do valor (#2730) — então a linha é
  // perguntada UMA vez só. E nenhuma quando não há o que perguntar: o webhook de
  // captação, isento das duas, só lê o funil quando traz `custom_fields`, por
  // causa da régua de opção abaixo. O valor herdado de outro negócio não é
  // julgado (ver `custom_fields_da_origem`), só o que difere dele.
  //
  // A OPÇÃO do campo de seleção (#3508) é a TERCEIRA régua a ler este `settings`
  // — e a razão de a leitura agora acontecer também na captação: um formulário
  // que manda "sao paulo" tem de gravar o `value` da opção (`sp`), e para isso
  // é preciso conhecer a lista. Fora da lista, a captação grava o cru (ver
  // `manterForaDaLista`); API e MCP recusam.
  const camposDoCorpo = input.custom_fields ?? {};
  const recorteInicial =
    input.custom_fields_da_origem !== undefined
      ? camposQueMudaram(camposDoCorpo, input.custom_fields_da_origem)
      : camposDoCorpo;
  const settingsDaCriacao =
    opcoes.exigirCamposDaEtapa !== false || Object.keys(recorteInicial).length > 0
      ? await settingsDoFunil(supabase, input.pipeline_id, ctx.organization_id)
      : null;

  // ── A OPÇÃO DO CAMPO DE SELEÇÃO (#3508) — o que veio vira o `value` ────────
  //
  // A régua é a MESMA da ficha (`lib/leads/campos-pesquisaveis`, via
  // `opcao-do-campo-no-servidor`): casa por `value`, `label` ou apelido, sem
  // caixa, acento nem espaço, e grava o `value` da opção. O que não casa é
  // recusado com 422 `custom_field_value_not_in_list` — exceto na captação, que
  // passa `manterForaDaLista` (recusar perderia o lead do formulário).
  //
  // ANTES do padrão, de propósito: o que a próxima régua tem de julgar é o que
  // VAI ser gravado (`sp`), não o texto que chegou (`São Paulo`).
  if (Object.keys(recorteInicial).length > 0) {
    const { mudados } = canonizaOpcoesDoFunil(settingsDaCriacao, recorteInicial, ctx, opcoes);
    if (Object.keys(mudados).length > 0) {
      input = { ...input, custom_fields: { ...input.custom_fields, ...mudados } };
    }
  }

  // O recorte do PADRÃO é o mesmo do início, recalculado sobre o que passou a
  // ser gravado — a diferença é só o `value` canônico dos campos que casaram.
  const camposAJulgar =
    opcoes.exigirPadraoDoCampo === false
      ? {}
      : input.custom_fields_da_origem !== undefined
        ? camposQueMudaram(input.custom_fields, input.custom_fields_da_origem)
        : (input.custom_fields ?? {});

  // ── O PADRÃO (#2730) — o valor do campo tem de CASAR antes de nascer ─────
  //
  // A MESMA régua do formulário e da API (`lib/leads/padrao-do-campo`): regex
  // do `settings.fields[].padrao` com a frase do DONO na recusa. Aqui ela roda
  // ANTES da régua de campos exigidos, porque é sobre o que já veio escrito —
  // um "dois" em "Idades das crianças" não é campo faltando, é valor torto.
  //
  // Fail-open igual ao resto da casa: `settingsDoFunil` devolve `null` quando a
  // leitura falha, `defsDoPadraoDoFunil` devolve lista vazia e a criação segue
  // como hoje — a régua só tem poder sobre o que ela consegue ler.
  if (Object.keys(camposAJulgar).length > 0) {
    const recusas = recusasDePadrao(
      defsDoPadraoDoFunil(settingsDaCriacao, "negocio"),
      camposAJulgar,
      testaComPrazo,
    );
    if (recusas.length > 0) throw erroDePadrao(recusas, ctx.requestId, ctx.idioma);
  }

  // ── A ETAPA EM QUE O NEGÓCIO NASCE TAMBÉM É UMA ENTRADA (issue #1710) ──────
  //
  // Criar direto numa etapa exigente é o MESMO gatilho do arrasto: o funil que
  // exige um campo para RECEBER o negócio o exige aqui também. Sem esta pergunta
  // a criação nascia na coluna com o campo em branco e a exigência só era cobrada
  // na PRÓXIMA escrita — o negócio já estava lá.
  //
  // Este handler é o escritor de criação de TODOS os clientes (REST `POST
  // /api/v1/leads`, a tool MCP `crm_create_lead`, o `NewLeadDialog` com
  // `stage_id`, o import de planilha, a automação `create_or_move_lead` — criação
  // e transferência de funil — e a prospecção), então a régua é a MESMA função de
  // todos os outros caminhos, e a recusa é o MESMO 422 com `details.faltando`.
  // A exceção é o webhook de captação, que passa `exigirCamposDaEtapa: false`
  // (ver `opcoes` acima).
  //
  // O `settings` perguntado é o do funil de DESTINO — `input.pipeline_id`, que a
  // checagem acima acabou de provar ser o da etapa. `desfecho: null`, como no
  // clone e na retomada: criar não fecha o negócio, então `ao_ganhar`/`ao_perder`
  // não entram nesta pergunta. O valor que a régua lê é o que o negócio VAI ter:
  // `custom_fields` do corpo.
  //
  // FAIL-OPEN igual ao resto da régua (`settingsDoFunil` devolve `null` quando a
  // leitura falha): um funil sem `obrigatorio_em` valida `faltando: []` e a
  // criação acontece byte a byte como antes — a regra continua opt-in.
  if (opcoes.exigirCamposDaEtapa !== false) {
    const vereditoDeCampos = validaCamposExigidos({
      lead: { custom_fields: input.custom_fields ?? {} },
      settingsDoFunil: settingsDaCriacao,
      destino: { stageId: stage.id, desfecho: null },
      motivoDeGanho: null,
      // O ARQUIVO não é cobrado aqui (#3433): o anexo mora em
      // `crm_lead_attachments.lead_id` e só pode subir depois que o negócio
      // existe. Sem esta opção, etapa que exige documento recusava TODA
      // criação (422) sem caminho de saída. A exigência volta no próximo move,
      // no lote ou no fechamento — lá `camposComAnexo` é lido de verdade.
      semAnexosAinda: true,
    });
    if (vereditoDeCampos.faltando.length > 0) {
      const recusa = recusaDeCamposObrigatorios(vereditoDeCampos.faltando, ctx.idioma);
      throw new ApiError(
        422,
        recusa.codigo,
        { faltando: vereditoDeCampos.faltando },
        ctx.requestId,
        recusa.mensagem,
      );
    }
  }

  if (input.contact_id) await contatoDaOrgOrThrow(supabase, ctx, input.contact_id);

  // ── A FATURAÇÃO DO NEGÓCIO (issue #6420, fatia 1) ─────────────────────────
  //
  // A régua é do PERFIL DO PAÍS da organização (PT valida o NIF/NIPC pelo
  // `valida` do perfil, a mesma função do contato desde a #1033). A leitura do
  // país só acontece quando o corpo menciona faturação — o caminho comum não
  // paga uma consulta a mais. Recusa com 422 e a frase do país.
  if (mencionaFaturacao(input)) {
    if (!(await faturacaoDoNegocioLigada())) {
      throw new ApiError(
        422,
        "module_disabled",
        undefined,
        ctx.requestId,
        traduzir("O módulo de faturamento do negócio está desligado.", ctx.idioma ?? "pt-BR"),
      );
    }
    const perfil = await perfilDaOrganizacao(supabase, ctx.organization_id);
    const recusa = validarFaturacaoDoNegocio(perfil, input as FaturacaoDoNegocio);
    if (recusa) {
      throw new ApiError(
        422,
        "validation_failed",
        { campo: recusa.campo },
        ctx.requestId,
        traduzir(recusa.mensagem, ctx.idioma ?? "pt-BR"),
      );
    }
  }

  // ── ONDE UM CARD NOVO ENTRA NA COLUNA (issue #3461, item 1) ────────────────
  //
  // Era `MAX + 1000`: o card nascia ABAIXO de todos os outros, e a conversa
  // iniciada no Inbox aparecia no fim da coluna. Agora ele entra ACIMA do
  // primeiro (`posicaoDeEntradaNaEtapa`, MIN − 1000) — a régua que a resposta
  // rápida já usa desde a migration 0729. A leitura continua sendo UMA linha
  // pela mesma coluna; só muda a ponta.
  const { data: primeiraRow, error: primeiraErr } = await supabase
    .from("crm_leads")
    .select("position_in_stage")
    .eq("stage_id", input.stage_id)
    .eq("organization_id", ctx.organization_id)
    // O segundo argumento EXPLÍCITO (e não o default do supabase-js): os fakes
    // `FakeQuery` das suítes de invariante leem `opts.ascending` sem guarda, e
    // um `.order(col)` de um argumento só os derruba com `Cannot read
    // properties of undefined (reading 'ascending')` — um vermelho que aparece
    // em arquivo FORA do diff e some da vista de quem revisa. `true` é o mesmo
    // que o default fazia: o primeiro card da coluna é o de MENOR posição.
    .order("position_in_stage", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (primeiraErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, primeiraErr.message);
  }
  const nextPos = posicaoDeEntradaNaEtapa(
    primeiraRow?.position_in_stage == null ? null : Number(primeiraRow.position_in_stage),
  );

  // Nascer com dono e sem owner_kind é drift silencioso (o CHECK aceita kind
  // null): o lead teria dono e sumiria do filtro e das métricas por kind.
  const semDono = {
    owner_user_id: null,
    owner_agent_id: null,
    owner_kind: null,
  } satisfies OwnerPatch;
  let donoHerdadoDescartado = false;
  let ownerPatch: OwnerPatch;
  try {
    ownerPatch = (await ownerPatchOrThrow(supabase, ctx, input)) ?? semDono;
  } catch (erro) {
    if (!(input.dono_herdado && erro instanceof ApiError && erro.status === 422)) throw erro;
    ownerPatch = semDono;
    donoHerdadoDescartado = true;
  }

  // A moeda de um lead novo é a que a ORGANIZAÇÃO declarou, não um literal.
  // `"BRL"` aqui (e o `.default("BRL")` que saiu de `createLeadSchema`) fazia
  // toda organização em peso ou dólar cadastrar lead em real: o valor certo com
  // o símbolo errado, que é o defeito que a migration 0208 já tinha consertado
  // no catálogo de produtos. Mesma função daquele conserto, pelo mesmo motivo
  // (uma leitura só, que não diverge entre caminhos de escrita).
  //
  // A leitura extra só acontece quando quem chamou NÃO mandou moeda: a REST com
  // `currency` no corpo passa direto. O import por planilha e o webhook de
  // captação NÃO mandam — mandavam `"BRL"` em duro, e o lead de uma organização
  // em euro nascia em real — e caem aqui. Ela não pode derrubar a criação:
  // `moedaDaOrganizacao` degrada para o padrão e deixa rastro (console.error +
  // Sentry) em vez de lançar.
  const currency = input.currency ?? (await moedaDaOrganizacao(supabase, ctx.organization_id));

  const serviceOrigin =
    ctx.serviceOrigin ??
    (await observeServiceOrigin(
      createAdminClient(),
      ctx.organization_id,
      input.contact_id ?? null,
    ));
  await guardServiceEffect();
  const linha = {
    organization_id: ctx.organization_id,
    pipeline_id: input.pipeline_id,
    stage_id: input.stage_id,
    title: input.title,
    description: input.description ?? null,
    contact_id: input.contact_id ?? null,
    value_cents: input.value_cents ?? null,
    // O VALOR RECORRENTE — as três colunas da fatia 1 da #3602, SEMPRE
    // nomeadas (nulas quando o negócio não tem recorrência). `value_cents`
    // acima segue sendo o valor ÚNICO: nada é somado, e é por isso que o card
    // consegue escrever "R$ 3.000 + R$ 500/mês". A coerência do trio
    // (recorrente nulo ⇒ periodicidade e duração nulas; recorrente sem
    // periodicidade ⇒ mensal) é da régua pura, a MESMA que o PATCH usa.
    ...recorrenciaParaGravar(input),
    currency,
    ...ownerPatch,
    assigned_at: ownerPatch.owner_kind === null ? null : new Date().toISOString(),
    expected_close_date: input.expected_close_date ?? null,
    // A FATURAÇÃO (issue #6420, fatia 1): destino e dados fiscais da empresa.
    // `billing_to` nulo = o próprio contato, o comportamento de sempre.
    // No clone, o que não veio no corpo é o que a origem já tinha gravado.
    billing_to: input.billing_to ?? input.faturacao_da_origem?.billing_to ?? null,
    billing_company_name:
      input.billing_company_name ?? input.faturacao_da_origem?.billing_company_name ?? null,
    billing_tax_id: input.billing_tax_id ?? input.faturacao_da_origem?.billing_tax_id ?? null,
    billing_address: input.billing_address ?? input.faturacao_da_origem?.billing_address ?? null,
    billing_address_same_as_delivery:
      input.billing_address_same_as_delivery ??
      input.faturacao_da_origem?.billing_address_same_as_delivery ??
      true,
    tags: input.tags ?? [],
    source: input.source,
    source_metadata: removerProvaMetaLeadSubmitted(input.source_metadata),
    external_id: input.external_id ?? null,
    webhook_source_id: input.webhook_source_id ?? null,
    custom_fields: input.custom_fields ?? {},
    retomado_de_lead_id: input.retomado_de_lead_id ?? null,
    status: "open",
    position_in_stage: nextPos,
    created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
  };
  const { data: lead, error: insErr } = opcoes.persistir
    ? await opcoes.persistir(linha)
    : await supabase.from("crm_leads").insert(linha).select(LEAD_COLS).single();

  const recusaNoInsert = recusaDaGuardaDoBanco(ctx, insErr);
  if (recusaNoInsert) throw recusaNoInsert;

  // ── A PERDA SEM MOTIVO NA PRÓPRIA CRIAÇÃO (issue #2743) ────────────────────
  //
  // Nascer numa etapa de perda é o ÚNICO caminho de escrita em que este
  // handler chega ao trigger `fn_validate_lost_reason_required` sem ter
  // perguntado nada: o arrasto, o move, o bulk, o encerramento e o `/lose`
  // decidem `decideMotivoDaPerda` ANTES de escrever, e aqui não há
  // `lost_reason` no corpo (`CreateLeadInput` nem o declara). O trigger levanta
  // `22023` — e sem esta linha o catch-all logo abaixo entregava 500
  // `internal_error` com a mensagem crua do banco, que o Sentry conta como
  // defeito interno (#2743, medido na prova do #2713).
  //
  // É a MESMA rede de segurança que `moveLeadHandler`, `bulk`, `encerramento`
  // e o arrasto já usam — uma pergunta, uma resposta: a recusa do banco vira
  // recusa de NEGÓCIO (422 `lost_reason_required`, frase traduzida), e um erro
  // de banco de outra classe segue intocado no 500.
  const recusaDeMotivoNoInsert = recusaDeMotivoDaPerdaPeloBanco(insErr, ctx.idioma);
  if (recusaDeMotivoNoInsert) {
    throw new ApiError(
      422,
      recusaDeMotivoNoInsert.codigo,
      undefined,
      ctx.requestId,
      recusaDeMotivoNoInsert.mensagem,
    );
  }

  if (insErr || !lead) {
    throw new ApiError(
      500,
      "internal_error",
      undefined,
      ctx.requestId,
      insErr?.message ?? traduzir("Falha ao criar lead.", ctx.idioma ?? "pt-BR"),
    );
  }

  if (donoHerdadoDescartado) {
    const leadId = (lead as { id: string }).id;
    const atividade = await emitLeadActivity(supabase, {
      organizationId: ctx.organization_id,
      leadId,
      contactId: input.contact_id ?? null,
      type: "lead_edited",
      sourceModule: "crm",
      sourceId: leadId,
      actor: ctx.actor,
      reason:
        "Nasceu sem responsável: quem cuidava do negócio de origem não atende mais nesta empresa",
      payload: { fields: ["owner_user_id", "owner_agent_id"], motivo: "dono_da_origem_inativo" },
    });
    if (!atividade.ok) {
      await registraFalhaDeAtividade(supabase, {
        organizationId: ctx.organization_id,
        leadId,
        tipo: "lead_edited",
        origem: "leads/_handler.createLeadHandler",
        erro: atividade.error,
        requestId: ctx.requestId,
      });
    }
  }

  const a = actorAuditPayload(ctx.actor);
  await createAdminClient()
    .rpc("emit_event", {
      p_event_type: "lead.created",
      p_entity_kind: "crm_lead",
      p_entity_id: (lead as { id: string }).id,
      p_payload: {
        service_origin: serviceOrigin,
        pipeline_id: (lead as { pipeline_id: string }).pipeline_id,
        stage_id: (lead as { stage_id: string }).stage_id,
        title: (lead as { title: string }).title,
      },
      p_metadata: {
        request_id: ctx.requestId,
        ...a.metadataActor,
        ...(input.via_planilha ? { via: ORIGEM_DA_PLANILHA } : {}),
      },
      p_organization_id: ctx.organization_id,
    })
    .then(({ error }) => {
      if (error) console.error("[lead.create] emit_event failed", error.message);
    });

  await audit({
    action: "lead.created",
    actorUserId: a.actorUserId,
    actorApiTokenId: ctx.actor.type === "api_token" ? ctx.actor.id : null,
    organizationId: ctx.organization_id,
    resourceType: "crm_lead",
    resourceId: (lead as { id: string }).id,
    requestId: ctx.requestId,
    metadata: {
      ...a.metadataActor,
      pipeline_id: (lead as { pipeline_id: string }).pipeline_id,
      stage_id: (lead as { stage_id: string }).stage_id,
      title: (lead as { title: string }).title,
    },
  });

  return ocultarProvaMetaNaResposta(lead as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------

export async function updateLeadHandler(
  supabase: SB,
  ctx: HandlerCtx,
  leadId: string,
  input: UpdateLeadInput,
  opcoes: { manterForaDaLista?: boolean } = {},
): Promise<Record<string, unknown>> {
  // `*` e nao lista explicita DE PROPOSITO: `camposAlterados` compara o patch
  // contra isto, e uma lista fixa faria todo campo NOVO do patch cair contra
  // `undefined` e ser marcado como alterado em toda edicao — o mesmo defeito
  // que este select conserta, reaparecendo por outra porta em seis meses.
  // ⚠️ Mesmo motivo do `getLeadHandler`: pelo MCP o client é service-role e a
  // RLS não vale. Sem este filtro, o agente de uma organização REESCREVIA o
  // negócio de outra — o teste de cross-tenant provou a escrita comparando o
  // título depois. Pior: o audit era gravado sob `existing.organization_id`,
  // ou seja, no log da VÍTIMA.
  const { data: existing, error: selErr } = await supabase
    .from("crm_leads")
    .select("*")
    .eq("organization_id", ctx.organization_id)
    .eq("id", leadId)
    .maybeSingle();

  if (selErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, selErr.message);
  }
  if (!existing) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Lead não encontrado.", ctx.idioma ?? "pt-BR"),
    );
  }

  // ── O PADRÃO (#2730) — a MESMA régua da criação, na EDIÇÃO ───────────────
  //
  // O funil é o do PRÓPRIO negócio (a linha já está em mãos), e o julgamento é
  // sobre o DIFF contra o que está gravado (`camposQueMudaram`, a mesma conta
  // da auditoria): a ficha do dossiê manda o formulário INTEIRO a cada
  // salvamento (#2814), e julgar tudo recusaria a gravação por um campo que a
  // pessoa nem tocou — o caso medido do campo escondido por `mostrar_quando`.
  // Escopo `negocio` (#2852): o valor de um campo do CONTATO mora em
  // `contacts.custom_fields`, e o padrão dele é julgado na ficha do contato.
  // `settingsDoFunil` é fail-open: funil ilegível = lista vazia = grava como hoje.
  //
  // A variável vive FORA do bloco porque a revisão por quilometragem (#4376), no
  // fim do handler, precisa dos mesmos `settings` — o funil que declara a régua
  // é o mesmo que declara os campos. Ler duas vezes seria uma consulta a mais
  // por PATCH, e a segunda leitura poderia ver outra versão do funil.
  let settingsDaEdicao: unknown;
  if (input.custom_fields && Object.keys(input.custom_fields).length > 0) {
    const alterados = camposQueMudaram(
      input.custom_fields,
      (existing as { custom_fields?: unknown }).custom_fields,
    );
    if (Object.keys(alterados).length > 0) {
      settingsDaEdicao = await settingsDoFunil(supabase, existing.pipeline_id, ctx.organization_id);
      // ── A OPÇÃO (#3508) — a mesma régua da criação, no MESMO recorte ──────
      //
      // Só o que MUDOU é julgado (ver o bloco acima), e o que casa vira o
      // `value` da opção. O que não casa: 422 aqui, e `manterForaDaLista` na
      // captação. Roda ANTES do padrão porque o padrão tem de julgar o valor que
      // será gravado, não o texto que chegou.
      const { mudados } = canonizaOpcoesDoFunil(settingsDaEdicao, alterados, ctx, opcoes);
      if (Object.keys(mudados).length > 0) {
        input = { ...input, custom_fields: { ...input.custom_fields, ...mudados } };
      }
      const recusas = recusasDePadrao(
        defsDoPadraoDoFunil(settingsDaEdicao, "negocio"),
        // O `value` canônico já aplicado é o que a próxima régua lê.
        camposQueMudaram(
          input.custom_fields,
          (existing as { custom_fields?: unknown }).custom_fields,
        ),
        testaComPrazo,
      );
      if (recusas.length > 0) throw erroDePadrao(recusas, ctx.requestId, ctx.idioma);
    }
  }

  // Reenviar o contato que o lead já tem não é ligar a um contato novo.
  if (input.contact_id && input.contact_id !== existing.contact_id) {
    await contatoDaOrgOrThrow(supabase, ctx, input.contact_id);
  }
  // ...mas o contato EFETIVO (trocado ou mantido) não pode ser pessoal: sem
  // esta linha, marcar depois de abrir o negócio deixava a edição passar pela
  // porta que já estava aberta (spec 21, etapa 12).
  await recusaPessoalNaEscrita(
    supabase,
    ctx,
    (input.contact_id ?? (existing as { contact_id?: string | null }).contact_id) as
      string | null | undefined,
  );

  // ── AS ETIQUETAS DO NEGÓCIO (#4666) ────────────────────────────────────────
  //
  // `tags` continua SUBSTITUINDO a lista inteira (contrato antigo, declarado na
  // descrição da ferramenta); `tags_adicionar`/`tags_remover` são a união e a
  // diferença sobre o que está gravado — o que o agente quase sempre quer. A
  // conta mora em `lib/leads/etiquetas-do-patch.ts`, com a MESMA régua da tela
  // (`normalizarTag` + chave larga), e precisa de `existing`: é aqui, e não no
  // zod, que a lista atual é conhecida.
  const etiquetas = etiquetasParaGravar(input, (existing as { tags?: string[] | null }).tags ?? []);

  // ── A FATURAÇÃO DO NEGÓCIO (issue #6420, fatia 1) ─────────────────────────
  //
  // O PATCH valida o ESTADO RESULTANTE, não só o recorte enviado: mandar
  // `billing_to: "company"` sozinho sobre um negócio cuja firma já está
  // gravada é válido, e mandar só uma morada fiscal nova sobre uma empresa
  // inválida continua recusado. O país sai da organização (`perfilDaOrganizacao`),
  // nunca do corpo. O `existing` veio de `select("*")`, então as colunas novas
  // estão lá.
  if (mencionaFaturacao(input)) {
    if (!(await faturacaoDoNegocioLigada())) {
      throw new ApiError(
        422,
        "module_disabled",
        undefined,
        ctx.requestId,
        traduzir("O módulo de faturamento do negócio está desligado.", ctx.idioma ?? "pt-BR"),
      );
    }
    const perfil = await perfilDaOrganizacao(supabase, ctx.organization_id);
    const atual = existing as FaturacaoDoNegocio;
    const recusa = validarFaturacaoDoNegocio(perfil, {
      billing_to: input.billing_to !== undefined ? input.billing_to : atual.billing_to,
      billing_company_name:
        input.billing_company_name !== undefined
          ? input.billing_company_name
          : atual.billing_company_name,
      billing_tax_id: input.billing_tax_id !== undefined ? input.billing_tax_id : atual.billing_tax_id,
      billing_address:
        input.billing_address !== undefined ? input.billing_address : atual.billing_address,
      billing_address_same_as_delivery:
        input.billing_address_same_as_delivery !== undefined
          ? input.billing_address_same_as_delivery
          : (atual.billing_address_same_as_delivery ?? undefined),
    });
    if (recusa) {
      throw new ApiError(
        422,
        "validation_failed",
        { campo: recusa.campo },
        ctx.requestId,
        traduzir(recusa.mensagem, ctx.idioma ?? "pt-BR"),
      );
    }
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.title !== undefined) patch.title = input.title;
  if (input.description !== undefined) patch.description = input.description;
  if (input.contact_id !== undefined) patch.contact_id = input.contact_id;
  // Com venda registrada (`valor_pelas_vendas = true`), `value_cents` é derivado
  // pelo gatilho das vendas (migration 9450) e não pode ser sobrescrito por
  // PATCH/MCP/API. Ignorar preserva o restante da edição (ex.: ficha aberta
  // antes da venda ser registrada).
  if (
    input.value_cents !== undefined &&
    !(existing as { valor_pelas_vendas?: boolean }).valor_pelas_vendas
  ) {
    patch.value_cents = input.value_cents;
  }
  // O RECORRENTE SÓ É TOCADO quando a requisição o menciona (fatia 1 da #3602):
  // um PATCH de título que carimbasse `null` nas três apagaria a mensalidade do
  // negócio em silêncio. E, tocado, vai o TRIO coerente — mandar só
  // `recurring_months` deixaria duração sem mensalidade no banco.
  if (mencionaRecorrencia(input)) {
    // A chave ausente vale o que a linha JÁ tem: o MCP e a REST mandam só o que
    // mudou, e "a duração agora é 24" não pode apagar a mensalidade gravada.
    const atual = existing as RecorrenciaNoPatch;
    const valorDe = <K extends keyof RecorrenciaNoPatch>(k: K) =>
      input[k] !== undefined ? input[k] : atual[k];
    Object.assign(
      patch,
      recorrenciaParaGravar({
        recurring_value_cents: valorDe("recurring_value_cents"),
        recurring_period: valorDe("recurring_period"),
        recurring_months: valorDe("recurring_months"),
      }),
    );
  }
  if (input.currency !== undefined) patch.currency = input.currency;
  // Dono do negócio (0070): regra em lib/leads/owner-patch.ts, compartilhada
  // com create, bulk e MCP. owner_kind é DERIVADO — nunca lido do body.
  const ownerPatch = await ownerPatchOrThrow(
    supabase,
    ctx,
    input,
    (existing.owner_user_id as string | null) ?? null,
  );
  if (ownerPatch) {
    Object.assign(patch, ownerPatch);
    if (ownerPatch.owner_user_id !== null || ownerPatch.owner_agent_id !== null) {
      patch.assigned_at = new Date().toISOString();
    }
  }
  if (input.expected_close_date !== undefined) {
    patch.expected_close_date = input.expected_close_date;
  }
  // A FATURAÇÃO (issue #6420, fatia 1): cada campo só é tocado quando o corpo
  // o menciona — um PATCH de título não pode zerar a faturação gravada.
  if (input.billing_to !== undefined) patch.billing_to = input.billing_to;
  if (input.billing_company_name !== undefined) patch.billing_company_name = input.billing_company_name;
  if (input.billing_tax_id !== undefined) patch.billing_tax_id = input.billing_tax_id;
  if (input.billing_address !== undefined) patch.billing_address = input.billing_address;
  if (input.billing_address_same_as_delivery !== undefined) {
    patch.billing_address_same_as_delivery = input.billing_address_same_as_delivery;
  }
  if (etiquetas !== undefined) patch.tags = etiquetas;
  // ⛔ `custom_fields` NÃO ENTRA NO `patch`, e a ausência é o conserto.
  //
  // Isto era `patch.custom_fields = { ...prev, ...input.custom_fields }`, com
  // `prev` vindo do SELECT lá de cima. Duas escritas simultâneas com chaves
  // DIFERENTES perdiam uma: a segunda lia `prev` antes de a primeira gravar e
  // sobrescrevia a coluna inteira com a versão velha mais a chave dela. Sem
  // erro, sem log, o dado some.
  //
  // O PostgREST não sabe dizer `custom_fields = custom_fields || $1` — só sabe
  // mandar um valor pronto, que é justamente o valor calculado da leitura
  // velha. Então o merge foi para onde a trava de linha existe: a migration
  // 0502 (`fn_lead_anotar_campos`), chamada LOGO APÓS o `update` abaixo.
  //
  // ⚠️ POR QUE DEPOIS, E NÃO ANTES: o `update` é quem prova que o lead existe e
  // é desta organização (o 404). Anotar antes gravaria campo num lead que a
  // requisição ainda vai recusar.
  //
  // O que a auditoria vai comparar (ver `camposDaAuditoria` mais abaixo) é o
  // merge LOCAL, só para saber se esta requisição mudou algum campo. Ele nunca
  // é gravado.

  // O filtro entra AQUI TAMBÉM, e não só no SELECT acima: entre ler e escrever
  // há uma janela, e defesa que depende de uma leitura anterior é defesa que
  // some quando alguém reordena o código.
  const tagServiceOrigin =
    etiquetas !== undefined
      ? (ctx.serviceOrigin ??
        (await observeServiceOrigin(
          createAdminClient(),
          ctx.organization_id,
          input.contact_id ?? existing.contact_id,
        )))
      : null;
  await guardServiceEffect();
  // Doc 301 = B: a troca de responsável vira `lead.assigned` pelo GATILHO, e o
  // gatilho só vê a marca do assistido pelo cabeçalho (`escritaComMarca`).
  const { data: updated, error: updErr } = await escritaComMarca(
    supabase
      .from("crm_leads")
      .update(patch)
      .eq("organization_id", ctx.organization_id)
      .eq("id", leadId)
      .select(LEAD_COLS),
    ctx.actor,
  ).maybeSingle();

  const recusaNoUpdate = recusaDaGuardaDoBanco(ctx, updErr);
  if (recusaNoUpdate) throw recusaNoUpdate;
  if (updErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, updErr.message);
  }
  if (!updated) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Lead não encontrado.", ctx.idioma ?? "pt-BR"),
    );
  }

  // O MERGE ATÔMICO. `updated` já provou que o lead existe e é da organização,
  // e `ctx.organization_id` vem de fonte confiável — nunca do body. A função
  // roda com a chave de serviço (é a única a ter EXECUTE), então o filtro de
  // organização é o argumento `p_org`.
  if (input.custom_fields !== undefined) {
    const { data: mesclados, error: anotarErr } = await createAdminClient().rpc(
      "fn_lead_anotar_campos",
      { p_org: ctx.organization_id, p_lead: leadId, p_campos: input.custom_fields },
    );
    if (anotarErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, anotarErr.message);
    }
    // A resposta é o que EXISTE no banco, não o que esta requisição mandou: sob
    // concorrência as duas coisas diferem, e é a do banco que vale.
    const camposMesclados = (mesclados as Record<string, unknown> | null) ?? {};
    (updated as Record<string, unknown>).custom_fields = camposMesclados;

    // ── A REVISÃO POR QUILOMETRAGEM (#4376) ────────────────────────────────
    //
    // O km que chegou pelo card (tela, API, MCP, webhook de entrada) vira a
    // DATA PREVISTA da próxima revisão, gravada pelo mesmo `fn_lead_anotar_campos`
    // — e o gatilho `lead.date_field_due` (#989) rearma sozinho porque a chave
    // de disparo leva o valor da data (#1540).
    //
    // Roda DEPOIS da escrita do km, e só quando o funil declarou a régua
    // (`pipelines.settings.revisao_por_km`) E a instalação ligou o módulo
    // opcional `revisao_por_km` — o portão mora dentro do módulo
    // (`lib/revisao-por-km/no-card.ts`), não aqui. A conta em si mora em
    // `lib/revisao-por-km/conta.ts`; aqui é só a porta, no fuso da organização.
    // Falha aqui NÃO derruba o PATCH: o km já está gravado, e a projeção é
    // consequência — o log diz que ela não saiu.
    if (settingsDaEdicao !== undefined) {
      try {
        const settingsDaLoja =
          settingsDaEdicao !== null &&
          typeof settingsDaEdicao === "object" &&
          !Array.isArray(settingsDaEdicao)
            ? (settingsDaEdicao as Record<string, unknown>)
            : null;
        const armacao = await armarProximaRevisaoNoCard({
          settings: settingsDaLoja,
          camposAnteriores:
            existing.custom_fields &&
            typeof existing.custom_fields === "object" &&
            !Array.isArray(existing.custom_fields)
              ? (existing.custom_fields as Record<string, unknown>)
              : {},
          campos: camposMesclados,
          portas: {
            fusoDaOrganizacao: async () => {
              const { data } = await createAdminClient()
                .from("organizations")
                .select("timezone")
                .eq("id", ctx.organization_id)
                .maybeSingle();
              return (data as { timezone?: string | null } | null)?.timezone ?? null;
            },
            gravarCampos: async (campos) => {
              const { data, error } = await createAdminClient().rpc("fn_lead_anotar_campos", {
                p_org: ctx.organization_id,
                p_lead: leadId,
                p_campos: campos,
              });
              if (error) return false;
              return data !== null && data !== undefined;
            },
          },
        });
        if (armacao.status === "falhou") {
          logger.warn("[leads.update] revisão por km não foi armada", {
            organization_id: ctx.organization_id,
            lead_id: leadId,
            motivo: armacao.motivo,
            detalhe: armacao.detalhe,
          });
        }
      } catch (erro) {
        logger.warn("[leads.update] revisão por km falhou", {
          organization_id: ctx.organization_id,
          lead_id: leadId,
          error: erro instanceof Error ? erro.message : String(erro),
        });
      }
    }
  }

  const a = actorAuditPayload(ctx.actor);
  // O QUE MUDOU, nao o que foi enviado: o formulario do dossie manda o form
  // inteiro a cada salvamento, entao `Object.keys(input)` acusava cinco campos
  // quando a pessoa mexeu em um. Detalhe em lib/leads/campos-alterados.ts.
  //
  // `custom_fields` entra por fora porque não passou pelo `patch`: quem mescla é
  // o banco. Sem esta linha, anotar um campo do funil não deixaria rastro na
  // auditoria nem na timeline — invisível é pior que errado. A pergunta é a
  // mesma de antes ("esta requisição mudou algum campo?"), respondida contra o
  // que ESTA requisição leu (`existing`) e não contra o que outra escrita
  // concorrente gravou: senão a chave do vizinho apareceria como minha.
  // ⛔ `patch` NÃO é tocado: já foi enviado ao banco, e escrever nele depois é
  // confundir "o que pedi" com "o que ficou".
  const camposDaAuditoria: Record<string, unknown> = { ...patch };
  if (input.custom_fields !== undefined) {
    const anteriores =
      existing.custom_fields &&
      typeof existing.custom_fields === "object" &&
      !Array.isArray(existing.custom_fields)
        ? (existing.custom_fields as Record<string, unknown>)
        : {};
    camposDaAuditoria.custom_fields = { ...anteriores, ...input.custom_fields };
  }
  const fields = camposAlterados(camposDaAuditoria, existing as Record<string, unknown>);

  // A EDIÇÃO HUMANA ENTRA NA TIMELINE (wave 6). Antes disto, mexer num campo
  // era invisível: a IA deixava rastro e o humano não — meia continuidade
  // vendida como continuidade, e o dossiê mostraria só metade da vida do lead.
  //
  // O `reason` carrega QUAIS campos mudaram porque "dados alterados" sozinho
  // não muda o que ninguém faz a seguir; saber que mudou o VALOR é diferente de
  // saber que mudou a descrição. Os nomes vão em português — o que a pessoa lê
  // não pode ser o vocabulário da coluna.
  // Salvar sem mexer em nada NAO e um acontecimento. Sem esta guarda, abrir o
  // dossie e clicar Salvar geraria "Dados do negocio alterados" com a lista
  // vazia — ruido na timeline exatamente na superficie que promete contar a
  // vida do negocio.
  const atividadeEdicao =
    fields.length === 0
      ? { ok: true as const }
      : await emitLeadActivity(supabase, {
          organizationId: existing.organization_id,
          leadId,
          contactId: (updated as { contact_id?: string | null }).contact_id ?? null,
          type: "lead_edited",
          sourceModule: "crm",
          sourceId: leadId,
          actor: ctx.actor,
          // ⚠️ O REASON NOMEIA OS CAMPOS, NUNCA OS VALORES. Se você veio aqui para
          // deixar a timeline "mais informativa" pondo o antes-e-depois — pare: neste
          // produto o TÍTULO É O NOME DO CLIENTE ("Carlos — Clínica Vida Odonto"), e
          // `custom_fields` é dado arbitrário do tenant, sem limite conhecido. O
          // reason é RENDERIZADO NA TELA e vai junto em captura, exportação e ticket
          // de suporte; o §9 proíbe PII nova em log, reason ou evidence.
          //
          // O VALOR DO TÍTULO, DA DESCRIÇÃO, DAS TAGS E DE `custom_fields` NÃO é
          // guardado em lugar nenhum — nem aqui, nem no `api_audit_log`. Pôr essa
          // PII lá ficaria fora do alcance da proteção: o audit é append-only
          // (migration 0258) e a anonimização da LGPD (lib/lgpd/cascata.ts) não o
          // reescreve — a cascata só insere a linha `lgpd.redact_executed`
          // (migration 0019, passo 8). O que sobra é o expurgo por retenção (L-10:
          // 5 anos, migration 0167).
          //
          // ANTES-E-DEPOIS SÓ DOS CAMPOS TIPADOS SEM PII vai para o audit desde a
          // #1755: `value_cents`, `currency`, `owner_user_id`, `owner_agent_id` e
          // `expected_close_date`, pela lista branca de `lib/leads/valores-audit.ts`
          // — o mesmo par `{ antes, depois }` que `ai.budget_limit_changed` já grava
          // e a ida e volta que `lead.moved` já grava em
          // `from_stage_id`/`to_stage_id`.
          //
          // NÃO confunda com a atividade de autorização vencida (wave 4), que mostra
          // antes-e-depois DE PROPÓSITO: lá o texto é a proposta do PRÓPRIO AGENTE,
          // escrita por máquina. A origem do texto é que decide, não a forma da frase.
          reason: `Alterou ${listaLegivel(fields)}`,
          payload: { fields },
        });
  if (!atividadeEdicao.ok) {
    // Rastro de mutação já ocorrida: falha BAIXO, mas contada (ver
    // lib/leads/activity-write-failure.ts).
    await registraFalhaDeAtividade(supabase, {
      organizationId: existing.organization_id,
      leadId,
      tipo: "lead_edited",
      origem: "leads/_handler.updateLeadHandler",
      erro: atividadeEdicao.error,
      requestId: ctx.requestId,
    });
  }

  // A mesma guarda da timeline, agora também no barramento: desde a #1749 o
  // `lead.updated` é gatilho de automação, e clicar Salvar sem mexer em nada
  // dispararia toda regra "quando um negócio for alterado" sem condição.
  if (fields.length > 0) {
    await supabase
      .rpc("emit_event", {
        p_event_type: "lead.updated",
        p_entity_kind: "crm_lead",
        p_entity_id: leadId,
        p_payload: { fields },
        p_metadata: { request_id: ctx.requestId, ...a.metadataActor },
        p_organization_id: existing.organization_id,
      })
      .then(({ error }) => {
        if (error) console.error("[lead.update] emit_event failed", error.message);
      });
  }

  if (etiquetas !== undefined) {
    const prevTags = (existing as { tags?: string[] | null }).tags ?? [];
    // A comparação é pela chave LARGA (sem caixa, sem acento) — a mesma da tela
    // e do filtro: a etiqueta que casa com uma já gravada não é etiqueta NOVA,
    // e anunciá-la como ganha faria a automação disparar duas vezes pelo mesmo
    // marcador (#4666).
    const jaTinha = new Set(prevTags.map(chaveDeComparacaoDeEtiqueta));
    const addedTags = etiquetas.filter((t) => !jaTinha.has(chaveDeComparacaoDeEtiqueta(t)));
    if (addedTags.length) {
      await createAdminClient()
        .rpc("emit_event", {
          p_event_type: "lead.tag_added",
          p_entity_kind: "crm_lead",
          p_entity_id: leadId,
          p_payload: { added_tags: addedTags, tags: etiquetas, service_origin: tagServiceOrigin },
          p_metadata: { request_id: ctx.requestId, ...a.metadataActor },
          p_organization_id: existing.organization_id,
        })
        .then(({ error }) => {
          if (error) console.error("[lead.update] emit_event failed", error.message);
        });
    }
  }

  // ── A ÚLTIMA LEITURA VEM DEPOIS DA ÚLTIMA ESCRITA (issue #916) ─────────────
  //
  // O mesmo defeito do `moveLeadHandler`, no PATCH do dossiê: `updated` é o
  // retorno do UPDATE, e a atividade `lead_edited` gravada acima está na lista
  // positiva de `fn_update_last_activity_at` (supabase/baseline.sql) — o gatilho
  // faz `update crm_leads` numa transação POSTERIOR, e `fn_set_updated_at` troca
  // o `updated_at` de novo. Devolver `updated` entregava ao quadro um carimbo
  // que a própria edição já invalidou: `useEditLead` o grava no cache, e o
  // arrasto seguinte levava 409 mesmo com o conserto do cliente.
  const { data: fresh } = await supabase
    .from("crm_leads")
    .select(LEAD_COLS)
    .eq("organization_id", ctx.organization_id)
    .eq("id", leadId)
    .maybeSingle();

  // ANTES E DEPOIS DOS CAMPOS TIPADOS, NÃO DO TEXTO (issue #1755).
  //
  // A lista branca mora em lib/leads/valores-audit.ts, junto com a medição de
  // por que é branca (audit append-only que a cascata da LGPD não reescreve).
  // Título, descrição, tags e `custom_fields` ficam de fora por construção —
  // `fields`, com os NOMES, continua dizendo que eles mudaram.
  const valores = valoresAntesDepois(
    camposDaAuditoria,
    existing as Record<string, unknown>,
    fields,
  );

  await audit({
    action: "lead.updated",
    actorUserId: a.actorUserId,
    actorApiTokenId: ctx.actor.type === "api_token" ? ctx.actor.id : null,
    organizationId: existing.organization_id,
    resourceType: "crm_lead",
    resourceId: leadId,
    requestId: ctx.requestId,
    metadata: {
      ...a.metadataActor,
      fields,
      // Omitido quando vazio: editar SÓ texto grava a mesma linha de antes.
      ...(Object.keys(valores).length > 0 ? { valores } : {}),
    },
  });

  return ocultarProvaMetaNaResposta((fresh ?? updated) as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// move (within same pipeline) — extraido para reuso pelo MCP (S-13.04)
// ---------------------------------------------------------------------------

export interface MoveLeadAdminInput {
  to_stage_id: string;
  /** Posição fracionária opcional. Sem ela: outra etapa entra no TOPO (min − 1000, #3461); a mesma etapa vai para o fim (max + 1000). */
  position_in_stage?: number;
  reason?: string;
  /**
   * O motivo da perda, quando a etapa de destino é de perda (issue #917).
   *
   * ⚠️ NÃO é o mesmo `reason` de cima, e por isso são dois campos: `reason` é a
   * nota humana que entra na timeline ("cliente achou caro"), texto livre; este é
   * o `crm_leads.lost_reason`, que o banco confere contra o vocabulário do funil
   * (canônico + `settings.lost_reasons` do pipeline). Um valor de texto livre aqui
   * não é recusado por esta função — é recusado pelo trigger, e a rota devolve a
   * recusa de negócio (`recusaDeMotivoDaPerdaPeloBanco`). Quem decide se há de
   * exigir ou não é `lib/leads/motivo-da-perda.ts`, o mesmo dos outros caminhos.
   */
  lost_reason?: string | null;
  /**
   * O motivo do ganho, quando a etapa de destino fecha o negócio como ganho
   * (issue #1536) — espelho do `lost_reason`, mesma disciplina de escrita.
   */
  won_reason?: string | null;
  /**
   * O que quem decidiu viu: se o negócio já não está assim, nada é escrito e a
   * resposta é 409. Ausentes, vale só a corrida entre a leitura e a escrita.
   */
  expected_updated_at?: string;
  expected_stage_id?: string;
}

export async function moveLeadHandler(
  supabase: SB,
  ctx: HandlerCtx,
  leadId: string,
  input: MoveLeadAdminInput,
): Promise<Record<string, unknown>> {
  const { data: lead, error: selErr } = await supabase
    .from("crm_leads")
    .select("*")
    .eq("id", leadId)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();

  if (selErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, selErr.message);
  }
  if (!lead || lead.organization_id !== ctx.organization_id) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Lead não encontrado.", ctx.idioma ?? "pt-BR"),
    );
  }
  if (input.expected_stage_id !== undefined && input.expected_stage_id !== lead.stage_id) {
    throw new ApiError(
      409,
      "lead_stage_changed_concurrent",
      undefined,
      ctx.requestId,
      traduzir("Lead foi modificado concorrentemente.", ctx.idioma ?? "pt-BR"),
    );
  }
  // Mover negócio de pessoal é escrita para fora da operação (spec 21, etapa 12).
  await recusaPessoalNaEscrita(supabase, ctx, (lead as { contact_id?: string | null }).contact_id);

  const { data: stage, error: stageErr } = await supabase
    .from("crm_stages")
    .select("id, pipeline_id, organization_id, name, is_lost, is_won")
    .eq("id", input.to_stage_id)
    .maybeSingle();
  if (stageErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, stageErr.message);
  }
  if (!stage || stage.organization_id !== ctx.organization_id) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Stage não encontrado.", ctx.idioma ?? "pt-BR"),
    );
  }
  if (stage.pipeline_id !== lead.pipeline_id) {
    throw new ApiError(
      422,
      "pipeline_immutable_use_clone",
      { use: "/api/v1/leads/{id}/clone" },
      ctx.requestId,
      traduzir(RECUSA_DE_TROCA_DE_FUNIL, ctx.idioma ?? "pt-BR"),
    );
  }

  // ── RETOMAR COMO NOVO NEGÓCIO (issue #1538) ────────────────────────────────
  //
  // Este handler é o escritor de etapa de TODO cliente que não é o board: IA,
  // lote (`create_or_move_lead`), automações e a tool MCP
  // `crm_move_lead_stage`. Nenhum deles pode reabrir um negócio encerrado num
  // funil `novo_negocio` — a mesma pergunta e a MESMA função da rota de arrasto,
  // porque duas réguas para a mesma regra é como o defeito nasce.
  // Vem ANTES da régua de campos, como no arrasto: um encerrado que não reabre
  // não tem campo de etapa a pedir.
  const settings = await settingsDoFunil(supabase, lead.pipeline_id, ctx.organization_id);
  {
    const recusa = recusaReabertura({
      modo: modoDeReabertura(settings),
      statusAtual: (lead as { status?: string }).status,
      etapaDestino: stage,
      idioma: ctx.idioma,
    });
    if (recusa) {
      throw new ApiError(
        409,
        recusa.codigo,
        { use: "/api/v1/leads/{id}/retomar", lead_id: leadId },
        ctx.requestId,
        recusa.mensagem,
      );
    }
  }

  let position = input.position_in_stage;
  if (position === undefined) {
    // ── SEM POSIÇÃO: A ENTRADA VAI PARA O TOPO (issue #3461, item 1) ────────
    //
    // Este é o caminho de quem move etapa SEM passar pelo quadro — a tool MCP
    // `crm_move_lead_stage`, a ação `create_or_move_lead` e o espelho de etapa
    // do agente. Era `MAX + 1000` (fim da coluna) e é por isso que a conversa
    // transferida pelo Inbox aparecia no fim. Agora a etapa de DESTINO manda o
    // primeiro card, e a entrada fica acima dele.
    //
    // A MESMA ETAPA fica de fora de propósito: mover para onde o card já está
    // é reordenação sem alvo — não há "chegada" a homenagear, e mandá-lo ao
    // topo transformaria um reordenar em "pular para o começo". Continua no
    // fim, como era.
    const mesmaEtapaJa = stage.id === lead.stage_id;
    const { data: ponta } = await supabase
      .from("crm_leads")
      .select("position_in_stage")
      .eq("stage_id", input.to_stage_id)
      .eq("organization_id", ctx.organization_id)
      .order("position_in_stage", { ascending: mesmaEtapaJa ? false : true })
      .limit(1)
      .maybeSingle();
    const valorDaPonta = ponta?.position_in_stage == null ? null : Number(ponta.position_in_stage);
    position = mesmaEtapaJa
      ? valorDaPonta == null
        ? 1000
        : valorDaPonta + 1000
      : posicaoDeEntradaNaEtapa(valorDaPonta);
  }

  // ── A MESMA ETAPA É REORDENAÇÃO, NÃO ENTRADA ────────────────────────────────
  //
  // O negócio que já está NA etapa de destino não está ENTRANDO nela: mover para
  // onde ele já está só troca a posição. A rota do quadro compara o destino com
  // `lead.stage_id` antes da régua e pula a régua por isso; aqui a comparação
  // faltava, e este handler é o escritor de etapa de tudo que NÃO é o quadro (o
  // MCP `crm_move_lead_stage`, a ação `create_or_move_lead`) — reordenar numa
  // coluna exigente devolvia a frase de campos faltando e a execução aparecia
  // como failed na aba Atividade.
  //
  // Fora da régua, e não dentro dela: `campos-exigidos.ts` segue sem saber o que
  // é "mesma etapa" — quem sabe é quem lê a etapa atual ao lado do destino.
  const mesmaEtapa = stage.id === lead.stage_id;

  // ── OS CAMPOS OBRIGATÓRIOS (issue #1536) ────────────────────────────────────
  //
  // Este handler é o escritor de etapa de TODOS os clientes que não são o board
  // (MCP `crm_move_lead_stage`, ações de automação), então a régua é a MESMA do
  // arrasto, decidida pela MESMA função: o que falta vira 422 com
  // `details.faltando`, e a tool do MCP devolve a frase ao modelo — que pergunta
  // ao cliente ou passa para o humano, em vez de mover calado.
  const vereditoDeCampos = mesmaEtapa
    ? { faltando: [] }
    : validaCamposExigidos({
        lead: lead as Record<string, unknown>,
        settingsDoFunil: settings,
        camposComAnexo: await camposComAnexo(supabase, settings, ctx.organization_id, leadId),
        destino: {
          stageId: stage.id,
          desfecho: stage.is_won ? "won" : stage.is_lost ? "lost" : null,
        },
        motivoDeGanho: input.won_reason ?? null,
      });
  if (vereditoDeCampos.faltando.length > 0) {
    const recusa = recusaDeCamposObrigatorios(vereditoDeCampos.faltando, ctx.idioma);
    throw new ApiError(
      422,
      recusa.codigo,
      { faltando: vereditoDeCampos.faltando },
      ctx.requestId,
      recusa.mensagem,
    );
  }
  if (stage.is_won) {
    const recusaGanho = recusaDeMotivoDoGanho({
      motivo: input.won_reason,
      settingsDoFunil: settings,
      idioma: ctx.idioma,
    });
    if (recusaGanho) {
      throw new ApiError(422, recusaGanho.codigo, undefined, ctx.requestId, recusaGanho.mensagem);
    }
  }

  // ── O MOTIVO DA PERDA (issue #917) ──────────────────────────────────────────
  //
  // Este handler é o escritor de etapa de TODOS os clientes que não são o board
  // (MCP `crm_move_lead_stage`, ações de automação), e a regra é a mesma do
  // arrasto: etapa de perda exige motivo, e o motivo sai na mesma escrita.
  const veredito = decideMotivoDaPerda({
    etapaDeDestino: stage,
    motivo: input.lost_reason,
    motivoAtual: (lead as { lost_reason?: string | null }).lost_reason ?? null,
    statusAtual: (lead as { status?: string }).status ?? null,
    idioma: ctx.idioma,
  });
  if (!veredito.ok) {
    throw new ApiError(422, veredito.codigo, undefined, ctx.requestId, veredito.mensagem);
  }

  const serviceOrigin =
    ctx.serviceOrigin ??
    (await observeServiceOrigin(createAdminClient(), ctx.organization_id, lead.contact_id));
  const nowIso = new Date().toISOString();
  await guardServiceEffect();
  // Doc 301 = B: etapa de ganho/perda vira `lead.won`/`lead.lost` pelo GATILHO,
  // e o gatilho só vê a marca do assistido pelo cabeçalho (`escritaComMarca`).
  const { data: updated, error: updErr } = await escritaComMarca(
    supabase
      .from("crm_leads")
      .update({
        stage_id: input.to_stage_id,
        position_in_stage: position,
        updated_at: nowIso,
        ...veredito.patch,
        ...(stage.is_won && input.won_reason?.trim()
          ? { won_reason: input.won_reason.trim() }
          : {}),
      })
      .eq("id", leadId)
      .eq("organization_id", ctx.organization_id)
      // Quem compara é o banco: a coluna guarda microssegundos, o texto do chamador pode vir em outro fuso.
      .eq("updated_at", input.expected_updated_at ?? lead.updated_at)
      .select("*"),
    ctx.actor,
  ).maybeSingle();

  if (updErr) {
    // Rede de segurança (#917) — mesma da rota de arrasto: recusa do banco por
    // motivo da perda vira recusa de negócio, nunca 500.
    const recusa = recusaDeMotivoDaPerdaPeloBanco(updErr, ctx.idioma);
    if (recusa) {
      throw new ApiError(422, recusa.codigo, undefined, ctx.requestId, recusa.mensagem);
    }
    // Reabrir/mover a cópia quando o negócio já tem outra aberta no funil (#5281).
    const copiaAberta = recusaDeCopiaAbertaPeloBanco(updErr, ctx.idioma);
    if (copiaAberta) {
      throw new ApiError(409, copiaAberta.codigo, undefined, ctx.requestId, copiaAberta.mensagem);
    }
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, updErr.message);
  }
  if (!updated) {
    throw new ApiError(
      409,
      "lead_stage_changed_concurrent",
      undefined,
      ctx.requestId,
      traduzir("Lead foi modificado concorrentemente.", ctx.idioma ?? "pt-BR"),
    );
  }

  // ── O FINANCEIRO DO FECHO (#3602, fatias 3 e 4) ────────────────────────────
  //
  // Ganhar com `recurring_value_cents` declarado cria o molde da receita
  // mensal (`recurring_entries`) ligado a este negócio; perder desativa o molde
  // DELE. Sem isto, a recorrência do card era só um número na tela: o cron que
  // gera as contas a receber nunca ficava sabendo dela, e quem vendia "setup +
  // mensalidade" continuava lançando a mensalidade à mão — até esquecer.
  //
  // ── Por que AQUI, e não só na rota do quadro ──────────────────────────────
  //
  // Este handler é o escritor de etapa de tudo que NÃO é o arrasto (MCP
  // `crm_move_lead_stage`, ações de automação, IA). O arrasto, o botão
  // Ganhar/Perder e o lote entram pela MESMA função do cerco
  // (`lib/financeiro/recorrencia-do-fecho`), que guarda o "nunca derrubar o
  // movimento" numa cópia só — fatia 5 da #3602.
  //
  // ── Falha BAIXA ───────────────────────────────────────────────────────────
  //
  // O card já moveu. Um financeiro que não nasceu vira log e um molde que
  // alguém cria à mão; derrubar o fecho do negócio por causa dele seria pior.
  // O `moveARecorrenciaNoFecho` não lança e loga cada desfecho de erro.
  if (!mesmaEtapa && (stage.is_won || stage.is_lost)) {
    await moveARecorrenciaNoFecho({
      organizationId: lead.organization_id,
      leadId,
      pipelineId: lead.pipeline_id,
      etapa: { is_won: stage.is_won === true, is_lost: stage.is_lost === true },
      valorRecorrente:
        (lead as { recurring_value_cents?: number | string | null }).recurring_value_cents ?? null,
      // A duração do contrato veio com a fatia 3/4 (`crm_leads.recurring_months`)
      // e continua sendo passada: o cerco da fatia 5 só mudou QUEM chama, não a
      // regra do molde.
      meses: (lead as { recurring_months?: number | null }).recurring_months ?? null,
      criadoEm: (lead as { created_at?: string | null }).created_at ?? null,
      userId: ctx.actor.type === "user" ? ctx.actor.id : null,
      origem: "leads/_handler.moveLeadHandler",
      requestId: ctx.requestId,
    });
  }

  const a = actorAuditPayload(ctx.actor);
  await createAdminClient()
    .rpc("emit_event", {
      p_event_type: "lead.stage_changed",
      p_entity_kind: "crm_lead",
      p_entity_id: leadId,
      p_payload: {
        service_origin: serviceOrigin,
        pipeline_id: lead.pipeline_id,
        from_stage_id: lead.stage_id,
        to_stage_id: input.to_stage_id,
        position_in_stage: position,
        // `updated` é o retorno do próprio UPDATE, e `trg_crm_lead_close_on_stage`
        // é BEFORE (baseline.sql): o `status` que o gatilho escreveu já está
        // aqui. Ler a releitura do fim seria amarrar este evento à ordem dela.
        status: (updated as { status: string }).status,
      },
      p_metadata: { request_id: ctx.requestId, ...a.metadataActor },
      p_organization_id: lead.organization_id,
    })
    .then(({ error }) => {
      if (error) console.error("[lead.move] emit_event failed", error.message);
    });

  // Wave 3 (CORE 2): a mudança de estágio entra no barramento da vida do lead.
  // É mudança de ESTADO do negócio — passa no teste "isto muda o que alguém
  // faria a seguir?". O nome do estágio de origem sai de crm_stages para o
  // reason ser legível ("Movido de Avaliação para Proposta enviada") em vez de
  // dois UUIDs.
  const { data: fromStage } = await supabase
    .from("crm_stages")
    .select("name")
    .eq("id", lead.stage_id)
    .maybeSingle();

  const atividade = await emitLeadActivity(supabase, {
    organizationId: lead.organization_id,
    leadId,
    contactId: (lead as { contact_id: string | null }).contact_id,
    type: "stage_changed",
    sourceModule: "crm",
    sourceId: leadId,
    actor: ctx.actor,
    reason: input.reason
      ? `${stageChangeReason(fromStage?.name ?? null, stage.name)} — ${input.reason}`
      : stageChangeReason(fromStage?.name ?? null, stage.name),
    payload: {
      from_stage_id: lead.stage_id,
      to_stage_id: input.to_stage_id,
      pipeline_id: lead.pipeline_id,
    },
  });
  // ── O LAÇO (spec 17 passo 5) ──────────────────────────────────────────────
  //
  // Um humano mover um card que a IA moveu por último é o retorno que fecha o
  // ciclo: sem isto o produto tem caminho e não tem aprendizado — a IA erra
  // igual amanhã, e alguém corrige de novo, para sempre e em silêncio.
  //
  // Só para ator HUMANO: a IA reorganizando o próprio trabalho não é correção.
  if (ctx.actor.type === "user") {
    try {
      const { data: historico } = await supabase
        .from("crm_lead_activities")
        .select("actor_kind, actor_agent_id, payload, performed_at")
        .eq("organization_id", lead.organization_id)
        .eq("lead_id", leadId)
        .eq("type", "stage_changed")
        .order("performed_at", { ascending: false })
        .limit(5);

      const anteriores = (
        (historico ?? []) as Array<{
          actor_kind: string | null;
          actor_agent_id: string | null;
          payload: { from_stage_id?: string; to_stage_id?: string } | null;
          performed_at: string;
        }>
      )
        // A atividade que ACABOU de ser emitida está aqui: descartá-la é o que
        // impede o movimento de se comparar consigo mesmo e virar "correção".
        .filter((h) => h.performed_at < new Date(Date.now() - 500).toISOString())
        .map((h) => ({
          actorKind: h.actor_kind,
          fromStageId: h.payload?.from_stage_id ?? null,
          toStageId: h.payload?.to_stage_id ?? null,
          performedAt: h.performed_at,
          agentId: h.actor_agent_id,
        }));

      const veredito = ehCorrecaoDeMovimentoDaIa({
        anteriores,
        deEtapa: lead.stage_id,
        paraEtapa: input.to_stage_id,
      });

      if (veredito.ehCorrecao) {
        await emitLeadActivity(supabase, {
          organizationId: lead.organization_id,
          leadId,
          contactId: (lead as { contact_id: string | null }).contact_id,
          type: "agent_move_corrected",
          sourceModule: "crm",
          sourceId: leadId,
          actor: ctx.actor,
          reason:
            veredito.tipo === "devolucao"
              ? "Uma pessoa devolveu o negócio para onde ele estava antes do assistente"
              : "Uma pessoa levou o negócio para outra etapa, diferente da que o assistente escolheu",
          payload: {
            tipo: veredito.tipo,
            // A etapa da IA é o dado do agregado: é ela que aparece em "o
            // assistente está mandando gente para X cedo demais".
            etapa_da_ia: veredito.etapaDaIa,
            etapa_do_humano: veredito.etapaDoHumano,
            agent_id: veredito.agentId,
            pipeline_id: lead.pipeline_id,
          },
        });
      }
    } catch {
      // O laço NUNCA derruba a movimentação: o card já moveu, e o dono não pode
      // perder a operação porque a medição do aprendizado falhou.
    }
  }

  if (!atividade.ok) {
    // Falha BAIXO: o card já moveu e bloquear deixaria o negócio refém da
    // timeline. Mas falhar baixo é escolher não bloquear, não escolher não
    // contar — o rastro perdido vira evento e alerta.
    await registraFalhaDeAtividade(supabase, {
      organizationId: lead.organization_id,
      leadId,
      tipo: "stage_changed",
      origem: "leads/_handler.moveLeadHandler",
      erro: atividade.error,
      requestId: ctx.requestId,
    });
  }

  // ── A ÚLTIMA LEITURA VEM DEPOIS DA ÚLTIMA ESCRITA (issue #916) ─────────────
  //
  // Reler o lead ANTES de gravar a atividade devolvia um `updated_at` que a
  // própria requisição já invalidava: o INSERT de `stage_changed` dispara
  // `trg_update_last_activity_at`, cuja lista positiva inclui `stage_changed`
  // (baseline.sql), e o `update crm_leads` dele passa por `fn_set_updated_at`
  // (`new.updated_at := now()`, incondicional). Quem guardar esta resposta para
  // a próxima trava otimista leva 409 no gesto seguinte.
  //
  // Este é o caminho da IA, do lote e das automações — o irmão de
  // `app/api/v1/leads/[id]/move/route.ts`, onde a mesma inversão já foi
  // corrigida. `agent_move_corrected` NÃO está na lista positiva, mas a
  // releitura vem depois dele também: a ordem certa não depende de qual tipo
  // está na lista hoje.
  const { data: fresh } = await supabase
    .from("crm_leads")
    .select("*")
    .eq("id", leadId)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();
  const finalLead = (fresh ?? updated) as Record<string, unknown>;

  await audit({
    action: "lead.moved",
    actorUserId: a.actorUserId,
    actorApiTokenId: ctx.actor.type === "api_token" ? ctx.actor.id : null,
    organizationId: lead.organization_id,
    resourceType: "crm_lead",
    resourceId: leadId,
    requestId: ctx.requestId,
    metadata: {
      ...a.metadataActor,
      from_stage_id: lead.stage_id,
      to_stage_id: input.to_stage_id,
      position_in_stage: position,
      ...(input.reason ? { reason: input.reason } : {}),
    },
  });

  return ocultarProvaMetaNaResposta(finalLead);
}

export interface RetomarLeadInput {
  /**
   * A etapa da NOVA tentativa — a que quem arrastou tentou usar. Sem ela, a
   * primeira etapa aberta do funil (mesma escolha do clone sem `stage_id`).
   */
  stage_id?: string;
}

/**
 * RETOMAR UM NEGÓCIO PERDIDO COMO NEGÓCIO NOVO (issue #1538).
 *
 * É a porta que o 409 `reabertura_cria_novo` aponta: o negócio encerrado NÃO é
 * tocado (continua com o status e o motivo dele), e nasce outro lead no MESMO
 * funil, com o mesmo contato, `source = "retomada"` e
 * `retomado_de_lead_id` apontando para a origem — a coluna (migration 0425) por
 * onde "quantas tentativas até fechar" é derivado. A criação passa pelo
 * `createLeadHandler`, então o `lead.created`, a auditoria e a linha do tempo
 * são os MESMOS de um lead novo: uma retomada não é um lead de segunda classe.
 *
 * Serve a rota `POST /api/v1/leads/{id}/retomar` e a tool MCP
 * `crm_retomar_lead` — dois call sites, um só caminho, como `/move` ×
 * `moveLeadHandler`.
 *
 * Exige origem ENCRERRADA (`reabertura_lead_aberto`): retomar um negócio que
 * já está aberto duplicaria o card que já está no quadro. O modo do funil NÃO
 * entra aqui — em `mesmo_registro` quem decide se um encerrado reabre é o
 * arrasto; esta porta existe para quem quer a nova tentativa de propósito.
 */
export async function retomarLeadHandler(
  supabase: SB,
  ctx: HandlerCtx,
  leadId: string,
  input: RetomarLeadInput = {},
): Promise<Record<string, unknown>> {
  const idioma = ctx.idioma ?? "pt-BR";

  const { data: origem, error: selErr } = await supabase
    .from("crm_leads")
    .select("*")
    .eq("id", leadId)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();
  if (selErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, selErr.message);
  }
  if (!origem || origem.organization_id !== ctx.organization_id) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Lead não encontrado.", idioma),
    );
  }
  const origemTipada = origem as {
    id: string;
    pipeline_id: string;
    status: string;
    title: string;
    description?: string | null;
    contact_id?: string | null;
    value_cents?: number | null;
    recurring_value_cents?: number | null;
    recurring_period?: "monthly" | null;
    recurring_months?: number | null;
    currency?: string | null;
    owner_user_id?: string | null;
    owner_agent_id?: string | null;
    expected_close_date?: string | null;
    tags?: string[] | null;
    custom_fields?: Record<string, unknown> | null;
    lost_reason?: string | null;
  };
  // Retomar para pessoal abriria um negócio novo para fora da operação: a
  // retomada é escrita e recusa como as outras (spec 21, etapa 12).
  await recusaPessoalNaEscrita(supabase, ctx, origemTipada.contact_id);
  if (origemTipada.status === "open") {
    throw new ApiError(
      422,
      "reabertura_lead_aberto",
      { use: "/api/v1/leads/{id}/move" },
      ctx.requestId,
      traduzir(RECUSA_RETOMADA_LEAD_ABERTO, idioma),
    );
  }

  // IDEMPOTÊNCIA: a origem já tem uma retomada ABERTA? Então a resposta é ela —
  // retomar duas vezes (clique repetido, tool MCP chamada de novo) não abre um
  // segundo negócio para a mesma tentativa. Retomada já encerrada não conta: aí
  // uma nova tentativa é legítima.
  // ponytail: não é atômico sob concorrência (duas chamadas simultâneas ainda
  // criam duas); o upgrade é um índice único parcial em
  // (retomado_de_lead_id) where status = 'open'.
  const { data: jaRetomado, error: jaErr } = await supabase
    .from("crm_leads")
    .select("*")
    .eq("organization_id", ctx.organization_id)
    .eq("retomado_de_lead_id", origemTipada.id)
    .eq("status", "open")
    .limit(1)
    .maybeSingle();
  if (jaErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, jaErr.message);
  }
  if (jaRetomado) return ocultarProvaMetaNaResposta(jaRetomado as Record<string, unknown>);

  const { data: funil, error: funilErr } = await supabase
    .from("crm_pipelines")
    .select("settings")
    .eq("id", origemTipada.pipeline_id)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();
  if (funilErr) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, funilErr.message);
  }
  const settings = (funil as { settings?: unknown } | null)?.settings;

  // A etapa da nova tentativa: a que o chamador pediu (se veio) ou a primeira
  // aberta do funil. Recusa junta para os dois casos em que ela não serve —
  // etapa de OUTRO funil, de fechamento ou arquivada — porque a ação é a mesma
  // (escolher outra), e `stage_pipeline_mismatch` é o código que o clone já
  // devolve para o mesmo "não está disponível".
  let etapa: { id: string; is_won: boolean; is_lost: boolean; is_archived: boolean };
  if (input.stage_id) {
    const { data, error } = await supabase
      .from("crm_stages")
      .select("id, pipeline_id, is_won, is_lost, is_archived")
      .eq("organization_id", ctx.organization_id)
      .eq("id", input.stage_id)
      .maybeSingle();
    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    if (
      !data ||
      data.pipeline_id !== origemTipada.pipeline_id ||
      data.is_archived ||
      data.is_won ||
      data.is_lost
    ) {
      throw new ApiError(
        422,
        "stage_pipeline_mismatch",
        undefined,
        ctx.requestId,
        traduzir(RECUSA_RETOMADA_ETAPA_INDISPONIVEL, idioma),
      );
    }
    etapa = data;
  } else {
    const { data, error } = await supabase
      .from("crm_stages")
      .select("id, pipeline_id, is_won, is_lost, is_archived")
      .eq("organization_id", ctx.organization_id)
      .eq("pipeline_id", origemTipada.pipeline_id)
      .eq("is_archived", false)
      .order("position", { ascending: true });
    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    const aberta = (data ?? []).find((e) => !e.is_won && !e.is_lost);
    if (!aberta) {
      throw new ApiError(
        422,
        "pipeline_without_initial_stage",
        undefined,
        ctx.requestId,
        traduzir(RECUSA_RETOMADA_SEM_ETAPA, idioma),
      );
    }
    etapa = aberta;
  }

  const campos = camposCopiadosNaRetomada(settings);
  const copia = (campo: string): boolean => (campos as readonly string[]).includes(campo);

  const payload: CreateLeadInput & {
    custom_fields?: Record<string, unknown>;
    custom_fields_da_origem?: Record<string, unknown>;
    source_metadata?: Record<string, unknown>;
    retomado_de_lead_id?: string;
    dono_herdado?: boolean;
  } = {
    pipeline_id: origemTipada.pipeline_id,
    stage_id: etapa.id,
    // O título é o da origem: ele nasce do resolvedor das telas e é o que o
    // operador reconhece no quadro — "Lead da automação" aqui seria um card
    // novo sem nome.
    title: origemTipada.title,
    contact_id: origemTipada.contact_id ?? null,
    source: "retomada",
    tags: copia("tags") ? (origemTipada.tags ?? []) : [],
    custom_fields: copia("custom_fields") ? (origemTipada.custom_fields ?? {}) : {},
    custom_fields_da_origem: origemTipada.custom_fields ?? {},
    retomado_de_lead_id: origemTipada.id,
    // O ponteiro da coluna é a cadeia; este registro guarda TAMBÉM o desfecho
    // de origem para a tela, porque a coluna guarda só o id.
    source_metadata: {
      retomada_de: {
        lead_id: origemTipada.id,
        status: origemTipada.status,
        lost_reason: origemTipada.lost_reason ?? null,
      },
    },
    ...(copia("description") ? { description: origemTipada.description ?? null } : {}),
    ...(copia("value_cents") ? { value_cents: origemTipada.value_cents ?? null } : {}),
    // O RECORRENTE acompanha o valor único quando a retomada copia valores
    // (fatia 1 da #3602): reabrir o negócio só com o setup entregaria um
    // contrato pela metade, e a mensalidade sumiria sem erro nenhum.
    ...(copia("value_cents") && origemTipada.recurring_value_cents != null
      ? {
          recurring_value_cents: origemTipada.recurring_value_cents,
          recurring_period: origemTipada.recurring_period ?? "monthly",
          recurring_months: origemTipada.recurring_months ?? null,
        }
      : {}),
    ...(copia("currency") && origemTipada.currency ? { currency: origemTipada.currency } : {}),
    ...(copia("expected_close_date")
      ? { expected_close_date: origemTipada.expected_close_date ?? null }
      : {}),
    ...(copia("owner_user_id") && origemTipada.owner_user_id
      ? { owner_user_id: origemTipada.owner_user_id }
      : {}),
    ...(copia("owner_agent_id") && origemTipada.owner_agent_id
      ? { owner_agent_id: origemTipada.owner_agent_id }
      : {}),
    // Dono copiado é HERDADO, como no clone: se ele saiu da empresa, a retomada
    // nasce sem dono em vez de virar 422.
    ...((copia("owner_user_id") && origemTipada.owner_user_id) ||
    (copia("owner_agent_id") && origemTipada.owner_agent_id)
      ? { dono_herdado: true }
      : {}),
  };

  // A RÉGUA DE CAMPOS OBRIGATÓRIOS (issue #1536): a retomada ENTRA numa etapa,
  // e a etapa exigente vale para ela como vale para o arrasto. Só conta o que o
  // negócio novo vai ter — os campos copiados da origem.
  //
  // O ARQUIVO não é cobrado (#2829, fatia 2): a retomada CRIA o negócio
  // (`createLeadHandler` logo abaixo), e o anexo é do negócio que ainda vai
  // nascer. Passar `semAnexosAinda` aqui é o que faz esta pergunta ser a MESMA
  // do escritor — sem ela, a retomada recusava com 422 uma etapa que exige
  // documento e o caminho do `createLeadHandler` (que pula o arquivo, #3433)
  // nunca era alcançado. A cobrança volta no próximo move, no lote ou no
  // fechamento, onde `camposComAnexo` é lido de verdade.
  const vereditoDeCampos = validaCamposExigidos({
    lead: { custom_fields: payload.custom_fields ?? {} },
    settingsDoFunil: settings,
    destino: { stageId: etapa.id, desfecho: null },
    motivoDeGanho: null,
    semAnexosAinda: true,
  });
  if (vereditoDeCampos.faltando.length > 0) {
    const recusa = recusaDeCamposObrigatorios(vereditoDeCampos.faltando, idioma);
    throw new ApiError(
      422,
      recusa.codigo,
      { faltando: vereditoDeCampos.faltando },
      ctx.requestId,
      recusa.mensagem,
    );
  }

  return createLeadHandler(supabase, ctx, payload);
}
