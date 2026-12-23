/**
 * POST /api/v1/calls
 *
 * Cria a linha em voice_calls (provider='sip') como 'ringing' e origina via
 * ARI. O worker voice-agent (StasisStart, args[0] === "outbound") acha essa
 * linha pelo asterisk_channel_id e segue o fluxo dele.
 *
 * `voice_calls` é compartilhada com o canal de chamada por WhatsApp (WaCalls,
 * #628/#697) — ver migration 0348. `provider` discrimina as duas origens;
 * o vocabulário de `status` (starting/ringing/connected/ended) é do binário
 * WaCalls upstream, reaproveitado aqui em vez de estender o CHECK. A rota GET
 * traduz isso pra um `status` mais rico na resposta (ver mapStatusParaApi).
 *
 * O endpoint do trunk vem de `voip_trunk_settings` (Configurações > Trunk
 * SIP, migration 0349) — um trunk por organização, cadastrado numa tela em
 * vez de fixo em env. `VOIP_TRUNK_ENDPOINT` continua como fallback pra quem
 * ainda não migrou pra tela (compatibilidade, não fica pra sempre).
 *
 * "mode: human" fica pra quando o atendente quer discar direto (a IA não
 * entra na ponte de áudio) — mesmo endpoint, o worker decide com base nesse
 * campo. A ponte WebRTC pro navegador do atendente não está implementada
 * neste esqueleto.
 */
import { requireSupportWrite } from "@/lib/impersonate/support";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createCallSchema, listCallsQuerySchema } from "@/lib/schemas/calls";
import { validateRequest } from "@/lib/schemas/_validate";
import { createClient } from "@/lib/supabase/server";
import { originateCall } from "@/lib/voip/ariClient";
import { aplicarReguaDoAgenteDeVoz } from "@/lib/ai/agents/regua-do-agente-de-voz";
import {
  NUMERO_DE_SAIDA_EXIGE_TRONCO_DA_ORGANIZACAO,
  NUMERO_DE_SAIDA_INVALIDO,
  numeroElegivel,
  numerosDaOrganizacao,
} from "@/lib/voip/numero-de-saida";
import {
  TRONCO_NAO_CONFIGURADO,
  troncoDaOrganizacao,
  troncoSalvoDaOrganizacao,
} from "@/lib/voip/tronco-da-organizacao";

/**
 * Sem agente de voz elegível a ligação não é originada. O worker de voz
 * (`atenderAudioSocket`) exige agente para TODA ligação que chega pelo
 * AudioSocket — não distingue o `mode` (`ai`/`human`) da rota — e encerra o
 * socket quando não acha nenhum: a linha nascia em `voice_calls`, o destino
 * tocava e a chamada caía muda. A régua é a MESMA dos leitores de voz do
 * worker (`aplicarReguaDoAgenteDeVoz`), aplicada pelo mesmo helper para não
 * divergir deles. Recusa ANTES do insert e do originateCall.
 */
const SEM_AGENTE_DE_VOZ = {
  code: "sem_agente_de_voz",
  message:
    "Nenhum agente de voz pode atender esta ligação. Ative ou retome um agente de voz em Agentes e tente de novo.",
  status: 422,
} as const;

export const dynamic = "force-dynamic";

const LIST_COLS =
  "id, direction, status, end_reason, peer_phone, handled_by, started_at, answered_at, ended_at, duration_ms, transcript";

/**
 * Traduz o vocabulário compartilhado (status do binário WaCalls upstream +
 * end_reason livre) pro vocabulário rico que a tela de chamadas SIP sempre
 * teve (`ringing`/`in_progress`/`completed`/`no_answer`/`busy`/`failed`/`canceled`)
 * — feito aqui, não no banco, porque o CHECK de `status` em `voice_calls` é
 * vocabulário de terceiro (não é nosso pra estender).
 *
 * Exportada para o teste provar o mapeamento da recusada de bloqueado.
 */
export function mapStatusParaApi(status: string, endReason: string | null): string {
  if (status === "connected") return "in_progress";
  if (status !== "ended") return "ringing"; // starting|ringing
  switch (endReason) {
    case "timeout":
      return "no_answer";
    case "busy":
      return "busy";
    case "failed":
      return "failed";
    case "cancelled":
      return "canceled";
    // Bloqueado na ligação é recusado — a recusada (contato
    // "privado") cai em "Cancelada", o rótulo existente mais próximo de
    // recusa, sem inventar vocabulário novo e sem expor `end_reason`.
    // SABOTAGEM: remover este case = recusada volta a "completed" (vermelho).
    case "contact_blocked":
      return "canceled";
    default:
      return "completed";
  }
}

/**
 * GET /api/v1/calls — lista chamadas SIP da org ativa, mais recente primeiro.
 * `provider=eq.sip` sempre: chamada de WhatsApp (WaCalls) tem tela própria
 * (app/api/v1/voice/calls/*), não entra aqui.
 *
 * Sessão OU token (Spec 33, R2): `manager` na sessão; no token, `mcp:read` e
 * papel `manager` na linha dele. A organização sai da sessão ou da LINHA DO
 * TOKEN. No ramo do token o cliente é a service role e a RLS não protege mais:
 * o `.eq("organization_id", …)` das duas consultas (as chamadas e os contatos
 * pessoais) é a única barreira. O POST desta rota segue só de sessão (originar
 * ligação é efeito sobre o cliente): `requireRole` recusa o token sem cookie.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "voice_calls",
    role: "manager",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  // Está em PUBLIC_PATHS: o Bearer chega aqui sem estrangulamento a montante, e
  // o teto por token e por organização é o único que conta as chamadas.
  const teto = await tetoDeEscritaDoToken(authz, "voice_calls", requestId);
  if (teto) return teto;
  const organizationId = authz.organizationId;

  const params = Object.fromEntries(new URL(req.url).searchParams.entries());
  const parsed = listCallsQuerySchema.safeParse(params);
  if (!parsed.success) {
    return fail("validation_failed", "Query inválida.", 422, { requestId, details: parsed.error.flatten() });
  }
  const q = parsed.data;
  // O status apresentado é derivado de status + end_reason, após a consulta.
  // Não ofereça um total paginado incorreto para esse filtro.
  if (q.page !== undefined && q.status) {
    return fail("validation_failed", "O filtro de status não está disponível na paginação.", 422, {
      requestId,
    });
  }

  const supabase = authz.supabase;
  let query = supabase
    .from("voice_calls")
    .select(LIST_COLS, q.page !== undefined ? { count: "exact" } : undefined)
    .eq("organization_id", organizationId)
    .eq("provider", "sip");
  if (q.page !== undefined) {
    const inicio = (q.page - 1) * q.limit;
    query = query
      .order("started_at", { ascending: q.order_dir === "asc", nullsFirst: false })
      .order("id", { ascending: true })
      .range(inicio, inicio + q.limit - 1);
  } else {
    query = query.order("started_at", { ascending: false }).limit(q.limit);
  }

  // Chamada de pessoal fica ESCONDIDA (spec 21, etapa 14): some do histórico e
  // só volta ao desmarcar. A de bloqueado continua aparecendo como recusada
  // (`contact_blocked` → `canceled` em `mapStatusParaApi`). O corte é o campo
  // calculado `contato_pessoal` (migration 9765): o `coalesce` preserva a
  // chamada sem contato (contact_id NULL), caso de todo número que ainda não
  // virou contato (#6013), sem lista de ids na URL/limite.
  query = query.eq("contato_pessoal", false);

  if (q.direction) query = query.eq("direction", q.direction);

  const { data, error, count } = await query;
  if (q.page !== undefined && error?.code === "PGRST103") {
    let contagem = supabase
      .from("voice_calls")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .eq("provider", "sip")
      .eq("contato_pessoal", false);
    if (q.direction) contagem = contagem.eq("direction", q.direction);
    const { count: total, error: falha } = await contagem;
    if (falha || total === null)
      return fail("internal_error", falha?.message ?? "Falha ao contar chamadas.", 500, {
        requestId,
      });
    return ok([], { requestId, meta: { total, page: q.page, page_size: q.limit } });
  }
  if (error) return fail("internal_error", error.message, 500, { requestId });

  const rows = (data ?? []).map((row) => {
    const apiStatus = mapStatusParaApi(row.status, row.end_reason);
    return {
      id: row.id,
      direction: row.direction,
      status: apiStatus,
      // peer_phone é sempre o número do cliente — a UI só lê o campo que
      // bate com a direção (counterpartNumber em app/app/calls/_client.tsx),
      // então os dois recebem o mesmo valor.
      from_number: row.peer_phone,
      to_number: row.peer_phone,
      handled_by: row.handled_by,
      started_at: row.started_at,
      answered_at: row.answered_at,
      ended_at: row.ended_at,
      duration_seconds: row.duration_ms != null ? Math.round(row.duration_ms / 1000) : null,
      transcript: row.transcript,
    };
  });

  // Filtro de status é pós-mapeamento (o vocabulário rico não existe no
  // banco) — aplicado aqui em vez de no query builder acima.
  const filtered = q.status ? rows.filter((r) => r.status === q.status) : rows;

  return ok(filtered, {
    requestId,
    ...(q.page !== undefined
      ? { meta: { total: count ?? 0, page: q.page, page_size: q.limit } }
      : {}),
  });
}

export async function POST(req: NextRequest): Promise<Response> {
  // Guarda de EFEITO do acompanhamento administrativo, ANTES do RBAC e do
  // client de service role: quem está só ACOMPANHANDO a organização de outra
  // pessoa não escreve por ela. Sem esta linha, um acompanhamento somente
  // leitura originava ligação, cadastrava número e trocava a credencial do
  // tronco — em nome do cliente, com a trilha apontando para ele.
  const acompanhamentoNegado = await requireSupportWrite();
  if (acompanhamentoNegado) return acompanhamentoNegado;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "voice_calls" });
  if (!authz.ok) return authz.response;
  const { user: authUser, org: activeOrg } = authz;

  let input;
  try {
    input = await validateRequest(createCallSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  const supabase = await createClient();

  // Ligar para pessoal é envio para fora da operação (spec 21, etapa 12): a
  // discagem recusa como o `send` recusa — sem exceção, em todo papel que
  // alcança esta rota. Via lead, resolve o contato do negócio antes de
  // perguntar; sem contato ligado, não há o que vetar.
  {
    let contatoId: string | null = input.contactId ?? null;
    if (!contatoId && input.leadId) {
      const { data: negocio } = await supabase
        .from("crm_leads")
        .select("contact_id")
        .eq("organization_id", activeOrg.orgId)
        .eq("id", input.leadId)
        .maybeSingle();
      contatoId = ((negocio as { contact_id?: string | null } | null)?.contact_id ?? null) as
        | string
        | null;
    }
    if (contatoId) {
      const { data: alvo } = await supabase
        .from("contacts")
        .select("is_personal")
        .eq("organization_id", activeOrg.orgId)
        .eq("id", contatoId)
        .maybeSingle();
      if ((alvo as { is_personal?: boolean } | null)?.is_personal === true) {
        return fail("forbidden", "Contato marcado como pessoal.", 403, { requestId });
      }
    }
  }

  // Trunk da organização (Configurações > Trunk SIP) — fallback pro env pra
  // quem ainda não cadastrou nada na tela.
  const trunkEndpoint = await troncoDaOrganizacao(supabase, activeOrg.orgId);
  if (!trunkEndpoint) {
    return fail(TRONCO_NAO_CONFIGURADO.code, TRONCO_NAO_CONFIGURADO.message, TRONCO_NAO_CONFIGURADO.status, {
      requestId,
    });
  }

  // Número de saída (caller ID). Até aqui era sempre o da INSTALAÇÃO, em
  // `VOIP_DEFAULT_CALLER_ID`, mesmo com a organização cadastrando os próprios
  // DIDs. Quem liga pode pedir um número da organização (`fromNumberId`); o
  // número em si nunca vem do corpo — sai de `phone_numbers`, com o escopo da
  // organização, e número inativo ou de outra organização é recusado ANTES de
  // criar a linha em `voice_calls` (nenhuma chamada órfã, nenhum originate).
  // Sem pedido, o env continua valendo: instalação que já configurou o caller
  // ID por env não muda de comportamento.
  let callerId = process.env.VOIP_DEFAULT_CALLER_ID;
  let numeroDeSaidaId: string | null = null;
  if (input.fromNumberId) {
    // Só no tronco da própria organização. No da instalação (fallback do env)
    // o pedido é recusado e o caller ID segue sendo o do operador.
    if ((await troncoSalvoDaOrganizacao(supabase, activeOrg.orgId)) !== trunkEndpoint) {
      const r = NUMERO_DE_SAIDA_EXIGE_TRONCO_DA_ORGANIZACAO;
      return fail(r.code, r.message, r.status, { requestId });
    }
    const numeros = await numerosDaOrganizacao(supabase, activeOrg.orgId);
    if (!numeros) {
      return fail("internal_error", "Falha ao ler os números da organização.", 500, { requestId });
    }
    const escolhido = numeroElegivel(numeros, input.fromNumberId);
    if (!escolhido) {
      return fail(
        NUMERO_DE_SAIDA_INVALIDO.code,
        NUMERO_DE_SAIDA_INVALIDO.message,
        NUMERO_DE_SAIDA_INVALIDO.status,
        { requestId },
      );
    }
    callerId = escolhido.number;
    numeroDeSaidaId = escolhido.id;
  }

  // Agente de voz elegível antes de criar a linha: sem nenhum, o worker
  // encerraria a ligação muda ao atender. Falha de leitura é 500, não "sem
  // agente" — o cliente não pode ir procurar defeito no cadastro por erro do
  // servidor.
  const consultaDeAgente = supabase
    .from("ai_agents")
    .select("id")
    .eq("organization_id", activeOrg.orgId);
  const { data: agenteDeVoz, error: agenteDeVozError } = await aplicarReguaDoAgenteDeVoz(consultaDeAgente)
    .limit(1)
    .maybeSingle();
  if (agenteDeVozError) {
    return fail("internal_error", agenteDeVozError.message, 500, { requestId });
  }
  if (!agenteDeVoz) {
    return fail(SEM_AGENTE_DE_VOZ.code, SEM_AGENTE_DE_VOZ.message, SEM_AGENTE_DE_VOZ.status, {
      requestId,
    });
  }

  // Gerado ANTES do insert e passado como `channelId` pro ARI (originateCall):
  // fecha a race entre o worker recebendo StasisStart (via WebSocket, processo
  // separado) e este handler gravando asterisk_channel_id DEPOIS que o ARI
  // responde — se o Stasis chegar primeiro, a linha já existe com o id certo,
  // nunca precisa de um update() separado torcendo pra chegar a tempo.
  const channelId = randomUUID();

  const { data: callRow, error: insertError } = await supabase
    .from("voice_calls")
    .insert({
      organization_id: activeOrg.orgId,
      provider: "sip",
      direction: "outbound",
      status: "ringing",
      peer_phone: input.toNumber,
      lead_id: input.leadId ?? null,
      contact_id: input.contactId ?? null,
      owner_user_id: input.mode === "human" ? authUser.id : null,
      handled_by: input.mode === "human" ? "human" : "ai",
      started_at: new Date().toISOString(),
      asterisk_channel_id: channelId,
    })
    .select()
    .single();

  if (insertError || !callRow) {
    return fail("internal_error", insertError?.message ?? "failed_to_create_call", 500, { requestId });
  }

  try {
    const channel = await originateCall({
      toNumber: input.toNumber,
      fromNumber: callerId,
      trunkEndpoint,
      callerLabel: input.mode,
      channelId,
    });

    await audit({
      action: "call.created",
      actorUserId: authUser.id,
      organizationId: activeOrg.orgId,
      resourceType: "voice_calls",
      resourceId: callRow.id,
      requestId,
      metadata: {
        direction: "outbound",
        mode: input.mode,
        to_number: input.toNumber,
        ...(numeroDeSaidaId ? { from_number_id: numeroDeSaidaId } : {}),
      },
    });

    return ok({ callId: callRow.id, channelId: channel.id }, { status: 201, requestId });
  } catch (err) {
    await supabase.from("voice_calls").update({ status: "ended", end_reason: "failed" }).eq("id", callRow.id);
    return fail("originate_failed", err instanceof Error ? err.message : "originate_failed", 502, { requestId });
  }
}
