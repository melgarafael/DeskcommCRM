/**
 * #6433 — A RECUSA DE MARKETING BARRA A INSCRIÇÃO, EM TODA PORTA.
 *
 * Quem respondeu PARAR a uma oferta não fica bloqueado: só recusa Marketing. Sem
 * `is_blocked`, nada mais segura o contato no envio, então cada porta que inscreve
 * em follow-up tem de perguntar. A pergunta mora aqui para ser uma só: a inscrição
 * manual (`enroll.ts`) já leu o fluxo e o contato e usa a regra pura; os gatilhos
 * automáticos usam a leitura abaixo ANTES de abrir o atendimento.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { recusaRegistrada } from "@/lib/lgpd/recusa-registrada";
import {
  bancoDaSaidaDoSupabase,
  categoriaEfetiva,
} from "@/lib/opt-out/saida-de-marketing";

/** Fluxo sem categoria vale Marketing: o padrão seguro de `categoriaEfetiva`. */
export function recusaBarraOFluxo(consent: unknown, categoria: string | null | undefined): boolean {
  return recusaRegistrada(consent, "marketing") && categoriaEfetiva(categoria) === "marketing";
}

/**
 * O contato recusou ofertas e este fluxo é de Marketing?
 *
 * Leitura que falha LANÇA: o evento volta para a fila. Inscrever na dúvida mandaria
 * oferta a quem pediu para sair.
 */
export async function contatoRecusouOFluxo(
  admin: SupabaseClient,
  input: { organization_id: string; pointer_id: string; contact_id: string },
): Promise<boolean> {
  const { data: contato, error } = await admin
    .from("contacts")
    .select("consent")
    .eq("organization_id", input.organization_id)
    .eq("id", input.contact_id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const consent = (contato as { consent?: unknown } | null)?.consent;
  // Quase todo contato sai aqui, sem pagar a leitura do fluxo.
  if (!recusaRegistrada(consent, "marketing")) return false;

  const { data: fluxo, error: erroDoFluxo } = await admin
    .from("followup_flow_pointers")
    .select("categoria")
    .eq("organization_id", input.organization_id)
    .eq("id", input.pointer_id)
    .maybeSingle();
  if (erroDoFluxo) throw new Error(erroDoFluxo.message);
  return recusaBarraOFluxo(consent, (fluxo as { categoria?: string | null } | null)?.categoria);
}

/**
 * A falta ao compromisso inscreve dentro do banco (`fn_appointment_recover`), sem
 * passar pela leitura acima. Aqui a inscrição que acabou de nascer é conferida e, se
 * o contato recusou ofertas, encerrada antes do primeiro envio. Devolve se encerrou.
 */
export async function encerrarInscricaoRecusada(
  admin: SupabaseClient,
  organizationId: string,
  enrollmentId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("followup_enrollments")
    .select("pointer_id, contact_id, status, current_node_id")
    .eq("organization_id", organizationId)
    .eq("id", enrollmentId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const inscricao = data as {
    pointer_id: string;
    contact_id: string;
    status: string;
    current_node_id: string | null;
  } | null;
  if (!inscricao) return false;
  if (!(await contatoRecusouOFluxo(admin, { organization_id: organizationId, ...inscricao }))) return false;

  const banco = bancoDaSaidaDoSupabase(admin);
  const encerrou = await banco.encerrarInscricao(
    organizationId,
    enrollmentId,
    inscricao.status,
    inscricao.current_node_id,
    new Date().toISOString(),
  );
  if (encerrou) await banco.registrarEventoDaInscricao(organizationId, enrollmentId, inscricao.current_node_id);
  return encerrou;
}
