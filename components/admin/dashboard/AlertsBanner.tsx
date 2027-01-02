"use client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CheckCircle, Warning } from "@/lib/ui/icons";
import { AlertItem } from "./AlertItem";
import type { AlertItem as AlertItemType } from "@/app/api/v1/admin/dashboard/kpis/route";
import { useT } from "@/hooks/i18n/useT";

interface AlertsBannerProps {
  alerts: AlertItemType[];
}

export function AlertsBanner({ alerts }: AlertsBannerProps) {
  const t = useT();
  if (alerts.length === 0) {
    return (
      // Uma linha, e não um cartão: a ausência de alerta não disputa a atenção com os
      // números de cima. Ela existe para o silêncio não parecer falha de leitura.
      <p className="flex items-center gap-2 text-sm text-text-muted">
        <CheckCircle size={16} className="shrink-0 text-success-fg" aria-hidden />
        {t("Nenhum alerta aberto nas empresas.")}
      </p>
    );
  }

  const hasCritical = alerts.some((a) => a.severity === "critical");

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Warning className={`h-4 w-4 ${hasCritical ? "text-error-fg" : "text-warning-fg"}`} />
          {t("Alertas ativos")}
          <span className="ml-auto text-xs font-normal text-muted-foreground">
            {alerts.length} {alerts.length === 1 ? t("alerta") : t("alertas")}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <div className="max-h-80 divide-y divide-border overflow-y-auto">
          {alerts.map((alert) => (
            <AlertItem key={alert.id} alert={alert} />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
