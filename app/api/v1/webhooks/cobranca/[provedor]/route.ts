/**
 * POST /api/v1/webhooks/cobranca/[provedor] — o aviso do provedor de pagamento
 * (spec da cobrança do revendedor §7c, §2.4).
 *
 * O aviso só ACORDA a leitura: a rota confere a assinatura no corpo CRU, grava
 * um ponteiro (`{id,type}`, org nula, sem cabeçalhos — invisível ao tenant pela
 * própria policy) e emite `cobranca.sinal` para a empresa dona do cliente. Quem
 * decide é `sincronizar`, que relê na API. Duplicado `processed` → 200 sem
 * reemitir; linha que ficou `received`/`error` → segue de novo (reemitir é
 * inofensivo: o consumidor relê). Cliente desconhecido → `error` e 200: a
 * reconciliação cura. Falha no emit → 503, e o provedor reentrega. Falha ao
 * identificar a empresa → o ponteiro fica `received`, com o motivo, antes do 500.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { segredoDoWebhook } from "@/lib/cobranca/configuracao";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { concluirCompraDireta, type ResultadoDaCompra } from "@/lib/cobranca/compra-direta";
import { adaptador } from "@/lib/cobranca/provedores";
import type { SinalDoWebhook } from "@/lib/cobranca/provedores/contrato";
import { PROVEDORES_DE_COBRANCA, type ProvedorDeCobranca } from "@/lib/cobranca/vocabulario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const LIMITE_DO_CORPO = 1_048_576;
const RECUSAS_POR_MINUTO = 120;
/** Avisos VÁLIDOS de cliente que não existe aqui, por provedor de token estático: o teto do token vazado. */
const DESCONHECIDOS_POR_MINUTO = 120;

type Rota = { params: Promise<{ provedor: string }> };

/** Quem ASSINA o corpo de cada aviso, com carimbo de hora: um segredo vazado não forja aviso velho nem novo sem a chave. */
const PROVEDORES_QUE_ASSINAM: ReadonlySet<ProvedorDeCobranca> = new Set(["stripe", "polar"]);

export async function POST(req: NextRequest, { params }: Rota) {
  const requestId = randomUUID();
  const naoExiste = () => fail("not_found", "Not found", 404, { requestId });
  const { provedor: bruto } = await params;
  const provedor = PROVEDORES_DE_COBRANCA.find((p) => p === bruto);
  if (!provedor) return naoExiste();
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "cobranca"))) return naoExiste();
  const segredo = await segredoDoWebhook(provedor);
  if (!segredo) return naoExiste();
  // Stripe e Polar ASSINAM (o cabeçalho é assinatura, não credencial). O Asaas manda o
  // token estático no `asaas-access-token` — a credencial inteira, que nunca é
  // gravada (spec §2.4). Ler `stripe-signature` de um aviso do Asaas gravaria o
  // que quem chamou quisesse.
  const assinatura =
    provedor === "stripe" ? req.headers.get("stripe-signature") : provedor === "polar" ? req.headers.get("webhook-signature") : null;

  const lido = await lerCorpoComTeto(req, LIMITE_DO_CORPO, { requestId, acimaDoTeto: "Aviso grande demais." });
  if (!lido.ok) return lido.response;
  const corpo = await lido.corpo.text();

  // `req.nextUrl` vai junto porque o aviso do Efi se autentica na URL (não assina o
  // corpo): é dela que saem o token e a empresa dona. Stripe e Asaas a ignoram.
  const sinal = adaptador(provedor).verificarWebhook(corpo, req.headers, segredo, new Date(), req.nextUrl);
  if (!sinal) {
    // Só RECUSAS contam no limite: aviso válido nunca leva 429, porque é ele que
    // reativa quem pagou. O balde é o IP (forjar só troca de balde); sem proxy à
    // frente, um balde único — só recusas o dividem, então não bloqueia ninguém.
    // ponytail: as leituras do módulo e do segredo acontecem antes do limite
    // (sub-ms); um cache do segredo resolve se a inundação pesar.
    const balde = ipDoCliente(req.headers) ?? "sem-proxy";
    const taxa = await checkRateLimit(`cobranca-webhook-recusado:${balde}`, RECUSAS_POR_MINUTO, 60);
    if (!taxa.allowed) {
      return fail("rate_limited", "Muitos avisos recusados seguidos.", 429, { requestId, headers: { "Retry-After": "60" } });
    }
    const motivo = motivoDaRecusa(corpo);
    logger.warn("cobranca.webhook_recusado", { provedor, motivo });
    // Recusa de segurança deixa rastro que o dono VÊ: a Visão geral conta estas
    // linhas (Task 38). Um segredo trocado à mão faria todo aviso voltar 401 em
    // silêncio, e a Stripe desativaria o endpoint em 3 dias. Sem org, sem id e
    // sem cabeçalhos — nem o de assinatura, que aqui é texto livre de quem não se
    // autenticou; a retenção de 90 dias poda.
    await admin.from("webhook_events_log").insert({
      organization_id: null,
      provider: provedor,
      raw_body: "{}",
      headers: null,
      signature_header: null,
      valid_signature: false,
      external_id: null,
      status: "error",
      error_message: motivo,
    });
    return fail("unauthorized", "Assinatura inválida.", 401, { requestId });
  }

  const agora = new Date().toISOString();
  // ─── A LEITURA DA EMPRESA NÃO PODE ENGOLIR O AVISO (#3870) ────────────────
  // A rota já gravava o ponteiro quando a leitura devolvia ERRO e quando não
  // achava a empresa. Faltava o caso em que a leitura LANÇA — cliente do
  // PostgREST sem rede, `fetch` abortado, resposta fora do contrato: a exceção
  // subia, o Next devolvia 500 e o aviso ia embora sem rastro nenhum. Aqui ela
  // vira o mesmo caminho do erro, que grava o ponteiro `received` com o motivo
  // antes do 500 (o `sinal` já foi lido: o corpo não se perde, e a reentrega
  // fecha a mesma linha pelo índice de idempotência).
  let dona: { organization_id: string } | null = null;
  let erroDaDona: { code?: string } | null = null;
  if (sinal.clienteRef) {
    try {
      const leitura = await admin
        .from("cobranca_assinaturas")
        .select("organization_id")
        .eq("provedor", provedor)
        .eq("provedor_cliente_id", sinal.clienteRef)
        .maybeSingle();
      dona = leitura.data as { organization_id: string } | null;
      erroDaDona = leitura.error;
    } catch (erro) {
      // Só o TIPO da falha vai para o log — nunca URL, corpo ou credencial.
      erroDaDona = { code: "leitura_excecao" };
      logger.error("cobranca.leitura_da_empresa_falhou", {
        provedor,
        motivo: erro instanceof Error ? erro.name : "desconhecido",
      });
    }
  }
  let org = dona?.organization_id ?? null;
  if (!org && !PROVEDORES_QUE_ASSINAM.has(provedor)) {
    // Stripe e Polar assinam cada aviso (com carimbo de hora). Asaas e Efi autenticam por token ESTÁTICO:
    // vazado, ele autentica avisos de clientes que não existem, e cada um viraria
    // uma linha nova. Acima do balde, 200 SEM gravar: 429 faria o provedor
    // interromper a fila, e com ela os avisos verdadeiros; o
    // que for de verdade, a reconciliação cura. Cliente conhecido só entra aqui se a
    // leitura da empresa falhou: sem saber a dona, o aviso também vira linha nova.
    // Chave GLOBAL por provedor, não por IP: o IP é o primeiro salto do
    // x-forwarded-for, que quem tem o token controla — um IP por aviso daria um
    // balde novo a cada um. O custo: o atacante pode empurrar para fora outros
    // avisos de cliente DESCONHECIDO, e esses a reconciliação cura.
    const taxa = await checkRateLimit(`cobranca-webhook-desconhecido:${provedor}`, DESCONHECIDOS_POR_MINUTO, 60);
    if (!taxa.allowed) return ok({ ignorado: "limite_de_desconhecidos" }, { requestId });
  }
  if (erroDaDona) {
    // Sem a linha, este 500 não deixaria rastro. Fica `received`, e não `error`: com
    // assinatura válida, a Visão geral lê `error` como "aviso sem empresa, pode
    // ignorar", e aqui a empresa pode existir. A reentrega fecha a mesma linha.
    logger.error("cobranca.empresa_nao_identificada", { provedor, codigo: erroDaDona.code ?? null });
    await gravarPonteiro(admin, provedor, sinal, assinatura, "falha_ao_identificar_empresa");
    return fail("internal_error", "Não foi possível identificar a empresa.", 500, { requestId });
  }

  const linha = await gravarPonteiro(admin, provedor, sinal, assinatura);
  if (linha === "erro") return fail("internal_error", "Não foi possível registrar o aviso.", 500, { requestId });
  if (linha.status === "processed") return ok({ duplicado: true }, { requestId });
  if (!org && sinal.compraDiretaRef) {
    // Compra pelo site (`/comprar`): a empresa ainda não existe, e é este aviso que
    // a cria para quem fechou a aba antes de voltar. Falha devolve 503: o provedor
    // reentrega, e a linha segue `received`.
    let compra: ResultadoDaCompra;
    try {
      compra = await concluirCompraDireta(admin, { checkoutRef: sinal.compraDiretaRef, requestId });
    } catch (e) {
      logger.error("cobranca.compra_direta.nao_concluida", { provedor, erro: e instanceof Error ? e.message.slice(0, 200) : "desconhecido" });
      return fail("unavailable", "Tente de novo em instantes.", 503, { requestId });
    }
    if (compra.tipo === "pronta") org = compra.organizationId;
    else if (compra.tipo !== "email_ja_tem_conta") {
      // Checkout aberto, abandonado ou recusado: ninguém pagou, então não é "aviso sem empresa".
      await admin.from("webhook_events_log").update({ status: "processed", processed_at: agora }).eq("id", linha.id).is("organization_id", null);
      return ok({ ignorado: `compra_${compra.tipo}` }, { requestId });
    }
  }
  if (!org) {
    await admin
      .from("webhook_events_log")
      .update({ status: "error", error_message: "cliente_desconhecido", processed_at: agora })
      .eq("id", linha.id)
      .is("organization_id", null);
    return ok({ ignorado: "cliente_desconhecido" }, { requestId });
  }

  const { error: erroDoSinal } = await admin.rpc("emit_event", {
    p_event_type: "cobranca.sinal",
    p_entity_kind: "organization",
    p_entity_id: org,
    p_payload: { provedor, evento_id: sinal.eventoId, tipo: sinal.tipo },
    p_metadata: { origem: "webhook_cobranca" },
    p_organization_id: org,
  });
  if (erroDoSinal) {
    logger.error("cobranca.sinal_nao_emitido", { organization_id: org, provedor, codigo: erroDoSinal.code ?? null });
    return fail("unavailable", "Tente de novo em instantes.", 503, { requestId });
  }
  await admin
    .from("webhook_events_log")
    .update({ status: "processed", processed_at: agora, error_message: null })
    .eq("id", linha.id)
    .is("organization_id", null);
  return ok({ recebido: true }, { requestId });
}

/**
 * O motivo que a linha de recusa pode afirmar, de um vocabulário fechado: o corpo
 * recusado não é guardado (§2.4), então é só isto que sobra dele para o diagnóstico.
 */
function motivoDaRecusa(corpo: string): "corpo_vazio" | "corpo_malformado" | "assinatura_invalida" {
  if (corpo.trim() === "") return "corpo_vazio";
  try {
    JSON.parse(corpo);
  } catch {
    return "corpo_malformado";
  }
  return "assinatura_invalida";
}

/** Grava o ponteiro, ou devolve a linha que já existia (o 23505 do índice de cobrança). */
async function gravarPonteiro(
  admin: SupabaseClient,
  provedor: ProvedorDeCobranca,
  sinal: SinalDoWebhook,
  assinatura: string | null,
  falha?: string,
): Promise<{ id: string; status: string } | "erro"> {
  const { data, error } = await admin
    .from("webhook_events_log")
    .insert({
      organization_id: null,
      provider: provedor,
      raw_body: JSON.stringify({ id: sinal.eventoId, type: sinal.tipo }),
      headers: null,
      signature_header: assinatura,
      valid_signature: true,
      external_id: sinal.eventoId,
      event_type: sinal.tipo,
      status: "received",
      ...(falha ? { error_message: falha } : {}),
    })
    .select("id, status")
    .single();
  if (!error && data) return data as { id: string; status: string };
  if (error?.code !== "23505") {
    logger.error("cobranca.ponteiro_nao_gravado", { provedor, codigo: error?.code ?? null });
    return "erro";
  }
  const { data: existente, error: erroDaLeitura } = await admin
    .from("webhook_events_log")
    .select("id, status")
    .eq("provider", provedor)
    .eq("external_id", sinal.eventoId)
    .is("organization_id", null)
    .maybeSingle();
  if (erroDaLeitura || !existente) return "erro";
  return existente as { id: string; status: string };
}
