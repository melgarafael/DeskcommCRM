/**
 * POST /api/v1/admin/cobranca/indicacoes/repasses — o revendedor marca a
 * comissão de uma indicadora num mês e moeda como paga (#6464, saída 2).
 *
 * A tabela `indicacao_repasses` tem chave única parcial
 * `(organization_id, competencia, moeda) where estornado_em is null`. Repetir
 * o mesmo mês na mesma moeda devolve a linha já gravada, com `200` e
 * `ja_existia: true`, sem duplicar e sem reescrever o valor ou a data; a
 * primeira gravação responde `201` e audita `cobranca.indicacao_paga`. O
 * pagamento em si continua fora do sistema (decisão da #5618, item 4): aqui só
 * se registra o que já foi repassado.
 *
 * PATCH /api/v1/admin/cobranca/indicacoes/repasses — ESTORNO auditado de um
 * lançamento errado: grava `estornado_em`/`estornado_por` na linha original
 * (não apaga), audita `cobranca.indicacao_estornada` só na primeira vez e
 * libera o mês e a moeda para um novo lançamento corrigido.
 */
import { randomUUID } from "node:crypto";

import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdminEscrita,
  type PlatformAdminContext,
} from "@/lib/auth/requirePlatformAdmin";
import { estornarRepasse, registrarRepasse } from "@/lib/cobranca/indicacao";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import {
  estornoDaIndicacaoSchema,
  repasseDaIndicacaoSchema,
} from "@/lib/schemas/cobranca-indicacao-repasse";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();

  let adminCtx: PlatformAdminContext;
  try {
    adminCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "cobranca"))) return fail("not_found", "Not found", 404, { requestId });

  const corpo = repasseDaIndicacaoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    return fail("validation_failed", "Repasse inválido", 400, { requestId, details: corpo.error.flatten() });
  }

  const resultado = await registrarRepasse(admin, {
    indicadorOrganizationId: corpo.data.indicador_organization_id,
    competencia: corpo.data.competencia,
    valorCents: corpo.data.valor_cents,
    moeda: corpo.data.moeda,
    pagoEm: corpo.data.pago_em,
    marcadoPor: adminCtx.user.id,
  });
  if (!resultado.ok) {
    if (resultado.motivo === "indicador_inexistente") {
      return fail("not_found", "Indicadora não encontrada", 404, { requestId });
    }
    if (resultado.motivo === "falha_de_leitura") {
      return fail("internal_error", "Não foi possível ler o repasse", 500, { requestId });
    }
    return fail("internal_error", "Não foi possível registrar o repasse", 500, { requestId });
  }

  if (!resultado.jaExistia) {
    void audit({
      action: "cobranca.indicacao_paga",
      actorUserId: adminCtx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      resourceType: "indicacao_repasse",
      resourceId: resultado.repasse.id,
      requestId,
      metadata: {
        indicador_organization_id: corpo.data.indicador_organization_id,
        competencia: corpo.data.competencia,
        valor_cents: corpo.data.valor_cents,
        moeda: corpo.data.moeda,
        pago_em: corpo.data.pago_em,
      },
    });
  }

  return ok(
    { ...resultado.repasse, ja_existia: resultado.jaExistia },
    { status: resultado.jaExistia ? 200 : 201, requestId },
  );
}

export async function PATCH(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();

  let adminCtx: PlatformAdminContext;
  try {
    adminCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "cobranca"))) return fail("not_found", "Not found", 404, { requestId });

  const corpo = estornoDaIndicacaoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    return fail("validation_failed", "Estorno inválido", 400, { requestId, details: corpo.error.flatten() });
  }

  const resultado = await estornarRepasse(admin, {
    id: corpo.data.id,
    estornadoPor: adminCtx.user.id,
  });
  if (!resultado.ok) {
    if (resultado.motivo === "repasse_inexistente") {
      return fail("not_found", "Repasse não encontrado", 404, { requestId });
    }
    if (resultado.motivo === "falha_de_leitura") {
      return fail("internal_error", "Não foi possível ler o repasse", 500, { requestId });
    }
    return fail("internal_error", "Não foi possível estornar o repasse", 500, { requestId });
  }

  if (!resultado.jaEstornado) {
    void audit({
      action: "cobranca.indicacao_estornada",
      actorUserId: adminCtx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      resourceType: "indicacao_repasse",
      resourceId: resultado.repasse.id,
      requestId,
      metadata: {
        indicador_organization_id: resultado.repasse.indicadorOrganizationId,
        competencia: resultado.repasse.competencia,
        valor_cents: resultado.repasse.valorCents,
        moeda: resultado.repasse.moeda,
        pago_em: resultado.repasse.pagoEm,
      },
    });
  }

  return ok({ ...resultado.repasse, ja_estornado: resultado.jaEstornado }, { requestId });
}
