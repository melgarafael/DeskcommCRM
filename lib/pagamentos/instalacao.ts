/**
 * O que o recebimento precisa saber DESTA INSTALAÇÃO: como ela se identifica no
 * gateway, para onde o gateway manda o aviso e, só na bancada, o dublê.
 */
import { baseDeLoopback } from "@/lib/asaas/transporte";
import { env } from "@/lib/env";
import { urlPublicaUsavel } from "@/lib/escalacao/url-publica";

import type { ContextoDoRecebimento } from "./adaptadores/porta";
import { PARAMETRO_DO_LOCALIZADOR_NA_URL } from "./assinatura";

const baseDoApp = () => (env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");

/** O dublê do e2e. Só vale em loopback E com o próprio app em loopback: numa VPS é ignorado. */
function baseDeTeste(): string | undefined {
  const base = (env.PAGAMENTOS_API_BASE_URL_TESTE ?? "").trim();
  return base !== "" && baseDeLoopback(base) && baseDeLoopback(baseDoApp()) ? base : undefined;
}

export function contextoDoRecebimento(chave: string): ContextoDoRecebimento {
  const base = baseDoApp();
  const baseUrl = baseDeTeste();
  return { chave, marca: URL.canParse(base) ? new URL(base).host : "deskcomm", ...(baseUrl ? { baseUrl } : {}) };
}

/** `null` = sem endereço https que o gateway alcance; a conferência periódica segue valendo. */
export function urlDoAvisoDaConta(provedor: string, localizador: string): string | null {
  const base = baseDoApp();
  if (!URL.canParse(base)) return null;
  const publica = new URL(base).protocol === "https:" && urlPublicaUsavel(base);
  if (!publica && baseDeTeste() === undefined) return null;
  return `${base}/api/v1/webhooks/pagamento/${provedor}?${PARAMETRO_DO_LOCALIZADOR_NA_URL}=${encodeURIComponent(localizador)}`;
}
