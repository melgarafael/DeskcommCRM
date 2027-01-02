/**
 * GET/PUT /api/v1/channel-sessions/[id]/groups — os grupos do número e a chave de cada um.
 * Só gerente ou administrador. A organização vem da sessão autenticada, nunca do body.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { requireRole } from "@/lib/auth/require-role";
import { alternarGrupo, criarDepsDeGrupos, definirControleDeEntradaPorApi, definirIaDoGrupo, definirLigarGruposNovos, GrupoError, liberarLeituraDeGrupos, listarGruposComCausa } from "@/lib/grupos/servico";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { extractBearer } from "@/lib/mcp/auth";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();
/**
 * UM PUT troca UMA das duas chaves por grupo (#2729): `enabled` (entrar na
 * inbox — mexe no filtro do WhatsApp) ou `ia_responde` (a IA passar a
 * responder — preferência local). As duas juntas no mesmo body são recusadas:
 * são dois gestos na tela, e aceitar os dois em uma chamada deixaria o
 * resultado dependente da ordem interna aqui dentro.
 */
const corpoSchema = z
  .object({
    group_chat_id: z.string().regex(/^[\d-]+@g\.us$/),
    subject: z.string().max(200).nullable().optional(),
    enabled: z.boolean().optional(),
    ia_responde: z.boolean().optional(),
  })
  .refine((c) => c.enabled !== undefined || c.ia_responde !== undefined, {
    message: "o body precisa trazer enabled ou ia_responde",
  })
  .refine((c) => !(c.enabled !== undefined && c.ia_responde !== undefined), {
    message: "troque uma chave por vez",
  });

/**
 * #5365 — "Liberar a leitura de grupos" não é a chave de UM grupo: é a decisão
 * da CONEXÃO (abrir `ignore.groups` e registrar no CRM que ela deve continuar
 * aberta nas próximas conexões). Corpo próprio, e sem `group_chat_id` — dois
 * gestos no mesmo corpo deixariam o resultado dependente da ordem aqui dentro.
 */
const corpoLiberarLeituraSchema = z.object({ liberar_leitura: z.literal(true) });

/**
 * #5849 — "Ligar grupos novos automaticamente" também é decisão da CONEXÃO, não
 * de um grupo: corpo próprio, sem `group_chat_id`. `true` liga (e abre o filtro
 * do número, com confirmação); `false` desliga e deixa os grupos que já
 * entraram como estão.
 */
const corpoLigarGruposNovosSchema = z.object({ ligar_grupos_novos: z.boolean() }).strict();

/**
 * #6346 (decisão B) — "Permitir controle de entrada por API" também é decisão
 * da CONEXÃO, e não de um grupo: corpo próprio, sem `group_chat_id`. `true`
 * liga as rotas de entrada em grupo por token `dsk_…` deste número; `false`
 * desliga. A chave nasce ausente (desligada) e uma chave de API não a liga.
 */
const corpoControleDeEntradaPorApiSchema = z
  .object({ controle_de_entrada_por_api: z.boolean() })
  .strict();


const STATUS: Record<GrupoError["code"], number> = {
  sessao_nao_encontrada: 404,
  canal_sem_grupos: 409,
  filtro_nao_confirmado: 502,
  // #2729 — a chave da IA só existe para grupo já LIGADO: sem linha na fila não
  // há mensagem nossa na inbox, logo não há nada para a IA responder. A recusa
  // é do DOMÍNIO (o grupo está fora da fila), não do transporte — por isso 409
  // e não 502.
  grupo_desligado: 409,
};

function falhaDeGrupo(err: unknown, requestId: string): Response {
  if (err instanceof GrupoError) return fail(err.code, err.code, STATUS[err.code], { requestId });
  // O resto é o transporte: sessão fora de WORKING, provedor fora do ar ou sem
  // configuração. Antes subia como 500 cru do Next, sem o envelope `{ error }`
  // nem o request id.
  logger.warn("grupos: o transporte do canal não respondeu", {
    requestId,
    causa: err instanceof Error ? err.message : String(err),
  });
  return fail(
    "channel_unavailable",
    "O WhatsApp deste número não respondeu. Confira se ele está conectado e tente de novo.",
    502,
    { requestId },
  );
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();

  // DOIS PORTÕES, UM CORPO (Spec 33, R3). O token `dsk_…` (escopo `mcp:read`,
  // papel manager) entra por `resolveAuthDual`; a sessão segue pelo `requireRole`
  // de sempre. A organização vem da linha do token ou da sessão, nunca do path.
  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "channel_session_groups",
      role: "manager",
      scope: "mcp:read",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "channel_session_groups", requestId);
    if (teto) return teto;
    return listarGrupos(authz.supabase, authz.organizationId, (await ctx.params).id, requestId);
  }

  const authz = await requireRole("manager", { requestId, resource: "channel_session_groups" });
  if (!authz.ok) return authz.response;
  return listarGrupos(createAdminClient(), authz.org.orgId, (await ctx.params).id, requestId);
}

async function listarGrupos(
  db: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  requestId: string,
): Promise<Response> {
  const id = idSchema.safeParse(channelSessionId);
  if (!id.success) return fail("validation_error", "id inválido", 400, { requestId });
  try {
    const { grupos, causa, ligarGruposNovos, controleDeEntradaPorApi } = await listarGruposComCausa(criarDepsDeGrupos(db), {
      organizationId,
      channelSessionId: id.data,
    });
    // #5365 — lista vazia não é conclusão: quando a sessão declara o motivo
    // (`ignore.groups` ligado), ele vai junto em `meta.causa` para a tela
    // parar de culpar o número. Ausente = causa não medida, e aí nada se
    // afirma além do que o canal devolveu.
    // #5849 — a chave por NÚMERO vem em `meta`, junto da causa: as duas são
    // estado da CONEXÃO, e a tela desenha a chave sem uma segunda leitura.
    // #6346 — o interruptor de controle de entrada por API é a terceira chave
    // de CONEXÃO, e vai no mesmo `meta` pelo mesmo motivo.
    return ok(grupos, {
      requestId,
      meta: {
        ligar_grupos_novos: ligarGruposNovos,
        controle_de_entrada_por_api: controleDeEntradaPorApi === true,
        ...(causa ? { causa } : {}),
      },
    });
  } catch (err) {
    return falhaDeGrupo(err, requestId);
  }
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "channel_session_groups" });
  if (!authz.ok) return authz.response;
  const id = idSchema.safeParse((await ctx.params).id);
  const corpo = await req.json().catch(() => null);
  if (!id.success) return fail("validation_error", "dados inválidos", 400, { requestId });
  // #5365 — a liberação da leitura vem ANTES e é de outro escopo: ela não toca
  // em grupo nenhum, é a decisão da conexão. A organização vem SEMPRE da sessão
  // autenticada, nunca do body.
  if (corpoLiberarLeituraSchema.safeParse(corpo).success) {
    try {
      const r = await liberarLeituraDeGrupos(criarDepsDeGrupos(createAdminClient()), {
        organizationId: authz.org.orgId,
        channelSessionId: id.data,
        actorUserId: authz.user.id,
        requestId,
      });
      return ok(r, { requestId });
    } catch (err) {
      return falhaDeGrupo(err, requestId);
    }
  }
  // #6346 (decisão B) — o interruptor por NÚMERO "Permitir controle de entrada
  // por API": decisão da CONEXÃO, corpo próprio e sem `group_chat_id`. Fica
  // ANTES das chaves de grupo pelo mesmo motivo da liberação da leitura: não
  // toca em grupo nenhum, só habilita (ou desabilita) as rotas por token.
  if (corpo && typeof corpo === "object" && "controle_de_entrada_por_api" in corpo) {
    const chave = corpoControleDeEntradaPorApiSchema.safeParse(corpo);
    if (!chave.success) return fail("validation_error", "dados inválidos", 400, { requestId });
    try {
      const r = await definirControleDeEntradaPorApi(criarDepsDeGrupos(createAdminClient()), {
        organizationId: authz.org.orgId,
        channelSessionId: id.data,
        ligado: chave.data.controle_de_entrada_por_api,
        actorUserId: authz.user.id,
        requestId,
      });
      return ok(r, { requestId });
    } catch (err) {
      return falhaDeGrupo(err, requestId);
    }
  }
  // #5849 — a chave por número vem antes das duas de grupo, e é de outro
  // escopo (a conexão, não um grupo): como a liberação da leitura, corpo
  // próprio e sem `group_chat_id`. Presente a chave, o corpo é DELA: os dois
  // gestos no mesmo corpo são recusados (um corpo, um gesto — como na chave da
  // IA), em vez de um deles vencer pela ordem do `if`.
  if (corpo && typeof corpo === "object" && "ligar_grupos_novos" in corpo) {
    const chave = corpoLigarGruposNovosSchema.safeParse(corpo);
    if (!chave.success) return fail("validation_error", "dados inválidos", 400, { requestId });
    try {
      const r = await definirLigarGruposNovos(criarDepsDeGrupos(createAdminClient()), {
        organizationId: authz.org.orgId,
        channelSessionId: id.data,
        ligado: chave.data.ligar_grupos_novos,
        actorUserId: authz.user.id,
        requestId,
      });
      return ok(r, { requestId });
    } catch (err) {
      return falhaDeGrupo(err, requestId);
    }
  }
  const chave = corpoSchema.safeParse(corpo);
  if (!chave.success) return fail("validation_error", "dados inválidos", 400, { requestId });

  try {
    const deps = criarDepsDeGrupos(createAdminClient());
    // #2729 — a chave da IA vem PRIMEIRA porque é a exceção: o body traz UMA
    // das duas (o schema recusa as duas juntas), e a organização vem SEMPRE da
    // sessão autenticada — um `organization_id` forjado no body é ignorado,
    // como na chave de cima.
    if (chave.data.ia_responde !== undefined) {
      const r = await definirIaDoGrupo(deps, {
        organizationId: authz.org.orgId,
        channelSessionId: id.data,
        groupChatId: chave.data.group_chat_id,
        iaResponde: chave.data.ia_responde,
        actorUserId: authz.user.id,
        requestId,
      });
      return ok(r, { requestId });
    }
    const r = await alternarGrupo(deps, {
      organizationId: authz.org.orgId,
      channelSessionId: id.data,
      groupChatId: chave.data.group_chat_id,
      subject: chave.data.subject ?? null,
      ligar: chave.data.enabled as boolean,
      actorUserId: authz.user.id,
      requestId,
    });
    return ok(r, { requestId });
  } catch (err) {
    return falhaDeGrupo(err, requestId);
  }
}
