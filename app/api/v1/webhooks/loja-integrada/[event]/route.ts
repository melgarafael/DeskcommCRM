/**
 * POST /api/v1/webhooks/loja-integrada/[event]
 *
 * Recebedor do webhook da Loja Integrada (issue #5315), no mesmo caminho da
 * Nuvemshop (`app/api/v1/webhooks/nuvemshop/[event]/route.ts`):
 *
 *  1. Lê o corpo CRU (o segredo é conferido sobre ele, não sobre o JSON
 *     re-serializado).
 *  2. Acha a integração do tenant pela chave da loja
 *     (`tenant_integrations.store_metadata->>store_id`).
 *  3. Confere o segredo do webhook em TEMPO CONSTANTE; assinatura errada é
 *     recusada com 401 e NADA é gravado.
 *  4. Registra o aviso em `webhook_events_log` e emite no `event_log` um
 *     evento que só aponta para essa linha — o worker lê o corpo de lá e o
 *     pedido vira linha em `orders`, fora do ciclo da requisição.
 *
 * A Loja Integrada NÃO assina o corpo (não há HMAC como o da Nuvemshop): o
 * segredo combinado no header `x-loja-integrada-token` é o que autentica o
 * aviso, e sem ele a rota recusa — falha fechada.
 *
 * Falha ao emitir o evento NÃO é engolida: devolve 500 para a Loja Integrada
 * reenviar, e o reenvio emite de novo (a idempotência do pedido é a chave
 * natural de `orders`, não um "já vi esse id" na entrada).
 */

import type { NextRequest, NextResponse } from "next/server";
import { lerCorpoComTeto, TETO_DO_AVISO } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  CABECALHO_DA_LOJA,
  CABECALHO_DO_SEGREDO,
  PROVEDOR,
  eventoDoSlug,
  idDoAviso,
  segredoConfere,
} from "@/lib/loja-integrada/config";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ event: string }>;
}

type Corpo = Record<string, unknown>;

function texto(valor: unknown): string | null {
  if (typeof valor === "string") {
    const limpo = valor.trim();
    return limpo.length > 0 ? limpo : null;
  }
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  return null;
}

function objeto(valor: unknown): Corpo | null {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Corpo)
    : null;
}

/** O corpo é o pedido no topo; `{ data }` e `{ pedido }` também são aceitos. */
function corpoDoPedido(body: Corpo): Corpo {
  return objeto(body.data) ?? objeto(body.pedido) ?? body;
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  // Módulo desligado (o padrão de fábrica) = a rota não existe. 404 igual ao de
  // evento desconhecido, e ANTES de ler corpo ou tocar `tenant_integrations`:
  // instalação que não usa a Loja Integrada não recebe corpo de terceiro.
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "loja_integrada"))) {
    return fail("not_found", "Not found", 404);
  }

  const { event: slug } = await ctx.params;
  const evento = eventoDoSlug(slug);
  if (!evento) {
    return fail("not_found", `evento desconhecido da Loja Integrada: ${slug}`, 404);
  }

  const lido = await lerCorpoComTeto(req, TETO_DO_AVISO, {});
  if (!lido.ok) return lido.response;
  const rawBody = await lido.corpo.text();
  let body: Corpo;
  try {
    const parseado = JSON.parse(rawBody) as unknown;
    const comoObjeto = objeto(parseado);
    if (!comoObjeto) return fail("invalid_request", "payload_nao_e_objeto", 400);
    body = comoObjeto;
  } catch {
    return fail("invalid_request", "invalid_json", 400);
  }

  const pedido = corpoDoPedido(body);
  const loja =
    req.headers.get(CABECALHO_DA_LOJA)?.trim() ||
    texto(pedido.loja_id) ||
    texto(pedido.store_id) ||
    texto(body.loja_id) ||
    "";
  if (!loja) {
    return fail("invalid_request", "missing_store", 400);
  }

  const { data: integracao, error: erroBusca } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, webhook_secret_encrypted")
    .eq("provider", PROVEDOR)
    .eq("store_metadata->>store_id", loja)
    .maybeSingle();

  if (erroBusca) {
    // Ainda ANTES da conferência do segredo: quem lê esta resposta pode ser
    // qualquer um. O texto do banco fica no log.
    logger.error("[loja_integrada.webhook] tenant_integrations lookup failed", {
      loja,
      detalhe: erroBusca.message,
    });
    return fail("internal_error", "Não foi possível registrar o aviso.", 500);
  }
  if (!integracao) {
    // Loja sem integração (aviso órfão ou teste de configuração): 200 para a
    // plataforma parar de reenviar, sem gravar nada.
    return ok({ accepted: false, reason: "tenant_not_found" });
  }

  const segredoGuardado = integracao.webhook_secret_encrypted;
  if (!segredoGuardado) {
    await audit({
      action: "loja_integrada.webhook_sem_segredo",
      organizationId: integracao.organization_id,
      metadata: { evento, loja },
    });
    // Sem segredo configurado não há como autenticar: recusa (falha fechada),
    // nunca "aceita porque não tem o que conferir".
    return fail("internal_error", "secret_not_configured", 500);
  }

  const dec = await admin.rpc("fn_decrypt_oauth", { ciphertext: segredoGuardado });
  if (dec.error || !dec.data) {
    await audit({
      action: "loja_integrada.webhook_segredo_ilegivel",
      organizationId: integracao.organization_id,
      metadata: { evento, loja },
    });
    return fail("internal_error", "decrypt_failed", 500);
  }

  const tokenRecebido = req.headers.get(CABECALHO_DO_SEGREDO);
  if (!segredoConfere(tokenRecebido, dec.data as string)) {
    await audit({
      action: "loja_integrada.webhook_invalid_signature",
      organizationId: integracao.organization_id,
      metadata: { evento, loja, tinha_token: Boolean(tokenRecebido) },
    });
    // Assinatura errada/ausente: NADA é gravado (nem log de webhook, nem evento).
    return fail("unauthenticated", "invalid_signature", 401);
  }

  const idDoRecurso =
    texto(pedido.id) ?? texto(pedido.pedido_id) ?? texto(body.id) ?? "sem-id";
  const externalId = idDoAviso(evento, loja, idDoRecurso);

  const headersJson: Record<string, string> = {};
  req.headers.forEach((valor, chave) => {
    const baixa = chave.toLowerCase();
    if (baixa === "authorization" || baixa === "cookie") return;
    // O segredo do webhook não vai para a trilha.
    if (baixa === CABECALHO_DO_SEGREDO) return;
    headersJson[chave] = valor;
  });

  const { data: aviso, error: erroLog } = await admin.from("webhook_events_log").insert({
    organization_id: integracao.organization_id,
    provider: PROVEDOR,
    http_method: "POST",
    headers: headersJson,
    raw_body: rawBody,
    payload_parsed: body,
    // A trilha guarda que o segredo foi conferido — nunca o segredo.
    signature_header: null,
    valid_signature: true,
    event_type: evento,
    external_id: externalId,
    status: "received",
    attempts: 0,
  }).select("id").single();

  if (erroLog || !aviso) {
    // A linha do aviso é a FONTE do corpo que o worker lê: sem ela o evento
    // apontaria para o nada. 500 para a Loja Integrada reenviar; o texto do
    // banco fica no log, não na resposta a terceiro.
    logger.error("[loja_integrada.webhook] webhook_events_log insert failed", {
      organization_id: integracao.organization_id,
      detalhe: erroLog?.message ?? "insert sem id",
    });
    return fail("internal_error", "Não foi possível registrar o aviso.", 500);
  }

  const { error: erroEmissao } = await admin.rpc("emit_event", {
    p_event_type: evento,
    p_entity_kind: "loja_integrada_webhook",
    p_entity_id: null,
    // Só identificadores: o corpo fica em `webhook_events_log`, que tem
    // retenção (lib/channels/retencao-do-arquivo.ts); o `event_log` não tem.
    p_payload: { webhook_event_log_id: aviso.id, pedido_id: idDoRecurso },
    p_metadata: { external_id: externalId, store_id: loja },
    p_organization_id: integracao.organization_id,
  });

  if (erroEmissao) {
    // NÃO vira log silencioso: sem evento o pedido não existe, então a
    // requisição falha e a plataforma reenvia.
    logger.error("[loja_integrada.webhook] emit_event failed", {
      organization_id: integracao.organization_id,
      detalhe: erroEmissao.message,
    });
    return fail("internal_error", "Não foi possível registrar o aviso.", 500);
  }

  await audit({
    action: "loja_integrada.webhook_received",
    organizationId: integracao.organization_id,
    resourceType: "loja_integrada_webhook",
    resourceId: null,
    metadata: { evento, loja, external_id: externalId },
  });

  return ok({ accepted: true });
}
