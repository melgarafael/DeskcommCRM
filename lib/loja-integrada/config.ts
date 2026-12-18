/**
 * Contrato do webhook da Loja Integrada — issue #5315.
 *
 * A Loja Integrada NÃO assina o corpo do webhook (diferente da Nuvemshop, que
 * manda HMAC-SHA256 no header). O que ela oferece é a URL de destino, e a
 * recomendação da própria plataforma é pôr um segredo nela. Aqui o segredo
 * viaja no header `x-loja-integrada-token` (configurado junto com a URL no
 * painel da loja) e é conferido contra o `webhook_secret_encrypted` da
 * integração, em TEMPO CONSTANTE.
 *
 * Por que hash dos dois lados em vez de `timingSafeEqual` direto: a comparação
 * direta exige buffers do mesmo tamanho, e o tamanho do token recebido é
 * escolhido por quem chama — a recusa por tamanho vazaria, pelo tempo, quantos
 * caracteres o segredo tem. Comparar os digests SHA-256 (sempre 32 bytes)
 * fecha esse canal e mantém a comparação sem ramo.
 */
import { createHash, timingSafeEqual } from "node:crypto";

/** Valor de `tenant_integrations.provider` e do log de webhooks. */
export const PROVEDOR = "loja_integrada";

/** Header com o segredo combinado na configuração do webhook. */
export const CABECALHO_DO_SEGREDO = "x-loja-integrada-token";

/**
 * Header com a chave da loja (o número que aparece no painel da Loja
 * Integrada). O corpo do webhook não traz a loja, e sem ela não há como achar
 * o tenant: a mesma URL serve todas as lojas.
 */
export const CABECALHO_DA_LOJA = "x-loja-integrada-loja";

/** Slug da URL → tipo de evento do `event_log` (exigência do CHECK do barramento). */
const EVENTOS = {
  "pedido-criado": "loja_integrada.order_created",
  "pedido-atualizado": "loja_integrada.order_updated",
} as const;
const EVENTOS_POR_SLUG: Readonly<Record<string, string>> = EVENTOS;

export const EVENTO_DO_PEDIDO = EVENTOS["pedido-criado"];

/**
 * `pedido-atualizado` — o mesmo pedido mudou de situação (pago, enviado,
 * cancelado…). O worker consome os DOIS eventos: o `created` diz que o pedido
 * existe, o `updated` diz o que aconteceu com ele.
 */
export const EVENTO_DO_PEDIDO_ATUALIZADO = EVENTOS["pedido-atualizado"];

export function eventoDoSlug(slug: string): string | null {
  return EVENTOS_POR_SLUG[slug] ?? null;
}

/**
 * Compara o segredo recebido com o esperado sem vazar, pelo tempo, conteúdo
 * nem tamanho. Segredo ausente de qualquer lado é recusa — nunca "passa
 * porque não configurou" (falha fechada).
 */
export function segredoConfere(
  recebido: string | null | undefined,
  esperado: string | null | undefined,
): boolean {
  if (!recebido || !esperado) return false;
  const esquerda = createHash("sha256").update(recebido, "utf8").digest();
  const direita = createHash("sha256").update(esperado, "utf8").digest();
  return timingSafeEqual(esquerda, direita);
}

/** Id do aviso, para a idempotência do `webhook_events_log`. */
export function idDoAviso(evento: string, loja: string, idDoRecurso: string): string {
  return `${evento}:${loja}:${idDoRecurso}`;
}

/**
 * Prefixo da chave natural em `orders`.
 *
 * A `orders_external_provider_check` aceita `nuvemshop`, `vtex`, `shopify` e
 * `external` — e a doutrina da #2442 é NÃO crescer essa lista a cada
 * plataforma: quem chega por conector próprio grava como `external`, com o
 * nome da plataforma no `payload`. O prefixo mantém a chave
 * (`organization_id, external_provider, external_id`) sem colidir com a ponte
 * de outra plataforma que gravar o mesmo id numérico.
 */
export const PREFIXO_DO_PEDIDO = "loja_integrada:";

export function idExternoDoPedido(id: string): string {
  return `${PREFIXO_DO_PEDIDO}${id}`;
}
