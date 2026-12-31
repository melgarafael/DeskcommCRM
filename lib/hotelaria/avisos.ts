/**
 * Os AVISOS da hotelaria na Central (`agent_inbox_items`): o hotel que parou de
 * conseguir mandar reservas e a reserva de hóspede sem telefone nem e-mail.
 *
 * Plano: T3 de docs/superpowers/plans/2026-12-03-hotelaria.md. Molde de
 * `app/api/v1/cron/catalog-feed-sync/route.ts` (`abrirAviso`/`resolverAviso`).
 *
 * `kind: "other"` não exige mexer em `agent_inbox_items_kind_check`. Não há
 * índice único para `other`, então o dedup é pela leitura: um aviso ABERTO por
 * `(organization_id, ref_kind, ref_id)`. Duas entregas no mesmo instante podem
 * abrir dois — aceitável para um aviso; o de falha, além disso, só abre na
 * travessia exata do limite.
 *
 * Nunca lança: um aviso que não abre vira log; a entrega segue.
 *
 * O texto do aviso é lido pela sessão e não é apagado na anonimização: o de
 * falha leva o motivo do tradutor, que nunca traz valor do payload (contrato.ts);
 * o de reserva sem contato leva o nome que o hotel deu ao hóspede, que é o que
 * a pessoa da operação precisa para achar a reserva no PMS. Por isso ele é de
 * manager ou acima (`fn_aviso_ao_alcance`, migration 9793).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

/** Falhas seguidas de tradução até abrir o aviso (na travessia exata, não a cada uma depois). */
export const LIMITE_DE_FALHAS = 3;
export const REF_DA_PROPRIEDADE = "hotelaria_propriedade";
export const REF_DA_RESERVA = "hotelaria_reserva";

interface PropriedadeDoAviso {
  id: string;
  organization_id: string;
  nome: string;
}

async function existeAberto(admin: SupabaseClient, orgId: string, refKind: string, refId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("agent_inbox_items")
    .select("id")
    .eq("organization_id", orgId)
    .eq("ref_kind", refKind)
    .eq("ref_id", refId)
    .eq("status", "open")
    .limit(1);
  // Erro de leitura: não abre (um aviso a menos é melhor que um por entrega).
  return Boolean(error) || (Array.isArray(data) && data.length > 0);
}

async function abrir(
  admin: SupabaseClient,
  aviso: { orgId: string; refKind: string; refId: string; title: string; body: string },
): Promise<void> {
  try {
    if (await existeAberto(admin, aviso.orgId, aviso.refKind, aviso.refId)) return;
    const { error } = await admin.from("agent_inbox_items").insert({
      organization_id: aviso.orgId,
      kind: "other",
      severity: "warn",
      status: "open",
      ref_kind: aviso.refKind,
      ref_id: aviso.refId,
      title: aviso.title,
      body: aviso.body,
    });
    if (error) throw new Error(error.message);
  } catch (erro) {
    logger.error("[hotelaria] aviso não abriu", {
      organization_id: aviso.orgId,
      ref_kind: aviso.refKind,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
  }
}

export async function abrirAvisoDeFalha(
  admin: SupabaseClient,
  propriedade: PropriedadeDoAviso,
  motivo: string,
): Promise<void> {
  await abrir(admin, {
    orgId: propriedade.organization_id,
    refKind: REF_DA_PROPRIEDADE,
    refId: propriedade.id,
    title: `O hotel ${propriedade.nome} não está conseguindo enviar reservas`,
    body:
      `As últimas ${LIMITE_DE_FALHAS} reservas enviadas pelo sistema do hotel foram recusadas. ` +
      `Último motivo: ${motivo}. ` +
      `Abra Hotelaria › Hotéis › ${propriedade.nome} › Tradutor para ver o campo que faltou. ` +
      "O aviso some sozinho na próxima reserva aceita.",
  });
}

export async function resolverAvisoDeFalha(admin: SupabaseClient, propriedade: PropriedadeDoAviso): Promise<void> {
  try {
    const { error } = await admin
      .from("agent_inbox_items")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("organization_id", propriedade.organization_id)
      .eq("ref_kind", REF_DA_PROPRIEDADE)
      .eq("ref_id", propriedade.id)
      .eq("status", "open");
    if (error) throw new Error(error.message);
  } catch (erro) {
    logger.warn("[hotelaria] aviso de falha não foi resolvido", {
      organization_id: propriedade.organization_id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
  }
}

/**
 * `titulo` é `"<nome do hóspede> (reserva <id externo>)"` — quem chama monta,
 * porque é quem conhece os dois.
 */
export async function abrirAvisoSemContato(
  admin: SupabaseClient,
  orgId: string,
  reservaId: string,
  titulo: string,
): Promise<void> {
  await abrir(admin, {
    orgId,
    refKind: REF_DA_RESERVA,
    refId: reservaId,
    title: "Reserva sem telefone nem e-mail do hóspede",
    body: `Ninguém consegue falar com ${titulo}. Peça ao hotel para cadastrar um contato no sistema de reservas.`,
  });
}
