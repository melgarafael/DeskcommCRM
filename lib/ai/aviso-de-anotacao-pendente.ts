/**
 * A espera por aprovação da anotação do agente: se a empresa a pede, e o aviso da
 * Central enquanto houver pendente.
 *
 * UM aviso aberto por organização, não um por anotação: quem aprova abre a tela
 * Memória da IA e vê todas. O texto é fixo e não cita o conteúdo da anotação — a
 * Central é lida por quem não aprova. Ele se resolve quando não resta pendente.
 *
 * Nunca lança: a anotação já está gravada e a tela a mostra mesmo sem o aviso.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import { aprovarAnotacoesDoAgente } from "@/lib/schemas/settings";

export const REF_DA_ANOTACAO = "org_memory_entry";

function registrarFalha(mensagem: string, organizationId: string, erro: unknown): void {
  logger.warn(`[memoria] ${mensagem}`, {
    organization_id: organizationId,
    erro: erro instanceof Error ? erro.message : String(erro),
  });
}

/** A opção da empresa. Sem conseguir ler, a anotação espera aprovação. */
export async function anotacaoEsperaAprovacao(
  admin: SupabaseClient,
  organizationId: string,
): Promise<boolean> {
  try {
    const { data, error } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", organizationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return aprovarAnotacoesDoAgente(data?.settings);
  } catch (erro) {
    registrarFalha("a opção de aprovar anotações não pôde ser lida", organizationId, erro);
    return true;
  }
}

// ponytail: a dedup é pela leitura; duas anotações no mesmo instante podem abrir
// dois avisos, e a decisão que zera as pendentes resolve os dois.
export async function avisarAnotacaoPendente(
  admin: SupabaseClient,
  organizationId: string,
  anotacaoId: string,
): Promise<void> {
  try {
    const { data: abertos, error: erroDaBusca } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("ref_kind", REF_DA_ANOTACAO)
      .in("status", ["open", "ack"])
      .limit(1);
    if (erroDaBusca) throw new Error(erroDaBusca.message);
    if ((abertos ?? []).length > 0) return;

    const idioma = await idiomaDoAviso(admin, organizationId);
    const { error } = await admin.from("agent_inbox_items").insert({
      organization_id: organizationId,
      kind: "other",
      severity: "warn",
      status: "open",
      title: traduzir("Uma anotação do agente espera a sua aprovação", idioma),
      body: traduzir(
        "Um agente de IA anotou uma regra durante o atendimento. Leia em IA › Memória e escolha Aprovar ou Descartar: nenhum agente segue a anotação antes disso. Este aviso se resolve sozinho quando não houver mais anotação esperando.",
        idioma,
      ),
      ref_kind: REF_DA_ANOTACAO,
      ref_id: anotacaoId,
    });
    if (error) throw new Error(error.message);
  } catch (erro) {
    registrarFalha("aviso de anotação pendente não abriu", organizationId, erro);
  }
}

/** Chamado depois de cada decisão: sem pendente na organização, o aviso se resolve. */
export async function resolverAvisoSemPendentes(
  admin: SupabaseClient,
  organizationId: string,
): Promise<void> {
  try {
    const { data: pendentes, error: erroDaBusca } = await admin
      .from("org_memory_entries")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("status", "proposed")
      .limit(1);
    if (erroDaBusca) throw new Error(erroDaBusca.message);
    if ((pendentes ?? []).length > 0) return;

    const { error } = await admin
      .from("agent_inbox_items")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("organization_id", organizationId)
      .eq("ref_kind", REF_DA_ANOTACAO)
      .in("status", ["open", "ack"]);
    if (error) throw new Error(error.message);
  } catch (erro) {
    registrarFalha("aviso de anotação pendente não se resolveu", organizationId, erro);
  }
}
