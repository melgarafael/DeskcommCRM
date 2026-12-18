/**
 * Bloco "Raio-X de UTMs e cliques" em Configurações → Conversões → Diagnóstico.
 * Mostra os últimos 20 leads entrantes (WhatsApp e Webhook) com semáforo
 * verde/amarelo/vermelho e os parâmetros exatos capturados.
 */
import type {
  LeadRaioX,
  MotivoRaioX,
  ResumoRaioX,
  SemaforoRastreamento,
} from "@/lib/conversoes/raio-x-rastreamento";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

const ESTILO_SEMAFORO: Record<SemaforoRastreamento, string> = {
  verde: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  amarelo: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  vermelho: "border-destructive/40 bg-destructive/10 text-destructive",
};

const PONTO_SEMAFORO: Record<SemaforoRastreamento, string> = {
  verde: "bg-emerald-500",
  amarelo: "bg-amber-500",
  vermelho: "bg-destructive",
};

function rotuloSemaforo(semaforo: SemaforoRastreamento, t: (s: string) => string): string {
  switch (semaforo) {
    case "verde":
      return t("Rastreamento completo");
    case "amarelo":
      return t("Parcial / Atenção");
    case "vermelho":
      return t("Sem rastreamento");
  }
}

function textoMotivo(motivo: MotivoRaioX, t: (s: string) => string): string {
  switch (motivo) {
    case "completo":
      return t("Rastreamento completo");
    case "sem_sufixo_de_url":
      return t("Anúncio sem sufixo de URL: clique chegou sem utm_campaign nem campaignid");
    case "falta_google_customer_id":
      return t("Falta google_customer_id para identificar a conta Google Ads");
    case "utm_sem_clique":
      return t("Chegou UTM sem identificador de clique (gclid ou fbclid/fbc)");
    case "inferida_por_horario":
      return t("Origem deduzida pelo horário; sem identificador real de clique");
    case "sem_rastreamento":
      return t("Sem clique nem UTMs (tráfego direto/orgânico ou rastreamento ausente)");
  }
}

function CelulaParametro({
  valor,
  ausenteLabel,
  prefixo,
}: {
  valor: string | null;
  ausenteLabel: string;
  prefixo?: string;
}) {
  if (!valor) {
    return <span className="text-xs text-muted-foreground">{ausenteLabel}</span>;
  }
  const exibicao = prefixo ? `${prefixo}: ${valor}` : valor;
  return (
    <span
      className="inline-block max-w-[160px] truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs"
      title={exibicao}
    >
      {exibicao}
    </span>
  );
}

function valorCliqueGoogle(lead: LeadRaioX): { valor: string | null; prefixo?: string } {
  if (lead.parametros.gclid) return { valor: lead.parametros.gclid };
  if (lead.parametros.gbraid) return { valor: lead.parametros.gbraid, prefixo: "gbraid" };
  if (lead.parametros.wbraid) return { valor: lead.parametros.wbraid, prefixo: "wbraid" };
  return { valor: null };
}

function valorCliqueMeta(lead: LeadRaioX): { valor: string | null; prefixo?: string } {
  if (lead.parametros.fbclid) return { valor: lead.parametros.fbclid, prefixo: "fbclid" };
  if (lead.parametros.fbc) return { valor: lead.parametros.fbc, prefixo: "fbc" };
  if (lead.parametros.ctwaClid) return { valor: lead.parametros.ctwaClid, prefixo: "ctwa" };
  return { valor: null };
}

export function RaioXDeRastreamento({
  resumo,
  idioma,
}: {
  resumo: ResumoRaioX;
  idioma: Idioma;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const ausente = t("Ausente");

  return (
    <section className="flex flex-col gap-4" data-testid="raio-x-rastreamento">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">{t("Raio-X de UTMs e cliques")}</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            {t(
              "Últimos 20 leads entrantes (WhatsApp e Webhook). Mostra exatamente quais identificadores e UTMs chegaram para evitar descobrir campanhas sem rastreamento dias depois.",
            )}
          </p>
        </div>
        <a
          href="?aba=diagnostico"
          className="inline-flex items-center rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted"
        >
          {t("Atualizar")}
        </a>
      </div>

      {resumo.totais.semSufixoDeUrl > 0 && (
        <div
          role="alert"
          data-testid="alerta-sem-sufixo"
          className="rounded-md border border-amber-500/50 bg-amber-500/10 p-4 text-sm"
        >
          <p className="font-semibold text-amber-800 dark:text-amber-300">
            {t("Alerta: anúncio rodando sem sufixo de URL")} ({resumo.totais.semSufixoDeUrl})
          </p>
          <p className="mt-1 text-muted-foreground">
            {t(
              "Um ou mais leads recentes chegaram com clique de anúncio, mas sem utm_campaign nem campaignid. Confira o modelo de rastreamento ou sufixo de URL no Google Ads / Meta Ads.",
            )}
          </p>
        </div>
      )}

      <div className="flex flex-wrap gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-700 dark:text-emerald-300">
          <span className="size-2 rounded-full bg-emerald-500" />
          {t("Rastreamento completo")}: {resumo.totais.verde}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 font-medium text-amber-700 dark:text-amber-300">
          <span className="size-2 rounded-full bg-amber-500" />
          {t("Parcial / Atenção")}: {resumo.totais.amarelo}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-destructive/40 bg-destructive/10 px-2.5 py-1 font-medium text-destructive">
          <span className="size-2 rounded-full bg-destructive" />
          {t("Sem rastreamento")}: {resumo.totais.vermelho}
        </span>
      </div>

      {resumo.leads.length === 0 ? (
        <p className="rounded-md border p-4 text-sm text-muted-foreground">
          {t("Nenhum lead recente de WhatsApp ou Webhook encontrado.")}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">{t("Semáforo")}</th>
                <th className="px-3 py-2 font-medium">{t("Lead")}</th>
                <th className="px-3 py-2 font-medium">{t("Canal")}</th>
                <th className="px-3 py-2 font-medium">gclid</th>
                <th className="px-3 py-2 font-medium">fbclid / fbc</th>
                <th className="px-3 py-2 font-medium">utm_campaign</th>
                <th className="px-3 py-2 font-medium">campaignid</th>
                <th className="px-3 py-2 font-medium">google_customer_id</th>
                <th className="px-3 py-2 font-medium">{t("Recebido em")}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {resumo.leads.map((lead) => {
                const cliqueGoogle = valorCliqueGoogle(lead);
                const cliqueMeta = valorCliqueMeta(lead);
                return (
                  <tr key={lead.id} data-semaforo={lead.semaforo} className="align-top">
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="flex flex-col gap-1">
                        <span
                          className={`inline-flex w-fit items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${ESTILO_SEMAFORO[lead.semaforo]}`}
                        >
                          <span className={`size-2 rounded-full ${PONTO_SEMAFORO[lead.semaforo]}`} />
                          {rotuloSemaforo(lead.semaforo, t)}
                        </span>
                        {lead.semSufixoDeUrl && (
                          <span className="inline-flex w-fit rounded-md bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                            {t("Sem sufixo de URL")}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-col gap-0.5">
                        <span className="font-medium">{lead.titulo}</span>
                        {lead.telefone && (
                          <span className="font-mono text-xs text-muted-foreground">
                            {lead.telefone}
                          </span>
                        )}
                        <span className="text-xs text-muted-foreground">
                          {textoMotivo(lead.motivo, t)}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className="rounded-md border px-2 py-0.5 text-xs font-medium">
                        {lead.canal === "whatsapp" ? t("WhatsApp") : t("Webhook")}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <CelulaParametro
                        valor={cliqueGoogle.valor}
                        prefixo={cliqueGoogle.prefixo}
                        ausenteLabel={ausente}
                      />
                    </td>
                    <td className="px-3 py-2.5">
                      <CelulaParametro
                        valor={cliqueMeta.valor}
                        prefixo={cliqueMeta.prefixo}
                        ausenteLabel={ausente}
                      />
                    </td>
                    <td className="px-3 py-2.5">
                      <CelulaParametro valor={lead.parametros.utmCampaign} ausenteLabel={ausente} />
                    </td>
                    <td className="px-3 py-2.5">
                      <CelulaParametro valor={lead.parametros.campaignId} ausenteLabel={ausente} />
                    </td>
                    <td className="px-3 py-2.5">
                      <CelulaParametro
                        valor={lead.parametros.googleCustomerId}
                        ausenteLabel={ausente}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-xs whitespace-nowrap text-muted-foreground">
                      {new Date(lead.criadoEm).toLocaleString(idioma)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
