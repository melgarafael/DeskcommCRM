import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/automation-rules/[id]/duplicate — clona uma regra da organização
 * da sessão (#6019).
 *
 * ─── O que a cópia leva ─────────────────────────────────────────────────────
 *
 * Gatilho, `trigger_config`, condições e ações COMO ESTÃO GRAVADOS na original.
 * As ações não passam de novo por `encryptRuleActionSecrets`: o `secret_enc` do
 * `call_webhook` já é ciphertext na coluna, e recifrar ciphertext quebraria o
 * segredo da cópia (a ação passaria a falhar em toda execução).
 *
 * ─── O que ela NÃO leva ─────────────────────────────────────────────────────
 *
 * O estado de execução. A cópia nasce PAUSADA (`is_active: false`), com
 * `run_count: 0` e `last_run_at: null`: quem duplica uma regra que dispara
 * sozinha quer uma cópia para ajustar, não uma segunda regra ligada disparando
 * junto com a primeira — e o contador herdado mentiria sobre execuções que a
 * cópia nunca fez. `last_change_*` também não é copiado: o insert deixa os
 * defaults do banco (a autoria da mudança é de agora, não da original).
 *
 * ─── Organização e permissão ────────────────────────────────────────────────
 *
 * A organização sai SEMPRE da sessão (`activeOrg.orgId`), nunca do corpo nem do
 * path: regra de outra empresa responde 404, como se não existisse. A permissão
 * é a mesma do POST de criação (`manager` para cima), com
 * `requireSupportWrite()` na primeira linha do handler.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import type { Json } from "@/lib/database.types";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

/** O teto de `name` no `createAutomationRuleSchema` (lib/schemas/webhooks.ts). */
const TETO_DO_NOME = 120;
const SUFIXO_DA_COPIA = " (cópia)";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

/** O recorte de `automation_rules` que esta rota lê da original. */
interface RegraOriginal {
  name: string;
  trigger_event: string;
  trigger_config: Json | null;
  conditions: Json;
  actions: Json;
}

/**
 * `origem.name` + " (cópia)" sem passar do teto do schema: a base é cortada
 * para o sufixo caber, e o sufixo NUNCA é cortado (é ele que diz que a linha é
 * uma cópia).
 */
function nomeDaCopia(nome: string): string {
  const base = nome.slice(0, TETO_DO_NOME - SUFIXO_DA_COPIA.length).trimEnd();
  return `${base}${SUFIXO_DA_COPIA}`;
}

export async function POST(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;
  const authz = await requireRole("manager", { requestId, resource: "automation_rules" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org: activeOrg } = authz;

  const supabase = await createClient();
  // A organização entra na LEITURA: é ela que transforma "regra de outra
  // empresa" em 404 (não encontrada), sem revelar que o id existe.
  const { data: originalRow, error: fetchErr } = await supabase
    .from("automation_rules")
    .select("name, trigger_event, trigger_config, conditions, actions")
    .eq("id", id)
    .eq("organization_id", activeOrg.orgId)
    .maybeSingle();
  if (fetchErr) return fail("internal_error", fetchErr.message, 500, { requestId });
  if (!originalRow) return fail("not_found", t("Regra não encontrada."), 404, { requestId });
  const original = originalRow as unknown as RegraOriginal;

  const { data: created, error: insErr } = await supabase
    .from("automation_rules")
    .insert({
      organization_id: activeOrg.orgId,
      created_by_user_id: user.id,
      name: nomeDaCopia(original.name),
      trigger_event: original.trigger_event,
      // VERBATIM: o `secret_enc` do call_webhook segue cifrado; nada é
      // decifrado nem regravado aqui.
      conditions: original.conditions,
      actions: original.actions,
      trigger_config: original.trigger_config ?? {},
      // A cópia NÃO herda o estado de execução: nasce pausada e zerada.
      is_active: false,
      run_count: 0,
      last_run_at: null,
    })
    .select("*")
    .single();
  if (insErr || !created) {
    return fail("internal_error", insErr?.message ?? "automation_rule_duplicate_failed", 500, {
      requestId,
    });
  }

  void audit({
    action: "automation.rule_duplicated",
    actorUserId: user.id,
    organizationId: activeOrg.orgId,
    resourceType: "automation_rule",
    resourceId: created.id,
    requestId,
    // Os DOIS ids: sem o da origem, a linha nova não conta de onde veio.
    metadata: { source_rule_id: id, duplicate_rule_id: created.id, name: created.name },
  });

  return ok(created, { requestId, status: 201 });
}
