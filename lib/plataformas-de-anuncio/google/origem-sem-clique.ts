/**
 * Origem Google SEM identificador de clique, reconhecida só por sinal
 * EXPLÍCITO do sufixo da campanha no endereço.
 *
 * O clique é a prova mais forte, mas navegadores com proteção de privacidade
 * apagam `gclid`/`gbraid`/`wbraid` e mantêm o resto do sufixo. Quando há
 * `google_campaign_id`, `google_adgroup_id` ou `google_ad_id`, ou o par
 * `utm_source=google` + `utm_medium=cpc`, a origem Google é explícita — não é
 * dedução por horário nem palpite.
 *
 * `google_customer_id` sozinho NÃO basta: é a conta, não a campanha, e já
 * aparece em metadados de negócio sem origem de campanha. `utm_source=google`
 * sozinho também não: um link orgânico ou uma UTM digitada à mão usaria o mesmo
 * rótulo sem ser anúncio.
 */
import { normalizarMetadadosGoogle } from "./metadados-da-campanha";

export function ehOrigemGoogleSemClique(carga: unknown): boolean {
  const metadados = normalizarMetadadosGoogle(carga);
  if (metadados.google_campaign_id || metadados.google_adgroup_id || metadados.google_ad_id)
    return true;
  const fonte = (metadados.utm_source ?? "").trim().toLowerCase();
  const meio = (metadados.utm_medium ?? "").trim().toLowerCase();
  return fonte === "google" && meio === "cpc";
}
