/**
 * GET/POST /api/v1/cron/hotelaria-data-da-estadia — a varredura do gatilho
 * "Alguns dias antes ou depois da chegada ou da saída" (módulo opcional
 * `hotelaria`, T5 de docs/superpowers/plans/2026-12-03-hotelaria.md).
 *
 * Molde: `app/api/v1/cron/lead-date-field-due` (o gatilho de data do funil). A
 * véspera da chegada não é acontecimento — passa em silêncio. Este cron a
 * transforma em evento (`hotelaria.data_da_estadia` no `event_log`), e quem
 * decide o que fazer é a regra de automação que a empresa montou.
 *
 * ═══ SÓ QUEM PEDIU ═══
 *
 * Módulo não instalado: sai na primeira pergunta, sem tocar em tabela de
 * hotelaria (nem existem). Depois, começa pelas REGRAS ativas do gatilho: sem
 * nenhuma, a rodada não lê reserva e não audita. Por organização, a hotelaria
 * precisa estar ligada e a organização operante (`hotelariaLigada`).
 *
 * ═══ A HORA É A DO HOTEL ═══
 *
 * Uma rede pode ter hotel em Fortaleza e em Lisboa. "Amanhã" é o do HOTEL
 * (`hotelaria_propriedades.fuso`), e a varredura só age na propriedade cujo
 * relógio marca `HORA_DA_VARREDURA` (9h): a mensagem sai numa hora decente e
 * uma vez por dia.
 *
 * ═══ UMA VEZ POR RESERVA, POR REGRA, POR DATA ═══
 *
 * A trava vive no `event_log` (`regra:reserva:data_alvo`). Sem janela de tempo:
 * a rodada das 9h roda de novo no dia seguinte e a mesma reserva não pode
 * receber o "falta 1 dia" duas vezes. Com a data na chave, a chegada remarcada
 * REARMA o aviso — é outro episódio.
 *
 * ═══ O EVENTO É DIRIGIDO A UMA REGRA ═══
 *
 * `rule_id` no payload: a véspera (`dias: -1`) e o "obrigado" (`saida`, `+1`)
 * são regras do mesmo gatilho, e sem ele uma acordaria a outra
 * (`regraDoEvento`, `lib/automation/engine.ts`).
 *
 * ═══ O QUE NÃO FOI MEDIDO ═══
 *
 * O custo numa rede grande. A busca tem índice para as duas âncoras
 * (`(organization_id, chegada)` e `(organization_id, saida)`, migration 9636);
 * o plano de execução contra um Postgres com volume não foi exercitado.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import {
  TAMANHO_DO_LOTE,
  TETO_POR_ORGANIZACAO,
  diaLocal,
  eHoraDaVarredura,
  fusoDaOrganizacao,
} from "@/lib/automation/cron-de-data";
import {
  GATILHO_DA_ESTADIA,
  chaveDoAvisoDaEstadia,
  configDaEstadia,
  dataDaAncora,
  statusDaVarredura,
} from "@/lib/hotelaria/gatilhos";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Regra = { id: string; organization_id: string; trigger_config: unknown };
type Propriedade = { id: string; fuso: string | null };
type Reserva = { id: string; contact_id: string | null };

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "hotelaria"))) return ok({ pulado: "modulo_desligado" }, { requestId });

  const agora = new Date();
  const { data: regras, error: erroRegras } = await admin
    .from("automation_rules")
    .select("id, organization_id, trigger_config")
    .eq("trigger_event", GATILHO_DA_ESTADIA)
    .eq("is_active", true);
  if (erroRegras) {
    logger.error("[hotelaria.data-da-estadia] consulta de regras falhou", { error: erroRegras.message, requestId });
    return fail("internal_error", "Failed to read automation rules.", 500, { requestId });
  }

  const todas = (regras ?? []) as Regra[];
  let emitidos = 0;
  let examinadas = 0;
  const pulados: Record<string, number> = {};
  const pular = (motivo: string, quantos = 1) => {
    pulados[motivo] = (pulados[motivo] ?? 0) + quantos;
  };

  const organizacoes = [...new Set(todas.map((r) => r.organization_id))].slice(0, TAMANHO_DO_LOTE);
  for (const org of organizacoes) {
    if (!(await hotelariaLigada(admin, org))) {
      pular("hotelaria_desligada");
      continue;
    }
    const { data: props, error: erroProps } = await admin
      .from("hotelaria_propriedades")
      .select("id, fuso")
      .eq("organization_id", org)
      .eq("ativa", true);
    if (erroProps) {
      logger.error("[hotelaria.data-da-estadia] consulta de hotéis falhou", {
        organization_id: org,
        error: erroProps.message,
        requestId,
      });
      pular("consulta_falhou");
      continue;
    }

    for (const propriedade of (props ?? []) as Propriedade[]) {
      let hojeLocal: string;
      try {
        // Fuso digitado errado não derruba os outros hotéis.
        const fuso = fusoDaOrganizacao(propriedade.fuso);
        if (!eHoraDaVarredura(agora, fuso)) continue;
        hojeLocal = diaLocal(agora, fuso);
      } catch {
        pular("fuso_invalido");
        continue;
      }

      for (const regra of todas) {
        if (regra.organization_id !== org) continue;
        const config = configDaEstadia(regra.trigger_config);
        if (!config) {
          pular("config_invalida");
          continue;
        }
        const dataAlvo = dataDaAncora(hojeLocal, config.dias);
        if (!dataAlvo) {
          pular("config_invalida");
          continue;
        }

        const { data: achadas, error } = await admin
          .from("hotelaria_reservas")
          .select("id, contact_id")
          .eq("organization_id", org)
          .eq("propriedade_id", propriedade.id)
          .eq(config.ancora, dataAlvo)
          .in("status", statusDaVarredura(config))
          .order("id", { ascending: true })
          .limit(TETO_POR_ORGANIZACAO);
        if (error) {
          logger.error("[hotelaria.data-da-estadia] consulta de reservas falhou", {
            organization_id: org,
            rule_id: regra.id,
            error: error.message,
            requestId,
          });
          pular("consulta_falhou");
          continue;
        }
        const reservas = (achadas ?? []) as Reserva[];
        if (reservas.length === 0) continue;
        examinadas += reservas.length;

        // Sem contato não há a quem mandar: a ingestão já abriu o aviso de
        // "reserva sem contato alcançável" na Central.
        const comContato = reservas.filter((r): r is Reserva & { contact_id: string } => Boolean(r.contact_id));
        if (comContato.length < reservas.length) pular("sem_contato", reservas.length - comContato.length);

        const jaAvisadas = new Set<string>();
        let travaLegivel = true;
        for (let i = 0; i < comContato.length && travaLegivel; i += TAMANHO_DO_LOTE) {
          // Match the full reminder key before PostgREST caps the response.
          // A guest's other stays can otherwise hide an existing receipt.
          const lote = comContato.slice(i, i + TAMANHO_DO_LOTE).map((r) => r.id);
          const { data: anteriores, error: erroAnteriores } = await admin
            .from("event_log")
            .select("payload")
            .eq("organization_id", org)
            .eq("event_type", GATILHO_DA_ESTADIA)
            .eq("payload->>rule_id", regra.id)
            .eq("payload->>data_alvo", dataAlvo)
            .in("payload->>reserva_id", lote);
          if (erroAnteriores) {
            logger.error("[hotelaria.data-da-estadia] trava ilegível, regra pulada nesta rodada", {
              organization_id: org,
              rule_id: regra.id,
              error: erroAnteriores.message,
              requestId,
            });
            travaLegivel = false;
            continue;
          }
          for (const anterior of (anteriores ?? []) as Array<{ payload: Record<string, unknown> | null }>) {
            const p = anterior.payload ?? {};
            if (typeof p.reserva_id === "string" && typeof p.data_alvo === "string") {
              jaAvisadas.add(chaveDoAvisoDaEstadia(regra.id, p.reserva_id, p.data_alvo));
            }
          }
        }
        // Sem saber o que já saiu, não emite: aviso em DOBRO ao hóspede é pior
        // que aviso perdido (o erro fica no log para quem opera).
        if (!travaLegivel) {
          pular("trava_ilegivel", comContato.length);
          continue;
        }

        for (const reserva of comContato) {
          if (jaAvisadas.has(chaveDoAvisoDaEstadia(regra.id, reserva.id, dataAlvo))) {
            pular("ja_emitido");
            continue;
          }
          const { error: erroEvento } = await admin.rpc("emit_event" as never, {
            p_event_type: GATILHO_DA_ESTADIA,
            p_entity_kind: "contact",
            p_entity_id: reserva.contact_id,
            p_payload: {
              rule_id: regra.id,
              reserva_id: reserva.id,
              propriedade_id: propriedade.id,
              ancora: config.ancora,
              dias: config.dias,
              data_alvo: dataAlvo,
            },
            p_metadata: { actor_kind: "system", source: "cron/hotelaria-data-da-estadia" },
            p_organization_id: org,
          } as never);
          if (erroEvento) {
            logger.error("[hotelaria.data-da-estadia] emit_event falhou", {
              organization_id: org,
              rule_id: regra.id,
              reserva_id: reserva.id,
              error: erroEvento.message,
              requestId,
            });
            pular("emissao_falhou");
            continue;
          }
          emitidos += 1;
        }
      }
    }
  }

  // Rodada sem efeito não audita (CLAUDE.md, audit log; cerca
  // `tests/unit/cron-audita-so-quando-ha-efeito.test.ts`).
  if (emitidos > 0) {
    void audit({
      action: "cron.hotelaria_stay_date",
      organizationId: null,
      bypassedRls: true,
      requestId,
      metadata: { emitidos, examinadas, pulados },
    });
  }
  return ok({ organizacoes: organizacoes.length, regras: todas.length, examinadas, emitidos, pulados }, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
