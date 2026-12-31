"use client";
import type { ComponentProps } from "react";
import { Pick as IntegrationPick } from "../_ui";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Named } from "./_types";
import type { useAmigoMutation } from "./_hooks";
import { useT } from "@/hooks/i18n/useT";
export { Field, Panel } from "../_ui";

export function Pick({ placeholder, ...props }: ComponentProps<typeof IntegrationPick>) {
  const t = useT();
  return <IntegrationPick placeholder={placeholder ?? t("Selecione…")} {...props} />;
}
export const options = (items: Named[] | null | undefined) =>
  (items ?? []).map((x) => ({ value: String(x.id), label: x.name || `Registro ${x.id}` }));
export function Notice({ error, loading }: { error?: string; loading?: boolean }) {
  const t = useT();
  return (
    <>
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("Consultando Amigo…")}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
    </>
  );
}
export function MutationNotice({
  mutation,
  success,
}: {
  mutation: ReturnType<typeof useAmigoMutation>;
  success?: string;
}) {
  const t = useT();
  return (
    <div className="space-y-2" aria-live="polite">
      <Notice error={mutation.error} loading={mutation.pending} />
      {mutation.receipt?.operation_id && (
        <p className="text-xs break-all text-muted-foreground">
          {t("Protocolo:")} {mutation.receipt.operation_id}
        </p>
      )}
      {mutation.blocked && mutation.error && (
        <>
          <p className="text-sm">
            {t(
              "Confira a consulta ou o cadastro no Amigo. A conferência abaixo consulta o mesmo protocolo, sem criar uma nova solicitação.",
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={mutation.pending}
            onClick={() => void mutation.retry()}
          >
            {t("Conferir resultado")}
          </Button>
        </>
      )}
      {mutation.receipt && !mutation.error && !mutation.receipt.uncertain && (
        <p role="status" className="text-sm">
          {success ?? t("Alteração confirmada no Amigo.")}
        </p>
      )}
    </div>
  );
}
export function CatalogTable({
  items,
}: {
  items: (Named & {
    specialty?: string | null;
    address?: string;
    contact_cellphone?: string | null;
  })[];
}) {
  const t = useT();
  if (!items.length)
    return <p className="text-sm text-muted-foreground">{t("Nenhum registro para estes filtros.")}</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("Nome")}</TableHead>
          <TableHead>{t("Detalhes")}</TableHead>
          <TableHead>{t("Referência")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => (
          <TableRow key={item.id}>
            <TableCell className="font-medium">{item.name || t("Sem nome informado")}</TableCell>
            <TableCell>{item.specialty || item.address || item.contact_cellphone || "—"}</TableCell>
            <TableCell className="text-muted-foreground">{item.id}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
export function clinicDate(timezone: string, tomorrow = false) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  const value = `${get("year")}-${get("month")}-${get("day")}`;
  if (!tomorrow) return value;
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
export function civilTime(value: string, timezone: string): string {
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value))
    return value.replace("T", " ").slice(0, 16);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}
export const shifts: Record<string, string> = {
  MORNING: "Manhã",
  AFTERNOON: "Tarde",
  NIGHT: "Noite",
};
