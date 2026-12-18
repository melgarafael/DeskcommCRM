/**
 * Quanto o canal de SMS custou neste mês? (#4415)
 *
 * GET → o uso de mensagens da conta de SMS conectada no mês corrente, lido na
 *       própria conta (o que ela cobra): SMS, MMS, taxas das operadoras e do
 *       registro de remetente, e o total. `data: null` quando não há conexão
 *       ativa, a chave não decifra, ou a conta não respondeu.
 *
 * Fica à parte do GET da conexão (`../route.ts`) porque espera o fornecedor;
 * o estado da conexão não deve esperar junto. Mesmas portas: só `admin`,
 * organização da sessão, 404 com o módulo `canal_sms` desligado antes de ler o
 * banco. Só leitura: nada é gravado nem auditado.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { acharSessaoDeSms, conexaoDeSms, usoDoMes } from "@/lib/channels/sms";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_sms" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "canal_sms", orgId))) return fail("not_found", "Not found", 404, { requestId });

  const sessao = await acharSessaoDeSms(admin, orgId);
  if (!sessao || sessao.archivedAt || !sessao.numeroId) return ok(null, { requestId });
  const conexao = await conexaoDeSms(admin, { organizationId: orgId, numeroId: sessao.numeroId });
  if (!conexao) return ok(null, { requestId });

  const lido = await usoDoMes(conexao);
  if (!lido.ok) {
    logger.warn("[sms] uso do mês não lido na conta", {
      organization_id: orgId,
      detail: lido.detalhe.slice(0, 160),
      request_id: requestId,
    });
    return ok(null, { requestId });
  }
  const u = lido.uso;
  return ok(
    {
      period_start: u.inicio,
      period_end: u.fim,
      as_of: u.atualizadoEm,
      currency: u.moeda,
      sms: { messages: u.sms.mensagens, price: u.sms.preco },
      mms: { messages: u.mms.mensagens, price: u.mms.preco },
      carrier_fees: u.taxasDasOperadoras,
      registration_fees: u.registroA2p,
      total: u.total,
    },
    { requestId },
  );
}
