import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";
import { z } from "zod";

import type { AuthDual } from "@/lib/api/auth-dual";
import { ESCOPO_TAREFAS_DE_TRABALHADOR } from "@/lib/api/escopos-do-token";
import { chaveDaRequisicao, comIdempotencia } from "@/lib/api/idempotency";
import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { requireRole } from "@/lib/auth/require-role";
import type { Role } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { RecusaDaAnalise } from "@/lib/trabalhadores/analise/banco";
import { chamar, ErroDeTrabalhador, estadoNaEmpresa, ler } from "@/lib/trabalhadores/modulo";
import { ehRecusa, RECUSAS } from "@/lib/trabalhadores/modulo-recusas";
import { RecusaDeProposta } from "@/lib/trabalhadores/propostas/comum";
import { quemConectou } from "@/lib/trabalhadores/tarefas";

export interface PortaAberta {
  ok: true;
  requestId: string;
  orgId: string;
  /** Quem responde pelo pedido: a pessoa logada, ou quem emitiu o token. */
  autor: string;
  papel: Role;
  /** Só no pedido por token de integração. */
  tokenId: string | null;
  t: (texto: string) => string;
  admin: SupabaseClient;
}
export type Porta = PortaAberta | { ok: false; response: Response };

const RECURSO = "trabalhadores";
type QuemResponde = Pick<PortaAberta, "t" | "requestId">;
export const naoEncontrado = ({ t, requestId }: QuemResponde) =>
  fail("not_found", t("Não encontrado nesta empresa."), 404, { requestId });
export const campoInvalido = ({ t, requestId }: QuemResponde, details?: Record<string, unknown>) =>
  fail("validation_error", t("Confira os campos e tente de novo."), 422, { requestId, details });

/** Sessão com o papel mínimo e o módulo ligado. Desligado responde como rota que não existe. */
export async function abrirPorta(papel: Role = "manager", { valeDesligado = false } = {}): Promise<Porta> {
  const requestId = randomUUID();
  const authz = await requireRole(papel, { requestId, resource: RECURSO });
  if (!authz.ok) return { ok: false, response: authz.response };
  const admin = createAdminClient();
  const orgId = authz.org.orgId;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const estado = await estadoNaEmpresa(admin, orgId);
  if (estado === "ligado" || (valeDesligado && estado === "desligado")) {
    return { ok: true, requestId, orgId, autor: authz.user.id, papel: authz.org.role, tokenId: null, t, admin };
  }
  return { ok: false, response: naoEncontrado({ t, requestId }) };
}

/** O que a rota de tarefas exige de quem chega por sessão ou por token de integração. */
export const acessoATarefas = (requestId: string) =>
  ({ requestId, resource: RECURSO, role: "manager", scope: ESCOPO_TAREFAS_DE_TRABALHADOR }) as const;

/** Depois de `resolveAuthDual`. Token só pede e acompanha: decidir é de pessoa, na tela. */
export async function abrirPortaDeTarefas(authz: Extract<AuthDual, { ok: true }>, requestId: string): Promise<Porta> {
  const admin = createAdminClient();
  const orgId = authz.organizationId;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  if ((await estadoNaEmpresa(admin, orgId)) !== "ligado") return { ok: false, response: naoEncontrado({ t, requestId }) };
  if (authz.via === "session") {
    return { ok: true, requestId, orgId, autor: authz.actor.id, papel: authz.papelDaSessao ?? "manager", tokenId: null, t, admin };
  }
  const token = await ler<{ id: string; created_by: string } | null>(
    admin.from("api_tokens").select("id, created_by").eq("organization_id", orgId).eq("id", authz.apiTokenId).maybeSingle(),
    "api_tokens",
  );
  // O token vale o que vale hoje quem o emitiu.
  if (!token || !(await chamar<boolean>(admin, "fn_trabalhadores_autor_vale", { p_org: orgId, p_autor: token.created_by }))) {
    return { ok: false, response: fail("forbidden_role", t(RECUSAS.autor_sem_acesso[1]), 403, { requestId }) };
  }
  return { ok: true, requestId, orgId, autor: token.created_by, papel: "manager", tokenId: token.id, t, admin };
}

export type ComId = { params: Promise<{ id: string }> };
/** `null`: o caminho não traz um id. */
export async function idDoCaminho(params: ComId["params"]): Promise<string | null> {
  const { id } = await params;
  return z.uuid().safeParse(id).success ? id : null;
}

type Lido<T> = { ok: true; dados: T } | { ok: false; response: Response };

function validar<T>(porta: PortaAberta, schema: z.ZodType<T>, bruto: unknown): Lido<T> {
  const lido = schema.safeParse(bruto);
  if (lido.success) return { ok: true, dados: lido.data };
  return { ok: false, response: campoInvalido(porta, { fieldErrors: z.flattenError(lido.error).fieldErrors }) };
}

export async function lerCorpo<T>(porta: PortaAberta, req: NextRequest, schema: z.ZodType<T>): Promise<Lido<T>> {
  let bruto: unknown = null;
  try {
    bruto = await req.json();
  } catch {
    // Corpo vazio ou quebrado: o schema recusa `null` com a mesma resposta de campo inválido.
  }
  return validar(porta, schema, bruto);
}

export const lerFiltros = <T>(porta: PortaAberta, req: NextRequest, schema: z.ZodType<T>): Lido<T> =>
  validar(porta, schema, Object.fromEntries(req.nextUrl.searchParams));

/** Toda recusa de regra das áreas do módulo (`Recusa`) vira 4xx com a frase dela; o resto é 500 sem detalhe. */
export function respostaDoErro(porta: PortaAberta, erro: unknown): Response {
  const { requestId, t } = porta;
  if (erro instanceof ErroDeTrabalhador) {
    const { codigo } = erro;
    if (codigo === "nao_encontrado" || codigo === "tarefa_inexistente" || codigo === "rotina_inexistente") {
      return naoEncontrado(porta);
    }
    if (Object.hasOwn(RECUSAS, codigo)) {
      const [status, frase] = RECUSAS[codigo];
      return fail(`trabalhadores_${codigo}`, t(frase), status, { requestId });
    }
  }
  if (ehRecusa(erro)) {
    const codigo = erro.status === 404 ? "not_found" : `trabalhadores_${erro.codigo}`;
    return fail(codigo, t(erro.frase), erro.status, { requestId, details: erro.detalhes });
  }
  if (erro instanceof RecusaDaAnalise) return fail(`trabalhadores_${erro.codigo}`, t(erro.mensagem), 422, { requestId });
  if (erro instanceof ApiError && erro.status < 500) {
    return fail(erro.code, erro.message, erro.status, { requestId, details: erro.details });
  }
  logger.error("[trabalhadores] a rota falhou", {
    request_id: requestId,
    organization_id: porta.orgId,
    error: (erro instanceof Error ? erro.message : String(erro)).slice(0, 500),
  });
  return fail("internal_error", t("Não foi possível concluir agora. Tente de novo em instantes."), 500, { requestId });
}

/** A mesma recusa, dizendo quem é a pessoa: sem o nome, quem lê não sabe a quem pedir. */
export async function recusaDaContaAlheia(
  porta: Pick<PortaAberta, "admin" | "orgId" | "autor" | "requestId" | "t">,
  titular?: string,
): Promise<Response> {
  const { admin, orgId, autor, requestId, t } = porta;
  const [status, geral] = RECUSAS.conta_de_outra_pessoa;
  // Sem o nome a recusa continua valendo, com a frase geral.
  const nome = await quemConectou(admin, orgId, autor, titular).catch(() => null);
  if (!nome) return fail("trabalhadores_conta_de_outra_pessoa", t(geral), status, { requestId });
  const frase = t(
    "Este trabalhador usa a conta de {pessoa}, e só quem conectou a conta pode fazer isso. Peça a {pessoa} ou escolha outro trabalhador.",
  );
  return fail("trabalhadores_conta_de_outra_pessoa", frase.replaceAll("{pessoa}", () => nome), status, { requestId });
}

export async function responder<T>(porta: PortaAberta, executar: () => Promise<T>): Promise<Response> {
  try {
    return ok(await executar(), { requestId: porta.requestId });
  } catch (erro) {
    return respostaDoErro(porta, erro);
  }
}

export async function responderPagina<T>(
  porta: PortaAberta,
  executar: () => Promise<{ data: T[]; meta?: { cursor?: string | null; has_more?: boolean; total?: number } }>,
): Promise<Response> {
  try {
    const { data, meta } = await executar();
    return ok(data, {
      requestId: porta.requestId,
      meta: { cursor: meta?.cursor ?? null, has_more: meta?.has_more ?? false, ...(meta?.total === undefined ? {} : { total: meta.total }) },
    });
  } catch (erro) {
    return respostaDoErro(porta, erro);
  }
}

/** Escrita: com `Idempotency-Key`, repetir o mesmo pedido devolve a primeira resposta sem refazer. */
export async function escrever<T>(
  porta: PortaAberta,
  req: NextRequest,
  { endpoint, corpo, status = 200 }: { endpoint: string; corpo: unknown; status?: 200 | 201 },
  executar: () => Promise<T>,
): Promise<Response> {
  const { requestId, t } = porta;
  try {
    const chave = chaveDaRequisicao(req);
    if (!chave) return ok(await executar(), { requestId, status });
    if (!z.uuid().safeParse(chave).success) {
      return fail("validation_error", "Idempotency-Key deve ser UUID", 400, { requestId });
    }
    const desfecho = await comIdempotencia({
      organizationId: porta.orgId,
      endpoint: `trabalhadores.${endpoint}`,
      chave,
      // Outra pessoa com a mesma chave é outro pedido.
      corpo: { autor: porta.autor, corpo },
      executar: async () => ({ resposta: await executar(), status }),
    });
    if (desfecho.tipo === "conflito") {
      return fail("idempotency_conflict", t("Esta chave já foi usada com outro pedido."), 409, { requestId });
    }
    if (desfecho.tipo === "em_curso") {
      return fail("idempotency_in_progress", t("O primeiro envio ainda está em andamento."), 409, { requestId });
    }
    return ok(desfecho.resposta, { requestId, status });
  } catch (erro) {
    if ((erro instanceof ErroDeTrabalhador || erro instanceof RecusaDeProposta) && erro.codigo === "conta_de_outra_pessoa") {
      return recusaDaContaAlheia(porta, erro instanceof ErroDeTrabalhador ? erro.titular : undefined);
    }
    return respostaDoErro(porta, erro);
  }
}

/** Uma entrada por mudança, só com códigos e ids: o texto do pedido pode citar cliente. */
export function registrar(
  porta: PortaAberta,
  action: AuditAction,
  resourceType: string,
  id: string | null,
  metadata: Record<string, unknown> = {},
): void {
  void audit({
    action,
    actorUserId: porta.tokenId ? null : porta.autor,
    ...(porta.tokenId ? { actorApiTokenId: porta.tokenId } : {}),
    organizationId: porta.orgId,
    resourceType,
    resourceId: id,
    requestId: porta.requestId,
    metadata,
  });
}
