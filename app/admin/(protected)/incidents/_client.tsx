"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  IncidentsTable,
  IncidentsTableSkeleton,
} from "@/components/admin/incidents/IncidentsTable";
import {
  useAdminIncidents,
  type AdminIncidentsFilters,
  type IncidentStatus,
  type IncidentSeverity,
  type IncidentOrder,
} from "@/hooks/useAdminIncidents";
import { useT } from "@/hooks/i18n/useT";

const STATUS_OPTIONS: { value: IncidentStatus; label: string }[] = [
  { value: "open", label: "Abertos" },
  { value: "acknowledged", label: "Reconhecidos" },
  { value: "resolved", label: "Resolvidos" },
];

const SEVERITY_OPTIONS: { value: IncidentSeverity; label: string }[] = [
  { value: "critical", label: "Crítico" },
  { value: "warning", label: "Atenção" },
  { value: "info", label: "Info" },
];

export function IncidentsClient() {
  const t = useT();
  const [filters, setFilters] = useState<AdminIncidentsFilters>({
    status: "open",
  });

  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const [ordem, setOrdem] = useState<IncidentOrder | undefined>();
  const [direcao, setDirecao] = useState<"asc" | "desc">("asc");
  const { data, isLoading, isError, isFetching, isPlaceholderData } = useAdminIncidents(
    filters,
    pagina,
    tamanho,
    ordem,
    direcao,
  );
  const rows = data?.data ?? [];
  const total = data?.meta?.total ?? 0;
  const paginaAtual = isPlaceholderData ? pagina : (data?.meta?.page ?? pagina);
  const ordenar = (campo: IncidentOrder) => {
    setDirecao(ordem === campo && direcao === "asc" ? "desc" : "asc");
    setOrdem(campo);
    setPagina(1);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Incidentes")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {isLoading || isPlaceholderData
              ? t("Carregando...")
              : `${total} ${total !== 1 ? t("incidentes") : t("incidente")}`}
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3">
        <Select
          value={filters.status ?? "open"}
          onValueChange={(v) => {
            setPagina(1);
            setFilters((f) => ({ ...f, status: v as IncidentStatus }));
          }}
        >
          <SelectTrigger className="w-[160px]">
            <SelectValue placeholder={t("Status")} />
          </SelectTrigger>
          <SelectContent>
            {STATUS_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {t(opt.label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={filters.severity ?? "all"}
          onValueChange={(v) => {
            setPagina(1);
            setFilters((f) => ({
              ...f,
              severity: v === "all" ? undefined : (v as IncidentSeverity),
            }));
          }}
        >
          <SelectTrigger className="w-[160px]">
            <SelectValue placeholder={t("Severidade")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("Todas severidades")}</SelectItem>
            {SEVERITY_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {t(opt.label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {(filters.severity ?? filters.tenant_id) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setPagina(1);
              setFilters((f) => ({ status: f.status }));
            }}
          >
            {t("Limpar filtros")}
          </Button>
        )}
      </div>

      {/* Table */}
      {isLoading || isPlaceholderData ? (
        <IncidentsTableSkeleton />
      ) : isError ? (
        <p role="alert">{t("Erro ao carregar incidentes.")}</p>
      ) : (
        <IncidentsTable
          data={rows}
          pagina={paginaAtual}
          tamanho={tamanho}
          total={total}
          totalDePaginas={data?.meta?.total_pages ?? 1}
          carregando={isFetching}
          ordem={ordem}
          direcao={direcao}
          onOrdenar={ordenar}
          onPagina={setPagina}
          onTamanho={(n) => {
            setTamanho(n);
            setPagina(1);
          }}
        />
      )}
    </div>
  );
}
