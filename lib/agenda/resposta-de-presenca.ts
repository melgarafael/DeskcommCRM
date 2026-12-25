/**
 * A metade com banco da confirmação de presença (#5147).
 *
 * A decisão mora em `confirmacao-de-presenca.ts`; aqui só se traduz o
 * repositório para o PostgREST. `presence_confirmation` e
 * `presence_confirmation_at` vivem em `calendar_appointments` (migration 9736).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  normalizarEstadoDePresenca,
  registrarRespostaDePresenca,
  type CompromissoDePresenca,
  type DesfechoDePresenca,
  type RepositorioDePresenca,
} from "@/lib/agenda/confirmacao-de-presenca";

export async function capturarRespostaDePresenca(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    contactId: string;
    payload: string | null | undefined;
    respondidoEm: Date;
  },
): Promise<DesfechoDePresenca> {
  let registro: CompromissoDePresenca | null = null;

  const repo: RepositorioDePresenca = {
    async lerCompromisso(organizationId, appointmentId) {
      const { data, error } = await admin
        .from("calendar_appointments")
        .select("id, organization_id, contact_id, status, starts_at, presence_confirmation")
        .eq("id", appointmentId)
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (error || !data) return null;
      const linha = data as {
        id: string;
        organization_id: string;
        contact_id: string | null;
        status: string;
        starts_at: string;
        presence_confirmation: string | null;
      };
      registro = {
        id: linha.id,
        organizationId: linha.organization_id,
        contactId: linha.contact_id,
        status: linha.status,
        startsAt: linha.starts_at,
        presenceConfirmation: normalizarEstadoDePresenca(linha.presence_confirmation),
      };
      return registro;
    },

    async gravarResposta({ organizationId, appointmentId, contactId, de, para, respondidoEm }) {
      void registro;
      const { data, error } = await admin
        .from("calendar_appointments")
        .update({
          presence_confirmation: para,
          presence_confirmation_at: respondidoEm.toISOString(),
        })
        .eq("id", appointmentId)
        .eq("organization_id", organizationId)
        .eq("contact_id", contactId)
        .eq("presence_confirmation", de)
        .in("status", ["pending", "confirmed"])
        .select("id")
        .maybeSingle();
      if (error) return false;
      return Boolean(data);
    },
  };

  return registrarRespostaDePresenca(repo, input);
}
