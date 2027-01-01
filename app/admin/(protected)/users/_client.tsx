"use client";
import { useCallback, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Aviso } from "@/components/ui/aviso";
import { BarraDeFiltros, FiltroDeLista } from "@/components/ui/barra-de-filtros";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
import { useAdminUsers, type AdminUsersFilters, type AdminUsersOrder } from "@/hooks/useAdminUsers";
import { useAdminTenantsTodos } from "@/hooks/useAdminTenants";
import { UsersTableAdmin, UsersTableAdminSkeleton } from "@/components/admin/users/UsersTableAdmin";
import { useT } from "@/hooks/i18n/useT";

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function UsersClient() {
  const t = useT();
  const [filters, setFilters] = useState<AdminUsersFilters>({});
  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const [ordem, setOrdem] = useState<AdminUsersOrder | undefined>();
  const [direcao, setDirecao] = useState<"asc" | "desc">("asc");
  const [inputValue, setInputValue] = useState("");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load tenants for the tenant select filter — TODOS, não só os 30 primeiros.
  const { data: tenantsData } = useAdminTenantsTodos();
  const tenants = (tenantsData ?? []).map((t) => ({
    id: t.id,
    slug: t.slug,
    display_name: t.display_name,
  }));

  const { data, isLoading, isError, isFetching, isPlaceholderData } = useAdminUsers(
    filters,
    pagina,
    tamanho,
    ordem,
    direcao,
  );
  const rows = data?.data ?? [];
  const total = data?.meta?.total ?? 0;
  const paginaAtual = isPlaceholderData ? pagina : (data?.meta?.page ?? pagina);
  const ordenar = (campo: AdminUsersOrder) => {
    setDirecao(ordem === campo && direcao === "asc" ? "desc" : "asc");
    setOrdem(campo);
    setPagina(1);
  };

  const handleSearch = useCallback((value: string) => {
    setInputValue(value);
    setPagina(1);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setFilters((prev) => ({ ...prev, q: value || undefined }));
    }, 300);
  }, []);

  const handleTenant = useCallback((value: string) => {
    setPagina(1);
    setFilters((prev) => ({
      ...prev,
      tenant_id: value === "all" ? undefined : value,
    }));
  }, []);

  const handleRole = useCallback((value: string) => {
    setPagina(1);
    setFilters((prev) => ({
      ...prev,
      role: value === "all" ? undefined : (value as AdminUsersFilters["role"]),
    }));
  }, []);

  return (
    <div className="space-y-6">
      <CabecalhoDaTela
        titulo={t("Usuários")}
        descricao={
          isLoading || isPlaceholderData
            ? t("Carregando...")
            : `${total} ${total !== 1 ? t("usuários") : t("usuário")}`
        }
      />

      <BarraDeFiltros>
        <Input
          placeholder={t("Buscar por email ou nome...")}
          value={inputValue}
          onChange={(e) => handleSearch(e.target.value)}
          className="sm:w-72"
          aria-label={t("Buscar usuários")}
        />
        <FiltroDeLista
          rotulo={t("Filtrar por tenant")}
          todos={t("Todos os tenants")}
          valor={filters.tenant_id}
          opcoes={tenants.map((tenant) => ({ valor: tenant.id, rotulo: tenant.display_name }))}
          onTrocar={(v) => handleTenant(v ?? "all")}
        />
        <FiltroDeLista
          rotulo={t("Filtrar por papel")}
          todos={t("Todos os papéis")}
          valor={filters.role}
          opcoes={[
            { valor: "admin", rotulo: t("Admin") },
            { valor: "manager", rotulo: t("Manager") },
            { valor: "agent", rotulo: t("Agente") },
            { valor: "viewer", rotulo: t("Viewer") },
          ]}
          onTrocar={(v) => handleRole(v ?? "all")}
        />
      </BarraDeFiltros>

      {/* Table */}
      {isLoading || isPlaceholderData ? (
        <UsersTableAdminSkeleton />
      ) : isError ? (
        <Aviso tom="erro">{t("Erro ao carregar usuários.")}</Aviso>
      ) : (
        <UsersTableAdmin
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
