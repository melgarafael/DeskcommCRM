"use client";
import { useState } from "react";
import { Aviso } from "@/components/ui/aviso";
import { BarraDeFiltros, FiltroDeLista } from "@/components/ui/barra-de-filtros";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminUsage, type UsageRange } from "@/hooks/useAdminUsage";
import { UsageCharts } from "@/components/admin/usage/UsageCharts";
import { UsageTable } from "@/components/admin/usage/UsageTable";
import { useT } from "@/hooks/i18n/useT";

const RANGE_OPTIONS: { value: UsageRange; label: string }[] = [
  { value: "7d", label: "Últimos 7 dias" },
  { value: "30d", label: "Últimos 30 dias" },
  { value: "90d", label: "Últimos 90 dias" },
];

/** Montado só com a aba aberta (ver `_client.tsx`): a soma de uso de todas as empresas é cara. */
export function UsoECusto() {
  const t = useT();
  const [range, setRange] = useState<UsageRange>("30d");

  const { data, isLoading, isError } = useAdminUsage(range);

  const usageData = data;

  return (
    <div className="space-y-4">
      <BarraDeFiltros>
        <FiltroDeLista
          rotulo={t("Período")}
          valor={range}
          opcoes={RANGE_OPTIONS.map((o) => ({ valor: o.value, rotulo: t(o.label) }))}
          onTrocar={(v) => v && setRange(v)}
        />
      </BarraDeFiltros>

      {/* Charts */}
      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-56 rounded-lg" />
          <Skeleton className="h-56 rounded-lg" />
          <Skeleton className="h-56 rounded-lg md:col-span-2" />
        </div>
      ) : isError || !usageData ? (
        <Aviso tom="erro">
          {t("Não deu para carregar o uso. Recarregue a página para tentar de novo.")}
        </Aviso>
      ) : (
        <>
          <UsageCharts series={usageData.series} />
          <UsageTable tenants={usageData.tenants} range={range} />
        </>
      )}
    </div>
  );
}
