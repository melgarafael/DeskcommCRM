/**
 * lgpd-redact-worker — consumes `lgpd.redact_received` events.
 *
 * Pipeline (S-08.05):
 *   1. Load lgpd_requests row (programmatic org filter).
 *   2. Status guard (skip when already completed/failed beyond cap).
 *   3. attempts++ (cap 3 → status='failed').
 *   4. Branch by scope:
 *      - 'contact': resolve contactId (req.contact_id || external_customer_id);
 *        if absent → status='pending_review' (L-03 no local footprint).
 *        Else call RPC fn_lgpd_cascade_redact_contact (atomic TX).
 *      - 'tenant' (emergency=true, `store/redact` da Nuvemshop): desconecta a
 *        integração Nuvemshop, apaga o token e anonimiza os pedidos DA
 *        NUVEMSHOP que já existiam quando o pedido chegou. Contatos, pedidos de
 *        outras lojas e o estado da organização não são tocados (doc 564).
 *   5. Mark status='completed' (or 'partial_failure' for tenant).
 *   6. Try Nuvemshop callback (stub when adapter missing).
 *   7. Emit lgpd.redact_applied (success) or lgpd.redact_failed (error).
 *   8. Audit at request-level (the per-contact dense audit row is already
 *      inserted by the RPC).
 *
 * Zero PII in logs / Sentry — only ids + sha256 of error messages.
 */

import { createHash } from "node:crypto";

import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { valorDaInstalacao } from "@/lib/instalacao/config";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import { findContactByExternalId, findLgpdRequest } from "@/lib/lgpd/repository";
import { evidenciaDoPedido, exclusaoForaDoBrasil, type DadosDoAtestado } from "@/lib/lgpd/atestado-de-anonimizacao";
import { avisarTitularAposApagamento } from "@/lib/lgpd/aviso-apos-apagar";
import { emitirAtestadoDeAnonimizacao, type AtestadoEmitido } from "@/lib/lgpd/emitir-atestado";
import { cascadeRedactContact } from "@/lib/lgpd/redact-cascade";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  empresasAnterioresDaLoja,
  situacaoDaInstalacao,
  type EmpresaAnterior,
} from "@/lib/nuvemshop/loja-em-varias-empresas";
import { payloadSemDadoPessoal } from "@/workers/nuvemshop-order-worker";

const MAX_ATTEMPTS = 3;
const TENANT_BATCH_SIZE = 100;
/** Pedidos lidos por vez no redact do titular, e ids por `.in()`. */
const PEDIDOS_POR_LOTE = 200;

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function shortId(id: string): string {
  return id.slice(0, 8);
}

/**
 * O payload como está AGORA na linha, para regravá-lo. A rota do art. 12.º
 * (`art12`) e o alarme de SLA (`last_alarm_at`) gravam chaves próprias nele
 * enquanto o worker roda; espalhar o payload lido no início as apagaria.
 * ponytail: sobra a janela entre esta leitura e o update; fechá-la pede uma
 * função SQL que mescle a chave no banco (mudança de schema, fora deste worker).
 */
async function payloadAtual(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  requestId: string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await admin
    .from("lgpd_requests")
    .select("request_payload")
    .eq("organization_id", orgId)
    .eq("id", requestId)
    .maybeSingle();
  if (error) throw new Error(`request_payload_reread_failed: ${error.message}`);
  return ((data as { request_payload?: Record<string, unknown> | null } | null)?.request_payload ?? null);
}

async function tryNuvemshopCallback(
  organizationId: string,
  payload: Record<string, unknown>,
): Promise<{ called: boolean; status: string }> {
  // Best-effort: NuvemshopAdapter.redactCustomer is not yet implemented — the
  // Nuvemshop App API does not currently expose a confirmation endpoint for
  // GDPR/LGPD callbacks; receiving the webhook is the contract. We log a
  // structured warn so observability tools surface the gap and the audit log
  // marks the callback as 'not_implemented'.
  logger.warn("[lgpd-redact-worker] nuvemshop_callback_not_implemented", {
    organization_id: organizationId,
    has_store_id: typeof payload["store_id"] !== "undefined",
  });
  return { called: false, status: "not_implemented" };
}

/**
 * Ao fechar o pedido (`completed` ou `failed`), `customer` volta a ser só o id
 * na loja: o pedido fechado não guarda o contato de quem pediu para ser
 * apagado (mesma regra da migration 9768). Sem nada a tirar, não regrava o
 * payload. Vai no MESMO update que fecha o pedido, sob guarda de estado: se
 * outra execução fechou antes, nenhuma linha casa e nada é regravado.
 */
function payloadSemContatoDoTitular(
  payload: Record<string, unknown> | null | undefined,
): { request_payload?: Record<string, unknown> } {
  const cliente = payload?.["customer"];
  if (typeof cliente !== "object" || cliente === null) return {};
  const campos = cliente as Record<string, unknown>;
  if (Object.keys(campos).every((chave) => chave === "id")) return {};
  return { request_payload: { ...payload, customer: "id" in campos ? { id: campos["id"] } : null } };
}

type PedidoParaLimpar = { id: string; payload: Record<string, unknown> | null };

/**
 * A forma da cascata do contato para um pedido: valores, status e datas ficam;
 * o vínculo com a pessoa sai. Lança no primeiro erro.
 */
async function limparPedidos(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  pedidos: Iterable<PedidoParaLimpar>,
): Promise<void> {
  for (const { id, payload } of pedidos) {
    const { error } = await admin
      .from("orders")
      .update({
        payload: payloadSemDadoPessoal(payload ?? {}),
        customer_external_id: null,
        contact_id: null,
        is_anonymized: true,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", orgId)
      .eq("id", id);
    if (error) throw new Error(`orders_redact_failed: ${error.message}`);
  }
}

/**
 * Pedidos da Nuvemshop que pertencem ao titular de um `customers/redact`: os
 * que a loja lista em `orders_to_redact` e os gravados com o id dele na loja.
 * A cascata do contato só alcança pedido com `contact_id`, e o pedido que
 * chegou antes de o contato existir fica com `contact_id` nulo (o worker de
 * pedidos não cria contato). Sem filtro por `is_anonymized`: um pedido já
 * anonimizado que voltou a ganhar vínculo é limpo de novo.
 */
async function anonimizarPedidosDaLoja(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  externalCustomerId: string | null,
  requestPayload: Record<string, unknown> | null | undefined,
): Promise<number> {
  const bruto = requestPayload?.["orders_to_redact"];
  const listados = (Array.isArray(bruto) ? bruto : [])
    .filter((v): v is string | number => typeof v === "string" || typeof v === "number")
    .map(String);

  const daLoja = () =>
    admin
      .from("orders")
      .select("id, payload")
      .eq("organization_id", orgId)
      .eq("external_provider", "nuvemshop");
  const limpos = new Set<string>();
  const limpar = async (data: unknown[] | null, error: { message: string } | null) => {
    if (error) throw new Error(`orders_lookup_failed: ${error.message}`);
    const pedidos = (data ?? []) as PedidoParaLimpar[];
    await limparPedidos(admin, orgId, pedidos);
    for (const p of pedidos) limpos.add(p.id);
    return pedidos;
  };

  // Em lotes: a resposta do PostgREST tem teto de linhas e corta em silêncio.
  if (externalCustomerId) {
    let ultimo: string | null = null;
    while (true) {
      let consulta = daLoja().eq("customer_external_id", externalCustomerId);
      if (ultimo) consulta = consulta.gt("id", ultimo);
      const { data, error } = await consulta.order("id", { ascending: true }).limit(PEDIDOS_POR_LOTE);
      const pedidos = await limpar(data, error);
      if (pedidos.length === 0) break;
      ultimo = pedidos[pedidos.length - 1]!.id;
    }
  }
  // A lista vai na URL do `.in()`: em blocos. Cada bloco devolve no máximo um
  // pedido por id, pela chave única (organização, provedor, id na loja).
  for (let i = 0; i < listados.length; i += PEDIDOS_POR_LOTE) {
    const { data, error } = await daLoja().in("external_id", listados.slice(i, i + PEDIDOS_POR_LOTE));
    await limpar(data, error);
  }
  return limpos.size;
}

/**
 * Todo pedido da NUVEMSHOP da organização que ainda tem vínculo com pessoa ou
 * não foi anonimizado, em lotes. Pedidos da Yampi, VTEX, Shopify e os demais
 * não são da loja que pediu a exclusão e ficam. Só os que já existiam quando o
 * pedido de LGPD chegou: o reprocessar pode rodar dias depois, com a loja
 * reinstalada, e os pedidos da instalação nova não são objeto do pedido. Cada
 * lote limpo sai dos três filtros, então a próxima leitura começa do zero sem
 * deslocamento. Lança no primeiro erro.
 */
async function anonimizarPedidosDaNuvemshop(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  recebidoEm: string,
): Promise<number> {
  const lote = () =>
    admin
      .from("orders")
      .select("id, payload")
      .eq("organization_id", orgId)
      .eq("external_provider", "nuvemshop")
      .lte("created_at", recebidoEm);
  const filtros = [
    () => lote().eq("is_anonymized", false),
    () => lote().not("customer_external_id", "is", null),
    () => lote().not("contact_id", "is", null),
  ];
  let total = 0;
  for (const filtro of filtros) {
    while (true) {
      const { data, error } = await filtro().limit(TENANT_BATCH_SIZE);
      if (error) throw new Error(`orders_lookup_failed: ${error.message}`);
      const pedidos = (data ?? []) as PedidoParaLimpar[];
      if (pedidos.length === 0) break;
      await limparPedidos(admin, orgId, pedidos);
      total += pedidos.length;
    }
  }
  return total;
}

/**
 * Desconecta a integração Nuvemshop da loja que pediu a exclusão e apaga o
 * token de acesso (o de renovação também). O segredo do webhook e o `store_id`
 * ficam: sem eles, a reentrega do mesmo aviso não acharia a organização nem
 * passaria na assinatura, e a Nuvemshop repetiria o aviso. A loja reconectada
 * depois do pedido (`last_sync_at`, gravado só pelo OAuth) não é tocada.
 * Devolve se alguma linha mudou; lança no erro.
 */
async function desconectarNuvemshop(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  storeId: string,
  recebidoEm: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("tenant_integrations")
    .update({
      status: "disconnected",
      status_reason: "store_redact",
      // A coluna é NOT NULL: bytea vazio, sem texto cifrado nenhum.
      oauth_access_token_encrypted: "\\x",
      oauth_refresh_token_encrypted: null,
    })
    .eq("organization_id", orgId)
    .eq("provider", "nuvemshop")
    .eq("store_metadata->>store_id", storeId)
    .or(`last_sync_at.is.null,last_sync_at.lte.${recebidoEm}`)
    .select("id");
  if (error) throw new Error(`integration_disconnect_failed: ${error.message}`);
  return (data ?? []).length > 0;
}

export async function processLgpdRedact(event: EventRow): Promise<HandlerResult> {
  const orgId = event.organization_id;
  const requestId =
    (event.payload?.["request_id"] as string | undefined) ?? event.entity_id ?? null;
  const scopeFromEvent = (event.payload?.["scope"] as string | undefined) ?? "contact";
  const emergency = event.payload?.["emergency"] === true;

  if (!requestId) {
    logger.warn("[lgpd-redact-worker] missing request_id in event", { event_id: event.id });
    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "skipped",
      detail: "missing_request_id",
    };
  }

  const admin = createAdminClient();

  // 1. Load request row (programmatic org filter).
  const req = await findLgpdRequest(orgId, requestId).catch((err: unknown) => {
    logger.error("[lgpd-redact-worker] findLgpdRequest threw", {
      request_id: shortId(requestId),
      error_hash: sha256(err instanceof Error ? err.message : String(err)),
    });
    return null;
  });

  if (!req) {
    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "skipped",
      detail: "request_not_found",
    };
  }

  if (req.status === "completed") {
    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "skipped",
      detail: "already_completed",
    };
  }

  if (req.status === "failed") {
    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "skipped",
      detail: "already_failed",
    };
  }

  const wrongType = !(
    req.request_type === "redact" || req.request_type === "store_redact"
  );
  if (wrongType) {
    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "skipped",
      detail: "wrong_request_type",
    };
  }

  // 2. attempts cap + transition to processing.
  const nextAttempts = req.attempts + 1;
  if (nextAttempts > MAX_ATTEMPTS && req.status === "pending_review") {
    // A revisão já é o lugar do humano: o pedido fica nela, com o motivo real
    // (`partial_failure`, `no_local_footprint`…), e o operador o reprocessa
    // pela rota de aprovação, que devolve as tentativas a zero. Virar `failed`
    // aqui apagava o motivo e fechava a porta do reprocessar.
    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "skipped",
      detail: "pending_review_aguarda_operador",
    };
  }
  // Uma pessoa aprovou este pedido (a marca mora no pedido, gravada pela rota
  // de aprovação): esgotadas as tentativas, ele volta à revisão com o motivo,
  // em vez de virar `failed` — qualquer que seja o evento que chegou aqui.
  const aprovadoAMao = req.request_payload?.["aprovacao_manual"] === true;
  if (nextAttempts > MAX_ATTEMPTS) {
    await admin
      .from("lgpd_requests")
      .update(
        aprovadoAMao
          ? { status: "pending_review", error_message: req.error_message ?? "max_attempts_exceeded" }
          : {
              status: "failed",
              error_message: "max_attempts_exceeded",
              // `failed` é terminal (o worker não o reabre): e-mail e telefone saem.
              ...payloadSemContatoDoTitular(await payloadAtual(admin, orgId, requestId)),
            },
      )
      .eq("organization_id", orgId)
      .eq("id", requestId)
      .eq("status", req.status);

    await audit({
      action: "lgpd.redact_failed",
      organizationId: orgId,
      resourceType: "lgpd_request",
      resourceId: requestId,
      metadata: { reason: "max_attempts_exceeded", attempts: req.attempts, pending_review: aprovadoAMao },
      bypassedRls: true,
    });

    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "error",
      detail: "max_attempts_exceeded",
    };
  }

  // Sob guarda do estado E das tentativas lidos: se outra execução (ou a
  // aprovação) mudou o pedido nesse meio-tempo, nenhuma linha casa e esta
  // execução não o reabre. As tentativas excluem uma execução da outra quando
  // as duas leram 'processing' (o estado que a aprovação deixa).
  const { data: assumido, error: erroAoAssumir } = await admin
    .from("lgpd_requests")
    .update({ status: "processing", attempts: nextAttempts })
    .eq("organization_id", orgId)
    .eq("id", requestId)
    .eq("status", req.status)
    .eq("attempts", req.attempts)
    .select("id");
  if (erroAoAssumir) {
    // Erro de banco não é corrida perdida: o evento volta para a fila.
    logger.warn("[lgpd-redact-worker] claim failed", {
      request_id: shortId(requestId),
      error_hash: sha256(erroAoAssumir.message),
    });
    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "error",
      detail: "claim_failed",
    };
  }
  if (!assumido?.length) {
    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "skipped",
      detail: "status_changed",
    };
  }

  const scope = req.scope ?? scopeFromEvent;

  try {
    // ---------------------------------------------------------------------
    // CONTACT scope
    // ---------------------------------------------------------------------
    if (scope === "contact") {
      let contactId = req.contact_id;

      if (!contactId && req.external_customer_id) {
        const found = await findContactByExternalId(orgId, req.external_customer_id, null);
        contactId = found?.id ?? null;
      }

      // Antes do desvio sem contato: o pedido da loja existe com ou sem ficha.
      const pedidosDaLoja = await anonimizarPedidosDaLoja(
        admin,
        orgId,
        req.external_customer_id,
        req.request_payload,
      );

      if (!contactId) {
        // L-03: no local footprint — request stays as record but nothing to anonymise.
        await admin
          .from("lgpd_requests")
          .update({
            status: "pending_review",
            error_message: "no_local_footprint",
            result: { reason: "no_local_footprint", orders_unlinked: pedidosDaLoja },
          })
          .eq("organization_id", orgId)
          .eq("id", requestId)
          .eq("status", "processing");

        await audit({
          action: "lgpd.redact_no_local_footprint",
          organizationId: orgId,
          resourceType: "lgpd_request",
          resourceId: requestId,
          metadata: { external_customer_id_present: Boolean(req.external_customer_id) },
          bypassedRls: true,
        });

        return {
          consumer_key: "lgpd-redact-worker.v1",
          status: "ok",
          detail: "pending_review_no_local_footprint",
        };
      }

      // ─── A GUARDA DO PAÍS GOVERNA O AVISO E O ATESTADO ─────────────────
      //
      // Decisão de produto de 2026-10-16: os avisos novos valem só para
      // organizações de FORA do Brasil (Portugal, por exemplo). No Brasil nada
      // muda por enquanto — a promessa feita quando Portugal entrou foi "o
      // Brasil fica exatamente igual", e texto jurídico com o artigo errado
      // chegando a titular real é pior que nenhum texto.
      //
      // O CR do PR #3321 (item 3) estendeu a MESMA guarda ao atestado: no Brasil
      // não sai papel — ele é texto novo chegando ao titular brasileiro, que é
      // exatamente o que a decisão de 16/10 manda segurar —, e com isso a
      // LEITURA da identidade do contato também fica atrás dela. Sem o atestado,
      // nada mais no caminho lê nome, documento ou contato do titular: o único
      // consumidor que sobra é o endereço de e-mail do aviso, e ele não existe
      // no Brasil. O que a organização brasileira lê, grava e emite segue igual
      // à main (#2342), provado em
      // `tests/invariants/lgpd-aviso-do-artigo-12-so-fora-do-brasil.test.ts`;
      // a rota `/art12` tem a guarda dela, e a rota do atestado devolve
      // `atestado_ausente` porque não há papel emitido.
      //
      // A ordem, para quem PODE avisar, continua a de sempre: o endereço é lido
      // ANTES da cascata (o passo 1 zera `contacts.email` — é o dado que está
      // sendo apagado) e o aviso sai DEPOIS do apagamento (art. 12.º, n.º 3 do
      // RGPD). O payload do pedido serve de fallback para o pedido que veio de
      // plataforma, onde o contato pode nem ter e-mail.
      const perfil = await perfilDaOrganizacao(admin, orgId);
      // A regra mora em `exclusaoForaDoBrasil`, a mesma que a rota de aprovação
      // lê para decidir se grava a evidência do ato: uma pergunta, uma resposta.
      const avisaTitular = exclusaoForaDoBrasil(req.request_type, perfil.codigo);

      let emailTitular: string | null = null;
      if (avisaTitular) {
        // Só o ENDEREÇO: era o único campo do contato que o aviso consome, e o
        // atestado deixou de ler identidade (item 1 do CR) — trazer nome,
        // telefone e `custom_fields` "por via das dúvidas" seria carregar PII do
        // titular por um caminho que não a usa.
        const { data: contatoAntes } = await admin
          .from("contacts")
          .select("email")
          .eq("organization_id", orgId)
          .eq("id", contactId)
          .maybeSingle();
        const emailNoPayload = req.request_payload?.["email"];
        // Duas checagens `typeof` em vez de uma pilha de `??`: o endereço vem do
        // contato (lido antes do apagamento) ou do payload, e o tipo de cada um
        // é tratado de forma explícita — mesma ordem de preferência de antes.
        const emailDoContato = (contatoAntes as { email?: string | null } | null)?.email;
        if (typeof emailDoContato === "string") {
          emailTitular = emailDoContato;
        } else if (typeof emailNoPayload === "string") {
          emailTitular = emailNoPayload;
        }
      }

      const cascade = await cascadeRedactContact({
        organizationId: orgId,
        contactId,
        requestId,
      });

      if (cascade.alreadyAnonymized) {
        await admin
          .from("lgpd_requests")
          .update({
            status: "completed",
            completed_at: new Date().toISOString(),
            ...payloadSemContatoDoTitular(await payloadAtual(admin, orgId, requestId)),
            result: { already_anonymized: true, contact_id: contactId, orders_unlinked: pedidosDaLoja },
            error_message: null,
            cascaded_to: {},
          })
          .eq("organization_id", orgId)
          .eq("id", requestId)
          .eq("status", "processing");

        await audit({
          action: "lgpd.redact_skipped_already_anonymized",
          organizationId: orgId,
          resourceType: "lgpd_request",
          resourceId: requestId,
          metadata: { contact_id: contactId },
          bypassedRls: true,
        });

        return {
          consumer_key: "lgpd-redact-worker.v1",
          status: "ok",
          detail: "already_anonymized",
        };
      }

      // Best-effort callback to upstream platform.
      const callback = await tryNuvemshopCallback(orgId, req.request_payload ?? {});

      // O art. 12.º, n.º 3 (RGPD): avisar o titular DEPOIS de apagar — e só
      // fora do Brasil (ver a guarda do país acima). Best-effort de propósito:
      // o pedido já está cumprido quando aqui, e derrubar `completed` por causa
      // de um e-mail trocaria um direito exercido por uma falha que o SLA
      // registraria como atraso (#2342).
      const aviso = avisaTitular
        ? await avisarTitularAposApagamento(admin, {
            organizationId: orgId,
            requestId,
            emailTitular,
            recebidoEm: new Date(req.received_at),
          })
        : null;
      // `null` = o aviso não é do país: a chave `art12_notice` não entra nem no
      // pedido nem na auditoria, e é essa ausência que mantém o Brasil igual à
      // main.
      const art12Notice = aviso ? (aviso.enviado ? "sent" : aviso.motivo) : null;

      // ─── O ATESTADO DE ANONIMIZAÇÃO (o papel do pedido) ──────────────────
      //
      // O aviso diz que apagou; o atestado é o PAPEL: datado, com o IP de quem
      // executou, quem executou e um código de autenticidade. Nasce DEPOIS da
      // cascata e — como o aviso, e pelo mesmo motivo (item 3 do CR do #3321) —
      // só FORA do Brasil: no Brasil a decisão de 16/10 mantém tudo igual à
      // main, e o papel é texto novo chegando ao titular brasileiro.
      //
      // O que ele NÃO carrega, pelo mesmo CR: a identidade do titular (item 1 —
      // nome, documento e contatos, mesmo mascarados, seriam cópia nova de dado
      // reidentificável sobrevivendo ao apagamento que o papel atesta) e citação
      // de lei (item 2 — a citação do perfil é a do direito de ACESSO).
      //
      // Best-effort por decisão: o pedido do titular não pode virar `failed`
      // porque o Storage, o renderizador ou a chave caíram. A falha fica dita
      // em `result.atestado.erro` e no log — uma ausência silenciosa, aqui,
      // leria-se como "não é para emitir". (No Brasil a AUSÊNCIA é a decisão, e
      // é por isso que ela não deixa rastro: não houve falha nenhuma.)
      let atestadoDoPedido: AtestadoEmitido | { erro: string } | null = null;
      const instanteDaExecucao = new Date().toISOString();
      if (avisaTitular) {
        try {
          const { data: orgLinha } = await admin
            .from("organizations")
            .select("legal_name, display_name, cnpj, dpo_email, timezone")
            .eq("id", orgId)
            .maybeSingle();
          const org = orgLinha as {
            legal_name?: string | null;
            display_name?: string | null;
            cnpj?: string | null;
            dpo_email?: string | null;
            timezone?: string | null;
          } | null;
          const dadosDoAtestado: DadosDoAtestado = {
            request_id: requestId,
            organization_id: orgId,
            organization_name: org?.legal_name ?? org?.display_name ?? "não informado",
            organization_document: org?.cnpj ?? null,
            // O mesmo piso do relatório do art. 18, II (`lgpd-export-worker.ts`):
            // sem encarregado no cadastro da organização, vale o da instalação.
            organization_email:
              org?.dpo_email?.trim() || (await valorDaInstalacao("LGPD_DPO_EMAIL")).valor?.trim() || null,
            evidencia: evidenciaDoPedido(req.request_payload?.["execucao"], instanteDaExecucao),
            escopo: req.scope === "tenant" ? "tenant" : "contact",
            fuso: org?.timezone ?? "America/Sao_Paulo",
          };
          const emitido = await emitirAtestadoDeAnonimizacao(admin, dadosDoAtestado);
          atestadoDoPedido = emitido;
          await audit({
            action: "lgpd.atestado_emitido",
            organizationId: orgId,
            resourceType: "lgpd_request",
            resourceId: requestId,
            metadata: {
              codigo: emitido.codigo_curto,
              algoritmo: emitido.algoritmo,
              sha256: emitido.sha256,
              path: emitido.path,
              escopo: dadosDoAtestado.escopo,
              origem: dadosDoAtestado.evidencia.origem,
            },
            bypassedRls: true,
          });
        } catch (erroDoAtestado) {
          const motivo = erroDoAtestado instanceof Error ? erroDoAtestado.message : String(erroDoAtestado);
          atestadoDoPedido = { erro: motivo };
          logger.warn("lgpd: atestado de anonimização não emitido", { requestId, motivo });
        }
      }

      await admin
        .from("lgpd_requests")
        .update({
          status: "completed",
          completed_at: new Date().toISOString(),
          ...payloadSemContatoDoTitular(await payloadAtual(admin, orgId, requestId)),
          result: {
            contact_id: contactId,
            cascaded_to: cascade.counts,
            orders_unlinked: pedidosDaLoja,
            media_queued: cascade.mediaPaths.length,
            callback_status: callback.status,
            // O aviso do art. 12.º é prova do cumprimento, não enfeite: a razão
            // fica no resultado (`result.art12_notice`), com o POR QUÊ quando não saiu.
            ...(art12Notice ? { art12_notice: art12Notice } : {}),
            // O PAPEL do pedido: código de autenticidade, caminho no Storage e
            // hash do arquivo — ou o motivo de não ter saído. Omitir a chave
            // quando falha faria o resultado mentir por ausência.
            ...(atestadoDoPedido ? { atestado: atestadoDoPedido } : {}),
          },
          cascaded_to: cascade.counts,
          error_message: null,
        })
        .eq("organization_id", orgId)
        .eq("id", requestId)
        .eq("status", "processing");

      // Domain event — applied (consumed by SLA monitor / dashboards).
      await admin.rpc("emit_event" as never, {
        p_event_type: "lgpd.redact_applied",
        p_entity_kind: "lgpd_request",
        p_entity_id: requestId,
        p_payload: {
          request_id: requestId,
          contact_id: contactId,
          cascaded_to: cascade.counts,
          media_queued: cascade.mediaPaths.length,
        },
        p_metadata: { source: "lgpd-redact-worker" },
        p_organization_id: orgId,
      } as never);

      // Request-level audit (cascade RPC already wrote per-contact lgpd.redact_executed).
      await audit({
        action: "lgpd.redact_completed",
        organizationId: orgId,
        resourceType: "lgpd_request",
        resourceId: requestId,
        metadata: {
          contact_id: contactId,
          cascaded_to: cascade.counts,
          media_queued: cascade.mediaPaths.length,
          callback_status: callback.status,
          attempts: nextAttempts,
          ...(art12Notice ? { art12_notice: art12Notice } : {}),
        },
        bypassedRls: true,
      });

      logger.info("[lgpd-redact-worker] contact redacted", {
        request_id: shortId(requestId),
        organization_id: orgId,
        cascaded_to: cascade.counts,
      });

      return { consumer_key: "lgpd-redact-worker.v1", status: "ok", detail: "completed" };
    }

    // ---------------------------------------------------------------------
    // TENANT scope (store/redact: o lojista desinstalou o app da Nuvemshop)
    // ---------------------------------------------------------------------
    //
    // A Nuvemshop pede que se apague o que o app recebeu DA LOJA (doc 564):
    // os pedidos dela e a credencial da integração. Os contatos não vêm da
    // loja (o worker de pedidos nunca cria contato; ele só liga o pedido a uma
    // ficha que já existia, vinda do WhatsApp, de importação ou de cadastro),
    // e a organização segue operando com os outros canais e as outras lojas.
    // Quem quer ser apagado chega pelo `customers/redact` ou pelo pedido do
    // titular. Apagar a organização inteira é ato de uma pessoa, pela exclusão
    // na administração da plataforma.
    if (scope === "tenant") {
      const recebidoEm = new Date(req.received_at).toISOString();
      const storeId = String(req.request_payload?.["store_id"] ?? "");

      // A LOJA AINDA ESTÁ INSTALADA AQUI? O aviso só traz `{store_id}`, e a
      // Nuvemshop reentrega por até 48 h: um `store/redact` da instalação
      // ANTERIOR, reentregue depois que a loja foi conectada nesta organização,
      // acharia esta pelo número e a destruiria. Quem responde é a Nuvemshop:
      // 200 no `GET /store` com o token daqui = o app está instalado aqui, e o
      // aviso é da instalação anterior. 401/403 = o token foi revogado pela
      // desinstalação. Erro de rede/5xx = dúvida, e na dúvida nada é destruído.
      const situacao = await situacaoDaInstalacao(admin, orgId, storeId);

      // As organizações que tiveram a loja antes guardam o que o app recebeu
      // dela naquela época: o pedido da loja vale para elas também.
      let anteriores: EmpresaAnterior[] = [];
      let anterioresFalharam = false;
      if (situacao !== "incerta") {
        try {
          anteriores = await empresasAnterioresDaLoja(admin, storeId, orgId);
        } catch (err) {
          anterioresFalharam = true;
          logger.warn("[lgpd-redact-worker] store redact: previous orgs lookup failed", {
            request_id: shortId(requestId),
            organization_id: orgId,
            error_hash: sha256(err instanceof Error ? err.message : String(err)),
          });
        }
      }

      const motivoDeRevisao =
        situacao === "incerta"
          ? "store_redact_installation_unverified"
          : situacao === "viva" && anteriores.length === 0 && !anterioresFalharam
            ? "store_redact_app_still_installed"
            : null;
      if (motivoDeRevisao) {
        await admin
          .from("lgpd_requests")
          .update({
            status: "pending_review",
            error_message: motivoDeRevisao,
            result: { scope: "tenant", reason: motivoDeRevisao, installation: situacao },
          })
          .eq("organization_id", orgId)
          .eq("id", requestId)
          .eq("status", "processing");
        await audit({
          action: "lgpd.redact_failed",
          organizationId: orgId,
          resourceType: "lgpd_request",
          resourceId: requestId,
          metadata: { reason: motivoDeRevisao, installation: situacao, pending_review: true },
          bypassedRls: true,
        });
        return {
          consumer_key: "lgpd-redact-worker.v1",
          status: "ok",
          detail: `pending_review_${motivoDeRevisao}`,
        };
      }

      // Com a instalação viva aqui, esta organização não é tocada: o aviso é
      // da anterior e vale só para as organizações que tiveram a loja antes.
      const tocarEstaEmpresa = situacao !== "viva";

      // A integração sai primeiro: sem credencial, nenhum pedido novo da loja
      // entra enquanto os antigos são limpos.
      let integracaoDesconectada = false;
      let integracaoFalhou = false;
      if (tocarEstaEmpresa) {
        try {
          integracaoDesconectada = await desconectarNuvemshop(admin, orgId, storeId, recebidoEm);
        } catch (err) {
          integracaoFalhou = true;
          logger.warn("[lgpd-redact-worker] store redact: integration disconnect failed", {
            request_id: shortId(requestId),
            organization_id: orgId,
            error_hash: sha256(err instanceof Error ? err.message : String(err)),
          });
        }
      }

      let pedidosLimpos = 0;
      let pedidosFalharam = false;
      if (tocarEstaEmpresa) {
        try {
          pedidosLimpos = await anonimizarPedidosDaNuvemshop(admin, orgId, recebidoEm);
        } catch (err) {
          pedidosFalharam = true;
          logger.warn("[lgpd-redact-worker] store redact: orders redact failed", {
            request_id: shortId(requestId),
            organization_id: orgId,
            error_hash: sha256(err instanceof Error ? err.message : String(err)),
          });
        }
      }

      // As anteriores. A integração delas já foi desconectada e perdeu as
      // credenciais quando a loja foi conectada em outro lugar; sobram os
      // pedidos. Quem conectou OUTRA loja depois fica para revisão humana:
      // `orders` não diz de qual loja veio cada pedido, e apagar "os da
      // Nuvemshop" ali levaria os da loja nova junto.
      let pedidosDasAnteriores = 0;
      let anterioresParaRevisao = 0;
      for (const anterior of anteriores) {
        if (anterior.temOutraLojaAgora) {
          anterioresParaRevisao += 1;
          continue;
        }
        try {
          const limpos = await anonimizarPedidosDaNuvemshop(admin, anterior.organizationId, recebidoEm);
          pedidosDasAnteriores += limpos;
          await audit({
            action: "lgpd.tenant_redacted",
            organizationId: anterior.organizationId,
            metadata: {
              scope: "tenant",
              source: "nuvemshop",
              store_id: storeId,
              previous_installation: true,
              orders_unlinked: limpos,
            },
            bypassedRls: true,
          });
        } catch (err) {
          anterioresFalharam = true;
          logger.warn("[lgpd-redact-worker] store redact: previous org orders redact failed", {
            request_id: shortId(requestId),
            organization_id: anterior.organizationId,
            error_hash: sha256(err instanceof Error ? err.message : String(err)),
          });
        }
      }

      const parcial =
        integracaoFalhou || pedidosFalharam || anterioresFalharam || anterioresParaRevisao > 0;
      const callback = await tryNuvemshopCallback(orgId, req.request_payload ?? {});
      const finalStatus = parcial ? "pending_review" : "completed";
      // A evidência do que foi apagado: os pedidos, a credencial e o que NÃO
      // foi tocado (contatos e o estado da organização), dito por extenso.
      const evidencia = {
        scope: "tenant",
        orders_unlinked: pedidosLimpos,
        ...(pedidosFalharam ? { orders_failed: true } : {}),
        integration_disconnected: integracaoDesconectada,
        ...(integracaoFalhou ? { integration_failed: true } : {}),
        // `viva`: a instalação daqui seguiu intacta e o aviso valeu só para as
        // anteriores. Contagens, nunca os ids delas (são de outras empresas).
        installation: situacao,
        previous_installations: anteriores.length,
        previous_orders_unlinked: pedidosDasAnteriores,
        ...(anterioresParaRevisao > 0 ? { previous_needs_review: anterioresParaRevisao } : {}),
        ...(anterioresFalharam ? { previous_failed: true } : {}),
        contacts_redacted: 0,
        organization_status: "active",
        callback_status: callback.status,
      };

      await admin
        .from("lgpd_requests")
        .update({
          status: finalStatus,
          completed_at: new Date().toISOString(),
          result: evidencia,
          cascaded_to: { orders: pedidosLimpos },
          error_message: parcial ? "partial_failure" : null,
        })
        .eq("organization_id", orgId)
        .eq("id", requestId)
        .eq("status", "processing");

      await admin.rpc("emit_event" as never, {
        p_event_type: "lgpd.redact_applied",
        p_entity_kind: "lgpd_request",
        p_entity_id: requestId,
        p_payload: { request_id: requestId, ...evidencia },
        p_metadata: { source: "lgpd-redact-worker", emergency },
        p_organization_id: orgId,
      } as never);

      await audit({
        action: "lgpd.tenant_redacted",
        organizationId: orgId,
        resourceType: "lgpd_request",
        resourceId: requestId,
        metadata: { ...evidencia, attempts: nextAttempts, partial_failure: parcial },
        bypassedRls: true,
      });

      logger.info("[lgpd-redact-worker] store redacted", {
        request_id: shortId(requestId),
        organization_id: orgId,
        orders_unlinked: pedidosLimpos,
        integration_disconnected: integracaoDesconectada,
      });

      return {
        consumer_key: "lgpd-redact-worker.v1",
        status: parcial ? "error" : "ok",
        detail: parcial ? "partial_failure" : "tenant_completed",
      };
    }

    // Unknown scope.
    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "skipped",
      detail: `unknown_scope:${scope}`,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.error("[lgpd-redact-worker] cascade failed", {
      request_id: shortId(requestId),
      organization_id: orgId,
      error_hash: sha256(detail),
      attempts: nextAttempts,
    });

    // Esgotadas as tentativas de um pedido que uma pessoa aprovou, ele volta à
    // revisão com o motivo (o operador já está no circuito e pode reprocessar);
    // sem aprovação, `failed` é terminal como antes.
    const terminal = nextAttempts >= MAX_ATTEMPTS;
    const voltaARevisao = terminal && aprovadoAMao;
    await admin
      .from("lgpd_requests")
      .update({
        status: voltaARevisao ? "pending_review" : terminal ? "failed" : "received",
        error_message: detail.slice(0, 500),
        ...(terminal && !voltaARevisao
          ? payloadSemContatoDoTitular(await payloadAtual(admin, orgId, requestId))
          : {}),
      })
      .eq("organization_id", orgId)
      .eq("id", requestId)
      .eq("status", "processing");

    try {
      await admin.rpc("emit_event" as never, {
        p_event_type: "lgpd.redact_failed",
        p_entity_kind: "lgpd_request",
        p_entity_id: requestId,
        p_payload: {
          request_id: requestId,
          scope,
          attempts: nextAttempts,
          terminal: nextAttempts >= MAX_ATTEMPTS,
        },
        p_metadata: { source: "lgpd-redact-worker" },
        p_organization_id: orgId,
      } as never);
    } catch {
      // best-effort
    }

    await audit({
      action: "lgpd.redact_failed",
      organizationId: orgId,
      resourceType: "lgpd_request",
      resourceId: requestId,
      metadata: {
        attempts: nextAttempts,
        error_hash: sha256(detail),
        terminal: nextAttempts >= MAX_ATTEMPTS,
        scope,
      },
      bypassedRls: true,
    });

    return {
      consumer_key: "lgpd-redact-worker.v1",
      status: "error",
      detail: nextAttempts >= MAX_ATTEMPTS ? "redact_failed_terminal" : "redact_failed_will_retry",
    };
  }
}
