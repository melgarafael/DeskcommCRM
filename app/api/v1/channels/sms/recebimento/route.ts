/**
 * O número de SMS conectado entrega as respostas para este CRM? (#4415)
 *
 * GET → `{ receiving_configured: true | false | null }`, lido na conta do
 *       fornecedor no momento (o `sms_url` do número contra a URL de
 *       recebimento desta conexão). `null` quando não deu para perguntar:
 *       sem conexão ativa, chave que não decifra, rede ou conta fora do ar.
 *
 * Fica fora do GET de `../route.ts` de propósito: aquele responde só com o
 * banco e é o que pinta a tela; este espera a conta de SMS (até o teto de
 * espera do cliente HTTP) e só alimenta o cartão "Receber as respostas".
 *
 * Mesmas portas do GET da conexão: só `admin`, organização da sessão, e 404
 * com o módulo `canal_sms` desligado, antes de ler o banco.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { acharSessaoDeSms, conexaoDeSms, recebimentoDoNumero } from "@/lib/channels/sms";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { basePublicaDaInstalacao } from "@/lib/webhooks/url-publica";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_sms" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "canal_sms", orgId))) return fail("not_found", "Not found", 404, { requestId });

  const sessao = await acharSessaoDeSms(admin, orgId);
  if (!sessao || sessao.archivedAt || !sessao.numeroId || !sessao.webhookPathToken) {
    return ok({ receiving_configured: null }, { requestId });
  }
  const conexao = await conexaoDeSms(admin, { organizationId: orgId, numeroId: sessao.numeroId });
  if (!conexao) return ok({ receiving_configured: null }, { requestId });

  const esperada = `${basePublicaDaInstalacao(req)}/api/v1/webhooks/channel/${sessao.webhookPathToken}`;
  const leitura = await recebimentoDoNumero(conexao, sessao.numeroId, esperada);
  return ok(
    { receiving_configured: leitura === "sem_resposta" ? null : leitura === "apontado" },
    { requestId },
  );
}
