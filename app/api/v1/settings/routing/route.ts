import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET  /api/v1/settings/routing — lê a config de ATENDIMENTO (manager+):
 *      `organizations.settings.routing` + `settings.visibility_mode`.
 * PATCH /api/v1/settings/routing — grava as duas (manager+).
 *
 * Rota v1 dedicada (não o Server Action updateTenant): a matriz spec 13 §4 nota
 * 5 separa autz — routing/atendimento é manager+, enquanto o perfil da org
 * (updateTenant) é admin-only. Forçar routing no updateTenant misturaria os dois
 * gates. Merge não-destrutivo do jsonb settings (preserva as demais chaves).
 *
 * knobs (max_retries, backoff_seconds) são CONFIG — o worker de G5-02 LÊ daqui;
 * nunca constantes hardcoded no worker (doutrina). org de fonte confiável.
 *
 * POR QUE `visibility_mode` ENTRA AQUI (issue #144). A matriz de papéis da spec
 * 13 §4 trata as duas como a MESMA linha — "config de atendimento/roteamento:
 * manager+" — e a §3.5 as declara no mesmo bloco. Separar em duas rotas com o
 * mesmo gate seria inventar uma fronteira que a spec não tem, e deixaria a tela
 * fazendo dois round-trips para salvar uma decisão só ("como distribuo, e quem
 * enxerga o quê").
 *
 * Até esta mudança, `visibility_mode` era LIDO em `app/app/layout.tsx` e escrito
 * por NINGUÉM: a restrição existia na RLS, no schema e na doutrina, e não havia
 * caminho no produto para ligá-la — só `UPDATE` à mão no banco. Num produto
 * self-host isso equivale a não existir.
 *
 * `visibility_mode` fica em `settings.visibility_mode`, irmão de
 * `settings.routing` e não dentro dele: é esse caminho exato que
 * `fn_can_view_lead`/`fn_can_view_conversation` leem na RLS.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { atendimentoConfigPatchSchema, routingConfigSchema, validateRequest } from "@/lib/schemas";
import { esconderContatosDeOutrosVendedoresLigado } from "@/lib/schemas/settings";
import { destinoDoHandoffDaOrg, mesclarSettingsDeAtendimento } from "@/lib/schemas/routing";
import { DEFAULT_VISIBILITY_MODE, type VisibilityMode } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Default aplicado quando settings.routing ainda não existe (G1-06b). */
const DEFAULT_ROUTING = routingConfigSchema.parse({});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, { requestId, resource: "settings_routing", role: "manager", scope: "config:read", tokenRole: "admin" });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "settings.routing", requestId);
  if (teto) return teto;
  const activeOrg = { orgId: authz.organizationId };

  const supabase = authz.supabase;
  const { data: orgRow, error } = await supabase
    .from("organizations")
    .select("settings")
    .eq("id", activeOrg.orgId)
    .maybeSingle();
  if (error) return fail("internal_error", error.message, 500, { requestId });

  const settings = (orgRow?.settings as Record<string, unknown> | null) ?? {};
  const routing = routingConfigSchema.catch(DEFAULT_ROUTING).parse(settings.routing ?? {});
  // O default é o MESMO de `lib/auth/types.ts`, que é o que a RLS assume quando
  // a chave não existe (`coalesce(..., 'own_and_unassigned')`). Divergir aqui
  // faria a tela mostrar um estado que o banco não pratica.
  const visibility_mode = (settings.visibility_mode as VisibilityMode | undefined) ?? DEFAULT_VISIBILITY_MODE;
  // #3804 item 3 — o destino do handoff da IA, lido pela MESMA árvore que o
  // handoff varre. `null` = desligado (comportamento de hoje) e é isso que a
  // tela precisa mostrar para não mentir sobre o que o produto faz.
  const destino_do_handoff = destinoDoHandoffDaOrg(settings);
  // #4381 — a opção de recortar Contatos no modo "Só os seus", lida pela MESMA
  // régua que a RLS aplica: a tela não pode mostrar desligado o que o banco lê
  // como ligado (e vice-versa).
  const esconder_contatos_de_outros_vendedores = esconderContatosDeOutrosVendedoresLigado(settings);
  return ok(
    { ...routing, visibility_mode, destino_do_handoff, esconder_contatos_de_outros_vendedores },
    { requestId },
  );
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, { requestId, resource: "settings_routing", role: "manager", scope: "config:write", tokenRole: "admin" });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "settings.routing", requestId);
  if (teto) return teto;
  const activeOrg = { orgId: authz.organizationId };
  const actorUserId = authz.actor.type === "user" ? authz.actor.id : null;

  let input;
  try {
    input = await validateRequest(atendimentoConfigPatchSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

/**
 * A ESCRITA EM `organizations` VAI PELO ADMIN CLIENT — e não é preguiça.
 *
 * A única policy de escrita da tabela é `orgs_write_platform_admin`, com
 * `USING (fn_is_platform_admin())`. Pelo client de sessão, o UPDATE de quem não
 * é super-admin de plataforma casa ZERO linhas — e o PostgREST devolve sucesso,
 * porque "nenhuma linha casou o filtro" não é erro. Resultado: a tela dizia
 * "salvo", nada era gravado, e recarregar mostrava o estado antigo.
 *
 * Medido em Postgres com o baseline aplicado (issue #144): sob `authenticated`
 * com o JWT de um manager, `update organizations` devolve 0 linhas; sob
 * postgres, 1. Ninguém tinha notado porque o dono do repo e o owner criado pelo
 * `bootstrap-owner.ts` SÃO platform_admin — quem tropeça é o segundo admin
 * convidado e qualquer manager.
 *
 * O gate continua sendo o de cima (papel resolvido de fonte confiável), e o
 * filtro por `organization_id` é explícito, como a doutrina exige de todo
 * handler que usa service role.
 */
  const supabase = createAdminClient();
  const { data: orgRow, error: readErr } = await supabase
    .from("organizations")
    .select("settings")
    .eq("id", activeOrg.orgId)
    .maybeSingle();
  if (readErr) return fail("internal_error", readErr.message, 500, { requestId });

  const currentSettings = (orgRow?.settings as Record<string, unknown> | null) ?? {};
  const { visibility_mode } = input;
  // A mescla (não-destrutiva em dois níveis) mora em `lib/schemas/routing.ts`,
  // onde o teste a lê pela mesma função.
  const { settings: nextSettings, routing, destino_do_handoff } = mesclarSettingsDeAtendimento(currentSettings, input);
  const contatosSoOsSeus = esconderContatosDeOutrosVendedoresLigado({
    crm: nextSettings.crm,
  });

  const { error: updErr } = await supabase
    .from("organizations")
    .update({ settings: nextSettings })
    .eq("id", activeOrg.orgId);
  if (updErr) return fail("internal_error", updErr.message, 500, { requestId });

  void audit({
    action: "routing.config_changed",
    actorUserId,
    actorApiTokenId: authz.apiTokenId ?? null,
    organizationId: activeOrg.orgId,
    resourceType: "organization",
    resourceId: activeOrg.orgId,
    requestId,
    metadata: {
      routing,
      ...(visibility_mode !== undefined ? { visibility_mode } : {}),
      // A opção muda o que o Atendente enxerga na base de contatos — é decisão
      // de visibilidade e a auditoria tem que mostrá-la (#4381).
      esconder_contatos_de_outros_vendedores: contatosSoOsSeus,
      // O destino do handoff muda para QUEM a IA entrega a conversa — é a
      // decisão mais visível desta rota, e a auditoria tem que mostrá-la.
      ...(destino_do_handoff !== null ? { destino_do_handoff } : {}),
    },
  });

  return ok(
    {
      ...routing,
      visibility_mode:
        visibility_mode ??
        ((currentSettings.visibility_mode as VisibilityMode | undefined) ?? DEFAULT_VISIBILITY_MODE),
      destino_do_handoff,
      esconder_contatos_de_outros_vendedores: contatosSoOsSeus,
    },
    { requestId },
  );
}
