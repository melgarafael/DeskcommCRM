"use client";
import { useState } from "react";
import Link from "next/link";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { ERRO_SEM_AGENDA_DE_DESTINO } from "@/lib/agenda/google/mensagens";
import type { GoogleConflict } from "@/lib/agenda/google/sync-model";
export interface SyncDetail {
  configured?: boolean;
  revision: string;
  local_revision: string;
  etag: string | null;
  synced_at: string | null;
  error: string | null;
  pending: boolean;
  conflict: GoogleConflict | null;
  can_resolve: boolean;
}
export function SincronizacaoDoCompromisso({
  id,
  sync,
  onSaved,
}: {
  id: string;
  sync: SyncDetail;
  onSaved: () => void;
}) {
  const t = useT();
  const locale = useTagDeIdioma();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  async function decide(choice: "local" | "google" | "preserve_remote" | "retry") {
    setBusy(true);
    try {
      await apiClient.post(
        `/api/v1/agenda/agendamentos/${id}/google/${choice === "retry" ? "retry" : "resolver"}`,
        {
          choice,
          expected_domain_revision: sync.revision,
          expected_google_local_revision: sync.local_revision,
          etag: sync.etag,
        },
      );
      setSent(`${sync.revision}:${sync.local_revision}:${sync.etag}`);
      onSaved();
    } catch (e) {
      showApiError(e);
      onSaved();
    } finally {
      setBusy(false);
    }
  }
  const period = (value: GoogleConflict["local"]) =>
    value.cancelled
      ? t("Cancelado")
      : new Intl.DateTimeFormat(locale, {
          timeZone: value.time_zone,
          dateStyle: "short",
          timeStyle: "short",
        }).formatRange(new Date(value.starts_at), new Date(value.ends_at));
  const c = sync.conflict;
  // Sem agenda de destino, repetir falha igual: o caminho é escolher uma.
  const semDestino = !c && sync.error === ERRO_SEM_AGENDA_DE_DESTINO;
  return (
    <section className="space-y-2 rounded-md border p-3" aria-label={t("Sincronização Google")}>
      <h3 className="text-sm font-medium">{t("Sincronização Google")}</h3>
      <p className="text-sm">
        {t(
          sync.configured === false ? "Somente no CRM" : c
            ? "Este compromisso precisa de uma decisão de sincronização."
            : sync.pending
              ? "Há alterações aguardando sincronização."
              : sync.synced_at
                ? "Alterações sincronizadas."
                : "Ainda não publicado no Google.",
        )}
      </p>
      {sync.synced_at && (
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
      {c && (
        <div className="space-y-2 text-sm" role="alert">
          <p>
            {t("Aqui")}: {period(c.local)}
          </p>
          <p>
            {t("No Google")}:{" "}
            {c.remote ? period(c.remote) : t("Evento indisponível ou incompatível")}
          </p>
          {!!c.groups.length && (
            <p>
              {t(
                "A publicação também substituiria campos alterados no Google. Revise antes de continuar.",
              )}
            </p>
          )}
          {["outcome", "series", "identity", "missing"].includes(c.reason) && (
            <p>
              {t(
                "Preservamos o histórico daqui. Revise o evento no Google ou crie outro compromisso pela Agenda.",
              )}
            </p>
          )}
          {sync.can_resolve && !["outcome", "series", "identity", "missing"].includes(c.reason) && (
            <div className="flex flex-wrap gap-2">
              {!c.groups.length && (
                <Button
                  variant="outline"
                  onClick={() => void decide("google")}
                  disabled={busy || !!c.resolution}
                >
                  {t(
                    c.remote?.cancelled ? "Usar cancelamento do Google" : "Usar horário do Google",
                  )}
                </Button>
              )}
              {!c.remote?.cancelled && (
                <Button
                  variant="outline"
                  onClick={() => void decide("local")}
                  disabled={busy || !!c.resolution}
                >
                  {t(c.groups.length ? "Publicar alteração daqui" : "Manter horário daqui")}
                </Button>
              )}
              {!!c.groups.length && (
                <Button
                  variant="outline"
                  onClick={() => void decide("preserve_remote")}
                  disabled={busy || !!c.resolution}
                >
                  {t("Preservar campos do Google")}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {((sent === `${sync.revision}:${sync.local_revision}:${sync.etag}` &&
        (sync.pending || !!sync.conflict)) ||
        c?.resolution) && (
        <p className="text-xs">
          {t(
            "Decisão registrada. O Google será relido antes de aplicar; mudanças novas exigem outra decisão.",
          )}
        </p>
      )}
      {semDestino && (
        <Button asChild className="w-full">
          <Link href="/app/settings/tenant/agenda">{t("Configurar suas agendas")}</Link>
        </Button>
      )}
      {!c && sync.can_resolve && (sync.error || sync.pending) && (
        <Button
          variant="outline"
          className="w-full"
          onClick={() => void decide("retry")}
          disabled={busy}
        >
          {t("Tentar sincronizar novamente")}
        </Button>
      )}
      {!semDestino && (
        <Link href="/app/settings/tenant/agenda" className="block text-xs underline">
          {t("Configurar suas agendas")}
        </Link>
      )}
    </section>
  );
}
