/**
 * GET/POST /api/v1/cron/nota-da-equipe — issue #5348.
 *
 * A NOTA NAS CONVERSAS QUE A EQUIPE CONDUZ. Cliente bom atendido direto no
 * celular, com a IA fora, não tem turno de agente — e sem turno não nasce
 * `lead_checkpoints`, sem checkpoint não nasce `crm_lead_scores`. Na instalação
 * do relato, 31 de 286 negócios abertos tinham nota, e o Radar ignorava
 * justamente as conversas mais quentes.
 *
 * Esta rota é o consumidor: por organização, pega as conversas em que a equipe
 * falou DEPOIS do último checkpoint, cuja última mensagem já passou do debounce,
 * e roda `analisaConversaDaEquipe` — o mesmo pipeline de checkpoint, o mesmo
 * BANT e a MESMA régua de nota do turno da IA. Nada é respondido ao cliente e
 * `crm_leads` não é tocado.
 *
 * Auth: mesmo contrato dos demais crons (Bearer INTERNAL_CRON_SECRET|
 * INTERNAL_SECRET, fail-closed).
 *
 * DEPLOY: agendada no serviço `scheduler` (`docker/scheduler/entrypoint.sh`), a
 * cada 10 min. O debounce de 30 min é da REGRA, não do relógio do cron — rodar
 * miúdo só faz a conversa ser lida perto de quando deve.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { capacidadesLigadas } from "@/lib/organizacao/capacidades";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requestTurnDeps } from "@/lib/agent-engine/agent/request-deps";
import { varreConversasDaEquipe, type ResumoDaVarredura } from "@/lib/leads/nota-da-mao-da-equipe";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Teto de orgs por invocação — a próxima passada pega o resto. */
const ORG_LIMIT = 50;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();

  const { data: rows, error } = await admin
    .from("crm_leads")
    .select("organization_id")
    .eq("status", "open");
  if (error) {
    logger.error("[nota-da-equipe] query failed", { error: error.message, requestId });
    return fail("internal_error", "Failed to list organizations.", 500, { requestId });
  }

  // Organização parada não consome modelo: esta varredura lê conversa e roda o
  // pipeline de checkpoint para cada negócio aberto. O filtro vem ANTES do corte
  // do ORG_LIMIT — parada que entra na lista gasta cota da passada e empurra as
  // operantes para a próxima. A cerca que olha isto é
  // `tests/unit/cron-respeita-org-operante.test.ts`.
  const paradas = new Set(await idsDeOrgsParadas(admin));

  const candidatas = [
    ...new Set(((rows ?? []) as Array<{ organization_id: string }>).map((r) => r.organization_id)),
  ].filter((org) => !paradas.has(org));

  // A rotina nasce DESLIGADA e a leitura gasta IA: só a empresa com a
  // capacidade `nota_da_equipe` em `true` entra. Ausência, `false`, lixo ou
  // erro de leitura deixam de fora — fail-closed, como `sePropostasDesligadas`.
  // O filtro vem ANTES do corte do ORG_LIMIT para a desligada não gastar cota
  // da passada. Erro de leitura não derruba o cron: ninguém é lido nesta volta.
  const fusoPorOrg = new Map<string, string | null>();
  if (candidatas.length > 0) {
    const { data: orgRows, error: erroOrgs } = await admin
      .from("organizations")
      .select("id, settings, timezone");
    if (erroOrgs) {
      logger.warn(
        "[nota-da-equipe] leitura da chave das empresas falhou — nenhuma organização lê nesta passada",
        {
          error: erroOrgs.message,
          requestId,
        },
      );
    } else {
      for (const o of (orgRows ?? []) as Array<{
        id: string;
        settings: unknown;
        timezone: string | null;
      }>) {
        if (capacidadesLigadas(o.settings, []).includes("nota_da_equipe")) {
          fusoPorOrg.set(o.id, o.timezone ?? null);
        }
      }
    }
  }

  const orgs = candidatas.filter((org) => fusoPorOrg.has(org)).slice(0, ORG_LIMIT);

  const pool = getRequestPool();
  const deps = requestTurnDeps();
  const total: ResumoDaVarredura = {
    conversas: 0,
    analisadas: 0,
    checkpoints: 0,
    notas: 0,
    puladas: 0,
    falhas: 0,
  };
  const comErro: string[] = [];

  for (const org of orgs) {
    try {
      const r = await varreConversasDaEquipe(pool, deps, {
        organizationId: org,
        fuso: fusoPorOrg.get(org) ?? null,
      });
      total.conversas += r.conversas;
      total.analisadas += r.analisadas;
      total.checkpoints += r.checkpoints;
      total.notas += r.notas;
      total.puladas += r.puladas;
      total.falhas += r.falhas;
    } catch (e) {
      // Uma organização que falha não derruba as outras — e não some: o nome
      // dela fica no resumo, porque "zero conversas" e "a org quebrou" são
      // indistinguíveis quando só o contador volta.
      comErro.push(org);
      logger.error("[nota-da-equipe] org falhou", {
        organizationId: org,
        error: e instanceof Error ? e.message : String(e),
        requestId,
      });
    }
  }

  if (total.falhas > 0) {
    logger.warn("[nota-da-equipe] conversas sem checkpoint nesta passada", {
      falhas: total.falhas,
      requestId,
    });
  }

  const resumo = {
    organizations: orgs.length,
    conversas: total.conversas,
    analisadas: total.analisadas,
    checkpoints: total.checkpoints,
    notas: total.notas,
    puladas: total.puladas,
    conversas_com_erro: total.falhas,
    organizations_com_erro: comErro.length,
  };

  // A rodada que gravou nota ou falhou deixa linha na trilha; a vazia não
  // (`tests/unit/cron-audita-so-quando-ha-efeito.test.ts`).
  if (total.checkpoints > 0 || total.falhas > 0 || comErro.length > 0) {
    void audit({
      action: "lead.nota_da_equipe_run",
      organizationId: null,
      bypassedRls: true,
      metadata: resumo,
      requestId,
    });
  }

  return ok(resumo, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
