import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { evaluateAdaptiveRules } from "@/lib/cadence/adaptive-rules";

export const dynamic = "force-dynamic";

const EvaluateSchema = z.object({
  enrollment_id: z.string().uuid(),
  event: z.enum([
    "email_opened",
    "email_not_opened",
    "whatsapp_replied",
    "whatsapp_not_replied",
    "call_no_answer",
    "call_connected",
  ]),
});

const CreateRuleSchema = z.object({
  cadence_id: z.string().uuid().nullable().optional(),
  trigger_event: z.enum([
    "email_opened",
    "email_not_opened",
    "whatsapp_replied",
    "whatsapp_not_replied",
    "call_no_answer",
    "call_connected",
  ]),
  condition: z.record(z.unknown()).nullable().optional(),
  action: z.enum(["shorten_interval", "switch_channel", "skip_step", "add_step", "pause"]),
  action_params: z.record(z.unknown()).optional().default({}),
  priority: z.number().int().min(0).max(100).optional().default(1),
});

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;

  try {
    const admin = createAdminClient();
    const url = new URL(req.url);
    const cadenceId = url.searchParams.get("cadence_id");

    let query = admin
      .from("adaptive_rules")
      .select("*")
      .eq("organization_id", auth.organizationId)
      .eq("is_active", true)
      .order("priority", { ascending: true });

    if (cadenceId) {
      query = query.or(`cadence_id.eq.${cadenceId},cadence_id.is.null`);
    }

    const { data, error } = await query;
    if (error) return fail("internal", error.message, 500, requestId);

    return ok({ rules: data ?? [] });
  } catch (err) {
    return fail(
      "internal",
      err instanceof Error ? err.message : "Erro ao listar regras adaptativas",
      500,
      requestId,
    );
  }
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();

    if (body.enrollment_id && body.event) {
      const parsed = EvaluateSchema.safeParse(body);
      if (!parsed.success) {
        return fail("validation", parsed.error.issues[0]?.message ?? "Dados invalidos", 400, requestId);
      }

      const admin = createAdminClient();
      const result = await evaluateAdaptiveRules(
        admin,
        auth.organizationId,
        parsed.data.enrollment_id,
        parsed.data.event,
      );

      if (!result.ok) return fail("internal", result.error, 500, requestId);

      await audit({
        action: "cadencia.adaptive_rule_triggered",
        actor_type: "user",
        actor_id: auth.userId,
        organization_id: auth.organizationId,
        metadata: {
          enrollment_id: parsed.data.enrollment_id,
          event: parsed.data.event,
          actions_executed: result.actionsExecuted,
        },
      });

      return ok({ actions_executed: result.actionsExecuted });
    }

    const parsed = CreateRuleSchema.safeParse(body);
    if (!parsed.success) {
      return fail("validation", parsed.error.issues[0]?.message ?? "Dados invalidos", 400, requestId);
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("adaptive_rules")
      .insert({
        organization_id: auth.organizationId,
        ...parsed.data,
      })
      .select()
      .single();

    if (error) return fail("internal", error.message, 500, requestId);

    await audit({
      action: "cadencia.adaptive_rule_triggered",
      actor_type: "user",
      actor_id: auth.userId,
      organization_id: auth.organizationId,
      metadata: { rule_id: data.id, action: "created" },
    });

    return ok({ rule: data }, { status: 201 });
  } catch (err) {
    return fail(
      "internal",
      err instanceof Error ? err.message : "Erro ao processar regra adaptativa",
      500,
      requestId,
    );
  }
}
