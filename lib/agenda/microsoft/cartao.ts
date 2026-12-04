/**
 * O QUE O CARTÃO "SINCRONIZAÇÃO" DO COMPROMISSO DIZ QUANDO A AGENDA É DO OUTLOOK.
 *
 * Quem tem o Outlook como destino não vê o texto do Google (que fala de uma
 * agenda do Google que a pessoa nunca quis). A regra de quem manda é a mesma da
 * fila de envio (`calendar_outlook_push_queue`): vínculo vivo ou destino do
 * Outlook escolhido, e nunca com o Google como destino.
 *
 * Roda com service role: TODA consulta filtra `organization_id`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

export type EstadoNoOutlook =
  | "publicado"
  | "aguardando"
  | "conflito"
  | "erro"
  | "antes_da_escolha"
  | "encerrado";

export interface SincronizacaoNoOutlook {
  estado: EstadoNoOutlook;
  synced_at: string | null;
  error: string | null;
}

interface Vinculo {
  state: string;
  event_id: string | null;
  synced_at: string | null;
  last_error: string | null;
}

export function estadoDoVinculo(v: Vinculo): SincronizacaoNoOutlook {
  const base = { synced_at: v.synced_at, error: null };
  if (v.state === "removed") return { ...base, estado: "encerrado" };
  if (v.state === "conflict") return { ...base, estado: "conflito" };
  if (v.last_error) return { ...base, estado: "erro", error: v.last_error };
  return { ...base, estado: v.event_id ? "publicado" : "aguardando" };
}

/** `null` = o cartão é o do Google, como sempre foi. */
export async function sincronizacaoNoOutlook(
  db: SupabaseClient,
  org: string,
  compromisso: { id: string; owner_user_id: string | null },
): Promise<SincronizacaoNoOutlook | null> {
  try {
    const vinculo = await db
      .from("calendar_appointment_outlook")
      .select("state,event_id,synced_at,last_error")
      .eq("organization_id", org)
      .eq("appointment_id", compromisso.id)
      .maybeSingle();
    if (vinculo.error) throw vinculo.error;
    if (vinculo.data && vinculo.data.state !== "removed") return estadoDoVinculo(vinculo.data as Vinculo);
    if (!compromisso.owner_user_id) return null;

    // Uma consulta por tabela, sem embutir: o destino mora na agenda, o dono na conexão.
    const destino = async (provider: string, status: { igual?: string; diferente?: string }, coluna: string) => {
      let consulta = db
        .from("calendar_connections")
        .select("id")
        .eq("organization_id", org)
        .eq("user_id", compromisso.owner_user_id)
        .eq("provider", provider);
      consulta = status.igual ? consulta.eq("status", status.igual) : consulta.neq("status", status.diferente);
      const conexoes = await consulta;
      if (conexoes.error) throw conexoes.error;
      const ids = (conexoes.data ?? []).map((c: { id: string }) => c.id);
      if (!ids.length) return null;
      const agendas = await db
        .from("calendar_connection_calendars")
        .select("outlook_destination_since")
        .eq("organization_id", org)
        .in("connection_id", ids)
        .eq(coluna, true)
        .limit(1);
      if (agendas.error) throw agendas.error;
      return agendas.data?.length ? agendas.data[0] : null;
    };
    if (await destino("google_calendar", { diferente: "disconnected" }, "is_destination")) return null;
    const doOutlook = (await destino("microsoft_calendar", { igual: "healthy" }, "outlook_destination")) as
      | { outlook_destination_since: string | null }
      | null;
    if (!doOutlook) return null;
    if (vinculo.data) return estadoDoVinculo(vinculo.data as Vinculo);
    const desde = doOutlook.outlook_destination_since;

    // Sem vínculo: as mesmas condições do WHERE da view (supabase/baseline.sql,
    // calendar_outlook_push_queue). O que a fila nunca leva fica "Somente no CRM",
    // em vez de prometer uma publicação que não vem.
    const lido = await db
      .from("calendar_appointments")
      .select("updated_at,status,authority,service_occurrence_id,service_block,ends_at")
      .eq("organization_id", org)
      .eq("id", compromisso.id)
      .maybeSingle();
    if (lido.error) throw lido.error;
    const a = lido.data as {
      updated_at: string;
      status: string;
      authority: string;
      service_occurrence_id: string | null;
      service_block: boolean;
      ends_at: string;
    } | null;
    const foraDaFila =
      a &&
      (a.authority !== "local" ||
        a.service_occurrence_id ||
        a.service_block ||
        !["pending", "confirmed"].includes(a.status) ||
        Date.parse(a.ends_at) < Date.now() - 86_400_000);
    if (foraDaFila) return { estado: "encerrado", synced_at: null, error: null };
    const antes = desde && a && Date.parse(a.updated_at) < Date.parse(desde);
    return { estado: antes ? "antes_da_escolha" : "aguardando", synced_at: null, error: null };
  } catch (erro) {
    // O detalhe do compromisso não cai por causa do cartão.
    logger.warn("[agenda.microsoft.cartao] estado não lido", {
      appointment_id: compromisso.id,
      code: (erro as { code?: string })?.code ?? null,
    });
    return null;
  }
}
