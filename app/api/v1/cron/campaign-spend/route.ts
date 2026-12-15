/**
 * GET/POST /api/v1/cron/campaign-spend — fecha o gasto de ONTEM.
 *
 * O dia fechado vira linha em `meta_campaign_metrics` (migration 9719), e
 * é a ponta que a medição de campanha cruza com o resultado do CRM — CPL,
 * CPQL, CPA e ROAS saem dali, não do Gerenciador (gap G6). A varredura
 * mora em `lib/plataformas-de-anuncio/meta/fecho-do-gasto.ts`; esta rota é
 * só o relógio: autentica, fecha o dia para cada organização com leitura
 * conectada e audita **quando gravou**.
 *
 * Rodada que não gravou linha nenhuma não audita — é o critério do
 * `CLAUDE.md` e o que `tests/unit/cron-audita-so-quando-ha-efeito.test.ts`
 * varre no AST. A falha nomeada (token, cota, conta sem padrão) é
 * resposta, não linha de auditoria: quem opera vê na trilha do dia o que
 * faltou pelo `gravadas` e o `motivo` de cada organização.
 *
 * Sem piso ocioso de propósito: a varredura é barata (uma consulta que
 * devolve vazio na instalação sem leitura), e o dia do gasto é a peça que
 * o funil precisa para existir — desligá-la em instalação parada
 * reescreveria a história.
 *
 * Auth: mesmo contrato dos demais crons (Bearer INTERNAL_SECRET, fail-closed).
 *
 * NOTA DE DEPLOY: não há `vercel.json` neste repo (self-host). O
 * agendamento vive no serviço `scheduler` do `docker-compose.prod.yml`
 * (`docker/scheduler/entrypoint.sh`), diário às 04:50, com as outras
 * varreduras de madrugada.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { logger } from "@/lib/logger";
import {
  diaFechado,
  fecharGastoDaOrganizacao,
  organizacoesComLeituraDaMeta,
} from "@/lib/plataformas-de-anuncio/meta/fecho-do-gasto";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const dia = diaFechado();
  const organizacoes = await organizacoesComLeituraDaMeta(admin);

  const resumo: Array<{ organization_id: string; ok: boolean; gravadas: number; motivo: string | null }> = [];
  let gravadas = 0;

  for (const organizationId of organizacoes) {
    const resultado = await fecharGastoDaOrganizacao(admin, organizationId, dia);
    gravadas += resultado.gravadas;
    resumo.push({
      organization_id: organizationId,
      ok: resultado.ok,
      gravadas: resultado.gravadas,
      motivo: resultado.motivo,
    });
    if (!resultado.ok) {
      logger.warn("[cron.campaign-spend] organização ficou sem linha", {
        organization_id: organizationId,
        dia,
        motivo: resultado.motivo,
      });
    }
  }

  if (gravadas > 0) {
    void audit({
      action: "cron.campaign_spend",
      organizationId: null,
      bypassedRls: true,
      metadata: { dia, gravadas, organizacoes: resumo },
      requestId,
    });
  }

  return ok({ dia, gravadas, organizacoes: resumo }, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
