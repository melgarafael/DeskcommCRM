"use client";
import { useEffect, useRef, useState } from "react";
import { PaginacaoPorCursor } from "@/components/ui/paginacao-por-cursor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useAdminLGPDRequests,
  type AdminLgpdFilters,
  type AdminLgpdRiskLevel,
  type AdminLgpdStatus,
  type AdminLgpdRequestType,
} from "@/hooks/useAdminLGPDRequests";
import { LgpdRiskBanner } from "@/components/admin/lgpd/LgpdRiskBanner";
import {
  LgpdRequestsTable,
  LgpdRequestsTableSkeleton,
} from "@/components/admin/lgpd/LgpdRequestsTable";
import { useT } from "@/hooks/i18n/useT";

const NONE = "__none__";

export function LgpdAdminClient() {
  const t = useT();
  const [filters, setFilters] = useState<AdminLgpdFilters>({});

  const { data, isLoading, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useAdminLGPDRequests(filters);

  const chave = JSON.stringify(filters);
  const chaveAtual = useRef(chave);
  useEffect(() => {
    chaveAtual.current = chave;
  }, [chave]);
  const [chaveDaPagina, setChaveDaPagina] = useState(chave);
  const [pagina, setPagina] = useState(1);
  if (chaveDaPagina !== chave) {
    setChaveDaPagina(chave);
    setPagina(1);
  }
  const paginasCarregadas = data?.pages.length ?? 0;
  const rows = data?.pages[pagina - 1]?.data ?? [];
  const temProxima = pagina < paginasCarregadas || Boolean(hasNextPage);
  async function proximaPagina() {
    if (pagina < paginasCarregadas) {
      setPagina(pagina + 1);
      return;
    }
    const chaveAntes = chave;
    const resultado = await fetchNextPage();
    if (chaveAtual.current === chaveAntes && (resultado.data?.pages.length ?? 0) > pagina)
      setPagina(pagina + 1);
  }

  // For the risk banner, fetch the first page without filters to count expired/at_risk
  const { data: bannerData } = useAdminLGPDRequests({});
  const bannerRows = bannerData?.pages.flatMap((p) => p.data ?? []) ?? [];

  function setStatus(val: string) {
    setFilters((prev) => ({
      ...prev,
      status: val === NONE ? undefined : (val as AdminLgpdStatus),
    }));
  }

  function setType(val: string) {
    setFilters((prev) => ({
      ...prev,
      request_type: val === NONE ? undefined : (val as AdminLgpdRequestType),
    }));
  }

  function setRisk(val: string) {
    setFilters((prev) => ({
      ...prev,
      risk_level: val === NONE ? undefined : (val as AdminLgpdRiskLevel),
    }));
  }

  function clearFilters() {
    setFilters({});
  }

  const hasActiveFilters = !!(
    filters.status ||
    filters.request_type ||
    filters.risk_level ||
    filters.tenant_id
  );

  return (
    <div className="space-y-6">
      {/* Risk banner (uses unfiltered first page) */}
      <LgpdRiskBanner requests={bannerRows} />

      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t("LGPD — Cross-tenant")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {isLoading ? t("Carregando...") : t("página {atual}").replace("{atual}", String(pagina))}
        </p>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <Select onValueChange={setStatus} value={filters.status ?? NONE}>
          <SelectTrigger className="h-8 w-[160px] text-xs">
            <SelectValue placeholder={t("Status")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("Todos os status")}</SelectItem>
            <SelectItem value="received">{t("Recebido")}</SelectItem>
            <SelectItem value="processing">{t("Processando")}</SelectItem>
            <SelectItem value="pending_review">{t("Revisão")}</SelectItem>
            <SelectItem value="completed">{t("Concluído")}</SelectItem>
            <SelectItem value="failed">{t("Falhou")}</SelectItem>
            <SelectItem value="refused">{t("Recusado")}</SelectItem>
          </SelectContent>
        </Select>

        <Select onValueChange={setType} value={filters.request_type ?? NONE}>
          <SelectTrigger className="h-8 w-[200px] text-xs">
            <SelectValue placeholder={t("Tipo")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("Todos os tipos")}</SelectItem>
            <SelectItem value="redact">{t("Anonimização cliente")}</SelectItem>
            <SelectItem value="data_request">{t("Solicitação de dados")}</SelectItem>
            <SelectItem value="store_redact">{t("Anonimização tenant")}</SelectItem>
          </SelectContent>
        </Select>

        <Select onValueChange={setRisk} value={filters.risk_level ?? NONE}>
          <SelectTrigger className="h-8 w-[160px] text-xs">
            <SelectValue placeholder={t("Risco")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("Todos os riscos")}</SelectItem>
            <SelectItem value="expired">{t("Vencido")}</SelectItem>
            <SelectItem value="at_risk">{t("Crítico (<24h)")}</SelectItem>
            <SelectItem value="warning">{t("Alerta (>50%)")}</SelectItem>
            <SelectItem value="ok">OK</SelectItem>
          </SelectContent>
        </Select>

        {hasActiveFilters && (
          <Badge variant="secondary" className="cursor-pointer text-xs" onClick={clearFilters}>
            {t("Limpar filtros")} ×
          </Badge>
        )}
      </div>

      {/* Table */}
      {isLoading ? (
        <LgpdRequestsTableSkeleton />
      ) : isError ? (
        <div role="alert">
          <p>{t("Erro ao carregar solicitações.")}</p>
          <Button variant="outline" onClick={() => void refetch()}>
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : (
        <LgpdRequestsTable data={rows} />
      )}
      {!isLoading && !isError && paginasCarregadas > 0 && (
        <PaginacaoPorCursor
          pagina={pagina}
          temProxima={temProxima}
          carregando={isFetchingNextPage}
          onPagina={setPagina}
          onProxima={() => void proximaPagina()}
        />
      )}
    </div>
  );
}
