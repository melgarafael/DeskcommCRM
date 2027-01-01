"use client";
import { useState } from "react";
import { Aviso } from "@/components/ui/aviso";
import { BarraDeFiltros, FiltroDeLista } from "@/components/ui/barra-de-filtros";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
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
      <CabecalhoDaTela
        titulo={t("Incidentes")}
        descricao={
          isLoading || isPlaceholderData
            ? t("Carregando...")
            : `${total} ${total !== 1 ? t("incidentes") : t("incidente")}`
        }
      />

      <BarraDeFiltros
        onLimpar={
          (filters.severity ?? filters.tenant_id) !== undefined &&
          (() => {
            setPagina(1);
            setFilters((f) => ({ status: f.status }));
          })
        }
      >
        <FiltroDeLista
          rotulo={t("Filtrar por status")}
          valor={filters.status ?? "open"}
          opcoes={STATUS_OPTIONS.map((o) => ({ valor: o.value, rotulo: t(o.label) }))}
          onTrocar={(status) => {
            setPagina(1);
            setFilters((f) => ({ ...f, status }));
          }}
        />
        <FiltroDeLista
          rotulo={t("Filtrar por severidade")}
          todos={t("Todas severidades")}
          valor={filters.severity}
          opcoes={SEVERITY_OPTIONS.map((o) => ({ valor: o.value, rotulo: t(o.label) }))}
          onTrocar={(severity) => {
            setPagina(1);
            setFilters((f) => ({ ...f, severity }));
          }}
        />
      </BarraDeFiltros>

      {/* Table */}
      {isLoading || isPlaceholderData ? (
        <IncidentsTableSkeleton />
      ) : isError ? (
        <Aviso tom="erro">{t("Erro ao carregar incidentes.")}</Aviso>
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
