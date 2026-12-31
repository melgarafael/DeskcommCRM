/**
 * Bearer-token auth para o MCP server.
 *
 * Reutiliza `api_tokens` (EPIC-01 / Spec 01 §api-tokens). Plain bearer
 * (`dsk_<prefix>_<secret>`) e hashado SHA256 e batido contra `token_hash`.
 * Nunca logamos plaintext (Sentry beforeSend strip ja cobre `authorization`).
 *
 * Atributos extras (actor_type, agent_run_id, role) ficam em `scopes`
 * como tokens convencionais, sem migration:
 *   `role:manager`     -> role override (default `agent`)
 *   `actor:ai_agent`   -> marca actor_type (default `user`)
 *   `agent_run:<uuid>` -> vincula tool_call ao run (Spec 10)
 *   `mcp:read`         -> habilita read tools desta wave
 *   `mcp:write`        -> habilita write tools (S-13.04)
 *   `actor:module:<publisher>/<name>` -> token de módulo conectado (spec 33, F2)
 *   `integration:<nome>` -> chave de integração emitida no provisionamento
 *   `trabalhador_run:<uuid>` -> token de UMA execução de trabalhador (só no `/api/mcp`)
 *
 * O token de uma PESSOA acompanha o vínculo dela com a empresa: ver
 * `escoposPeloVinculo`.
 */
import { createHash } from "node:crypto";

import type { Actor } from "@/lib/api/handlers/types";
import { registrarFalhaDeToken, tokenFailureLimited } from "@/lib/auth/rate-limit";
import type { Role } from "@/lib/auth/types";
import { rankDoPapel, ROLE_RANK } from "@/lib/auth/types";
import { logger } from "@/lib/logger";
import { ehOperante } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export interface McpAuthResult {
  organizationId: string;
  role: Role;
  actor: Actor;
  apiTokenId: string;
  scopes: string[];
  /**
   * Token vivo de empresa que NÃO opera, aceito porque o chamador pediu
   * `permiteOrgSuspensa` (só o `/api/mcp`). O servidor então recusa toda
   * ferramenta que não declara `permiteOrgSuspensa` — LGPD nunca é bloqueada
   * (decisão do dono, 30/09). Ausente = empresa opera.
   */
  orgSuspensa?: true;
  /** O token é de UMA execução de trabalhador (`trabalhador_run:`): só as ferramentas dela respondem. */
  execucaoId?: string;
}

/**
 * Marca do token que só vale no `/api/mcp` — a emitida pelo OAuth do MCP
 * (migration 9390). A tela de API Tokens não a grava; quem a carrega é a
 * conexão de um aplicativo, que consentiu em usar o MCP e nada além dele.
 */
export const ESCOPO_SO_MCP = "aud:mcp";

/** Marca do token de uma execução de trabalhador: `trabalhador_run:<uuid>`. Só `lib/trabalhadores/token.ts` emite. */
export const PREFIXO_DE_EXECUCAO = "trabalhador_run:";
/** Família reservada: `trabalhador_run:…` e `trabalhador:…`. A criação manual de token recusa as duas. */
export const ESCOPO_DE_TRABALHADOR = /^trabalhador(_run)?:/;

/** Opções de quem valida o token. */
export interface OpcoesDoToken {
  /** Aceitar o token da empresa suspensa, marcado. */
  permiteOrgSuspensa?: boolean;
  /** A porta é o `/api/mcp`: aceita o token marcado `aud:mcp`. Só o `/api/mcp` passa isto. */
  portaDoMcp?: boolean;
  /** Id do pedido, para a linha de log de quando a leitura do token falha. */
  requestId?: string;
}

/**
 * O que quem chama lê quando o acesso não pôde ser conferido por falha NOSSA (a
 * leitura do token não respondeu). Não é recusa do token: vale tentar de novo.
 * O detalhe técnico fica no log, com o `request_id` do pedido.
 */
export const ACESSO_NAO_VALIDADO_AGORA = "Could not validate access right now. Try again in a moment.";

export class McpAuthError extends Error {
  constructor(
    public readonly mcpCode: number,
    public readonly httpStatus: number,
    message: string,
    /** Código de `lib/api/errors.ts` quando a recusa tem nome próprio na API REST (ex.: `org_suspended`). */
    public readonly codigo?: string,
  ) {
    super(message);
    this.name = "McpAuthError";
  }
}

const VALID_ROLES = new Set<Role>(["viewer", "agent", "ai_operator", "manager", "admin"]);

function parseScopes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is string => typeof s === "string");
}

/**
 * O MAIOR papel entre os `role:*` do token. A tela de tokens oferece "gerente"
 * e "administrador" como caixas independentes, e grava os escopos na ordem dos
 * CLIQUES (`[...prev, s]` em `ApiTokensClient.tsx`); nem a rota nem o schema
 * reordenam. Com "o primeiro `role:` vence", quem clicava em gerente antes de
 * administrador recebia um token que valia `manager` e fechava em 403
 * `forbidden_role` nas portas que cobram admin (configurar o agente, #2052);
 * na ordem inversa, o mesmo par valia `admin`. Só uma regra que não depende da
 * ordem resolve. O padrão `agent` vale só para token SEM papel: com
 * `role:viewer` sozinho, o token continua `viewer`.
 */
function scopesRole(scopes: string[]): Role {
  let papel: Role | null = null;
  for (const s of scopes) {
    if (!s.startsWith("role:")) continue;
    const r = s.slice("role:".length) as Role;
    if (VALID_ROLES.has(r) && (papel === null || ROLE_RANK[r] > ROLE_RANK[papel])) papel = r;
  }
  return papel ?? "agent";
}

const PREFIXO_DE_MODULO = "actor:module:";
const SLUG_DE_MODULO = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]\/[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;

/** O `<publisher>/<name>` do escopo `actor:module:…`; escopo malformado não é módulo (`null`). */
function moduloDosEscopos(scopes: string[]): string | null {
  const escopo = scopes.find((s) => s.startsWith(PREFIXO_DE_MODULO));
  if (!escopo) return null;
  const slug = escopo.slice(PREFIXO_DE_MODULO.length);
  return SLUG_DE_MODULO.test(slug) ? slug : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Marca torta ou misturada com outra identidade é recusa, nunca um token comum. */
function execucaoDosEscopos(scopes: string[]): string | undefined {
  const marcas = scopes.filter((s) => s.startsWith(PREFIXO_DE_EXECUCAO));
  if (marcas.length === 0) return undefined;
  const id = marcas[0]!.slice(PREFIXO_DE_EXECUCAO.length);
  const misturado = scopes.some((s) => s === "mcp:write" || s.startsWith("actor:") || s.startsWith("agent_run:"));
  if (marcas.length > 1 || !UUID.test(id) || misturado || !scopes.includes(ESCOPO_SO_MCP)) {
    throw new McpAuthError(-32002, 403, "Token not valid for this execution.");
  }
  return id;
}

/**
 * Exportada para teste: é a função que decide se quem chamou é uma pessoa, um
 * agente ou uma integração — e essa decisão vira coluna com FK e vira gate de
 * canal. Uma regressão aqui não aparece como erro de tipo em lugar nenhum.
 */
export function deriveActor(scopes: string[], tokenId: string): Actor {
  const slugDoModulo = moduloDosEscopos(scopes);
  if (slugDoModulo) return { type: "module", id: tokenId, slug: slugDoModulo };
  const isAiAgent = scopes.includes("actor:ai_agent");
  const role = scopesRole(scopes);
  if (isAiAgent) {
    const runScope = scopes.find((s) => s.startsWith("agent_run:"));
    const runId = runScope ? runScope.slice("agent_run:".length) : tokenId;
    return { type: "ai_agent", id: runId, role, api_token_id: tokenId };
  }
  // NÃO é `"user"`: um token de servidor é uma integração, e `actor.id` aqui é o
  // id do TOKEN, não de alguém em `auth.users`. Ver o comentário da variante
  // `api_token` em `lib/api/handlers/types.ts` — disfarçá-lo de pessoa quebrava
  // toda FK de `…_by_user_id` e furava o gate de `pre_go_live`.
  return { type: "api_token", id: tokenId, role };
}

export function extractBearer(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!m) return null;
  return m[1]!.trim();
}

/** Por que um `dsk_...` não validou — neutro, sem código MCP nem HTTP status. */
export class ApiTokenError extends Error {
  constructor(
    public readonly reason:
      | "malformed"
      | "not_found"
      | "revoked"
      | "expired"
      | "lookup_failed"
      | "org_suspended"
      | "wrong_audience",
    message: string,
  ) {
    super(message);
    this.name = "ApiTokenError";
  }
}

export interface ResolvedApiToken {
  id: string;
  organizationId: string;
  scopes: string[];
  /**
   * `api_tokens.created_by` — quem provisionou o token. Nulo no token de módulo (o dono é a instalação;
   * a CHECK `api_tokens_dono_check` garante pessoa OU instalação). Nenhum consumidor pode assumir não-nulo.
   */
  createdBy: string | null;
  /** Ver `McpAuthResult.orgSuspensa`. Só aparece com `permiteOrgSuspensa`. */
  orgSuspensa?: true;
}

/** Escopo da chave de integração (`lib/tenants/api-key.ts`). A tela de tokens não o aceita. */
export const PREFIXO_DE_INTEGRACAO = "integration:";

/**
 * Os escopos do token à luz do acesso ATUAL de quem o criou, ou `null` quando
 * essa pessoa não tem acesso à empresa.
 *
 *   - token de máquina (módulo, sem pessoa; chave de integração do
 *     provisionamento): vale pelos próprios escopos;
 *   - token de pessoa com vínculo ativo: vale até o papel atual dela;
 *   - administrador da plataforma: vale pelos próprios escopos, com ou sem vínculo.
 *
 * Uma consulta por pedido, pela chave (pessoa, empresa); a de plataforma só roda
 * quando a primeira não basta. Sem cache: o vínculo encerrado vale no pedido
 * seguinte. Consulta que falha não decide nada: é `lookup_failed`, com log.
 */
async function escoposPeloVinculo(
  supabase: ReturnType<typeof createAdminClient>,
  token: { organizationId: string; createdBy: string | null; scopes: string[] },
  requestId?: string,
): Promise<string[] | null> {
  const { organizationId, createdBy, scopes } = token;
  if (!createdBy) return scopes;
  const papelDoToken = scopesRole(scopes);
  // O teto de `agent` é o papel com que a chave de integração é emitida.
  if (ROLE_RANK[papelDoToken] <= ROLE_RANK.agent && scopes.some((s) => s.startsWith(PREFIXO_DE_INTEGRACAO))) {
    return scopes;
  }

  const falhou = (consulta: string, error: { message: string; code?: string }) => {
    logger.error("[mcp.auth] a leitura do vínculo de quem criou o token falhou", {
      ...(requestId ? { request_id: requestId } : {}),
      organization_id: organizationId,
      consulta,
      error: error.message.slice(0, 500),
      ...(error.code ? { code: error.code } : {}),
    });
    return new ApiTokenError("lookup_failed", ACESSO_NAO_VALIDADO_AGORA);
  };

  const vinculo = await supabase
    .from("user_organizations")
    .select("role")
    .eq("organization_id", organizationId)
    .eq("user_id", createdBy)
    .is("revoked_at", null)
    .maybeSingle();
  if (vinculo.error) throw falhou("user_organizations", vinculo.error);
  const papelAtual = vinculo.data?.role as Role | undefined;
  if (papelAtual && rankDoPapel(papelAtual) >= ROLE_RANK[papelDoToken]) return scopes;

  const plataforma = await supabase
    .from("platform_admins")
    .select("scope")
    .eq("user_id", createdBy)
    .is("revoked_at", null)
    .maybeSingle();
  if (plataforma.error) throw falhou("platform_admins", plataforma.error);
  if (plataforma.data?.scope === "full") return scopes;

  if (!papelAtual || !VALID_ROLES.has(papelAtual)) return null;
  return [...scopes.filter((s) => !s.startsWith("role:")), `role:${papelAtual}`];
}

/**
 * Núcleo de validação de um bearer `dsk_...`: hash SHA256 → lookup em
 * `api_tokens` → checagem de `revoked_at`/`expires_at`. Extraído de
 * `validateBearerToken` para ser reusado por qualquer consumidor de
 * `api_tokens` que não seja o MCP, SEM herdar a semântica de erro de outro
 * protocolo: quem chama aqui recebe `ApiTokenError` com um `reason` neutro e
 * decide sozinho o que isso vira na resposta dele.
 *
 * Hoje o único consumidor não-MCP passa por `validateBearerToken` e por isso
 * importa `McpAuthError` — ver o cabeçalho de `lib/api/auth-dual.ts`, o helper
 * que deixa uma rota REST aceitar cookie OU bearer. É esse acoplamento que a
 * separação abre caminho para desfazer.
 *
 * Efeito colateral idêntico ao de antes: atualiza `last_used_at`
 * fire-and-forget, depois de todas as validações.
 */
export async function resolveApiToken(
  plaintext: string,
  opcoes: OpcoesDoToken = {},
): Promise<ResolvedApiToken> {
  if (!plaintext.startsWith("dsk_")) {
    throw new ApiTokenError("malformed", "Invalid token format.");
  }

  const tokenHash = createHash("sha256").update(plaintext).digest();
  const hashLiteral = `\\x${tokenHash.toString("hex")}`;

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("api_tokens")
    .select("id, organization_id, scopes, revoked_at, expires_at, created_by, organizations!inner(status)")
    .eq("token_hash", hashLiteral)
    .maybeSingle();

  if (error) {
    logger.error("[mcp.auth] a leitura do token falhou", {
      ...(opcoes.requestId ? { request_id: opcoes.requestId } : {}),
      error: error.message.slice(0, 500),
      ...(error.code ? { code: error.code } : {}),
    });
    throw new ApiTokenError("lookup_failed", ACESSO_NAO_VALIDADO_AGORA);
  }
  if (!data) {
    throw new ApiTokenError("not_found", "Token not recognized.");
  }
  if (data.revoked_at) {
    throw new ApiTokenError("revoked", "Token revoked.");
  }
  if (data.expires_at && new Date(data.expires_at) < new Date()) {
    throw new ApiTokenError("expired", "Token expired.");
  }
  // Token vivo de empresa parada: a integração não opera enquanto a conta está
  // suspensa (spec da cobrança §4 item 6). Antes do `last_used_at`: recusa não é uso.
  // Exceção: quem pede `permiteOrgSuspensa` recebe o token MARCADO e recusa por
  // ferramenta (o `/api/mcp`, para a de privacidade).
  const orgDoToken = Array.isArray(data.organizations) ? data.organizations[0] : data.organizations;
  const orgSuspensa = !ehOperante(orgDoToken?.status);
  if (orgSuspensa && !opcoes.permiteOrgSuspensa) {
    throw new ApiTokenError("org_suspended", "Organization suspended.");
  }
  const gravados = parseScopes(data.scopes);
  // Token de conexão OAuth fora do `/api/mcp`: recusa antes de registrar uso.
  if (gravados.includes(ESCOPO_SO_MCP) && !opcoes.portaDoMcp) {
    throw new ApiTokenError("wrong_audience", "This token only works on the MCP endpoint (/api/mcp).");
  }
  const scopes = await escoposPeloVinculo(
    supabase,
    { organizationId: data.organization_id, createdBy: data.created_by ?? null, scopes: gravados },
    opcoes.requestId,
  );
  if (!scopes) {
    throw new ApiTokenError(
      "revoked",
      "The person who created this token no longer has access to this organization. Ask an admin to issue a new token.",
    );
  }

  supabase
    .from("api_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("organization_id", data.organization_id)
    .eq("id", data.id)
    .then(({ error: updErr }) => {
      if (updErr) console.error("[mcp.auth] last_used_at update failed", updErr.message);
    });

  return {
    id: data.id,
    organizationId: data.organization_id,
    scopes,
    createdBy: data.created_by ?? null,
    ...(orgSuspensa ? { orgSuspensa: true as const } : {}),
  };
}

/**
 * Mensagem do teto de falhas. Escrita para quem lê a resposta — quase sempre um
 * modelo: o texto é o único sinal útil depois do bloqueio. Nada de contador,
 * nada de "quantas faltam": a resposta não diz se o token existe nem quanto
 * resta da janela.
 */
const TETO_DE_TOKEN_MSG =
  "Too many failed token attempts. Wait a few minutes before retrying and send a valid `dsk_` API token — if yours was revoked or expired, issue a new one.";

export async function validateBearerToken(
  authHeader: string | null,
  opcoes: OpcoesDoToken = {},
): Promise<McpAuthResult> {
  const plaintext = extractBearer(authHeader);
  if (!plaintext) {
    // Cabeçalho torto é o primeiro palpite de quem varre: conta antes de sair.
    await registrarFalhaDeToken(null);
    throw new McpAuthError(-32001, 401, "Missing or malformed Authorization header.");
  }

  // O teto vem ANTES de resolver o token: é esta linha que tira o custo zero da
  // tentativa — sem ela cada `dsk_` chutado custa um SELECT em `api_tokens` que
  // ninguém conta, e varrer tokens sai de graça (issue #1447).
  if (await tokenFailureLimited(plaintext)) {
    throw new McpAuthError(-32004, 429, TETO_DE_TOKEN_MSG);
  }

  let resolved: ResolvedApiToken;
  try {
    resolved = await resolveApiToken(plaintext, opcoes);
  } catch (err) {
    if (err instanceof ApiTokenError) {
      if (err.reason === "org_suspended") {
        // Token VÁLIDO: nem chute nem token morto. Debitar o balde trancaria a
        // integração do cliente por minutos depois da reativação.
        throw new McpAuthError(-32002, 403, err.message, "org_suspended");
      }
      if (err.reason === "wrong_audience") {
        // Também VÁLIDO, só que para outra porta: 403 sem debitar balde.
        throw new McpAuthError(-32002, 403, err.message);
      }
      if (err.reason !== "lookup_failed") {
        // Chute (malformado/desconhecido) debita o balde por ORIGEM; token real
        // e morto (revogado/expirado) debita só o do valor apresentado — ver
        // `registrarFalhaDeToken`. `lookup_failed` é falha NOSSA: não debita.
        await registrarFalhaDeToken(plaintext, {
          contaNoIp: err.reason === "malformed" || err.reason === "not_found",
        });
      }
      throw new McpAuthError(
        err.reason === "lookup_failed" ? -32603 : -32001,
        err.reason === "lookup_failed" ? 500 : 401,
        err.message,
      );
    }
    throw err;
  }

  const execucaoId = execucaoDosEscopos(resolved.scopes);
  const role = scopesRole(resolved.scopes);
  const actor = deriveActor(resolved.scopes, resolved.id);

  return {
    organizationId: resolved.organizationId,
    role,
    actor,
    apiTokenId: resolved.id,
    scopes: resolved.scopes,
    ...(resolved.orgSuspensa ? { orgSuspensa: true as const } : {}),
    ...(execucaoId ? { execucaoId } : {}),
  };
}

export function ensureRole(actual: Role, minimum: Role): void {
  if (ROLE_RANK[actual] < ROLE_RANK[minimum]) {
    throw new McpAuthError(
      -32002,
      403,
      `Role '${actual}' insufficient (required: '${minimum}').`,
    );
  }
}

export function ensureScope(scopes: string[], required: string): void {
  if (!scopes.includes(required)) {
    throw new McpAuthError(-32002, 403, `Token missing required scope '${required}'.`);
  }
}
