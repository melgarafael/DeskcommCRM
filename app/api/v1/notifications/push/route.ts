import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET  — chave VAPID pública (ou enabled=false se o operador não configurou) e a
 *        opção da empresa para a tela bloqueada, que a bandeja do app aberto aplica.
 * PUT  — grava a inscrição deste navegador e os tipos de aviso que ele calou.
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
  if (!parsed.success) {
    // O serviço de push fora da lista tem recusa PRÓPRIA (issue #3116): a frase
    // do `refine` ("Serviço de push não reconhecido.") morria em
    // `details.fieldErrors.endpoint`, e a tela só recebia "Campos inválidos." —
    // verdade que não diz nada a quem precisa saber que ESTE navegador não é
    // aceito aqui, nem o que fazer a respeito.
    const endpointForaDaLista = parsed.error.issues.some(
      (issue) => issue.path[0] === "endpoint" && issue.code === "custom",
    );
    if (endpointForaDaLista) {
      return fail(
        "push_service_unsupported",
        t(
          "O serviço de push deste navegador não está entre os que esta instalação entrega — atualize o navegador e refaça a inscrição.",
        ),
        422,
        { requestId, details: parsed.error.flatten() },
      );
    }
    return fail("validation_failed", t("Campos inválidos."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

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
