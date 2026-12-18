import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET  — chave VAPID pública (ou enabled=false se o operador não configurou) e a
 *        opção da empresa para a tela bloqueada, que a bandeja do app aberto aplica.
 * PUT  — grava a inscrição deste navegador e os tipos de aviso que ele calou.
 * PATCH — o navegador trocou a inscrição (`pushsubscriptionchange`): grava a
 * nova herdando empresa e tipos calados da antiga e apaga a antiga.
 * DELETE — remove a inscrição pelo endpoint.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { lerTelaBloqueada } from "@/lib/notifications/tela-bloqueada";
import { vapidPronto, vapidPublica } from "@/lib/notifications/vapid";
import { ehServicoDePushConhecido } from "@/lib/notifications/servicos-de-push";
import { traduzir } from "@/lib/i18n/dicionario";
import { NOTIFY_UI_CATEGORIES } from "@/lib/notifications/prefs";

export const dynamic = "force-dynamic";

const subSchema = z.object({
  endpoint: z.string().url().refine(ehServicoDePushConhecido, "Serviço de push não reconhecido."),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  // Ausente = navegador de antes desta versão: grava vazio, que é "recebe todos".
  tipos_calados: z.array(z.enum(NOTIFY_UI_CATEGORIES)).max(NOTIFY_UI_CATEGORIES.length).optional(),
});

// Recusa de corpo inválido, igual no PUT e no PATCH.
function recusaDoCorpo(
  erro: z.ZodError,
  t: (texto: string) => string,
  requestId: string,
): Response {
  // O serviço de push fora da lista tem recusa PRÓPRIA (issue #3116): a frase
  // do `refine` ("Serviço de push não reconhecido.") morria em
  // `details.fieldErrors.endpoint`, e a tela só recebia "Campos inválidos." —
  // verdade que não diz nada a quem precisa saber que ESTE navegador não é
  // aceito aqui, nem o que fazer a respeito.
  const endpointForaDaLista = erro.issues.some(
    (issue) => issue.path[0] === "endpoint" && issue.code === "custom",
  );
  if (endpointForaDaLista) {
    return fail(
      "push_service_unsupported",
      t(
        "O serviço de push deste navegador não está entre os que esta instalação entrega — atualize o navegador e refaça a inscrição.",
      ),
      422,
      { requestId, details: erro.flatten() },
    );
  }
  return fail("validation_failed", t("Campos inválidos."), 422, {
    requestId,
    details: erro.flatten(),
  });
}

type InscricaoAntiga = { organization_id: string; tipos_calados: string[] | null };

const renovacaoSchema = z.object({
  endpoint: subSchema.shape.endpoint,
  keys: subSchema.shape.keys,
  // Ausente = o navegador não informou a antiga: grava com a empresa da sessão.
  endpoint_antigo: z.string().url().optional(),
});

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const { modo } = await lerTelaBloqueada(createAdminClient(), authz.org.orgId);
  return ok({ enabled: vapidPronto(), public_key: vapidPublica(), conteudo: modo }, { requestId });
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  if (!vapidPronto()) {
    return fail("unavailable", t("Web Push não configurado nesta instalação."), 503, { requestId });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = subSchema.safeParse(raw);
  if (!parsed.success) return recusaDoCorpo(parsed.error, t, requestId);

  const { user, org } = authz;
  const supabase = await createClient();
  const { error } = await supabase.from("push_subscriptions" as never).upsert(
    {
      organization_id: org.orgId,
      user_id: user.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      tipos_calados: [...new Set(parsed.data.tipos_calados ?? [])],
      updated_at: new Date().toISOString(),
    } as never,
    { onConflict: "endpoint" },
  );

  if (error) {
    if (error.code === "PGRST205") {
      return fail("unavailable", t("Web Push ainda não está no banco desta instalação."), 503, { requestId });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }

  void audit({
    action: "notification_prefs.changed",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "push_subscription",
    requestId,
    metadata: { channel: "web_push", tipos_calados: [...new Set(parsed.data.tipos_calados ?? [])] },
  });

  return ok({ ok: true }, { requestId });
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  if (!vapidPronto()) {
    return fail("unavailable", t("Web Push não configurado nesta instalação."), 503, { requestId });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = renovacaoSchema.safeParse(raw);
  if (!parsed.success) return recusaDoCorpo(parsed.error, t, requestId);

  const { user, org } = authz;
  const { endpoint, keys, endpoint_antigo: antigo } = parsed.data;
  const supabase = await createClient();

  // A antiga só vale se for DESTE usuário: o filtro por `user_id` impede herdar
  // a empresa e os tipos calados de uma inscrição alheia.
  let herdada: InscricaoAntiga | null = null;
  if (antigo) {
    const lida = await supabase
      .from("push_subscriptions" as never)
      .select("organization_id, tipos_calados")
      .eq("user_id" as never, user.id)
      .eq("endpoint" as never, antigo)
      .maybeSingle();
    if (lida.error) {
      if (lida.error.code === "PGRST205") {
        return fail("unavailable", t("Web Push ainda não está no banco desta instalação."), 503, {
          requestId,
        });
      }
      return fail("internal_error", lida.error.message, 500, { requestId });
    }
    herdada = lida.data as InscricaoAntiga | null;
  }

  const organizationId = herdada?.organization_id ?? org.orgId;
  const tiposCalados = [...new Set(herdada?.tipos_calados ?? [])];
  const { error } = await supabase.from("push_subscriptions" as never).upsert(
    {
      organization_id: organizationId,
      user_id: user.id,
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      tipos_calados: tiposCalados,
      updated_at: new Date().toISOString(),
    } as never,
    { onConflict: "endpoint" },
  );
  if (error) {
    if (error.code === "PGRST205") {
      return fail("unavailable", t("Web Push ainda não está no banco desta instalação."), 503, {
        requestId,
      });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }

  if (antigo && antigo !== endpoint) {
    // A nova já está gravada: se a antiga sobrar, morre no primeiro envio que
    // o serviço de push recusar (404/410). Não derruba a renovação.
    await supabase
      .from("push_subscriptions" as never)
      .delete()
      .eq("endpoint" as never, antigo)
      .eq("user_id" as never, user.id);
  }

  void audit({
    action: "notification_prefs.changed",
    actorUserId: user.id,
    organizationId,
    resourceType: "push_subscription",
    requestId,
    // Nunca o endpoint nem as chaves: são credenciais de entrega.
    metadata: { channel: "web_push", tipos_calados: tiposCalados, motivo: "renovacao" },
  });

  return ok({ ok: true }, { requestId });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = z.object({ endpoint: z.string().url() }).safeParse(raw);
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, { requestId });
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("push_subscriptions" as never)
    .delete()
    .eq("endpoint" as never, parsed.data.endpoint)
    .eq("user_id" as never, authz.user.id)
    .select("organization_id");

  if (error) return fail("internal_error", error.message, 500, { requestId });
  // Sem linha removida não houve mutação, e não há o que auditar.
  const removida = (data as Array<{ organization_id: string }> | null)?.[0];
  if (removida) {
    void audit({
      action: "notification_prefs.push_subscription_removed",
      actorUserId: authz.user.id,
      organizationId: removida.organization_id,
      resourceType: "push_subscription",
      requestId,
      metadata: { channel: "web_push", escopo: "aparelho" },
    });
  }
  return ok({ ok: true }, { requestId });
}
