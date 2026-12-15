import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/automation-rules/[id]/duplicate — clona uma regra da organização
 * da sessão (#6019).
 *
 * ─── O que a cópia leva, e o que ela NÃO leva ───────────────────────────────
 *
 * Leva o gatilho, a configuração do gatilho, as condições e as ações da
 * original; NÃO leva o estado de execução (`is_active`, `run_count`,
 * `last_run_at`) nem a autoria anterior. Quem duplica uma regra que dispara
 * sozinha espera uma cópia para ajustar — não uma segunda regra ligada
 * disparando junto com a primeira. Por isso a cópia nasce PAUSADA (o mesmo
 * default do cadastro) e com o contador zerado.
 *
 * ─── O segredo do call_webhook ─────────────────────────────────────────────
 *
 * `actions` é copiado VERBATIM do jsonb: o `secret_enc` que a original guarda
 * (cifrado desde a migration 0041) segue cifrado. Decifrar para regravar seria
 * um round-trip por `encryptRuleActionSecrets` sem ganho nenhum e com uma janela
 * em que o segredo existe em claro no servidor — a cópia não tem por que
 * reabrir isso.
 *
 * ─── As recusas são as MESMAS do cadastro ──────────────────────────────────
 *
 * Duplicar é criar: se o dado gravado na original hoje reprovaria no POST
 * (#4297 etapa de perda sem motivo; fonte de captação de outra empresa;
 * gatilho de data num campo do contato), a cópia nasceria quebrada — e o
 * usuário veria "duplicada" para descobrir na execução. As três perguntas são
 * refeitas aqui, com as mesmas funções e as mesmas mensagens nomeadas do POST.
 *
 * A organização sai SEMPRE da sessão (`authz.org.orgId`), nunca do corpo nem do
 * path: regra de outra empresa responde 404, como se não existisse.
 *
 * Permissão: a mesma do POST de criação (`manager` para cima), com
 * `requireSupportWrite()` na primeira linha do handler.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  MENSAGEM_CAMPO_DE_DATA_DO_CONTATO,
  campoDoGatilhoDeDataEhDoContato,
} from "@/lib/automation/campo-do-gatilho-de-data";
import {
  CAMPO_DO_MOTIVO_DA_PERDA,
  acoesDePerdaSemMotivo,
  lerEtapasDasAcoes,
  mensagemDaEtapaDePerdaSemMotivo,
} from "@/lib/automation/motivo-da-perda-na-acao";
import { nomeDaCopia } from "@/lib/followup/nome-da-copia";
import { createClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/database.types";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

/** A ação como o jsonb a guarda — o recorte que as réguas do cadastro leem. */
interface AcaoGravada {
  type?: unknown;
  config?: unknown;
}

/** O recorte de `automation_rules` que esta rota lê da original. */
interface RegraOriginal {
  name: string;
  trigger_event: string;
  conditions: NonNullable<Json>;
  actions: AcaoGravada[];
  trigger_config: Record<string, unknown> | null;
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
    .select("name, trigger_event, conditions, actions, trigger_config")
    .eq("id", id)
    .eq("organization_id", activeOrg.orgId)
    .maybeSingle();
  if (fetchErr) return fail("internal_error", fetchErr.message, 500, { requestId });
  if (!originalRow) return fail("not_found", t("Regra não encontrada."), 404, { requestId });
  const original = originalRow as unknown as RegraOriginal;

  // Os nomes da organização: duplicar "X" duas vezes dá "X (cópia)" e
  // "X (cópia 2)", e duplicar a cópia continua a linhagem em vez de empilhar
  // "(cópia) (cópia)" — a mesma régua do fluxo de follow-up e do agente.
  const { data: nomes, error: nomesErr } = await supabase
    .from("automation_rules")
    .select("name")
    .eq("organization_id", activeOrg.orgId);
  if (nomesErr) return fail("internal_error", nomesErr.message, 500, { requestId });

  // ── As MESMAS perguntas do POST de criação (#4297) ────────────────────────
  const etapasDaRegra = await lerEtapasDasAcoes(supabase, activeOrg.orgId, original.actions);
  if ("erro" in etapasDaRegra)
    return fail("internal_error", etapasDaRegra.erro, 500, { requestId });
  const semMotivo = acoesDePerdaSemMotivo(original.actions, etapasDaRegra.etapas);
  if (semMotivo.length > 0) {
    return fail(
      "invalid_request",
      t(
        mensagemDaEtapaDePerdaSemMotivo(
          semMotivo.map((achado) => achado.etapa),
          authz.user.idioma,
        ),
      ),
      422,
      { requestId, details: { campo: CAMPO_DO_MOTIVO_DA_PERDA } },
    );
  }

  const webhookSourceId = original.trigger_config?.webhook_source_id;
  if (typeof webhookSourceId === "string") {
    const { data: source, error: sourceError } = await supabase
      .from("webhook_sources")
      .select("id")
      .eq("id", webhookSourceId)
      .eq("organization_id", activeOrg.orgId)
      .maybeSingle();
    if (sourceError) return fail("internal_error", sourceError.message, 500, { requestId });
    if (!source) {
      return fail("invalid_request", t("A fonte escolhida não pertence a esta empresa."), 422, {
        requestId,
      });
    }
  }

  const campoDeData = await campoDoGatilhoDeDataEhDoContato(
    supabase,
    activeOrg.orgId,
    original.trigger_event,
    original.trigger_config ?? {},
  );
  if ("erro" in campoDeData) return fail("internal_error", campoDeData.erro, 500, { requestId });
  if (campoDeData.doContato) {
    return fail("invalid_request", t(MENSAGEM_CAMPO_DE_DATA_DO_CONTATO), 422, { requestId });
  }

  const { data: created, error: insErr } = await supabase
    .from("automation_rules")
    .insert({
      organization_id: activeOrg.orgId,
      created_by_user_id: user.id,
      name: nomeDaCopia(
        original.name,
        (nomes ?? []).map((r) => String(r.name)),
        // O `max(120)` de `createAutomationRuleSchema.name`: cópia mais longa
        // seria recusada na primeira gravação do editor.
        { teto: 120, raizVazia: "Automação" },
      ),
      trigger_event: original.trigger_event,
      conditions: original.conditions,
      // VERBATIM: `secret_enc` do call_webhook segue cifrado — nada é decifrado
      // nem regravado aqui. O cast é só a forma do jsonb (o valor é o mesmo).
      actions: original.actions as unknown as NonNullable<Json>,
      trigger_config: (original.trigger_config ?? {}) as unknown as NonNullable<Json>,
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
    // `source_rule_id` é o que responde "cópia de QUAL regra?" depois; a linha
    // nova, sozinha, não conta a origem.
    metadata: { source_rule_id: id, name: created.name },
  });

  return ok(created, { requestId, status: 201 });
}
