"use client";
import { useSearchParams } from "next/navigation";
import { AbasNaUrl } from "@/components/ui/abas-na-url";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { KPICards } from "@/components/admin/dashboard/KPICards";
import { AlertsBanner } from "@/components/admin/dashboard/AlertsBanner";
import { useAdminDashboardKPIs } from "@/hooks/useAdminDashboardKPIs";
import { useAlertsRealtime } from "@/hooks/useAlertsRealtime";
import { useT } from "@/hooks/i18n/useT";
import { UsoECusto } from "./_uso";

function KPISkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-5">
      {Array.from({ length: 5 }).map((_, i) => (
        <Card key={i}>
          <CardContent className="space-y-3 pt-6">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-8 w-16" />
            <Skeleton className="h-3 w-32" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function AlertsSkeleton() {
  return (
    <Card>
      <CardContent className="space-y-3 py-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </CardContent>
    </Card>
  );
}

function VisaoGeral() {
  const { data, isLoading } = useAdminDashboardKPIs();
  useAlertsRealtime();

  return isLoading || !data ? (
    <>
      <KPISkeleton />
      <AlertsSkeleton />
    </>
  ) : (
    <>
      <KPICards kpis={data} />
      <AlertsBanner alerts={data.alerts} />
    </>
  );
}

export function DashboardClient() {
  const t = useT();
  // `AbasNaUrl` mantém os painéis montados; o de uso só monta com a aba aberta,
  // senão todo acesso ao Dashboard pagaria a soma de uso de todas as empresas.
  const emUso = useSearchParams()?.get("aba") === "uso";

  return (
    <div className="space-y-6">
      <CabecalhoDaTela
        titulo={t("Dashboard")}
        descricao={t("Todas as empresas desta instalação. Atualiza a cada 30 segundos.")}
      />
      <AbasNaUrl
        rotulo={t("Dashboard")}
        abas={[
          { id: "geral", rotulo: t("Visão geral"), painel: <VisaoGeral /> },
          { id: "uso", rotulo: t("Uso e custo"), painel: emUso ? <UsoECusto /> : null },
        ]}
      />
    </div>
  );
}
