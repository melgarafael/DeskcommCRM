/**
 * Resolução de identidade para rotas que atendem NAVEGADOR e SERVIDOR.
 *
 * Dois modos, uma fonte de verdade cada:
 *
 *  a) Sessão de navegador (cookie) → `requireRole(...)`, o MESMO gate do resto
 *     de `/api/v1/*` (rank efetivo do banco + MFA de sessão).
 *  b) `Authorization: Bearer dsk_…` → `validateBearerToken()` (`lib/mcp/auth.ts`),
 *     o autenticador de `api_tokens` que o MCP server já usa. `organization_id`
 *     vem da LINHA DO TOKEN no banco, nunca de query ou body do cliente, então
 *     não existe caminho para um Bearer de uma org escrever noutra.
 *
 * Erro de token (ausente, inválido, revogado, expirado) fecha em 401; token
 * válido sem o scope exigido, ou com role abaixo do mínimo, fecha em 403.
 * Nenhum dos dois ramos loga o header nem o plaintext do token.
 *
 * ⚠️ NÃO BASTA chamar isto na rota: o `proxy.ts` global roda ANTES de qualquer
 * route handler e só reconhece cookie de sessão. Sem uma entrada em
 * `lib/auth/public-paths.ts` para o caminho, todo Bearer recebe 401 do proxy
 * antes de chegar ao handler. "Público" ali quer dizer "o proxy não decide",
 * nunca "sem autenticação".
 *
 * Este módulo nasceu de `app/api/v1/contacts/route.ts`, que implementou o
 * padrão inline primeiro. A lógica é a mesma; o que muda por rota é o scope e
 * o rank mínimo, que viram parâmetro em vez de cópia.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { type NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import type { Actor } from "@/lib/api/handlers/types";
import { recusaDeRecursoPessoal } from "@/lib/api/recurso-pessoal";
import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { registrarAtribuicaoDoModulo } from "@/lib/audit/atribuicao-do-modulo";
import { autorizarModulo, MENSAGEM_DA_RECUSA_DO_MODULO } from "@/lib/auth/modulo-autorizado";
import { requireRole } from "@/lib/auth/require-role";
import type { Role } from "@/lib/auth/types";
import type { Idioma } from "@/lib/i18n/idiomas";
import {
  McpAuthError,
  ensureRole,
  ensureScope,
  extractBearer,
  validateBearerToken,
} from "@/lib/mcp/auth";
import { JANELA_SEGUNDOS, TETO_DE_ESCRITA, TETO_POR_ORGANIZACAO } from "@/lib/mcp/rate-limit";
import { supportCallbackWriteAllowed } from "@/lib/impersonate/support";
import { CABECALHO_DE_CONTEXTO, verificarJwtDeContexto } from "@/lib/modulo/jwt-de-contexto";
import { lerPapelAtualDaPessoa, papelEfetivoDoModulo } from "@/lib/modulo/papel-efetivo";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const METODOS_SEGUROS = new Set(["GET", "HEAD", "OPTIONS"]);
const MENSAGEM_DO_CONTEXTO_INVALIDO =
  "O contexto da pessoa enviado pelo módulo não vale (vencido, de outra organização ou pessoa sem acesso).";
const MENSAGEM_DE_SUPORTE = "Há um acompanhamento administrativo restrito nesta organização: o módulo só lê.";

/**
 * ESCOPOS DA PORTA que o token de MÓDULO não precisa carregar (Spec 33, F3).
 *
 * O token emitido por `fn_module_issue_token` nasce só com `mcp:read`, `role:viewer` e o ator —
 * nunca com `mcp:write`. Para ele, o escopo exigido pela ROTA é atendido pela decisão de área e
 * modo (declarado ∩ consentido, lida do banco na requisição), como a Spec 33 manda. A dispensa é
 * só destes dois: `config:read`/`config:write` e os poderes separados de `lib/api/escopos-do-token.ts`
 * (`contacts:write`, `conversations:write`, `messages:institutional`) continuam exigidos do token,
 * e o módulo não tem nenhum deles.
 */
const ESCOPOS_ATENDIDOS_PELA_AREA: ReadonlySet<string> = new Set(["mcp:read", "mcp:write"]);

/** O escopo da rota é atendido pela decisão de área e modo, e não pelos escopos do token? */
export function escopoAtendidoPelaDecisaoDeArea(actor: Actor, scope: string): boolean {
  return actor.type === "module" && ESCOPOS_ATENDIDOS_PELA_AREA.has(scope);
}

interface TentativaNegadaDoModulo {
  requestId: string;
  organizationId: string;
  resource: string;
  scope: string;
  metodo: string;
  caminho: string;
  /** O código da recusa (`module_area_not_granted`, `forbidden_role`…): o MOTIVO, nunca um texto solto. */
  motivo: string;
  apiTokenId?: string;
  /** `<publisher>/<name>` do módulo. */
  modulo?: string;
  /** A pessoa do JWT de contexto, quando o JWT já foi conferido. */
  pessoaId?: string;
}

/**
 * REGISTRO DA TENTATIVA RECUSADA (Spec 33). O módulo que escreve fora do consentido — ou que pede
 * um poder separado que não tem — não é recusado em silêncio: a tentativa vai para o audit como
 * `authz.denied`, com o TOKEN em `actor_api_token_id` e o módulo/pessoa em `metadata` (a mesma
 * atribuição de `metadataDoModulo`). Não há PII do cliente aqui: só a porta, o método e o motivo.
 *
 * Fire-and-forget, como toda a casa: `audit()` engole a própria falha, então o audit fora do ar
 * não troca o 403 por 500 nem deixa a escrita acontecer.
 */
export function registrarTentativaNegada(t: TentativaNegadaDoModulo): void {
  void audit({
    action: "authz.denied",
    actorUserId: null,
    actorApiTokenId: t.apiTokenId ?? null,
    organizationId: t.organizationId,
    resourceType: t.resource,
    requestId: t.requestId,
    metadata: {
      via: "module",
      motivo: t.motivo,
      metodo: t.metodo.toUpperCase(),
      porta: t.caminho,
      escopo: t.scope,
      ...(t.modulo ? { module: t.modulo } : {}),
      ...(t.pessoaId ? { person_id: t.pessoaId } : {}),
    },
  });
}

export type AuthDual =
  | {
      ok: true;
      organizationId: string;
      actor: Actor;
      supabase: SupabaseClient;
      idioma?: Idioma;
      /** Por onde a identidade entrou. Útil para audit e para decidir texto de erro. */
      via: "session" | "token";
      /**
       * Escopos do Bearer (`api_tokens.scopes`), só no modo token (#1613).
       *
       * É onde mora o gate de um escopo EXTRA da rota — `messages:on_behalf`,
       * por exemplo. A sessão de navegador não tem escopos e este campo fica
       * `undefined`, então um campo condicionado a escopo é recusado para quem
       * entra pela tela: o caminho que não pode existir é a tela gravar "em
       * nome de" sem que ninguém tenha concedido nada.
       */
      scopes?: string[];
      /** Id da linha do token (`api_tokens.id`) — o `actor_api_token_id` do audit. */
      apiTokenId?: string;
      /** Só token de módulo com JWT de contexto válido: a pessoa (`sub`) de quem a tela agiu. */
      pessoaDoModulo?: string;
      /**
       * Só token de MÓDULO: a área `contatos` (leitura) foi declarada e consentida? Sem ela, a rota que
       * embute contato na resposta (conversa, negócio, agenda) passa a resposta por
       * `redigirContatoParaModulo`. Sessão e outros tokens não têm o campo e veem tudo.
       */
      contatoVisivel?: boolean;
      /**
       * Só sessão: o papel efetivo na organização ativa (`requireRole`). Campo
       * ADITIVO, e não `actor.role`: o ator de sessão alimenta centenas de rotas,
       * e quem lê `actor.role` (ex.: `lib/contacts/conversa-do-criador.ts`)
       * mudaria de comportamento. A rota que precisa do papel no handler o põe
       * no ator ela mesma (`close`, `reactivate-bot` — regra do #3436).
       */
      papelDaSessao?: Role;
      /**
       * Só token: o papel efetivo do Bearer nesta requisição, o mesmo que a
       * rota cobrou. Serve à rota que entrega um campo conforme o papel do token.
       */
      papelDoToken?: Role;
    }
  | { ok: false; response: Response };

export interface AuthDualOptions {
  /** Correlaciona a resposta com o audit log. */
  requestId: string;
  /** `resource_type` gravado no audit `authz.denied` (ex.: "messages"). */
  resource: string;
  /** Rank mínimo exigido nos DOIS modos (salvo `tokenRole`). */
  role: Role;
  /** Scope exigido do token. Rotas de escrita usam `mcp:write`. */
  scope: string;
  /**
   * Rank mínimo do TOKEN, quando a tool MCP da mesma escrita exige mais que a
   * sessão. Sem isto a rota REST vira atalho: o token que leva 403 pela tool
   * passa pela rota, porque as duas chamam o mesmo handler.
   */
  tokenRole?: Role;
  /**
   * Modelo de porta da rota (`/api/v1/leads/[id]`), para o token de MÓDULO. Opcional: sem ele o
   * modelo é deduzido do caminho real (`modeloDoCaminho`). Só o token de módulo lê este campo.
   */
  portaModelo?: string;
  /**
   * Só token, em rota de ESCRITA que recebe no corpo o id de contato, negócio ou tarefa: as leituras de
   * `supabase` não trazem contato pessoal, e o id de um responde como inexistente. Leitura (GET/HEAD)
   * já é assim sempre. Não é o padrão na escrita porque importação e "criar ou achar contato" precisam
   * enxergar a ficha pessoal para não criar outra igual.
   */
  leituraSemPessoal?: boolean;
}

/**
 * Aceita sessão OU token de servidor, devolvendo sempre a mesma forma para o
 * handler. O chamador não precisa saber por onde a identidade entrou.
 */
export async function resolveAuthDual(
  req: NextRequest,
  { requestId, resource, role, scope, tokenRole, portaModelo, leituraSemPessoal }: AuthDualOptions,
): Promise<AuthDual> {
  const authHeader = req.headers.get("authorization");

  if (extractBearer(authHeader)) {
    let auth;
    try {
      auth = await validateBearerToken(authHeader, { requestId });
    } catch (err) {
      if (err instanceof McpAuthError) {
        return {
          ok: false,
          response: fail(
            err.codigo ?? (err.httpStatus === 401 ? "unauthenticated" : "forbidden"),
            err.message,
            err.httpStatus,
            { requestId },
          ),
        };
      }
      throw err;
    }

    // Toda recusa de MÓDULO deixa rastro (Spec 33): a resposta nomeia o motivo e o audit grava a
    // tentativa, com o token do módulo e a pessoa (quando o JWT já foi conferido). Nunca em silêncio.
    const organizationIdDoToken = auth.organizationId;
    const moduloSlug = auth.actor.type === "module" ? auth.actor.slug : undefined;

    // TOKEN DE MÓDULO (spec 33, F3): a área vem ANTES do papel e do escopo. Nada de módulo passa
    // sem que o pacote tenha declarado e a organização consentido a área desta porta, no modo
    // certo (declarado ∩ consentido, lido do banco agora). Sem porta conhecida, recusa.
    let papelDoBearer: Role = auth.role;
    let pessoaDoModulo: string | undefined;
    let contatoVisivel: boolean | undefined;
    const recusarModulo = (codigo: string, mensagem: string): AuthDual => {
      if (auth!.actor.type === "module") {
        registrarTentativaNegada({
          requestId,
          organizationId: organizationIdDoToken,
          resource,
          scope,
          metodo: req.method,
          caminho: req.nextUrl.pathname,
          motivo: codigo,
          apiTokenId: auth!.apiTokenId,
          modulo: moduloSlug,
          pessoaId: pessoaDoModulo,
        });
      }
      return { ok: false, response: fail(codigo, mensagem, 403, { requestId }) };
    };
    if (auth.actor.type === "module") {
      const decisao = await autorizarModulo({
        organizationId: auth.organizationId,
        tokenId: auth.apiTokenId,
        metodo: req.method,
        modeloDaPorta: portaModelo,
        caminho: req.nextUrl.pathname,
      });
      if (!decisao.ok) {
        return recusarModulo(decisao.codigo, MENSAGEM_DA_RECUSA_DO_MODULO[decisao.codigo]);
      }

      contatoVisivel = decisao.contatoVisivel;

      // PAPEL EFETIVO (F3, tarefa 4): com JWT de contexto válido, min(teto manager, papel ATUAL da
      // pessoa, lido do banco agora); sem JWT, min(papel do token, teto agent). `admin` nunca.
      const contexto = req.headers.get(CABECALHO_DE_CONTEXTO);
      let papelDaPessoa: Role | null = null;
      if (contexto !== null) {
        const jwt = await verificarJwtDeContexto(contexto.trim(), {
          organizationId: auth.organizationId,
          installationId: decisao.installationId,
        });
        if (jwt.ok) {
          papelDaPessoa = await lerPapelAtualDaPessoa(
            createAdminClient(),
            auth.organizationId,
            jwt.pessoaId,
          );
        }
        if (!jwt.ok || !papelDaPessoa) {
          return recusarModulo("module_context_invalid", MENSAGEM_DO_CONTEXTO_INVALIDO);
        }
        pessoaDoModulo = jwt.pessoaId;
      }
      papelDoBearer = papelEfetivoDoModulo({ papelDoToken: auth.role, papelDaPessoa });

      // Acompanhamento de suporte restrito na organização: escrita de módulo recusa, lido no servidor.
      if (!METODOS_SEGUROS.has(req.method.toUpperCase())) {
        const permitida = await supportCallbackWriteAllowed(auth.organizationId, pessoaDoModulo);
        if (!permitida) {
          return recusarModulo("forbidden", MENSAGEM_DE_SUPORTE);
        }
      }
    }

    try {
      // Spec 33: para o token de MÓDULO, `mcp:read`/`mcp:write` são atendidos pela decisão de área
      // e modo (já feita acima, lida do banco nesta requisição). O token real nasce só com
      // `mcp:read`, então exigir `mcp:write` do token fechava TODA escrita consentida em
      // `forbidden_role`. Os demais escopos seguem exigidos do token, sem exceção.
      if (!escopoAtendidoPelaDecisaoDeArea(auth.actor, scope)) ensureScope(auth.scopes, scope);
      ensureRole(papelDoBearer, tokenRole ?? role);
    } catch (err) {
      if (err instanceof McpAuthError) {
        return recusarModulo("forbidden_role", err.message);
      }
      throw err;
    }

    // Contato pessoal é lido só pela pessoa que o marcou, e token não é pessoa.
    const recusaDoPessoal = await recusaDeRecursoPessoal(createAdminClient(), {
      caminho: req.nextUrl.pathname,
      organizationId: auth.organizationId,
      requestId,
    });
    if (recusaDoPessoal) return { ok: false, response: recusaDoPessoal };

    // CERCA (#5306): a escrita de módulo — a única identidade que atravessa dezenas de rotas —
    // deixa aqui a atribuição (token, módulo e pessoa do JWT) para o audit da MESMA requisição.
    // Assim a rota que não espalha `metadataDoModulo` também grava quem agiu, e a cerca em
    // `lib/audit/cerca-de-metadata-do-modulo-nas-rotas.test.ts` varre as portas reais.
    const ator =
      auth.actor.type === "module" && pessoaDoModulo
        ? { ...auth.actor, pessoaId: pessoaDoModulo }
        : auth.actor;
    if (ator.type === "module" && !METODOS_SEGUROS.has(req.method.toUpperCase())) {
      registrarAtribuicaoDoModulo(requestId, ator);
    }

    // organization_id vem do TOKEN (fonte confiável), nunca do cliente.
    return {
      ok: true,
      organizationId: auth.organizationId,
      actor: ator,
      supabase: createAdminClient({
        semPessoal: METODOS_SEGUROS.has(req.method.toUpperCase()) || leituraSemPessoal === true,
      }),
      via: "token",
      scopes: auth.scopes,
      papelDoToken: papelDoBearer,
      apiTokenId: auth.apiTokenId,
      ...(pessoaDoModulo ? { pessoaDoModulo } : {}),
      ...(contatoVisivel !== undefined ? { contatoVisivel } : {}),
    };
  }

  const authz = await requireRole(role, { requestId, resource });
  if (!authz.ok) return { ok: false, response: authz.response };
  return {
    ok: true,
    organizationId: authz.org.orgId,
    actor: { type: "user", id: authz.user.id },
    supabase: await createClient(),
    idioma: authz.user.idioma,
    via: "session",
    papelDaSessao: authz.org.role,
  };
}

/**
 * Teto de escrita POR TOKEN e agregado POR ORGANIZAÇÃO — os mesmos números de
 * `/api/v1/messages` e do MCP (`lib/mcp/rate-limit.ts`, #1491).
 *
 * Toda rota que aceita Bearer está em `PUBLIC_PATHS`, e isso quer dizer que não
 * há estrangulamento a montante: o que não for contado na rota não é contado em
 * lugar nenhum. Pela sessão não há teto — quem digita é uma pessoa — e por isso
 * a sessão devolve `null` sem tocar no contador.
 *
 * `recurso` separa os baldes por rota (`leads:tok:…`, `agenda:tok:…`): uma
 * integração em laço numa rota não come a cota da outra.
 */
export async function tetoDeEscritaDoToken(
  authz: Extract<AuthDual, { ok: true }>,
  recurso: string,
  requestId: string,
): Promise<Response | null> {
  if (authz.via !== "token") return null;
  const { actor, organizationId } = authz;
  const tokenId = actor.type === "ai_agent" ? (actor.api_token_id ?? actor.id) : actor.id;

  // Sequencial de propósito: `checkRateLimit` INCREMENTA ao consultar, e a
  // chamada já recusada pelo teto do token não deve gastar a cota da org.
  const teto = await checkRateLimit(`${recurso}:tok:${tokenId}`, TETO_DE_ESCRITA, JANELA_SEGUNDOS);
  if (!teto.allowed) {
    return fail("rate_limited", "Too many requests.", 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_SEGUNDOS) },
    });
  }
  const tetoOrg = await checkRateLimit(
    `${recurso}:org:${organizationId}`,
    TETO_POR_ORGANIZACAO,
    JANELA_SEGUNDOS,
  );
  if (!tetoOrg.allowed) {
    return fail("rate_limited", "Too many requests for organization.", 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_SEGUNDOS) },
    });
  }
  return null;
}
