/**
 * Helper ÚNICO de autorização por role nas rotas /api/v1 (spec 13 §4 — G2-01).
 *
 * Resolve o role efetivo do usuário na org ativa e nega com 403 padronizado
 * (`fail("forbidden_role", ...)`). Nenhuma rota deve reimplementar a checagem
 * na mão (comparação com ROLE_RANK direto em rota é proibida — anti-padrão
 * "matriz advisória").
 *
 * Fluxo:
 *  1. `loadAuthUser()` — valida o JWT via `supabase.auth.getUser()` (nunca
 *     `getSession()`); 401 se não autenticado.
 *  2. `orgAtivaSemPortao()` — org ativa de fonte confiável (cookie validado
 *     contra memberships), NUNCA do body; 403 `forbidden_tenant` se ausente.
 *     SEM o portão de `resolveActiveOrg`: aquele REDIRECIONA a org suspensa, e
 *     rota de API responde 403 JSON, não 307 HTML.
 *  3. Org não operante (`lib/organizacao/operante.ts`) → 403 `org_suspended`,
 *     salvo `permiteOrgSuspensa` (só LGPD e cobrança — cerca
 *     `tests/unit/org-suspensa-so-nas-rotas-permitidas.test.ts`).
 *  4. Atalho de platform admin: `"leitura"` libera qualquer scope; `true` só
 *     `scope === 'full'` sem dívida de MFA.
 *  5. `rpc fn_user_role_in_org(org)` — role efetivo direto do banco, a MESMA
 *     função SECURITY DEFINER que as policies RLS usam; falha fechada se o
 *     membership foi revogado.
 *  6. Rank insuficiente → audit `authz.denied` (fire-and-forget) + 403.
 */
import { headers } from "next/headers";
import type { NextResponse } from "next/server";

import { fail, type ApiError } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { alcancaArea, type AreaDeAlcance } from "@/lib/auth/alcance";
import { CODIGO_ORG_DIVERGENTE, HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { loadAuthUser, mfaEmDivida, mfaEmDividaEstrita, orgAtivaSemPortao } from "@/lib/auth/server";
import {
  CODIGO_SENHA_PROVISORIA,
  MENSAGEM_SENHA_PROVISORIA,
  senhaProvisoriaPendente,
} from "@/lib/auth/senha-provisoria";
import { ROLE_RANK, type ActiveOrg, type AuthUser, type Role } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { STATUS_OPERANTE, ehOperante } from "@/lib/organizacao/operante";
import { createClient } from "@/lib/supabase/server";

export type RoleCheck =
  | { ok: true; user: AuthUser; org: ActiveOrg }
  | { ok: false; response: NextResponse<ApiError> };

const MENSAGEM_DE_MFA =
  "Confirme o código do aplicativo de verificação para continuar.";

interface RequireRoleOpts {
  /** Correlaciona a resposta e o audit com o X-Request-Id da rota. */
  requestId?: string;
  /** resource_type gravado no audit `authz.denied` (ex.: "api_tokens"). */
  resource?: string;
  /**
   * Platform admin (role transversal) bypassa o rank do tenant.
   * - `true`: rota que ESCREVE — só `scope === 'full'` e sessão sem dívida de
   *   MFA; `support_readonly` cai no rank normal do tenant.
   * - `"leitura"`: qualquer scope. Só em handler `GET` exportado — `requireRole`
   *   não recebe o método, e quem garante isso é
   *   `tests/unit/admin-escrita-exige-scope-full.test.ts`.
   */
  allowPlatformAdmin?: boolean | "leitura";
  /**
   * Override da org onde o role é resolvido (default: org ativa do cookie).
   * Use quando a autorização é sobre a org do RECURSO (ex.: LGPD anonymize —
   * admin na org do CONTATO), resolvida de fonte confiável (query RLS-scoped),
   * NUNCA do body. O role vem de `fn_user_role_in_org(p_org)` nessa org.
   */
  organizationId?: string;
  /** Deixa passar org NÃO operante. Só rotas de LGPD e de cobrança. */
  permiteOrgSuspensa?: boolean;
  /**
   * Área do catálogo (`NAV_GROUPS`) que esta rota atende (issue #6239).
   *
   * Só morde no `admin` com `user_organizations.alcance` preenchido: fora da
   * lista → 403 `forbidden_area`; rota SEM `area` também é recusada para quem
   * tem limites (falha fechada, até a rota ganhar área).
   * `agent`, `manager` e o administrador completo (`alcance` nulo) não mudam.
   *
   * Decisão de direção (A, mantenedor — 19/12): a recusa vale para QUALQUER
   * rota sem `area`, e não só para as que exigem `admin`. Enquanto a rota não
   * declara a área, o administrador com limites não a alcança — inclusive as
   * rotas de `agent`/`manager`/`viewer`, em que ele fica com menos acesso que
   * um atendente. É a regra única deste helper; não recortar por `min`.
   * O teste `admin com lista chamando rota de atendente` em
   * `tests/unit/alcance-do-administrador-por-area.test.ts` fixa isso.
   */
  area?: AreaDeAlcance;
}

/** O 403 da org não operante — o MESMO em `requireRole` e em `orgAtivaDaApi`. */
function orgSuspensa(user: AuthUser, requestId?: string): NextResponse<ApiError> {
  return fail("org_suspended", traduzir("A conta desta empresa está suspensa.", user.idioma), 403, {
    requestId,
  });
}

/** O 403 da senha provisória — o MESMO em `requireRole` e em `orgAtivaDaApi`. */
function senhaAindaProvisoria(user: AuthUser, orgId: string, requestId?: string): NextResponse<ApiError> {
  return fail(CODIGO_SENHA_PROVISORIA, traduzir(MENSAGEM_SENHA_PROVISORIA, user.idioma), 403, {
    requestId,
    details: { organization_id: orgId },
  });
}

export type OrgDaApi =
  | { ok: true; org: ActiveOrg | null }
  | { ok: false; response: NextResponse<ApiError> };

/**
 * A org ativa para Route Handler que não passa por `requireRole` (rotas que
 * escolhem o próprio 401/403 de "sem org"). Org não operante → 403
 * `org_suspended` em JSON, e o cliente (lib/api/client.ts) leva a janela ao hub.
 *
 * NÃO use `resolveActiveOrg` em `app/api/**`: ele REDIRECIONA, o `fetch` segue
 * o 307 e entrega o HTML de `/account-suspended` à tela como se fosse o dado
 * (cerca `tests/unit/api-nao-redireciona-org-suspensa.test.ts`).
 * Sem usuário, sem org: `{ ok: true, org: null }`, e a rota responde o seu "sem org".
 */
export async function orgAtivaDaApi(user: AuthUser | null, requestId?: string): Promise<OrgDaApi> {
  const org = user ? await orgAtivaSemPortao(user) : null;
  // A rota fora do `requireRole` também não serve a quem ainda deve a troca de
  // senha (#3876) — a mesma recusa, o mesmo código.
  if (user && org && senhaProvisoriaPendente(user)) {
    return { ok: false, response: senhaAindaProvisoria(user, org.orgId, requestId) };
  }
  if (user && org && !ehOperante(org.org_status)) {
    return { ok: false, response: orgSuspensa(user, requestId) };
  }
  return { ok: true, org };
}

/**
 * A organização que a ABA declara no header `X-Org-Da-Aba`, ou `null`.
 *
 * `try` porque o `headers()` só existe dentro de um contexto de requisição: fora
 * dele (suíte que não mockou, chamada de script) não há aba que discorde de
 * nada, e a ausência do header é justamente "não há nada a recusar".
 */
async function orgDaAbaNoHeader(): Promise<string | null> {
  try {
    const valor = (await headers()).get(HEADER_ORG_DA_ABA);
    return valor && valor.trim() ? valor.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Gate de rota: `const authz = await requireRole("manager", { requestId });`
 * `if (!authz.ok) return authz.response;`
 */
export async function requireRole(min: Role, opts: RequireRoleOpts = {}): Promise<RoleCheck> {
  const {
    requestId,
    resource,
    allowPlatformAdmin = false,
    organizationId,
    permiteOrgSuspensa = false,
    area,
  } = opts;

  const user = await loadAuthUser();
  if (!user) {
    return { ok: false, response: fail("unauthenticated", "Auth required.", 401, { requestId }) };
  }
  const t = (texto: string) => traduzir(texto, user.idioma);

  if (user.support && user.support.status !== "active") {
    return { ok: false, response: fail("forbidden", "O acompanhamento terminou. Saia para continuar.", 403, { requestId }) };
  }
  let org: ActiveOrg | null;
  if (organizationId) {
    const membership = user.organizations.find((o) => o.organization_id === organizationId);
    org = user.support?.organization_id === organizationId
      ? {
          orgId: organizationId,
          name: user.support.name,
          role: user.support.access_mode === "full" ? "admin" : "viewer",
          // `fn_support_context` só dá 'active' com a org em 'active' (e o
          // acompanhamento encerrado já saiu acima).
          org_status: STATUS_OPERANTE,
        }
      : membership
      ? {
          orgId: membership.organization_id,
          name: membership.organization_name,
          role: membership.role,
          org_status: membership.org_status ?? null,
          suspended_kind: membership.suspended_kind ?? null,
        }
      : allowPlatformAdmin !== false && user.is_platform_admin
        // Sem membership o status é desconhecido: `null` falha fechado. Hoje o
        // único chamador (LGPD anonymize) passa `permiteOrgSuspensa`.
        ? { orgId: organizationId, name: "—", role: "viewer", org_status: null }
        : null;
  } else {
    org = await orgAtivaSemPortao(user);
  }
  if (!org) {
    return {
      ok: false,
      response: fail("forbidden_tenant", t("Sem organização ativa."), 403, { requestId }),
    };
  }

  /**
   * O GATE DO PRIMEIRO ACESSO (#3876) — AQUI, e não só no layout.
   *
   * Quem foi criado por um administrador com senha definida por ele entra com
   * essa senha, e não pode usar o produto antes de trocá-la. O layout de
   * `/app` redireciona para a tela de troca, mas layout não roda em rota de
   * API: com o redirect como única defesa, a sessão de senha provisória
   * chamaria direto `POST /api/v1/messages`, `.../lgpd/anonymize`, exportação,
   * cobrança — tudo o que exige uma pessoa que já escolheu a própria senha.
   *
   * Fica ANTES do atalho de platform admin e do rank: enquanto a troca não
   * acontece, não existe leitura nem escrita nesta organização, e a recusa não
   * depende de papel (o recém-criado pode ser admin da empresa). O código é o
   * que a tela usa para reconhecer a recusa e levar à troca; `route` de troca
   * de senha não passa por aqui (Server Action própria).
   *
   * Sessão de acompanhamento fica de fora — `senhaProvisoriaPendente` já
   * ignora `support`.
   */
  if (senhaProvisoriaPendente(user)) {
    return { ok: false, response: senhaAindaProvisoria(user, org.orgId, requestId) };
  }

  // #2335, metade 2 — A ESCRITA NÃO PODE IR PARA UMA ORGANIZAÇÃO DIFERENTE DA
  // QUE A ABA MOSTRA. O cookie `active_org` é um por sessão do NAVEGADOR: com
  // duas abas abertas, alguém troca de organização na primeira e a segunda
  // continua com as props antigas enquanto o servidor já responde pela nova —
  // e a escrita dela cai na organização errada. A aba declara qual é a dela no
  // header `X-Org-Da-Aba` (carimbado pelo `apiClient` SÓ em mutante); divergiu
  // do cookie → recusa com código próprio, que a tela traduz no mesmo aviso da
  // metade 1 (leitura).
  //
  // Sem header nada muda: leitura não carrega, chamada que não passa pelo
  // `apiClient` não carrega, e server action segue o parâmetro explícito do
  // precedente #2068. Este bloco é a porta de ESCRITA, e o `requireRole` é o
  // gate único que toda rota /api/v1 já atravessa.
  const aba = await orgDaAbaNoHeader();
  if (aba) {
    // Com `organizationId` (override para a org do RECURSO — ex.: LGPD, que
    // escreve na org do CONTATO) a comparação é com o COOKIE, nunca com o
    // recurso: a aba declara a própria organização, não a de quem recebe a
    // escrita. `orgAtivaSemPortao` é `cache()` por requisição, não é leitura
    // nova.
    const orgDoCookie = organizationId ? await orgAtivaSemPortao(user) : org;
    if (orgDoCookie && orgDoCookie.orgId !== aba) {
      return {
        ok: false,
        response: fail(
          CODIGO_ORG_DIVERGENTE,
          t("Esta aba está numa organização diferente da sessão. Recarregar?"),
          409,
          {
            requestId,
            details: {
              organization_id: orgDoCookie.orgId,
              organization_name: orgDoCookie.name,
            },
          },
        ),
      };
    }
  }

  // ANTES do atalho de platform admin: nada que custe ou saia roda em org
  // parada, nem pelas mãos do dono da instalação.
  if (!permiteOrgSuspensa && !ehOperante(org.org_status)) {
    return { ok: false, response: orgSuspensa(user, requestId) };
  }

  if (user.is_platform_admin && !user.support && allowPlatformAdmin !== false) {
    // Ler e escrever pelo poder de plataforma pedem o mesmo segundo fator.
    if (allowPlatformAdmin === "leitura" || user.platform_admin_scope === "full") {
      // O alvo pode vir do path (`organizationId`), não do cookie: onde quem
      // pede não é admin, é o poder de plataforma que autoriza, e dispositivo
      // confiável não o abre — só o código provado nesta sessão.
      const peloPoderDePlataforma = ROLE_RANK[org.role] < ROLE_RANK.admin;
      if (peloPoderDePlataforma ? await mfaEmDividaEstrita() : await mfaEmDivida()) {
        void audit({
          action: "authz.denied",
          actorUserId: user.id,
          organizationId: org.orgId,
          resourceType: resource ?? null,
          requestId,
          metadata: { reason: "mfa_required", via: "platform_admin" },
        });
        return { ok: false, response: fail("mfa_required", t(MENSAGEM_DE_MFA), 403, { requestId }) };
      }
      return { ok: true, user, org };
    }
    // `support_readonly` com `true`: sem atalho — segue para o rank do tenant.
  }

  // Role efetivo do banco (não do snapshot do cookie/membership em memória).
  const supabase = await createClient();
  // Duas leituras independentes da mesma requisição: não somar a espera de
  // permissões com a de MFA em cada botão/consulta. Nenhuma decisão é cacheada.
  // Capturar a rejeição mantém a precedência: papel insuficiente continua 403,
  // e uma falha de MFA só é propagada quando essa checagem seria necessária.
  const mfaPendente = mfaEmDivida().then(
    (required) => ({ required }),
    (error: unknown) => ({ error }),
  );
  const { data: effectiveRole, error } = await supabase.rpc("fn_user_role_in_org", {
    p_org: org.orgId,
  });
  if (error) {
    return { ok: false, response: fail("internal_error", error.message, 500, { requestId }) };
  }

  const rank = effectiveRole ? (ROLE_RANK[effectiveRole as Role] ?? 0) : 0;

  // MFA como política de SESSÃO, não só de cadastro.
  //
  // O gate de MFA vivia em `app/app/layout.tsx`, e layout não roda em rota de
  // API: uma sessão `aal1` de admin com TOTP cadastrado chamava direto as 33
  // rotas gateadas por `requireRole("admin")` — criar token de API (plaintext
  // mostrado uma vez), convidar membro, LGPD anonymize, publicar agente,
  // credenciais. Pior, o layout perguntava a coisa errada: `isMfaEnrolled()` é
  // "tem fator", não "provou o fator agora".
  //
  // Fica DEPOIS do rank e ANTES do retorno de sucesso, de propósito: quem não
  // tem papel suficiente continua levando 403 por falta de papel, sem que a
  // resposta revele o estado de MFA de quem nem chegaria lá.
  let mfaRequired = false;
  if (rank >= ROLE_RANK[min]) {
    const mfa = await mfaPendente;
    if ("error" in mfa) throw mfa.error;
    mfaRequired = mfa.required;
  }
  if (mfaRequired) {
    void audit({
      action: "authz.denied",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: resource ?? null,
      requestId,
      metadata: { reason: "mfa_required", effective_role: effectiveRole ?? null },
    });
    return { ok: false, response: fail("mfa_required", t(MENSAGEM_DE_MFA), 403, { requestId }) };
  }

  if (rank < ROLE_RANK[min]) {
    // Fire-and-forget: falha de audit alerta, não bloqueia o 403.
    void audit({
      action: "authz.denied",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: resource ?? null,
      requestId,
      metadata: { required_role: min, effective_role: effectiveRole ?? null },
    });
    return {
      ok: false,
      response: fail("forbidden_role", `Permissão insuficiente. Requer role >= ${min}.`, 403, {
        requestId,
      }),
    };
  }

  // #6239 — O ADMINISTRADOR COM ALCANCE POR ÁREA.
  //
  // `user_organizations.alcance` só vale para o papel `admin`: nulo é o
  // administrador completo (nada muda); lista é o recorte. A leitura é fresca
  // do banco, como o papel — cookie/membership em memória não decide acesso.
  // Acompanhamento do suporte com `access_mode === "full"` conta como completo
  // (alcance nulo), como manda a issue.
  if (effectiveRole === "admin" && user.support?.access_mode !== "full") {
    const { data: alcanceBruto, error: erroAlcance } = await supabase.rpc("fn_user_alcance_in_org", {
      p_org: org.orgId,
    });
    if (erroAlcance) {
      return { ok: false, response: fail("internal_error", erroAlcance.message, 500, { requestId }) };
    }
    const alcance = Array.isArray(alcanceBruto)
      ? alcanceBruto.filter((valor): valor is string => typeof valor === "string")
      : null;
    if (!alcancaArea(alcance, area)) {
      void audit({
        action: "authz.denied",
        actorUserId: user.id,
        organizationId: org.orgId,
        resourceType: resource ?? null,
        requestId,
        metadata: {
          reason: "forbidden_area",
          area: area ?? null,
          effective_role: effectiveRole,
        },
      });
      return {
        ok: false,
        response: fail("forbidden_area", t("Você não tem acesso a essa área."), 403, {
          requestId,
        }),
      };
    }
  }

  return { ok: true, user, org: { ...org, role: effectiveRole as Role } };
}
