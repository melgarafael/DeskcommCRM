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
import { lerFunis } from "@/app/api/v1/pipelines/_funis";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { Conditions } from "@/lib/automation/conditions";
import { STATUS_CANONICOS, type StatusCanonico } from "@/lib/hotelaria/contrato";
import type { PropriedadeLida } from "@/lib/hotelaria/ingestao";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { chaveDeNome } from "@/lib/leads/stage-editing";
import { logger } from "@/lib/logger";
import { posicaoEntre, slugDeFunil, validarNomeDeFunil } from "@/lib/pipelines/pipeline-editing";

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

// ─── O funil "Hospedagem" (T6, decisão 5) ────────────────────────────────────

/**
 * As cinco etapas, na ordem do quadro. `Cancelado` recebe cancelada E
 * não-compareceu: o banco só admite UMA etapa de perda por funil
 * (`uniq_crm_stages_pipeline_lost`), e o motivo da perda distingue os dois.
 */
export const ETAPAS_DA_HOSPEDAGEM: ReadonlyArray<{
  nome: string;
  slug: string;
  status: readonly StatusCanonico[];
  is_won: boolean;
  is_lost: boolean;
}> = [
  { nome: "Reservado", slug: "reservado", status: ["pendente"], is_won: false, is_lost: false },
  { nome: "Confirmado", slug: "confirmado", status: ["confirmada"], is_won: false, is_lost: false },
  { nome: "Hospedado", slug: "hospedado", status: ["hospedada"], is_won: false, is_lost: false },
  { nome: "Finalizado", slug: "finalizado", status: ["finalizada"], is_won: true, is_lost: false },
  { nome: "Cancelado", slug: "cancelado", status: ["cancelada", "nao_compareceu"], is_won: false, is_lost: true },
];

export const NOME_DO_FUNIL_DA_HOSPEDAGEM = "Hospedagem";

/** Quantos "Hospedagem N" tentar antes de desistir (nome ocupado por funis que não servem). */
const TENTATIVAS_DE_NOME = 20;

export interface FunilDaHospedagem {
  funilId: string;
  etapaPorStatus: Record<StatusCanonico, string>;
  /** `false` quando um "Hospedagem" com as cinco etapas já existia e foi reaproveitado. */
  criado: boolean;
}

function etapaPorStatusDe(idPorSlug: Map<string, string>): Record<StatusCanonico, string> | null {
  const saida: Partial<Record<StatusCanonico, string>> = {};
  for (const etapa of ETAPAS_DA_HOSPEDAGEM) {
    const id = idPorSlug.get(etapa.slug);
    if (!id) return null;
    for (const status of etapa.status) saida[status] = id;
  }
  return saida as Record<StatusCanonico, string>;
}

/**
 * Cria (ou reaproveita) o funil "Hospedagem" da organização e devolve a etapa
 * de cada status, para gravar em `hotelaria_propriedades.etapa_por_status`.
 *
 * Nome já usado: reaproveita o funil se ele tiver as cinco etapas pelos nomes
 * (é o que um segundo hotel da rede encontra); senão tenta "Hospedagem 2",
 * "Hospedagem 3"… pela régua de `validarNomeDeFunil`, a mesma da tela.
 *
 * Os motivos de perda da hotelaria entram no vocabulário do funil
 * (`settings.lost_reasons`), senão o banco recusaria "Reserva cancelada".
 *
 * Duas escritas sem transação, como em `POST /api/v1/pipelines`: se as etapas
 * falham, o funil recém-criado (ainda sem negócio) é apagado. Erro LANÇA.
 */
export async function criarFunilDeHospedagem(
  admin: SupabaseClient,
  orgId: string,
  idioma: Idioma,
): Promise<FunilDaHospedagem> {
  const funis = await lerFunis(admin, orgId);
  const base = traduzir(NOME_DO_FUNIL_DA_HOSPEDAGEM, idioma);
  const nomesDasEtapas = new Map(ETAPAS_DA_HOSPEDAGEM.map((e) => [chaveDeNome(traduzir(e.nome, idioma)), e.slug]));

  for (let n = 1; n <= TENTATIVAS_DE_NOME; n += 1) {
    const nome = n === 1 ? base : `${base} ${n}`;
    const existente = funis.find((f) => !f.is_archived && chaveDeNome(f.name) === chaveDeNome(nome));
    if (existente) {
      const { data, error } = await admin
        .from("crm_stages")
        .select("id, name, is_archived")
        .eq("organization_id", orgId)
        .eq("pipeline_id", existente.id);
      if (error) throw new Error(`hotelaria: leitura das etapas falhou: ${error.message}`);
      const idPorSlug = new Map<string, string>();
      for (const etapa of (data ?? []) as Array<{ id: string; name: string; is_archived?: boolean | null }>) {
        if (etapa.is_archived) continue;
        const slug = nomesDasEtapas.get(chaveDeNome(etapa.name));
        if (slug) idPorSlug.set(slug, etapa.id);
      }
      const etapaPorStatus = etapaPorStatusDe(idPorSlug);
      if (etapaPorStatus) return { funilId: existente.id, etapaPorStatus, criado: false };
      continue;
    }
    if (!validarNomeDeFunil(nome, funis, null).ok) continue;
    return await gravarFunil(admin, orgId, nome, funis, idioma);
  }
  throw new Error("hotelaria: nenhum nome livre para o funil de hospedagem");
}

async function gravarFunil(
  admin: SupabaseClient,
  orgId: string,
  nome: string,
  funis: Awaited<ReturnType<typeof lerFunis>>,
  idioma: Idioma,
): Promise<FunilDaHospedagem> {
  const { data: criado, error } = await admin
    .from("crm_pipelines")
    .insert({
      organization_id: orgId,
      name: nome,
      description: traduzir("Reservas dos hotéis: cada reserva é um negócio que anda com o status.", idioma),
      slug: slugDeFunil(nome, funis.map((f) => f.slug)),
      position: posicaoEntre(funis[funis.length - 1]?.position ?? null, null),
      is_default: funis.filter((f) => !f.is_archived).length === 0,
    })
    .select("id, settings")
    .single();
  if (error || !criado) throw new Error(`hotelaria: criação do funil falhou: ${error?.message ?? "sem linha"}`);
  const funilId = (criado as { id: string }).id;
  const desfazer = () => admin.from("crm_pipelines").delete().eq("organization_id", orgId).eq("id", funilId);

  // O `settings` nasce com o padrão do banco (campos, tags, identidade): os
  // motivos da hotelaria entram MESCLADOS, sem apagar o resto.
  const padrao = ((criado as { settings?: unknown }).settings ?? {}) as Record<string, unknown>;
  const jaTem = Array.isArray(padrao.lost_reasons) ? (padrao.lost_reasons as unknown[]) : [];
  const { error: erroDosMotivos } = await admin
    .from("crm_pipelines")
    .update({ settings: { ...padrao, lost_reasons: [...jaTem, ...Object.values(MOTIVO_DA_PERDA_DO_STATUS)] } })
    .eq("organization_id", orgId)
    .eq("id", funilId);
  if (erroDosMotivos) {
    await desfazer();
    throw new Error(`hotelaria: motivos de perda do funil falharam: ${erroDosMotivos.message}`);
  }

  const { data: etapas, error: erroDasEtapas } = await admin
    .from("crm_stages")
    .insert(
      ETAPAS_DA_HOSPEDAGEM.map((etapa, i) => ({
        organization_id: orgId,
        pipeline_id: funilId,
        name: traduzir(etapa.nome, idioma),
        slug: etapa.slug,
        position: (i + 1) * 1000,
        is_won: etapa.is_won,
        is_lost: etapa.is_lost,
      })),
    )
    .select("id, slug");
  const idPorSlug = new Map(((etapas ?? []) as Array<{ id: string; slug: string }>).map((e) => [e.slug, e.id]));
  const etapaPorStatus = erroDasEtapas ? null : etapaPorStatusDe(idPorSlug);
  if (!etapaPorStatus) {
    await desfazer();
    throw new Error(`hotelaria: criação das etapas falhou: ${erroDasEtapas?.message ?? "etapas incompletas"}`);
  }
  return { funilId, etapaPorStatus, criado: true };
}

/** O campo da condição que filtra pelo funil do negócio (`RuleEditor`, "Funil do negócio"). */
export const CAMPO_DO_FUNIL_DO_NEGOCIO = "lead.pipeline_id";

function citaCampo(no: unknown, campo: string, profundidade = 0): boolean {
  if (profundidade > 8 || no === null || typeof no !== "object") return false;
  if (Array.isArray(no)) return no.some((n) => citaCampo(n, campo, profundidade + 1));
  const o = no as Record<string, unknown>;
  if (o.field === campo) return true;
  return citaCampo(o.all, campo, profundidade + 1) || citaCampo(o.any, campo, profundidade + 1);
}

export interface RegraSemFunil {
  id: string;
  name: string;
  trigger_event: "lead.won" | "lead.lost";
}

/**
 * As regras ATIVAS de negócio ganho/perdido que não filtram pelo funil: com o
 * funil da hospedagem, elas passam a rodar para toda reserva finalizada ou
 * cancelada. A tela as lista antes de confirmar (decisão 5).
 */
export async function regrasDeGanhoPerdaSemFunil(admin: SupabaseClient, orgId: string): Promise<RegraSemFunil[]> {
  const { data, error } = await admin
    .from("automation_rules")
    .select("id, name, trigger_event, conditions")
    .eq("organization_id", orgId)
    .eq("is_active", true)
    .in("trigger_event", ["lead.won", "lead.lost"])
    .order("name", { ascending: true });
  if (error) throw new Error(`hotelaria: leitura das regras falhou: ${error.message}`);
  return ((data ?? []) as Array<RegraSemFunil & { conditions: Conditions | null }>)
    .filter((r) => !citaCampo(r.conditions, CAMPO_DO_FUNIL_DO_NEGOCIO))
    .map(({ id, name, trigger_event }) => ({ id, name, trigger_event }));
}
