import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { marcaDaSaida } from "@/lib/branding/saida";
import { enviarEmailDaOrganizacao } from "@/lib/email/envio-da-organizacao";
import { idiomaDoEmailDaOrganizacao } from "@/lib/email/idioma-da-organizacao";
import { buildEmailDaManifestacao } from "@/lib/email/templates/manifestacao-da-ouvidoria";
import { env } from "@/lib/env";
import type { EventHandler, HandlerResult } from "@/lib/event-log/dispatcher";
import { logger } from "@/lib/logger";
import { ouvidoriaDeclarada } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  ENTIDADE_DA_MANIFESTACAO,
  EVENTO_MANIFESTACAO_REGISTRADA,
  gravarResultadoDoAviso,
  type StatusDoAviso,
} from "./aviso";

export const AVISO_DA_OUVIDORIA_HANDLER_KEY = "ouvidoria-aviso-por-email.v1";

const resultado = (status: HandlerResult["status"], detail?: string): HandlerResult => ({
  consumer_key: AVISO_DA_OUVIDORIA_HANDLER_KEY,
  status,
  ...(detail ? { detail } : {}),
});

async function enviar(
  admin: SupabaseClient,
  organizationId: string,
  manifestacao: { id: string; protocolo: string },
  to: string,
): Promise<StatusDoAviso> {
  try {
    const email = buildEmailDaManifestacao({
      protocolo: manifestacao.protocolo,
      link: `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}/app/ouvidoria/${manifestacao.id}`,
      marca: await marcaDaSaida(organizationId),
      idioma: await idiomaDoEmailDaOrganizacao(organizationId),
    });
    const r = await enviarEmailDaOrganizacao(admin, organizationId, { to, ...email, origem: "ouvidoria" });
    if (r.ok) return "enviado";
    logger.warn("[ouvidoria] o aviso por e-mail não saiu", {
      organization_id: organizationId,
      manifestacao_id: manifestacao.id,
      motivo: r.error ?? "desconhecido",
      via: r.via,
    });
    return r.error === "not_configured" ? "sem_servidor" : "falhou";
  } catch (erro) {
    logger.error("[ouvidoria] o envio do aviso por e-mail quebrou", {
      organization_id: organizationId,
      manifestacao_id: manifestacao.id,
      erro: erro instanceof Error ? erro.name : "desconhecido",
    });
    return "falhou";
  }
}

export const avisoDaOuvidoriaPorEmailHandler: EventHandler = {
  key: AVISO_DA_OUVIDORIA_HANDLER_KEY,
  naOrgParada: "pula",
  events: [EVENTO_MANIFESTACAO_REGISTRADA],
  async handle(row): Promise<HandlerResult> {
    if (!row.entity_id) return resultado("skipped", "sem_manifestacao");
    const admin = createAdminClient();
    const organizationId = row.organization_id;

    const { data: org, error: erroDaOrg } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", organizationId)
      .maybeSingle();
    if (erroDaOrg) return resultado("error", "configuracao_ilegivel");
    const destinatario = ouvidoriaDeclarada(org?.settings).email_do_aviso;

    const { data: reservada, error: erroDaReserva } = await admin
      .from("ouvidoria_manifestacoes")
      .update({ aviso_status: destinatario ? "enviando" : null })
      .eq("organization_id", organizationId)
      .eq("id", row.entity_id)
      .eq("aviso_status", "pendente")
      .select("id, protocolo")
      .maybeSingle();
    if (erroDaReserva) return resultado("error", "reserva_falhou");
    if (!reservada || !destinatario) return resultado("skipped", "nada_a_enviar");

    const status = await enviar(admin, organizationId, reservada, destinatario);
    await gravarResultadoDoAviso(admin, organizationId, reservada.id, status);
    await audit({
      action: "ouvidoria.aviso_por_email",
      organizationId,
      resourceType: ENTIDADE_DA_MANIFESTACAO,
      resourceId: reservada.id,
      bypassedRls: true,
      metadata: { resultado: status },
    });
    return resultado("ok");
  },
};
