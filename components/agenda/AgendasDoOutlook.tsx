"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

interface CatalogoDoOutlook {
  connections: Array<{
    id: string;
    account_email: string;
    status: string;
    last_sync_error: string | null;
    pode_escrever: boolean;
  }>;
  conflicts: Array<{
    appointment_id: string;
    resolution: "crm" | "outlook" | null;
    conflict_details: {
      motivo: string;
      crm: { inicio: string; situacao: string };
      outlook: { inicio: string } | null;
    } | null;
    calendar_appointments: { title: string } | null;
  }>;
  calendars: Array<{
    id: string;
    connection_id: string;
    name: string;
    counts_for_conflicts: boolean;
    last_sync_at: string | null;
    sync_error: string | null;
    outlook_editable: boolean;
    outlook_destination: boolean;
  }>;
}

/** Quais agendas do Outlook de quem está logado bloqueiam horário. */
export function AgendasDoOutlook({ configurado }: { configurado: boolean }) {
  const t = useT();
  const query = useQuery({
    queryKey: ["agenda", "outlook"],
    queryFn: async () =>
      (await apiClient.get<{ data: CatalogoDoOutlook }>("/api/v1/agenda/microsoft/calendarios")).data,
  });
  const [salvando, setSalvando] = useState<string | null>(null);

  if (query.isPending) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;
  if (query.isError)
    return (
      <p role="alert" className="text-sm text-warning">
        {t("Não foi possível carregar suas agendas.")}
      </p>
    );
  const { connections, calendars, conflicts } = query.data;
  const destino = calendars.find((c) => c.outlook_destination)?.id ?? "";
  const podemReceber = calendars.filter(
    (c) => c.outlook_editable && connections.some((x) => x.id === c.connection_id && x.pode_escrever),
  );
  const salvar = (chave: string, corpo: Record<string, unknown>) => {
    setSalvando(chave);
    void apiClient
      .patch("/api/v1/agenda/microsoft/calendarios", corpo)
      .then(() => query.refetch())
      .catch(showApiError)
      .finally(() => setSalvando(null));
  };
  const quando = (instante: string) =>
    new Date(instante).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });

  return (
    <section className="space-y-3" aria-label={t("Suas agendas do Outlook")}>
      <p className="text-sm text-muted-foreground">
        {t("Marque as agendas cujo horário ocupado deve ser descontado. A leitura é atualizada a cada poucos minutos, e o conteúdo dos eventos não é guardado.")}
      </p>
      {conflicts.map((c) => {
        // Cancelado no CRM não volta: a escolha é só sobre o evento do Outlook.
        const cancelado = c.conflict_details?.motivo === "cancelado_no_crm";
        return (
        <div key={c.appointment_id} role="alert" className="space-y-2 rounded-md border border-warning p-3 text-sm">
          <p className="font-medium">
            {t("Este compromisso mudou no CRM e no Outlook:")} {c.calendar_appointments?.title}
          </p>
          {c.conflict_details && (
            <p className="text-muted-foreground">
              {t("No CRM:")}{" "}
              {c.conflict_details.crm.situacao === "cancelled" ? t("cancelado") : quando(c.conflict_details.crm.inicio)}
              {" · "}
              {t("No Outlook:")}{" "}
              {c.conflict_details.outlook ? quando(c.conflict_details.outlook.inicio) : t("excluído")}
            </p>
          )}
          {cancelado && !c.resolution && (
            <p className="text-muted-foreground">
              {t("O compromisso continua cancelado no CRM. Escolha o que fazer com o evento do Outlook.")}
            </p>
          )}
          {c.resolution ? (
            <p role="status">{t("Escolha registrada. A sincronização aplica em instantes.")}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={salvando !== null}
                onClick={() => salvar(c.appointment_id, { appointment_id: c.appointment_id, resolution: "crm" })}
              >
                {cancelado ? t("Excluir também no Outlook") : t("Manter o do CRM")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={salvando !== null}
                onClick={() => salvar(c.appointment_id, { appointment_id: c.appointment_id, resolution: "outlook" })}
              >
                {cancelado ? t("Deixar o evento no Outlook") : t("Manter o do Outlook")}
              </Button>
            </div>
          )}
        </div>
        );
      })}
      {connections.some((c) => !c.pode_escrever) && (
        <p role="status" className="text-sm text-warning">
          {t("Reconecte o Outlook para o CRM poder escrever na sua agenda.")}
        </p>
      )}
      {podemReceber.length > 0 && (
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t("Agenda do Outlook que recebe seus compromissos")}</span>
          <select
            className="block w-full rounded-md border border-border bg-surface p-2"
            value={destino}
            disabled={salvando !== null}
            onChange={(e) => salvar("destino", { destination_calendar_id: e.target.value || null })}
          >
            <option value="">{t("Nenhuma (só ler)")}</option>
            {podemReceber.map((c) => (
              <option key={c.id} value={c.id}>
                {connections.find((x) => x.id === c.connection_id)?.account_email} · {c.name}
              </option>
            ))}
          </select>
          <span className="block text-xs text-muted-foreground">
            {t("Vale para o que for marcado ou alterado daqui para a frente. O convite sai pela Microsoft.")}
          </span>
        </label>
      )}
      {connections.map((conexao) => (
        <fieldset key={conexao.id} className="space-y-2 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">{conexao.account_email}</legend>
          {conexao.last_sync_error && (
            <p role="status" className="text-xs text-warning">{t(conexao.last_sync_error)}</p>
          )}
          {calendars
            .filter((c) => c.connection_id === conexao.id)
            .map((agenda) => (
              <label key={agenda.id} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={agenda.counts_for_conflicts}
                  disabled={salvando !== null}
                  onChange={(e) =>
                    salvar(agenda.id, {
                      calendar_id: agenda.id,
                      counts_for_conflicts: e.target.checked,
                    })
                  }
                />
                <span>
                  {agenda.name}
                  {agenda.sync_error && (
                    <span className="block text-xs text-warning">{t(agenda.sync_error)}</span>
                  )}
                </span>
              </label>
            ))}
        </fieldset>
      ))}
      {configurado && (
        <Button variant="outline" size="sm" asChild>
          <a href="/api/v1/agenda/microsoft/connect">
            {connections.length ? t("Conectar outra conta do Outlook") : t("Conectar Outlook")}
          </a>
        </Button>
      )}
    </section>
  );
}
