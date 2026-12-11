/**
 * POST /api/v1/hotelaria/entrada/{token} — o webhook de uma propriedade
 * (hotel, resort, pousada). Módulo opcional `hotelaria`.
 *
 * Plano: T4 de docs/superpowers/plans/2026-12-03-hotelaria.md ("Regras das rotas").
 * A ORDEM é o contrato:
 *   1. rate limit por token (120/min), antes de qualquer leitura;
 *   2. propriedade pelo `path_token` — a organização vem DAQUI, nunca do corpo;
 *   3. token desconhecido, propriedade desativada ou hotelaria desligada na
 *      instalação ou na empresa → o MESMO 404 (não revela qual dos três);
 *   4. corpo acima de 256 KB → 413, sem materializar o excesso;
 *   5. segredo que não decifra → 401 + log (é defeito nosso, não do PMS);
 *   6. assinatura (`X-Deskcomm-Signature`) ou segredo (`X-Deskcomm-Segredo`)
 *      errados → 401, nada gravado;
 *   7. capturando amostra → guarda o corpo para a tela do tradutor e responde
 *      200 sem processar nem contar falha;
 *   8. senão, o adaptador da propriedade traduz e `processarEntrega` grava.
 *
 * Não audita: é entrada externa, e o recibo em `hotelaria_recebimentos` é o
 * registro de cada entrega. `X-Request-Id` em toda resposta (`ok`/`fail`).
 * Síncrono de propósito (decisão L1): é o que devolve o 422 legível ao
 * universal. Adaptador que busca no PMS dentro do pedido pode estourar o prazo
 * de quem manda — registrado no guia de adaptadores (T9).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { adaptadorDe } from "@/lib/hotelaria/adaptadores";
import { autenticarEntrega, HEADER_SEGREDO_DA_HOTELARIA } from "@/lib/hotelaria/autenticacao";
import { processarEntrega, registrarEntregaRecusada, type ResultadoDaEntrega } from "@/lib/hotelaria/ingestao";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";
import { contextoDoAdaptador, FORMATO_DO_TOKEN, propriedadePorToken } from "@/lib/hotelaria/propriedade";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { HEADER_ASSINATURA_DE_ENTRADA } from "@/lib/webhooks/assinatura";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ token: string }>;
}

const ENTREGAS_POR_MINUTO = 120;
export const TETO_DO_CORPO = 256 * 1024;

/** O que autentica a entrega não segue para o adaptador: o segredo não sai da borda. */
const CABECALHOS_DA_BORDA = new Set([HEADER_SEGREDO_DA_HOTELARIA, HEADER_ASSINATURA_DE_ENTRADA, "authorization", "cookie"]);

function cabecalhosParaOAdaptador(h: Headers): Record<string, string> {
  const saida: Record<string, string> = {};
  for (const [chave, valor] of h.entries()) {
    const k = chave.toLowerCase();
    if (!CABECALHOS_DA_BORDA.has(k)) saida[k] = valor;
  }
  return saida;
}

function desconhecido(requestId: string) {
  return fail("not_found", "Endereço de entrega desconhecido.", 404, { requestId });
}

function recusada(resultado: ResultadoDaEntrega, requestId: string) {
  return fail(
    "hotelaria_translation_failed",
    "A entrega não pôde ser traduzida em reservas. Confira os campos listados.",
    422,
    { requestId, details: { erros: resultado.erros ?? [] } },
  );
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { token } = await ctx.params;
  // Fora do formato nem conta no rate limit nem vai ao banco: é o mesmo 404.
  if (!FORMATO_DO_TOKEN.test(token)) return desconhecido(requestId);

  const limite = await checkRateLimit(`hotelaria_entrada:${token}`, ENTREGAS_POR_MINUTO, 60);
  if (!limite.allowed) {
    return fail("rate_limited", "Entregas demais neste minuto.", 429, {
      requestId,
      headers: { "Retry-After": "60" },
    });
  }

  const admin = createAdminClient();
  let propriedade;
  try {
    propriedade = await propriedadePorToken(admin, token);
  } catch (err) {
    logger.error("[hotelaria.entrada] leitura da propriedade falhou", {
      requestId,
      erro: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", "Falha ao receber a entrega.", 500, { requestId });
  }
  if (!propriedade || !propriedade.ativa || !(await hotelariaLigada(admin, propriedade.organization_id))) {
    return desconhecido(requestId);
  }

  const lido = await lerCorpoComTeto(req, TETO_DO_CORPO, {
    requestId,
    acimaDoTeto: "A entrega passa de 256 KB.",
  });
  if (!lido.ok) return lido.response;
  const corpoCru = await lido.corpo.text();

  const segredo = await decryptWebhookSecret(admin, propriedade.segredo_cifrado);
  if (segredo === null) {
    logger.error("[hotelaria.entrada] o segredo da propriedade não decifrou", {
      requestId,
      organization_id: propriedade.organization_id,
      propriedade_id: propriedade.id,
    });
    return fail("unauthorized", "Entrega não autenticada.", 401, { requestId });
  }
  if (!autenticarEntrega(corpoCru, req.headers, segredo)) {
    return fail("unauthorized", "Entrega não autenticada.", 401, { requestId });
  }

  const { segredo_cifrado: _s, credenciais_cifradas, ativa: _a, amostra_em: _e, ...lida } = propriedade;
  const entrada = {
    propriedade: lida,
    origem: "webhook" as const,
    requestId,
    cabecalhos: cabecalhosParaOAdaptador(req.headers),
  };

  let payload: unknown;
  try {
    payload = JSON.parse(corpoCru);
  } catch {
    const erros = [{ indice: 0, campo: "entrega", motivo: "o corpo não é um JSON válido" }];
    // Capturando amostra, nada conta como falha: quem configura está testando.
    if (lida.capturando_amostra) return recusada({ http: 422, recibos: [], erros }, requestId);
    try {
      return recusada(await registrarEntregaRecusada(admin, { ...entrada, payload: null }, erros), requestId);
    } catch (err) {
      logger.error("[hotelaria.entrada] registro da entrega recusada falhou", {
        requestId,
        organization_id: lida.organization_id,
        erro: err instanceof Error ? err.message : String(err),
      });
      return fail("internal_error", "Falha ao receber a entrega.", 500, { requestId });
    }
  }

  if (lida.capturando_amostra) {
    const { error } = await admin
      .from("hotelaria_propriedades")
      .update({ amostra: payload, amostra_em: new Date().toISOString() })
      .eq("organization_id", lida.organization_id)
      .eq("id", lida.id);
    if (error) {
      logger.error("[hotelaria.entrada] a amostra não foi guardada", {
        requestId,
        organization_id: lida.organization_id,
        erro: error.message,
      });
      return fail("internal_error", "Falha ao guardar a amostra.", 500, { requestId });
    }
    return ok({ amostra_capturada: true }, { requestId });
  }

  // O universal não tem credencial; um adaptador que tenha recebe a dele
  // decifrada e o `fetch` com a guarda anti-SSRF. Credencial quebrada é falha
  // nossa de configuração, não do PMS: 500 + log, e o PMS reenvia depois.
  const adaptador = adaptadorDe(lida.adaptador);
  let contexto = {};
  if (adaptador) {
    const c = await contextoDoAdaptador(admin, { ...lida, credenciais_cifradas }, adaptador);
    if (!c.ok) {
      logger.error("[hotelaria.entrada] credencial do adaptador indisponível", {
        requestId,
        organization_id: lida.organization_id,
        propriedade_id: lida.id,
        motivo: c.motivo,
      });
      return fail("internal_error", "Falha ao receber a entrega.", 500, { requestId });
    }
    contexto = c.contexto;
  }

  let resultado: ResultadoDaEntrega;
  try {
    resultado = await processarEntrega(admin, { ...entrada, payload, contexto });
  } catch (err) {
    // Erro de banco no meio da gravação: a entrega fica reprocessável e a
    // reentrega do PMS não duplica evento (ordem da ingestão, T3).
    logger.error("[hotelaria.entrada] a entrega falhou no meio da gravação", {
      requestId,
      organization_id: lida.organization_id,
      propriedade_id: lida.id,
      erro: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", "Falha ao receber a entrega.", 500, { requestId });
  }

  if (resultado.http === 422) return recusada(resultado, requestId);
  return ok({ recibos: resultado.recibos, avisos: resultado.avisos ?? [] }, { requestId });
}
