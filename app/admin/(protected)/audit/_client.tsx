"use client";
import { useEffect, useRef, useState } from "react";
import { PaginacaoPorCursor } from "@/components/ui/paginacao-por-cursor";
import { useAdminAuditLog, type AdminAuditFilters } from "@/hooks/useAdminAuditLog";
import { useAdminTenantsTodos } from "@/hooks/useAdminTenants";
import { AuditFiltersAdmin } from "@/components/admin/audit/AuditFiltersAdmin";
import { AuditTable, AuditTableSkeleton } from "@/components/admin/audit/AuditTable";
import { useT } from "@/hooks/i18n/useT";

export function AuditClient() {
  const t = useT();
  const [filters, setFilters] = useState<AdminAuditFilters>({});

  // Load tenants for the multi-select — TODOS, não só a primeira página.
  const { data: tenantsData } = useAdminTenantsTodos();
  const tenants = (tenantsData ?? []).map((t) => ({
    id: t.id,
    slug: t.slug,
    display_name: t.display_name,
  }));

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
  const { data, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useAdminAuditLog(filters);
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

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Audit Log")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {isLoading
            ? t("Carregando...")
            : `${rows.length} ${rows.length !== 1 ? t("eventos") : t("evento")}`}
        </p>
      </div>

      {/* Filters */}
      <AuditFiltersAdmin filters={filters} onChange={setFilters} tenants={tenants} />

      {/* Table */}
      {isLoading ? <AuditTableSkeleton /> : <AuditTable data={rows} />}
      {!isLoading && paginasCarregadas > 0 && (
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
