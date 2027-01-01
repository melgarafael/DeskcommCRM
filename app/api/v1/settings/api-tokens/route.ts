import { permanentAccessError, requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET  /api/v1/settings/api-tokens — list tokens for the active org (no plaintext),
 *      sem os temporários que o agente cria a cada execução (#7415).
 * POST /api/v1/settings/api-tokens — create token. Plaintext returned UMA VEZ.
 *
 * Token format: `dsk_<8-hex-prefix>_<32-byte-random-base64url>`.
 * Stored as: prefix + sha256(plaintext) bytea — no reversible storage.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { PADRAO_DO_TOKEN_TEMPORARIO } from "@/lib/ai/runtime/prefixo-do-token-temporario";
import { requireRole } from "@/lib/auth/require-role";
import { ESCOPO_DE_TRABALHADOR, ESCOPO_SO_MCP, PREFIXO_DE_EXECUCAO, PREFIXO_DE_INTEGRACAO } from "@/lib/mcp/auth";
import { createApiTokenSchema, validateRequest } from "@/lib/schemas";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const SELECT_COLS =
  "id, name, prefix, scopes, last_used_at, expires_at, revoked_at, created_at, extension_installation_id, module_slug";

export async function GET(_req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "api_tokens" });
  if (!authz.ok) return authz.response;
  const { org: activeOrg } = authz;

  const supabase = await createClient();
  const tokens: Array<Record<string, unknown>> = [];
  const tamanhoDaFatia = 1000;
  for (let inicio = 0; ;) {
    const { data, error } = await supabase
      .from("api_tokens")
      .select(SELECT_COLS)
      .eq("organization_id", activeOrg.orgId)
      .not("prefix", "like", PADRAO_DO_TOKEN_TEMPORARIO)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(inicio, inicio + tamanhoDaFatia - 1);
    if (error) return fail("internal_error", error.message, 500, { requestId });
    const fatia = data ?? [];
    // O de uma execução de trabalhador dura minutos e se revoga sozinho: não é integração de ninguém.
    tokens.push(...fatia.filter((t) => !(t.scopes as string[] | null)?.some((s) => s.startsWith(PREFIXO_DE_EXECUCAO))));
    if (fatia.length === 0) break;
    inicio += fatia.length;
  }
  return ok(tokens, { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "api_tokens" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user: authUser, org: activeOrg } = authz;
  // O token sobrevive ao acompanhamento: quem cria é administrador direto da empresa.
  const acessoPermanente = permanentAccessError(authUser.support);
  if (acessoPermanente) return fail("forbidden", acessoPermanente, 403, { requestId });

  let input;
  try {
    input = await validateRequest(createApiTokenSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  // `actor:module:…` é a identidade de um token de MÓDULO (spec 33, F2): só o banco o emite, na ativação.
  // Um token de pessoa com esse escopo se passaria por módulo no audit.
  if (input.scopes.some((s) => s.startsWith("actor:module:"))) {
    return fail(
      "validation_failed",
      t("O escopo actor:module é reservado aos módulos conectados."),
      422,
      { requestId },
    );
  }

  // `integration:…` é a marca da chave de integração, emitida só no provisionamento (`lib/tenants/api-key.ts`).
  if (input.scopes.some((s) => s.startsWith(PREFIXO_DE_INTEGRACAO))) {
    return fail(
      "validation_failed",
      t("O escopo integration é reservado às chaves de integração."),
      422,
      { requestId },
    );
  }

  // `aud:mcp` é a marca da conexão por autorização: só o banco a emite, na troca do código do OAuth do MCP.
  if (input.scopes.includes(ESCOPO_SO_MCP)) {
    return fail(
      "validation_failed",
      t("O escopo aud:mcp é reservado às conexões por autorização."),
      422,
      { requestId },
    );
  }

  // `trabalhador…` é o acesso de uma execução, emitido e revogado pelo servidor (`lib/trabalhadores/token.ts`).
  if (input.scopes.some((s) => ESCOPO_DE_TRABALHADOR.test(s))) {
    return fail(
      "validation_failed",
      t("O escopo trabalhador é reservado às tarefas dos trabalhadores de IA."),
      422,
      { requestId },
    );
  }

  const prefix = `dsk_${randomBytes(4).toString("hex")}`;
  const secret = randomBytes(32).toString("base64url");
  const plaintext = `${prefix}_${secret}`;
  const tokenHash = createHash("sha256").update(plaintext).digest();

  const expiresAt = input.expires_in_days
    ? new Date(Date.now() + input.expires_in_days * 24 * 60 * 60 * 1000).toISOString()
    : null;

  // `api_tokens` é escrita só pelo servidor (migration 9794). Organização e autoria vêm da
  // sessão conferida acima, nunca do corpo.
  const { data: created, error: insErr } = await createAdminClient()
    .from("api_tokens")
    .insert({
      organization_id: activeOrg.orgId,
      created_by: authUser.id,
      name: input.name,
      prefix,
      // bytea: pass as `\x<hex>` literal so PostgREST encodes correctly.
      token_hash: `\\x${tokenHash.toString("hex")}`,
      scopes: input.scopes,
      expires_at: expiresAt,
    })
    .select(SELECT_COLS)
    .single();

  if (insErr) {
    // O teto de tokens ATIVOS por organização é do BANCO (migration 0415): quem
    // conta é o gatilho `trg_teto_de_tokens_ativos`, e a mensagem — com o limite
    // e o caminho para liberar espaço (revogar um token) — vem de lá, porque é
    // ele quem sabe o número. Sem este ramo a pessoa veria "internal_error" no
    // lugar da instrução que o erro já traz, e o toast da tela propagaria o 500.
    if (insErr.code === "PT409") {
      return fail("api_token_teto_atingido", insErr.message, 409, { requestId });
    }
    return fail("internal_error", insErr.message, 500, { requestId });
  }

  await audit({
    action: "token.created",
    actorUserId: authUser.id,
    organizationId: activeOrg.orgId,
    resourceType: "api_token",
    resourceId: created.id,
    requestId,
    metadata: { name: input.name, prefix, scopes: input.scopes, expires_at: expiresAt },
  });

  return ok(
    {
      ...created,
      plaintext,
      _warning: t("Salve este token agora — ele não será mostrado novamente."),
    },
    { status: 201, requestId },
  );
}
