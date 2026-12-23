import type { Queryable } from '../queue/queue';
import type { OperatorEvidenceMessage } from './operator-evidence';

interface CatalogPrice {
  preco_cents: string | number;
  descricao: string | null;
  updated_at: string | Date;
}

export interface CatalogMatch {
  message_id: string;
  price: string;
}

// A descrição é livre. Somente uma URL explicitamente rotulada como checkout
// serve para conferência. Não abre links nem envia a descrição ao modelo.
// O nome depois de "de" tem de 1 a 45 caracteres e começa e termina em letra ou
// hífen; a segunda forma é o nome em branco.
export const checkoutLabel =
  /\bcheckout(?:\s+de(?:\s+[\p{L}\p{M}-](?:[\p{L}\p{M} -]{0,43}[\p{L}\p{M}-])?|\s[^\S ]* ))?\s*:\s*(https:\/\/[^\s<>"']+)/giu;
const urlToken = /https?:\/\/[^\s<>"']+/giu;
const realAmount = /R\$\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?(?![\d\p{L}]|[.,]\d)/giu;

export async function matchSentCatalogPrices(
  db: Queryable,
  tenantId: string,
  messages: readonly OperatorEvidenceMessage[],
): Promise<CatalogMatch[]> {
  const candidates = messages.flatMap((message) => {
    if (message.direction !== 'outbound' || message.source !== 'text' || message.truncated) return [];
    const links = new Set(Array.from(message.text.matchAll(urlToken), (match) => match[0]));
    if (!links.size) return [];
    const prices = Array.from(message.text.replace(urlToken, ' ').matchAll(realAmount), (match) => ({
      text: match[0],
      cents: Number(match[1]!.replaceAll('.', '')) * 100 + Number(match[2] ?? 0),
    })).filter(({ cents }) => Number.isSafeInteger(cents) && cents > 0);
    return prices.length ? [{ message, links, prices }] : [];
  });
  if (!candidates.length) return [];
  const cents = [...new Set(candidates.flatMap(({ prices }) => prices.map((price) => price.cents)))];
  const { rows } = await db.query<CatalogPrice>(
    "select preco_cents, descricao, updated_at from catalog_products where organization_id=$1 and ativo and moeda='BRL' and preco_cents=any($2::bigint[]) and descricao ilike '%checkout%'",
    [tenantId, cents],
  );
  return candidates.flatMap(({ message, links, prices }) => {
    const matches = rows.flatMap((row) => {
      // Um produto editado depois do envio não comprova a condição na época.
      if (!(new Date(row.updated_at).getTime() <= Date.parse(message.sentAt))) return [];
      const price = prices.find((item) => item.cents === Number(row.preco_cents));
      if (!price) return [];
      const checkouts = Array.from((row.descricao ?? '').matchAll(checkoutLabel), (match) => match[1]!);
      return checkouts.length === 1 && links.has(checkouts[0]!)
        ? [{ message_id: message.id, price: price.text }]
        : [];
    });
    return matches.length === 1 ? matches : [];
  });
}
