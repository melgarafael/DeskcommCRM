/**
 * O NEGÓCIO DA RESERVA: cada reserva vira um card no funil da propriedade, e o
 * card anda de etapa quando o status da reserva muda.
 *
 * Plano: T3 de docs/superpowers/plans/2026-12-03-hotelaria.md (passo 6 do
 * algoritmo). A T6 cria o funil "Hospedagem" e preenche `etapa_por_status`.
 *
 * ─── Por que o card passa pelo escritor canônico ────────────────────────────
 * `createLeadHandler`/`moveLeadHandler` são os escritores de negócio da casa:
 * herdam posição na coluna, dono, `lead.created`, auditoria, timeline e a regra
 * do motivo da perda. Um INSERT aqui seria o segundo escritor, que diverge no
 * primeiro conserto.
 *
 * ─── Por que nunca há dois cards para a mesma reserva ───────────────────────
 * O card nasce com `source = "hotelaria"` e `external_id = <id da reserva>`, e o
 * índice único `uniq_crm_leads_org_source_external` recusa o segundo. Se a
 * gravação do `lead_id` na reserva cair depois de o card nascer, a próxima
 * entrega acha o card pelo índice em vez de criar outro.
 *
 * ─── Por que nunca lança ────────────────────────────────────────────────────
 * O funil é consequência da reserva, não condição: um funil apagado ou uma etapa
 * que não aceita o card não pode fazer o PMS reenviar a reserva para sempre. O
 * erro vira log, e a próxima entrega (mesmo a repetida) reconcilia o card.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { createLeadHandler, moveLeadHandler } from "@/app/api/v1/leads/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { STATUS_CANONICOS, type StatusCanonico } from "@/lib/hotelaria/contrato";
import type { PropriedadeLida } from "@/lib/hotelaria/ingestao";
import { logger } from "@/lib/logger";

/** `crm_leads.source` do card de reserva. */
export const ORIGEM_DO_NEGOCIO = "hotelaria";

/** Para cada status da reserva, a etapa do funil da propriedade (`hotelaria_propriedades.etapa_por_status`). */
export const etapaPorStatusSchema = z.partialRecord(z.enum(STATUS_CANONICOS), z.uuid());
export type EtapaPorStatus = z.infer<typeof etapaPorStatusSchema>;

/**
 * O motivo da perda quando a etapa de destino é de perda. `moveLeadHandler` só
 * o grava se a etapa for mesmo de perda (`is_lost`); nas outras, é ignorado.
 */
export const MOTIVO_DA_PERDA_DO_STATUS: Readonly<Partial<Record<StatusCanonico, string>>> = {
  cancelada: "Reserva cancelada",
  nao_compareceu: "Hóspede não compareceu",
};

/**
 * O motivo de fábrica (`CANONICAL_LOST_REASONS`) quando o funil não cadastrou o
 * da hotelaria: o banco confere o motivo contra o vocabulário do funil, e um
 * funil escolhido pelo operador (não o "Hospedagem" da T6) não conhece
 * "Reserva cancelada". Sem esta segunda tentativa o card nunca chegaria à perda.
 */
export const MOTIVO_DE_FABRICA_DO_STATUS: Readonly<Partial<Record<StatusCanonico, string>>> = {
  cancelada: "cancelled_by_customer",
  nao_compareceu: "other",
};

export interface ReservaDoNegocio {
  id: string;
  lead_id: string | null;
  contact_id: string | null;
  status: StatusCanonico;
  titulo: string;
}

function ddmm(data: string): string {
  return `${data.slice(8, 10)}/${data.slice(5, 7)}`;
}

/** `"Maria Souza · 20/12–23/12"`. Datas `AAAA-MM-DD` (já validadas pelo contrato). */
export function tituloDoNegocio(nome: string, chegada: string, saida: string): string {
  return `${nome} · ${ddmm(chegada)}–${ddmm(saida)}`.slice(0, 200);
}

async function cardPelaReserva(admin: SupabaseClient, orgId: string, reservaId: string): Promise<string | null> {
  const { data } = await admin
    .from("crm_leads")
    .select("id")
    .eq("organization_id", orgId)
    .eq("source", ORIGEM_DO_NEGOCIO)
    .eq("external_id", reservaId)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

interface CardGravado {
  id: string;
  stage_id: string | null;
  pipeline_id: string | null;
}

async function lerCard(admin: SupabaseClient, orgId: string, leadId: string): Promise<CardGravado | null> {
  const { data } = await admin
    .from("crm_leads")
    .select("id, stage_id, pipeline_id")
    .eq("organization_id", orgId)
    .eq("id", leadId)
    .maybeSingle();
  return (data as CardGravado | null) ?? null;
}

async function gravarLeadNaReserva(
  admin: SupabaseClient,
  orgId: string,
  reservaId: string,
  leadId: string,
): Promise<void> {
  // Só preenche o vazio: não troca o card de uma reserva que já tem um. Não
  // toca `updated_at` (quem a avança é só `fn_hotelaria_gravar_reserva`, e a
  // troca condicionada da próxima entrega depende disso).
  const { error } = await admin
    .from("hotelaria_reservas")
    .update({ lead_id: leadId })
    .eq("organization_id", orgId)
    .eq("id", reservaId)
    .is("lead_id", null);
  if (error) {
    logger.error("[hotelaria] o card da reserva não foi ligado à reserva", {
      organization_id: orgId,
      reserva_id: reservaId,
      erro: error.message,
    });
  }
}

async function criarCard(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  propriedade: PropriedadeLida,
  reserva: ReservaDoNegocio,
  funilId: string,
  etapaId: string,
): Promise<string | null> {
  const orgId = propriedade.organization_id;
  let leadId: string | null = null;
  try {
    const card = (await createLeadHandler(
      admin,
      ctx,
      {
        pipeline_id: funilId,
        stage_id: etapaId,
        title: reserva.titulo,
        contact_id: reserva.contact_id ?? undefined,
        tags: [],
        source: ORIGEM_DO_NEGOCIO,
        source_metadata: { hotelaria_propriedade_id: propriedade.id, hotelaria_reserva_id: reserva.id },
        external_id: reserva.id,
      },
      // As isenções da captação por integração: recusar perderia a reserva por
      // uma régua de campo do funil que o PMS não tem como cumprir.
      { exigirCamposDaEtapa: false, exigirPadraoDoCampo: false, manterForaDaLista: true },
    )) as { id: string };
    leadId = card.id;
  } catch (erro) {
    // Corrida ou queda entre criar o card e ligá-lo: o índice único segurou o
    // segundo; o vencedor é relido.
    leadId = await cardPelaReserva(admin, orgId, reserva.id);
    if (!leadId) {
      logger.error("[hotelaria] o card da reserva não pôde ser criado", {
        organization_id: orgId,
        reserva_id: reserva.id,
        erro: erro instanceof Error ? erro.message : String(erro),
      });
      return null;
    }
  }
  await gravarLeadNaReserva(admin, orgId, reserva.id, leadId);
  return leadId;
}

/**
 * Garante o card da reserva na etapa do status dela. Devolve o id do card (ou
 * `null` se não há card). Idempotente: a segunda chamada com a mesma etapa não
 * move nada.
 */
export async function garantirNegocioDaReserva(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  propriedade: PropriedadeLida,
  reserva: ReservaDoNegocio,
): Promise<string | null> {
  const funilId = propriedade.funil_id;
  if (!funilId) return reserva.lead_id;
  const orgId = propriedade.organization_id;
  const etapaId = propriedade.etapa_por_status[reserva.status] ?? null;

  try {
    const card = reserva.lead_id ? await lerCard(admin, orgId, reserva.lead_id) : null;

    if (!card) {
      if (!etapaId) return null;
      return await criarCard(admin, ctx, propriedade, { ...reserva, lead_id: null }, funilId, etapaId);
    }

    // O card foi levado para outro funil por alguém: a etapa daqui não vale lá.
    if (!etapaId || card.pipeline_id !== funilId || card.stage_id === etapaId) return card.id;

    const motivo = MOTIVO_DA_PERDA_DO_STATUS[reserva.status];
    try {
      await moveLeadHandler(admin, ctx, card.id, {
        to_stage_id: etapaId,
        ...(motivo ? { lost_reason: motivo } : {}),
      });
    } catch (erro) {
      const deFabrica = MOTIVO_DE_FABRICA_DO_STATUS[reserva.status];
      if (!deFabrica) throw erro;
      await moveLeadHandler(admin, ctx, card.id, { to_stage_id: etapaId, lost_reason: deFabrica });
    }
    return card.id;
  } catch (erro) {
    logger.error("[hotelaria] o card da reserva não foi atualizado", {
      organization_id: orgId,
      reserva_id: reserva.id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return reserva.lead_id;
  }
}
