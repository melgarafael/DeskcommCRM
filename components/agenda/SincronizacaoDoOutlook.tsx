"use client";
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import type { SincronizacaoNoOutlook } from "@/lib/agenda/microsoft/cartao";

const FRASE = {
  publicado: "Alterações sincronizadas.",
  aguardando: "Aguardando publicação no Outlook.",
  conflito:
    "Este compromisso mudou no CRM e no Outlook. Escolha qual vale em Configurações › Agenda.",
  erro: "Não foi possível sincronizar com o Outlook.",
  antes_da_escolha:
    "Somente no CRM: foi marcado antes de a agenda do Outlook ser escolhida.",
  encerrado: "Somente no CRM",
} as const;

/** O cartão do compromisso de quem usa o Outlook como agenda de destino. */
export function SincronizacaoDoOutlook({ sync }: { sync: SincronizacaoNoOutlook }) {
  const t = useT();
  const locale = useTagDeIdioma();
  return (
    <section className="space-y-2 rounded-md border p-3" aria-label={t("Sincronização Outlook")}>
      <h3 className="text-sm font-medium">{t("Sincronização Outlook")}</h3>
      <p className="text-sm">{t(FRASE[sync.estado])}</p>
      {sync.synced_at && sync.estado === "publicado" && (
        <p className="text-xs text-muted-foreground">
          {t("Última sincronização")}:{" "}
          {new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(
            new Date(sync.synced_at),
          )}
        </p>
      )}
      {sync.error && (
        <p role="alert" className="text-sm text-destructive">
          {sync.error}
        </p>
      )}
      <Link href="/app/settings/tenant/agenda" className="block text-xs underline">
        {t("Configurar suas agendas")}
      </Link>
    </section>
  );
}
