/**
 * O consumidor das conversões de ETAPA da Meta (migration 0524).
 *
 * O par de `qualificacao.handler.ts`, que faz o mesmo para o Google: quando um
 * negócio entra numa etapa com regra da Meta ligada, o evento padrão escolhido
 * (`InitiateCheckout`, `LeadSubmitted`…) vai ao conjunto de dados da Meta — só
 * para quem veio de anúncio da Meta, pelo clique-para-WhatsApp ou pela página
 * com UTM da Meta (`leitura-da-atribuicao.ts`).
 *
 * As travas são as mesmas do Google, e na mesma ordem:
 *  - o que já foi enviado não sai de novo (sair e voltar à etapa não duplica);
 *  - movimento anterior à regra não envia (`configured_at`: ligar uma regra
 *    não despeja o histórico do funil na Meta);
 *  - a etapa precisa ser desta organização e estar aberta (ganho é a compra, e
 *    é do consumidor de venda; perda não é conversão).
 *
 * O reenvio (`ad_conversion.retry_requested`) usa o RETRATO gravado no primeiro
 * envio — quando aconteceu e qual evento —, nunca a regra de agora.
 */
import { z } from "zod";
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";
import { processarConversao } from "./envio.handler";
import { lerRegistro } from "./registro-de-envio";
import { ehEventoDeEtapaMeta, lerRegraMetaDaEtapa, type EventoDaPagina } from "./regras-meta";

const KEY = "conversoes.etapa_meta";
const ignorar = (detail: string): HandlerResult => ({
  consumer_key: KEY,
  status: "skipped",
  detail,
});

async function enviar(
  row: EventRow,
  evento: `MetaEtapa:${string}`,
  ocorridoEm: string,
  eventoMeta: string,
  identificadores?: readonly string[],
  identificadoresExigidos?: string[],
  eventoMetaDaPagina?: EventoDaPagina | null,
): Promise<HandlerResult> {
  const resultado = await processarConversao(row, {
    ocorridoEm,
    evento,
    eventoMeta,
    ...(eventoMetaDaPagina !== undefined ? { eventoMetaDaPagina } : {}),
    // A ESCOLHA da etapa (#5391): o que o payload pode carregar.
    ...(identificadores ? { identificadores } : {}),
    // O MÍNIMO da etapa (#5391): vazio = sem mínimo = o payload de hoje.
    identificadoresExigidos,
  });
  return { ...resultado, consumer_key: KEY };
}

async function handle(row: EventRow): Promise<HandlerResult> {
  if (!row.entity_id) return ignorar("sem_entidade");
  const admin = createAdminClient();
  try {
    if (row.event_type === "ad_conversion.retry_requested") {
      const evento = row.payload.event_name;
      if (!ehEventoDeEtapaMeta(evento)) return ignorar("outro_evento");
      const registro = await lerRegistro(admin, row.organization_id, row.entity_id, evento);
      if (registro?.status === "sent") return ignorar("ja_enviada");
      if (!registro?.event_occurred_at || !registro.meta_event_name)
        return ignorar("sem_etapa_registrada");
      // A escolha e o mínimo (#5391) NÃO são retrato: vêm da regra de hoje, a
      // mesma que o envio original leu. Sem eles o reenvio sairia com o padrão
      // e marcaria como enviado um evento que a regra não deixa sair. A chave é
      // `MetaEtapa:<id>`; regra apagada cai no padrão e sem mínimo.
      const regra = await lerRegraMetaDaEtapa(
        admin,
        row.organization_id,
        evento.slice("MetaEtapa:".length),
      );
      return await enviar(
        row,
        evento,
        registro.event_occurred_at,
        registro.meta_event_name,
        regra?.identificadores,
        regra?.identificadoresExigidos,
      );
    }

    if (row.event_type !== "lead.stage_changed") return ignorar("outro_evento");
    const etapaId = z.uuid().safeParse(row.payload.to_stage_id);
    if (!etapaId.success || !row.created_at || !Number.isFinite(Date.parse(row.created_at)))
      return ignorar("sem_etapa_ou_data");

    const regra = await lerRegraMetaDaEtapa(admin, row.organization_id, etapaId.data);
    if (!regra || !regra.enabled) return ignorar("etapa_sem_regra_meta");
    if (!ehEventoDeEtapaMeta(regra.eventName)) return ignorar("regra_invalida");

    const registro = await lerRegistro(admin, row.organization_id, row.entity_id, regra.eventName);
    if (registro?.status === "sent") return ignorar("ja_enviada");
    // A nova tentativa do próprio handler cai aqui (o registro já tem o
    // retrato): a escolha e o mínimo da regra vão junto, senão ela sairia com o
    // padrão em vez do que a etapa escolheu.
    if (registro?.event_occurred_at && registro.meta_event_name)
      return await enviar(
        row,
        regra.eventName,
        registro.event_occurred_at,
        registro.meta_event_name,
        regra.identificadores,
        regra.identificadoresExigidos,
      );

    if (Date.parse(row.created_at) < Date.parse(regra.configuredAt))
      return ignorar("anterior_a_configuracao");

    const { data: etapa, error: erroEtapa } = await admin
      .from("crm_stages")
      .select("id")
      .eq("organization_id", row.organization_id)
      .eq("id", etapaId.data)
      .eq("is_won", false)
      .eq("is_lost", false)
      .maybeSingle();
    if (erroEtapa) throw erroEtapa;
    if (!etapa) return ignorar("etapa_invalida");

    return await enviar(
      row,
      regra.eventName,
      row.created_at,
      regra.metaEvent,
      // A escolha da etapa viaja com o evento (#5391), lida na mesma consulta
      // da regra — que lança em erro, e o `catch` abaixo reagenda.
      regra.identificadores,
      // O mínimo É da regra de agora: sem ele o evento sairia marcado como
      // enviado carregando menos do que a etapa exige hoje.
      regra.identificadoresExigidos,
      // Evento alternativo para quem veio pela página do anúncio (#5190).
      regra.metaEventDaPagina,
    );
  } catch {
    return {
      consumer_key: KEY,
      status: "retry",
      retry_at: new Date(Date.now() + 300_000).toISOString(),
      detail: "Não foi possível processar o evento de etapa da Meta. Nova tentativa agendada.",
    };
  }
}

export const conversaoDeEtapaMetaHandler: EventHandler = {
  key: KEY,
  naOrgParada: "pula",
  events: ["lead.stage_changed", "ad_conversion.retry_requested"],
  handle,
};
