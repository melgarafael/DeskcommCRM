/**
 * A ação `archive_conversation` — ARQUIVA A CONVERSA de quem foi dado como
 * perdido (#5619, origem na Discussion #5587).
 *
 * ─── O problema que ela fecha ──────────────────────────────────────────────
 *
 * O fluxo de silêncio faz o trabalho dele: lembra quem parou de responder e,
 * sem resposta, marca o negócio como perdido. A conversa, porém, continuava
 * aberta e enchia a Fila e a aba Todas de contatos que já não podiam virar
 * negócio. O contorno era manual: filtrar pela etiqueta, selecionar tudo,
 * Arquivar em lote, toda semana.
 *
 * ─── Por que uma AÇÃO de automação, e não um efeito escondido ──────────────
 *
 * Quem decide arquivar é uma REGRA escrita na tela — "quando o negócio for
 * perdido → arquivar a conversa". Ela é explícita (aparece no editor), ligável
 * e desligável (pausar a regra basta) e reversível no dado (o botão Reabrir da
 * Inbox continua funcionando). Nada arquiva por conta própria.
 *
 * ─── O caminho é o do BOTÃO, não um UPDATE paralelo ────────────────────────
 *
 * A escrita vai por `fn_service_status(..., 'archived', ...)`: a MESMA porta do
 * botão Arquivar (`app/api/v1/conversations/_handler.ts`). É ela que carimba
 * `service_closed_at`, incrementa a revisão de serviço, fecha o próximo passo da
 * demanda e respeita o lock por contato. Um `UPDATE conversations SET status`
 * aqui criaria um segundo caminho com efeitos diferentes — exatamente o defeito
 * que a porta única existe para impedir.
 *
 * ─── O que ESTA ação NÃO faz ───────────────────────────────────────────────
 *
 * Não mexe no card do funil. A etapa é decisão do fluxo ou do atendente; o
 * cuidado veio escrito na proposta original. E não inventa conversa: sem
 * conversa do contato, a ação é PULADA com o motivo — arquivar "nada" seria
 * anunciar um efeito que não houve.
 *
 * ─── Rastro ────────────────────────────────────────────────────────────────
 *
 * Depois de arquivar, grava `conversation.archived` no `event_log` com o status
 * anterior, o contato, a regra que mandou e `caused_by_rule`. O evento nasce
 * `done` porque é FATO CONSUMADO (não há handler a drenar, como no registro da
 * revogação de turno): o que se quer é o rastro, não uma fila parada. É o que
 * impede a conversa de "sumir sem rastro".
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { registerAction } from "@/lib/automation/actions";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import { logger } from "@/lib/logger";
import { mensagemDeErro } from "./erro-legivel";

const TIPO = "archive_conversation";

/** As colunas que a decisão precisa — nada de `*` numa ação que fala com o banco. */
type Conversa = {
  id: string;
  organization_id: string;
  contact_id: string;
  status: string;
};

type Alvo =
  | { conversa: Conversa; motivo: null }
  | { conversa: null; motivo: "no_conversation" | "already_archived" };

type Admin = SupabaseClient;

/** O id de conversa que o EVENTO já traz, quando traz. */
function conversaDoEvento(ctx: ActionCtx): string | null {
  const doPayload = ctx.event.payload?.conversation_id;
  if (typeof doPayload === "string" && doPayload !== "") return doPayload;
  const doContexto = (ctx.context.conversation as { id?: unknown } | undefined)?.id;
  return typeof doContexto === "string" && doContexto !== "" ? doContexto : null;
}

/**
 * O contato do evento — a mesma precedência que o motor usa para hidratar o
 * contexto (`lead.contact_id`, depois o contato, depois o payload).
 */
function contatoDoEvento(ctx: ActionCtx): string | null {
  const doLead = (ctx.context.lead as { contact_id?: unknown } | undefined)?.contact_id;
  if (typeof doLead === "string" && doLead !== "") return doLead;
  const doContato = (ctx.context.contact as { id?: unknown } | undefined)?.id;
  if (typeof doContato === "string" && doContato !== "") return doContato;
  const doPayload = ctx.event.payload?.contact_id;
  return typeof doPayload === "string" && doPayload !== "" ? doPayload : null;
}

async function conversaPorId(admin: Admin, org: string, id: string): Promise<Conversa | null> {
  const { data } = await admin
    .from("conversations")
    .select("id, organization_id, contact_id, status")
    .eq("organization_id", org)
    .eq("id", id)
    .maybeSingle();
  return (data as Conversa | null) ?? null;
}

/**
 * A conversa do contato que ainda pode ser arquivada.
 *
 * Um contato pode ter mais de uma conversa (uma por número/canal). A ação pega
 * a de ATIVIDADE mais recente que ainda não está arquivada — arquivar a pasta
 * de novo não é efeito, e escolher a mais antiga mandaria para o arquivo uma
 * conversa que ninguém estava olhando. `limit(5)` basta: se as cinco mais
 * recentes já estão arquivadas, não há o que fazer nesta execução.
 */
async function conversaDoContato(admin: Admin, org: string, contactId: string): Promise<Alvo> {
  const { data } = await admin
    .from("conversations")
    .select("id, organization_id, contact_id, status")
    .eq("organization_id", org)
    .eq("contact_id", contactId)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(5);
  const linhas = (data ?? []) as Conversa[];
  if (linhas.length === 0) return { conversa: null, motivo: "no_conversation" };
  const viva = linhas.find((l) => l.status !== "archived");
  return viva ? { conversa: viva, motivo: null } : { conversa: null, motivo: "already_archived" };
}

async function resolverAlvo(ctx: ActionCtx): Promise<Alvo> {
  const porId = conversaDoEvento(ctx);
  if (porId) {
    const conversa = await conversaPorId(ctx.admin, ctx.organizationId, porId);
    if (!conversa) return { conversa: null, motivo: "no_conversation" };
    if (conversa.status === "archived") return { conversa: null, motivo: "already_archived" };
    return { conversa, motivo: null };
  }
  const contato = contatoDoEvento(ctx);
  if (!contato) return { conversa: null, motivo: "no_conversation" };
  return conversaDoContato(ctx.admin, ctx.organizationId, contato);
}

async function execute(ctx: ActionCtx, _config: Record<string, unknown>): Promise<ActionResultDetail> {
  const alvo = await resolverAlvo(ctx);
  if (!alvo.conversa) {
    // Literais (e não `alvo.motivo`) para a guarda `motivo-de-parada-tem-frase`
    // enxergar cada código e cobrar a frase na aba Atividade.
    return alvo.motivo === "already_archived"
      ? { type: TIPO, status: "skipped", detail: { reason: "already_archived" } }
      : { type: TIPO, status: "skipped", detail: { reason: "no_conversation" } };
  }
  const conversa = alvo.conversa;
  const anterior = conversa.status;

  const { data, error } = await ctx.admin.rpc("fn_service_status", {
    p_org: ctx.organizationId,
    p_conversation: conversa.id,
    p_status: "archived",
    // Sem revisão esperada: a automação não tem a foto que a tela tem, e exigir
    // CAS aqui faria a regra falhar por uma edição concorrente que não muda o
    // desfecho. A porta segue fazendo o lock e as demais checagens.
    p_expected: null,
  });
  if (error) {
    return { type: TIPO, status: "failed", error: mensagemDeErro(error) };
  }
  const arquivada = data as { status?: string } | null;
  if (arquivada?.status !== "archived") {
    // A RPC não devolveu o estado esperado: não anuncia sucesso nem rastro de um
    // arquivamento que o banco não confirmou.
    return {
      type: TIPO,
      status: "failed",
      error: "fn_service_status não confirmou o arquivamento",
    };
  }

  const { error: erroDoRastro } = await ctx.admin.from("event_log").insert({
    organization_id: ctx.organizationId,
    event_type: "conversation.archived",
    entity_kind: "conversation",
    entity_id: conversa.id,
    // Fato consumado: não há handler a drenar (mesmo critério do registro de
    // revogação de turno). Sem `done`, o rastro ficaria pendente para sempre.
    status: "done",
    payload: {
      conversation_id: conversa.id,
      contact_id: conversa.contact_id,
      previous_status: anterior,
      status: "archived",
      origem: "automacao",
    },
    metadata: {
      caused_by_rule: ctx.ruleId,
      rule_name: ctx.ruleName,
      action: TIPO,
    },
  });
  if (erroDoRastro) {
    // A conversa FOI arquivada; esconder a falha do rastro seria a mesma classe
    // de defeito que a issue pede para evitar. O run mostra o motivo.
    logger.warn("[automation.archive_conversation] conversa arquivada sem rastro no event_log", {
      organization_id: ctx.organizationId,
      conversation_id: conversa.id,
      rule_id: ctx.ruleId,
      error: erroDoRastro.message,
    });
    return {
      type: TIPO,
      status: "failed",
      error: "conversa arquivada, mas o rastro no event_log falhou",
    };
  }

  return {
    type: TIPO,
    status: "success",
    detail: { conversation_id: conversa.id, previous_status: anterior },
  };
}

registerAction({ type: TIPO, execute });
