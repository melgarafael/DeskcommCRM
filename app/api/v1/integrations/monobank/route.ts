/**
 * /api/v1/integrations/monobank — a conta monobank da empresa (Ucrânia).
 *
 * `admin` somente. O token nunca volta na resposta. Antes de gravar, ele é
 * conferido no banco (a busca da chave pública falha com token errado).
 */
import { randomUUID } from "node:crypto";

import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { ErroDaMono, chavePublica } from "@/lib/pagamentos/monobank";
import { FISCAL_PADRAO, PROVEDOR_DA_MONO, fiscalSchema, lerCredencialDaMono } from "@/lib/pagamentos/monobank-cobranca";
import { provedorDoPais } from "@/lib/pagamentos/vocabulario";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

export const dynamic = "force-dynamic";

const corpoSchema = z.strictObject({
  /** Ausente mantém o token gravado (para trocar só a fiscalização). */
  token: z.string().trim().min(1).max(256).optional(),
  fiscal: fiscalSchema,
});

async function contexto() {
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "tenant_integrations" });
  if (!auth.ok) return { resposta: auth.response };
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "link_de_pagamento"))) {
    return { resposta: fail("not_found", "Not found", 404, { requestId }) };
  }
  const { data } = await admin.from("organizations").select("country").eq("id", auth.org.orgId).maybeSingle();
  const disponivel = provedorDoPais((data as { country: string | null } | null)?.country) === PROVEDOR_DA_MONO;
  const t = (texto: string) => traduzir(texto, auth.user.idioma);
  return { requestId, admin, disponivel, t, orgId: auth.org.orgId, userId: auth.user.id };
}

export async function GET() {
  const c = await contexto();
  if ("resposta" in c) return c.resposta;
  const credencial = c.disponivel ? await lerCredencialDaMono(c.admin, c.orgId) : null;
  return ok(
    { disponivel: c.disponivel, conectada: credencial !== null, fiscal: credencial?.fiscal ?? FISCAL_PADRAO },
    { requestId: c.requestId },
  );
}

export async function PUT(req: Request) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const c = await contexto();
  if ("resposta" in c) return c.resposta;
  const { requestId, admin, orgId, t } = c;

  const corpo = corpoSchema.safeParse(await req.json().catch(() => ({})));
  if (!corpo.success) {
    return fail("validation_failed", t("Pedido inválido."), 400, { requestId, details: corpo.error.flatten() });
  }
  if (!c.disponivel) {
    return fail("unprocessable", t("O monobank está disponível só para empresas da Ucrânia."), 422, { requestId });
  }
  const token = corpo.data.token ?? (await lerCredencialDaMono(admin, orgId))?.token;
  if (!token) return fail("unprocessable", t("Informe o token do monobank."), 422, { requestId });

  let chave: string;
  try {
    chave = await chavePublica(token);
  } catch (erro) {
    if (!(erro instanceof ErroDaMono)) throw erro;
    return erro.motivo === "token_recusado"
      ? fail("unprocessable", t("O monobank recusou o token."), 422, { requestId })
      : fail("unavailable", t("O monobank não respondeu. Tente de novo."), 503, { requestId });
  }

  const cifrado = await encryptWebhookSecret(admin, token);
  if (!cifrado) {
    return fail("unavailable", t("A cifra de credenciais não está configurada nesta instalação."), 503, { requestId });
  }
  const { error } = await admin.from("tenant_integrations").upsert(
    {
      organization_id: orgId,
      provider: PROVEDOR_DA_MONO,
      oauth_access_token_encrypted: cifrado,
      // A coluna é obrigatória na tabela; o aviso do banco se confere pela chave pública.
      webhook_secret_encrypted: cifrado,
      status: "healthy",
      store_metadata: { chave_publica: chave, fiscal: corpo.data.fiscal },
      updated_at: new Date().toISOString(),
    },
    { onConflict: "organization_id,provider" },
  );
  if (error) return fail("internal_error", t("Não foi possível salvar."), 500, { requestId });

  await audit({
    action: "pagamento.monobank_configurado",
    organizationId: orgId,
    actorUserId: c.userId,
    resourceType: "tenant_integration",
    requestId,
    metadata: { token_trocado: corpo.data.token !== undefined, fiscalizacao: corpo.data.fiscal.ativa },
  });
  return ok({ conectada: true, fiscal: corpo.data.fiscal }, { requestId });
}

export async function DELETE() {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const c = await contexto();
  if ("resposta" in c) return c.resposta;
  const { error } = await c.admin
    .from("tenant_integrations")
    .delete()
    .eq("organization_id", c.orgId)
    .eq("provider", PROVEDOR_DA_MONO);
  if (error) return fail("internal_error", c.t("Não foi possível salvar."), 500, { requestId: c.requestId });
  await audit({
    action: "pagamento.monobank_desconectado",
    organizationId: c.orgId,
    actorUserId: c.userId,
    resourceType: "tenant_integration",
    requestId: c.requestId,
  });
  return ok({ conectada: false }, { requestId: c.requestId });
}
