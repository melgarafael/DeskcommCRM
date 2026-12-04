/**
 * POST /api/v1/admin/tenants/[id]/assinatura/pagamento — "Registrar pagamento"
 * (issue #5430: revendedor em país sem provedor conectado).
 *
 * O dono da instalação recebeu a transferência/Pix e confirma À MÃO. A ação:
 *   - grava o pagamento na linha (`pagamento_manual_*`: dia, valor, referência,
 *     quem confirmou e quando) — é a trilha, não um "estado como se o provedor
 *     tivesse confirmado";
 *   - ativa a assinatura até o fim do período comprado (mensal/anual, o plano
 *     anual cabe — não é o teto de 60 dias do "Dar prazo"), zera dívida, prazo
 *     e avisos, e a régua volta a avisar quando o período vencer;
 *   - reativa na hora quem a cobrança suspendeu.
 *
 * COM provedor conectado a rota RECUSA (409 `com_provedor`): quem confirma
 * pagamento é o provedor, pela releitura. Registro manual não substitui
 * confirmação do provedor — e nunca liga acesso por conta própria nesse caso.
 *
 * Empresa sem assinatura é isenta (404). Escrita de platform admin + chave,
 * como as demais rotas do dono; tudo auditado.
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdminEscrita,
  type PlatformAdminContext,
} from "@/lib/auth/requirePlatformAdmin";
import { lerOrgDoTenant, lerPlano, reativarSeSuspensaPorCobranca } from "@/lib/cobranca/dono";
import { diaDoPagamento, periodoDoPagamento } from "@/lib/cobranca/pagamento-manual";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

const DIA_MS = 86_400_000;
const TOLERANCIA_DE_FUSO_MS = DIA_MS;
const corpoSchema = z.strictObject({
  valor_cents: z.number().int().min(1).max(1_000_000_000),
  pago_em: z.string().max(10),
  referencia: z.string().trim().min(1).max(200).optional(),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: tenantId } = await params;
  const supportDenied = await requireSupportWrite(tenantId);
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();

  let adminCtx: PlatformAdminContext;
  try {
    adminCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "cobranca")) || !z.string().uuid().safeParse(tenantId).success) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    return fail("validation_failed", "Informe o valor e o dia do pagamento", 400, { requestId, details: corpo.error.flatten() });
  }
  const pagoEm = diaDoPagamento(corpo.data.pago_em);
  if (!pagoEm) {
    return fail("validation_failed", "O dia do pagamento precisa ser uma data real (AAAA-MM-DD).", 400, { requestId });
  }
  const agora = new Date();
  // Um dia de folga: o dono digita o dia no fuso dele, o servidor compara em UTC.
  if (pagoEm.getTime() > agora.getTime() + TOLERANCIA_DE_FUSO_MS) {
    return fail("validation_failed", "O pagamento não pode ser de um dia futuro.", 422, { requestId });
  }

  const org = await lerOrgDoTenant(admin, tenantId);
  if (org === "erro") return fail("internal_error", "Não foi possível ler a empresa", 500, { requestId });
  if (!org) return fail("not_found", "Tenant not found", 404, { requestId });

  const { data: lida, error: erroDeLeitura } = await admin
    .from("cobranca_assinaturas")
    .select(
      "plano_id, estado, proximo_vencimento, provedor, periodo_pago_desde, pagamento_manual_em, pagamento_manual_valor_cents, pagamento_manual_referencia",
    )
    .eq("organization_id", tenantId)
    .maybeSingle();
  if (erroDeLeitura) return fail("internal_error", "Não foi possível ler a assinatura", 500, { requestId });
  const linha = lida as {
    plano_id: string;
    estado: string;
    proximo_vencimento: string | null;
    provedor: string | null;
    periodo_pago_desde: string | null;
    pagamento_manual_em: string | null;
    pagamento_manual_valor_cents: number | null;
    pagamento_manual_referencia: string | null;
  } | null;
  if (!linha) {
    return fail("not_found", "Esta empresa não tem assinatura (é isenta): não há pagamento a registrar.", 404, { requestId });
  }
  if (linha.provedor !== null) {
    return fail(
      "com_provedor",
      "Esta empresa cobra por provedor: o pagamento é confirmado por ele, não à mão.",
      409,
      { requestId },
    );
  }

  const plano = await lerPlano(admin, linha.plano_id);
  if (plano === "erro") return fail("internal_error", "Não foi possível ler o plano", 500, { requestId });
  if (!plano) return fail("not_found", "Plano da assinatura não encontrado", 404, { requestId });
  // O MESMO pagamento registrado de novo (duplo clique, ou o "Tente de novo"
  // depois de a reativação falhar) não compra um segundo período: o período é
  // recalculado a partir do início já gravado, e a escrita sai igual.
  const inicioJaPago =
    linha.pagamento_manual_em === corpo.data.pago_em &&
    linha.pagamento_manual_valor_cents === corpo.data.valor_cents &&
    linha.pagamento_manual_referencia === (corpo.data.referencia ?? null)
      ? linha.periodo_pago_desde
      : null;
  const repeticao = inicioJaPago !== null;
  const periodo =
    inicioJaPago !== null
      ? periodoDoPagamento(new Date(inicioJaPago), null, plano.intervalo)
      : periodoDoPagamento(pagoEm, linha.proximo_vencimento === null ? null : new Date(linha.proximo_vencimento), plano.intervalo);
  if (!periodo) return fail("plano_invalido", "O plano tem um intervalo que não se cobra por período.", 422, { requestId });

  const { data: gravada, error } = await admin
    .from("cobranca_assinaturas")
    .update({
      estado: "ativa",
      proximo_vencimento: periodo.fim.toISOString(),
      periodo_pago_desde: periodo.inicio.toISOString(),
      vencida_desde: null,
      prazo_extra_ate: null,
      ultimo_aviso: null,
      ultimo_aviso_em: null,
      pagamento_inicial_pendente: false,
      pagamento_manual_em: corpo.data.pago_em,
      pagamento_manual_valor_cents: corpo.data.valor_cents,
      pagamento_manual_referencia: corpo.data.referencia ?? null,
      pagamento_manual_por: adminCtx.user.id,
      pagamento_manual_confirmado_em: agora.toISOString(),
      updated_at: agora.toISOString(),
    })
    .eq("organization_id", tenantId)
    .select("organization_id")
    .maybeSingle();
  if (error) return fail("internal_error", "Não foi possível registrar o pagamento", 500, { requestId });
  if (!gravada) {
    return fail("not_found", "Esta empresa não tem assinatura (é isenta): não há pagamento a registrar.", 404, { requestId });
  }

  const reativacao = await reativarSeSuspensaPorCobranca(admin, org, adminCtx.user.id);
  // O pagamento já foi gravado: a mutação audita mesmo quando a reativação falha.
  void audit({
    action: "cobranca.pagamento_registrado",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: tenantId,
    resourceType: "cobranca_assinatura",
    resourceId: tenantId,
    requestId,
    metadata: {
      valor_cents: corpo.data.valor_cents,
      pago_em: corpo.data.pago_em,
      referencia: corpo.data.referencia ?? null,
      de: linha.estado,
      ate: periodo.fim.toISOString(),
      reativada: reativacao?.reativada ?? false,
      repeticao,
    },
  });
  if (!reativacao) {
    return fail("internal_error", "O pagamento foi registrado, mas a reativação falhou. Tente de novo.", 500, { requestId });
  }
  return ok(
    {
      estado: "ativa",
      periodo_inicio: periodo.inicio.toISOString(),
      periodo_fim: periodo.fim.toISOString(),
      proximo_vencimento: periodo.fim.toISOString(),
      valor_cents: corpo.data.valor_cents,
      reativada: reativacao.reativada,
    },
    { requestId },
  );
}
