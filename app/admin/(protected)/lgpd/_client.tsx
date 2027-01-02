"use client";
import { useEffect, useRef, useState } from "react";
import { PaginacaoPorCursor } from "@/components/ui/paginacao-por-cursor";
import { Aviso } from "@/components/ui/aviso";
import { BarraDeFiltros, FiltroDeLista } from "@/components/ui/barra-de-filtros";
import { Button } from "@/components/ui/button";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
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

  const hasActiveFilters = !!(
    filters.status ||
    filters.request_type ||
    filters.risk_level ||
    filters.tenant_id
  );

  return (
    <div className="space-y-6">
      <CabecalhoDaTela
        titulo={t("LGPD")}
        descricao={t("Pedidos de titulares em todas as empresas, com o prazo legal de cada um.")}
      />

      {/* Risk banner (uses unfiltered first page) */}
      <LgpdRiskBanner requests={bannerRows} />

      <BarraDeFiltros onLimpar={hasActiveFilters && (() => setFilters({}))}>
        <FiltroDeLista<AdminLgpdStatus>
          rotulo={t("Filtrar por status")}
          todos={t("Todos os status")}
          valor={filters.status}
          opcoes={[
            { valor: "received", rotulo: t("Recebido") },
            { valor: "processing", rotulo: t("Processando") },
            { valor: "pending_review", rotulo: t("Revisão") },
            { valor: "completed", rotulo: t("Concluído") },
            { valor: "failed", rotulo: t("Falhou") },
            { valor: "refused", rotulo: t("Recusado") },
          ]}
          onTrocar={(status) => setFilters((f) => ({ ...f, status }))}
        />
        <FiltroDeLista<AdminLgpdRequestType>
          rotulo={t("Filtrar por tipo")}
          todos={t("Todos os tipos")}
          valor={filters.request_type}
          opcoes={[
            { valor: "redact", rotulo: t("Anonimização cliente") },
            { valor: "data_request", rotulo: t("Solicitação de dados") },
            { valor: "store_redact", rotulo: t("Anonimização tenant") },
          ]}
          onTrocar={(request_type) => setFilters((f) => ({ ...f, request_type }))}
        />
        <FiltroDeLista<AdminLgpdRiskLevel>
          rotulo={t("Filtrar por risco")}
          todos={t("Todos os riscos")}
          valor={filters.risk_level}
          opcoes={[
            { valor: "expired", rotulo: t("Vencido") },
            { valor: "at_risk", rotulo: t("Crítico (<24h)") },
            { valor: "warning", rotulo: t("Alerta (>50%)") },
            { valor: "ok", rotulo: t("No prazo") },
          ]}
          onTrocar={(risk_level) => setFilters((f) => ({ ...f, risk_level }))}
        />
      </BarraDeFiltros>

      {/* Table */}
      {isLoading ? (
        <LgpdRequestsTableSkeleton />
      ) : isError ? (
        <Aviso
          tom="erro"
          acao={
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              {t("Tentar novamente")}
            </Button>
          }
        >
          {t("Erro ao carregar solicitações.")}
        </Aviso>
      ) : (
        <LgpdRequestsTable data={rows} filtrada={hasActiveFilters} />
      )}
      {!isLoading && !isError && (temProxima || pagina > 1) && (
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
