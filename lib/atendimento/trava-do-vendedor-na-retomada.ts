import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import type { Actor, HandlerCtx } from "@/lib/api/handlers/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { lerMarcaDeRetomada } from "@/lib/routing/retomada-da-ia";

/**
 * A TRAVA DO VENDEDOR ENQUANTO A IA CONDUZ A RETOMADA (#6430, fatia 1).
 *
 * ─── O defeito que isto fecha ────────────────────────────────────────────────
 *
 * Depois que a conversa volta para o automático (devolução manual ou
 * automática), a IA inicia a cadência de retomada — mas o vendedor responsável
 * ainda escreve ao cliente e move o card. Os dois se misturam na mesma
 * conversa: a IA só fica calada por um tempo e depois volta.
 *
 * A trava vale nas DUAS portas — o envio pelo atendente e a movimentação do
 * card — e só para o papel `agent` (vendedor). Gerente e administrador
 * continuam podendo assumir. Quem devolve o atendimento ao vendedor é a
 * própria IA, quando o cliente responde e ela faz a passagem (`last_handoff_at`
 * gravado) — não há gatilho novo aqui.
 *
 * ─── Como se sabe que a IA está conduzindo ──────────────────────────────────
 *
 * Duas fontes, unidas por OU:
 *
 *   1. inscrição de follow-up VIVA em condução (`active` ou `waiting_reply`).
 *      `paused_handoff` fica de fora de propósito: é justamente a pausa da
 *      passagem para humano; contar esse estado manteria o vendedor travado
 *      depois que a IA devolveu o atendimento a ele. `paused_manual` também
 *      não é condução da IA — uma pessoa pediu a pausa.
 *   2. conversa devolvida ao automático: marca `metadata.ia_retomada` presente,
 *      `last_handoff_at` nulo e ninguém assumiu (`assignee_kind='user'` com
 *      `assigned_to_user_id`). É a mesma régua de `esperaPelaRetomada`
 *      (`lib/routing/retomada-da-ia.ts`).
 *
 * Conversa encerrada (`closed`) não trava; a passagem grava `last_handoff_at` e
 * desfaz a marca, então o vendedor volta a operar.
 */

export const CODIGO_TRAVA_DO_VENDEDOR = "ia_conduzindo_conversa";

export const MENSAGEM_TRAVA_DO_ENVIO =
  "A IA está conduzindo esta conversa. O vendedor responsável só pode ler a conversa e o card até o cliente responder e a IA devolver o atendimento.";

export const MENSAGEM_TRAVA_DO_CARD =
  "A IA está conduzindo a conversa deste negócio. O vendedor responsável só pode ler o card até o cliente responder e a IA devolver o atendimento.";

/**
 * Status de inscrição em que a cadência está ATIVA (a IA conduzindo). Fora
 * deles: `paused_handoff` (passagem para humano) e `paused_manual` (pausa
 * pedida por uma pessoa).
 */
export const STATUS_DE_INSCRICAO_EM_CONDUCAO = ["active", "waiting_reply"] as const;

export interface CamposDaConversaNaTrava {
  status?: string | null;
  metadata?: unknown;
  last_handoff_at?: string | null;
  assignee_kind?: string | null;
  assigned_to_user_id?: string | null;
}

/** Só o vendedor (papel `agent`) está sob a trava; gerente e admin assumem. */
export function papelSobTravaDoVendedor(role: string | null | undefined): boolean {
  return role === "agent";
}

/**
 * A conversa foi devolvida ao automático e ninguém a assumiu de volta. Puro
 * para ser a única régua entre as duas portas e os testes.
 */
export function devolvidaAoAutomatico(campos: CamposDaConversaNaTrava): boolean {
  if (campos.status === "closed") return false;
  if (!lerMarcaDeRetomada(campos.metadata)) return false;
  if (campos.last_handoff_at != null) return false;
  if (campos.assignee_kind === "user" && campos.assigned_to_user_id) return false;
  return true;
}

interface ContextoDaTrava {
  organizationId: string;
  actor: Actor;
  requestId: string;
  idioma?: HandlerCtx["idioma"];
}

function atorHumanoVendedor(actor: Actor): boolean {
  return actor.type === "user" && papelSobTravaDoVendedor(actor.role);
}

function recusa(ctx: ContextoDaTrava, mensagem: string): ApiError {
  return new ApiError(
    403,
    CODIGO_TRAVA_DO_VENDEDOR,
    undefined,
    ctx.requestId,
    traduzir(mensagem, ctx.idioma ?? "pt-BR"),
  );
}

async function contatoTemInscricaoEmConducao(
  supabase: SupabaseClient,
  organizationId: string,
  contactId: string | null | undefined,
  requestId: string,
): Promise<boolean> {
  if (!contactId) return false;
  const { data, error } = await supabase
    .from("followup_enrollments")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("contact_id", contactId)
    .in("status", [...STATUS_DE_INSCRICAO_EM_CONDUCAO])
    .limit(1);
  if (error) {
    throw new ApiError(500, "internal_error", undefined, requestId, error.message);
  }
  return Array.isArray(data) && data.length > 0;
}

/**
 * Porta do ENVIO: a conversa já foi carregada pelo handler; aqui só se decide
 * se o ator humano vendedor pode operar. Lança `ApiError` 403 com motivo em
 * português quando a IA está conduzindo.
 */
export async function recusarVendedorNaRetomadaDaConversa(
  supabase: SupabaseClient,
  ctx: ContextoDaTrava,
  conversa: CamposDaConversaNaTrava & { contactId: string | null | undefined },
): Promise<void> {
  if (!atorHumanoVendedor(ctx.actor)) return;
  if (devolvidaAoAutomatico(conversa)) throw recusa(ctx, MENSAGEM_TRAVA_DO_ENVIO);
  if (
    await contatoTemInscricaoEmConducao(supabase, ctx.organizationId, conversa.contactId, ctx.requestId)
  ) {
    throw recusa(ctx, MENSAGEM_TRAVA_DO_ENVIO);
  }
}

/**
 * Porta do CARD: o lead aponta o contato; a conversa (ou a inscrição) dele
 * diz se a IA está conduzindo. Vale para o arrasto do quadro e para o
 * `moveLeadHandler` (MCP, lote, automação e afins).
 */
export async function recusarVendedorNaRetomadaDoCard(
  supabase: SupabaseClient,
  ctx: ContextoDaTrava,
  contactId: string | null | undefined,
): Promise<void> {
  if (!atorHumanoVendedor(ctx.actor)) return;
  if (!contactId) return;
  if (
    await contatoTemInscricaoEmConducao(supabase, ctx.organizationId, contactId, ctx.requestId)
  ) {
    throw recusa(ctx, MENSAGEM_TRAVA_DO_CARD);
  }
  const { data, error } = await supabase
    .from("conversations")
    .select("id, status, metadata, last_handoff_at, assignee_kind, assigned_to_user_id")
    .eq("organization_id", ctx.organizationId)
    .eq("contact_id", contactId);
  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  const linhas = Array.isArray(data)
    ? (data as CamposDaConversaNaTrava[])
    : data
      ? [data as CamposDaConversaNaTrava]
      : [];
  if (linhas.some((c) => devolvidaAoAutomatico(c))) {
    throw recusa(ctx, MENSAGEM_TRAVA_DO_CARD);
  }
}
